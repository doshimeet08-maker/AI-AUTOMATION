"""Comprehensive tests for BrewLoop A-F statistical analytics & auth guards."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.analytics import run_agency_analytics, run_cafe_analytics, run_legacy_analyze
from app.analytics.common import IST, is_birthday_window
from app.main import app
from app.schemas import (
    AgencyAnalyticsRequest,
    CafeAnalyticsRequest,
    CafeInput,
    CouponInput,
    CustomerInput,
    LegacyAnalyzeRequest,
    MessageInput,
    VisitInput,
)

client = TestClient(app)


def _make_cafe(
    cafe_id: str = "cafe-1",
    name: str = "Roast & Co",
    owner_id: str = "uid-owner-1",
    owner_email: str = "owner1@example.com",
    city: str = "Ahmedabad",
    status: str = "active",
) -> CafeInput:
    return CafeInput(
        id=cafe_id,
        ownerId=owner_id,
        ownerEmail=owner_email,
        name=name,
        slug="roast-co",
        city=city,
        loyaltyMode="hybrid",
        status=status,
        avgOrderInr=350.0,
        createdAt="2026-10-01T06:00:00Z",
    )


def _make_customer(
    idx: int,
    cafe_id: str = "cafe-1",
    visits: int = 1,
    spent: float = 350.0,
    last_visit_at: str = "2026-12-24T10:00:00Z",
    created_at: str = "2026-12-20T10:00:00Z",
    dob: str = "1996-05-15",
    card_type: str = "qr",
    owner_id: str = "uid-owner-1",
    owner_email: str = "owner1@example.com",
) -> CustomerInput:
    return CustomerInput(
        id=f"cust-{idx}",
        ownerId=owner_id,
        ownerEmail=owner_email,
        cafeId=cafe_id,
        loyaltyId=f"{idx:04d}",
        name=f"Guest {idx}",
        phone=f"98765{idx:05d}"[:10],
        dob=dob,
        cardType=card_type,
        visits=visits,
        totalSpentInr=spent,
        lastVisitAt=last_visit_at,
        createdAt=created_at,
    )


# ---------------------------------------------------------------------------
# Health
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("path", ["/", "/health"])
def test_health_endpoints(path: str) -> None:
    resp = client.get(path)
    assert resp.status_code == 200
    assert resp.json() == {
        "status": "ok",
        "service": "brewloop-python-analytics",
        "engine": "brewloop-analytics-af-v2",
    }


# ---------------------------------------------------------------------------
# Birthday edge cases: Feb 29 & Dec-Jan year wrap (IST)
# ---------------------------------------------------------------------------


def test_feb_29_birthday_non_leap_and_leap_year() -> None:
    # Non-leap year 2026: Feb 29 maps to Feb 28
    assert is_birthday_window("2000-02-29", datetime(2026, 2, 27, 10, 0, tzinfo=IST))
    assert is_birthday_window("2000-02-29", datetime(2026, 2, 28, 10, 0, tzinfo=IST))
    assert is_birthday_window("2000-02-29", datetime(2026, 3, 2, 10, 0, tzinfo=IST))
    assert not is_birthday_window("2000-02-29", datetime(2026, 3, 5, 10, 0, tzinfo=IST))

    # Leap year 2024: exact Feb 29
    assert is_birthday_window("2000-02-29", datetime(2024, 2, 28, 10, 0, tzinfo=IST))
    assert is_birthday_window("2000-02-29", datetime(2024, 2, 29, 10, 0, tzinfo=IST))


def test_dec_jan_year_wrap_birthday() -> None:
    # Late December seeing early January birthday
    assert is_birthday_window("1995-01-02", datetime(2026, 12, 29, 12, 0, tzinfo=IST))
    assert is_birthday_window("1995-01-05", datetime(2026, 12, 29, 12, 0, tzinfo=IST))
    assert not is_birthday_window("1995-01-10", datetime(2026, 12, 29, 12, 0, tzinfo=IST))

    # Early January seeing late December birthday (within 2 days prior)
    assert is_birthday_window("1995-12-30", datetime(2027, 1, 1, 9, 0, tzinfo=IST))
    assert not is_birthday_window("1995-12-25", datetime(2027, 1, 1, 9, 0, tzinfo=IST))


# ---------------------------------------------------------------------------
# Edge cases: 0 customers, 1 customer, <20 rule fallback, quantile vs ties
# ---------------------------------------------------------------------------


def test_zero_customers_honest_empty_report() -> None:
    ref = datetime(2026, 12, 25, 12, 0, tzinfo=IST)
    res = run_cafe_analytics(CafeAnalyticsRequest(cafe=_make_cafe()), reference_ist=ref)

    assert res.timezone == "Asia/Kolkata"
    assert res.dataReadiness.hasVisitLedger is False
    assert res.dataReadiness.hasCouponLedger is False
    assert res.sales.available is False
    assert res.sales.salesGrowthPct is None
    assert res.sales.daily == []
    assert res.customers.totalCustomers == 0
    assert res.customers.repeatPurchaseRatePct == 0.0
    assert res.rfm.scoringMethod == "insufficient"
    assert res.rfm.customers == []
    assert res.retention.available is False
    assert res.retention.avgVisitIntervalDays is None
    assert res.retention.monthlyCohorts == []
    assert res.coupons.available is False
    assert res.recommendations == []


def test_single_customer_uses_rule_fallback() -> None:
    ref = datetime(2026, 12, 25, 12, 0, tzinfo=IST)
    cust = _make_customer(
        1,
        visits=1,
        spent=350.0,
        last_visit_at="2026-12-25T05:00:00Z",
        created_at="2026-12-25T05:00:00Z",
        card_type="physical",
    )
    res = run_cafe_analytics(
        CafeAnalyticsRequest(cafe=_make_cafe(), customers=[cust]),
        reference_ist=ref,
    )
    assert res.customers.totalCustomers == 1
    assert res.customers.newCustomersLast30d == 1
    assert res.customers.physicalCardMembers == 1
    assert res.customers.qrMembers == 0
    assert res.rfm.scoringMethod == "rule_1_5"
    assert len(res.rfm.customers) == 1
    assert res.rfm.customers[0].rScore == 5
    assert res.rfm.customers[0].segment == "potential_loyalists"


def test_missing_visits_ledger_computes_customer_inactivity_buckets_honestly() -> None:
    ref = datetime(2026, 12, 25, 12, 0, tzinfo=IST)
    customers = [
        _make_customer(1, visits=4, spent=1400, last_visit_at="2026-12-23T10:00:00Z"),  # 2d
        _make_customer(2, visits=2, spent=700, last_visit_at="2026-12-15T10:00:00Z"),   # 10d
        _make_customer(3, visits=1, spent=300, last_visit_at="2026-12-01T10:00:00Z"),   # 24d
        _make_customer(4, visits=1, spent=300, last_visit_at="2026-11-05T10:00:00Z"),   # 50d
        _make_customer(5, visits=1, spent=300, last_visit_at="2026-09-01T10:00:00Z"),   # >60d
    ]
    res = run_cafe_analytics(
        CafeAnalyticsRequest(cafe=_make_cafe(), customers=customers, visits=[], coupons=[]),
        reference_ist=ref,
    )

    assert res.sales.available is False
    assert res.sales.daily == []
    assert res.sales.bestDays == []
    assert res.sales.salesGrowthPct is None

    assert res.retention.available is False
    assert res.retention.repeatVisitRatePct == 40.0
    assert res.retention.avgVisitIntervalDays is None
    assert res.retention.medianVisitIntervalDays is None
    assert res.retention.monthlyCohorts == []
    assert res.retention.firstTimeVsRepeatTrend == []
    buckets = {b.label: b.count for b in res.retention.inactiveBuckets}
    assert buckets == {
        "0–7 days": 1,
        "8–14 days": 1,
        "15–30 days": 1,
        "31–60 days": 1,
        "61+ days": 1,
    }
    assert res.coupons.available is False
    assert res.rfm.scoringMethod == "rule_1_5"


def test_rfm_quantile_scoring_and_tied_quantile_fallback() -> None:
    ref = datetime(2026, 12, 25, 12, 0, tzinfo=IST)

    # 25 distinct customers -> clean quantile_1_5 scoring
    distinct = [
        _make_customer(
            i,
            visits=i,
            spent=float(200 * i),
            last_visit_at=f"2026-12-{max(1, 26 - i):02d}T10:00:00Z",
        )
        for i in range(1, 26)
    ]
    res_q = run_cafe_analytics(
        CafeAnalyticsRequest(cafe=_make_cafe(), customers=distinct),
        reference_ist=ref,
    )
    assert res_q.rfm.scoringMethod == "quantile_1_5"
    assert sum(res_q.rfm.segmentCounts.model_dump().values()) == 25

    # 25 customers with heavily tied visits/spend -> fallback to rule_1_5
    tied = [
        _make_customer(
            i,
            visits=1 if i <= 20 else 2,
            spent=350.0,
            last_visit_at="2026-12-20T10:00:00Z",
        )
        for i in range(1, 26)
    ]
    res_t = run_cafe_analytics(
        CafeAnalyticsRequest(cafe=_make_cafe(), customers=tied),
        reference_ist=ref,
    )
    assert res_t.rfm.scoringMethod == "rule_1_5"
    assert "tied" in res_t.rfm.note.lower()


# ---------------------------------------------------------------------------
# Full A-E calculations in IST
# ---------------------------------------------------------------------------


def test_full_af_calculations_in_ist_timezone() -> None:
    ref = datetime(2026, 12, 25, 15, 0, tzinfo=IST)
    cafe = _make_cafe()
    customers = [
        _make_customer(1, visits=2, spent=900, last_visit_at="2026-12-24T19:00:00Z", created_at="2026-11-05T10:00:00Z"),
        _make_customer(2, visits=1, spent=400, last_visit_at="2026-12-20T10:00:00Z", created_at="2026-12-20T10:00:00Z"),
    ]
    # 2026-12-24T19:00:00Z is 2026-12-25 00:30 IST (Friday!)
    visits = [
        VisitInput(
            id="v-1",
            cafeId="cafe-1",
            customerId="cust-1",
            grossAmountInr=500.0,
            discountAmountInr=0.0,
            netAmountInr=500.0,
            isFirstVisit=True,
            visitedAt="2026-11-05T10:00:00Z",
            createdAt="2026-11-05T10:00:00Z",
        ),
        VisitInput(
            id="v-2",
            cafeId="cafe-1",
            customerId="cust-1",
            grossAmountInr=500.0,
            discountAmountInr=100.0,
            netAmountInr=400.0,
            couponId="cp-1",
            isFirstVisit=False,
            visitedAt="2026-12-24T19:00:00Z",  # 2026-12-25 00:30 IST (Friday)
            createdAt="2026-12-24T19:00:00Z",
        ),
        VisitInput(
            id="v-3",
            cafeId="cafe-1",
            customerId="cust-2",
            grossAmountInr=400.0,
            discountAmountInr=0.0,
            netAmountInr=400.0,
            isFirstVisit=True,
            visitedAt="2026-12-20T10:00:00Z",
            createdAt="2026-12-20T10:00:00Z",
        ),
        # Cross-tenant record that must be dropped with warning
        VisitInput(
            id="v-foreign",
            cafeId="cafe-other",
            customerId="cust-99",
            grossAmountInr=9999.0,
            discountAmountInr=0.0,
            netAmountInr=9999.0,
            isFirstVisit=True,
            visitedAt="2026-12-22T10:00:00Z",
            createdAt="2026-12-22T10:00:00Z",
        ),
    ]
    coupons = [
        CouponInput(
            id="cp-1",
            cafeId="cafe-1",
            customerId="cust-1",
            triggerType="winback",
            discountValueInr=100.0,
            msgCostInr=1.02,
            status="redeemed",
            issuedAt="2026-12-20T09:00:00Z",
            redeemedAt="2026-12-24T19:00:00Z",
            redeemedVisitId="v-2",
            redeemedBillInr=400.0,
        ),
        CouponInput(
            id="cp-2",
            cafeId="cafe-1",
            customerId="cust-2",
            triggerType="birthday",
            discountValueInr=150.0,
            msgCostInr=1.02,
            status="issued",
            issuedAt="2026-12-21T09:00:00Z",
        ),
    ]
    messages = [
        MessageInput(id="m-1", cafeId="cafe-1", category="Marketing", costInr=1.02),
        MessageInput(id="m-2", cafeId="cafe-1", category="Utility", costInr=0.15),
    ]

    res = run_cafe_analytics(
        CafeAnalyticsRequest(
            cafe=cafe,
            customers=customers,
            messages=messages,
            visits=visits,
            coupons=coupons,
        ),
        reference_ist=ref,
    )

    # Foreign visit was ignored
    assert res.dataReadiness.visitCount == 3
    assert any("different cafeId" in w for w in res.dataReadiness.warnings)

    # Sales (A) in IST
    assert res.sales.available is True
    assert res.sales.totalRevenueInr == 1300.0
    assert res.sales.totalGrossInr == 1400.0
    assert res.sales.totalDiscountInr == 100.0
    assert res.sales.totalTransactions == 3
    assert res.sales.avgOrderValueInr == 433.33
    # recent 30d (Nov 26 - Dec 25) = 800; prior 30d (Oct 27 - Nov 25) = 500 -> +60.0%
    assert res.sales.salesGrowthPct == 60.0
    daily_dates = [d.date for d in res.sales.daily]
    assert "2026-12-25" in daily_dates
    assert "2026-12-24" not in daily_dates
    friday_rows = [d for d in res.sales.bestDays if d.day == "Friday"]
    assert len(friday_rows) == 1
    assert friday_rows[0].revenueInr == 400.0

    # Retention (D)
    assert res.retention.available is True
    assert res.retention.avgVisitIntervalDays is not None
    assert 49.0 <= res.retention.avgVisitIntervalDays <= 50.0
    assert res.retention.monthlyCohorts[0].cohortMonth == "2026-11"
    assert res.retention.monthlyCohorts[0].cohortSize == 1
    assert res.retention.monthlyCohorts[0].retentionByMonth[1].monthOffset == 1
    assert res.retention.monthlyCohorts[0].retentionByMonth[1].retentionPct == 100.0
    assert len(res.retention.firstTimeVsRepeatTrend) == 2

    # Coupons (E) — no double discount subtraction on linked visit v-2!
    assert res.coupons.available is True
    assert res.coupons.couponsIssued == 2
    assert res.coupons.couponsRedeemed == 1
    assert res.coupons.redemptionRatePct == 50.0
    assert res.coupons.redemptionRevenueInr == 400.0
    assert res.coupons.totalDiscountGivenInr == 100.0
    assert res.coupons.totalMessageCostInr == 2.04
    assert res.coupons.netAttributedRevenueInr == 397.96

    # Messaging
    assert res.messaging.totalMessagesSent == 2
    assert res.messaging.marketingMessages == 1
    assert res.messaging.utilityMessages == 1
    assert res.messaging.totalWhatsAppCostInr == 1.17


# ---------------------------------------------------------------------------
# Agency (F) declining cafe detection
# ---------------------------------------------------------------------------


def test_agency_declining_growing_and_insufficient_data() -> None:
    ref = datetime(2026, 12, 25, 12, 0, tzinfo=IST)
    cafes = [
        _make_cafe("c-decline", "Declining Beans", status="active"),
        _make_cafe("c-grow", "Growing Brew", status="active"),
        _make_cafe("c-short", "New Pilot", status="pilot"),
        _make_cafe("c-empty", "Empty Paused", status="paused"),
    ]
    visits = [
        # Declining: prior 30d = 1000, recent 30d = 500 (-50%)
        VisitInput(id="vd1", cafeId="c-decline", customerId="x", netAmountInr=1000, visitedAt="2026-11-10T10:00:00Z"),
        VisitInput(id="vd2", cafeId="c-decline", customerId="x", netAmountInr=500, visitedAt="2026-12-15T10:00:00Z"),
        # Growing: prior 30d = 1000, recent 30d = 1500 (+50%)
        VisitInput(id="vg1", cafeId="c-grow", customerId="y", netAmountInr=1000, visitedAt="2026-11-10T10:00:00Z"),
        VisitInput(id="vg2", cafeId="c-grow", customerId="y", netAmountInr=1500, visitedAt="2026-12-15T10:00:00Z"),
        # Short span (<14 days) -> insufficient_data
        VisitInput(id="vs1", cafeId="c-short", customerId="z", netAmountInr=500, visitedAt="2026-12-20T10:00:00Z"),
        VisitInput(id="vs2", cafeId="c-short", customerId="z", netAmountInr=200, visitedAt="2026-12-24T10:00:00Z"),
    ]
    customers = [
        _make_customer(1, cafe_id="c-decline", visits=3),
        _make_customer(2, cafe_id="c-grow", visits=1),
    ]
    coupons = [
        CouponInput(id="cp-a", cafeId="c-decline", triggerType="winback", status="redeemed"),
        CouponInput(id="cp-b", cafeId="c-grow", triggerType="birthday", status="issued"),
    ]
    messages = [
        MessageInput(id="m-a", cafeId="c-decline", category="Marketing", costInr=1.02),
    ]

    res = run_agency_analytics(
        AgencyAnalyticsRequest(
            cafes=cafes,
            customers=customers,
            messages=messages,
            visits=visits,
            coupons=coupons,
        ),
        reference_ist=ref,
    )

    assert res.portfolio.totalCafes == 4
    assert res.portfolio.activeCafes == 2
    assert res.portfolio.pilotCafes == 1
    assert res.portfolio.pausedCafes == 1
    assert res.portfolio.totalRevenueInr == 4700.0
    assert res.portfolio.totalCouponsIssued == 2
    assert res.portfolio.totalCouponsRedeemed == 1
    assert res.portfolio.decliningCafeCount == 1
    assert res.dataReadiness.cafesWithVisitLedger == 3

    by_id = {row.cafeId: row for row in res.cafes}
    assert res.cafes[0].cafeId == "c-decline"  # declining sorted first
    assert by_id["c-decline"].trendStatus == "declining"
    assert by_id["c-decline"].revenueChangePct == -50.0
    assert by_id["c-grow"].trendStatus == "growing"
    assert by_id["c-grow"].revenueChangePct == 50.0
    assert by_id["c-short"].trendStatus == "insufficient_data"
    assert by_id["c-short"].revenueChangePct is None
    assert by_id["c-empty"].trendStatus == "insufficient_data"
    assert by_id["c-empty"].revenueChangePct is None


# ---------------------------------------------------------------------------
# Auth & cross-tenant isolation
# ---------------------------------------------------------------------------


def _fake_verify(claims_by_token: dict[str, Any]):
    def _verify(token: str, _request: Any, audience: str | None = None) -> dict[str, Any]:
        if token not in claims_by_token:
            raise ValueError("Invalid token")
        return claims_by_token[token]

    return _verify


_CLAIMS = {
    "tok-owner1": {
        "user_id": "uid-owner-1",
        "email": "owner1@example.com",
        "email_verified": True,
    },
    "tok-owner2": {
        "user_id": "uid-owner-2",
        "email": "owner2@example.com",
        "email_verified": True,
    },
    "tok-unverified-admin": {
        "user_id": "uid-fake-admin",
        "email": "doshimeet08@gmail.com",
        "email_verified": False,
    },
    "tok-unverified-owner1": {
        "user_id": "uid-owner-1",
        "email": "owner1@example.com",
        "email_verified": False,
    },
    "tok-admin": {
        "user_id": "uid-admin",
        "email": "doshimeet08@gmail.com",
        "email_verified": True,
    },
}


def test_auth_missing_and_invalid_tokens_return_401() -> None:
    cafe_payload = {"cafe": _make_cafe().model_dump()}
    with patch("app.auth.id_token.verify_firebase_token", side_effect=_fake_verify(_CLAIMS)):
        assert client.post("/v1/analytics/cafe", json=cafe_payload).status_code == 401
        assert client.post("/v1/analytics/agency", json={"cafes": []}).status_code == 401
        assert client.post("/analyze", json={"cafeName": "Test"}).status_code == 401

        assert (
            client.post(
                "/v1/analytics/cafe",
                json=cafe_payload,
                headers={"Authorization": "Basic abc"},
            ).status_code
            == 401
        )
        assert (
            client.post(
                "/v1/analytics/cafe",
                json=cafe_payload,
                headers={"Authorization": "Bearer expired-token"},
            ).status_code
            == 401
        )


def test_auth_cross_tenant_and_unverified_email_return_403() -> None:
    cafe_payload = {"cafe": _make_cafe().model_dump(), "customers": [], "messages": [], "visits": [], "coupons": []}
    with patch("app.auth.id_token.verify_firebase_token", side_effect=_fake_verify(_CLAIMS)):
        # Owner 2 cannot view Owner 1's cafe
        assert (
            client.post(
                "/v1/analytics/cafe",
                json=cafe_payload,
                headers={"Authorization": "Bearer tok-owner2"},
            ).status_code
            == 403
        )
        # Unverified email cannot access cafe even if UID/email matches
        assert (
            client.post(
                "/v1/analytics/cafe",
                json=cafe_payload,
                headers={"Authorization": "Bearer tok-unverified-owner1"},
            ).status_code
            == 403
        )
        # Non-admin & unverified admin cannot access agency endpoint
        assert (
            client.post(
                "/v1/analytics/agency",
                json={"cafes": []},
                headers={"Authorization": "Bearer tok-owner1"},
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/v1/analytics/agency",
                json={"cafes": []},
                headers={"Authorization": "Bearer tok-unverified-admin"},
            ).status_code
            == 403
        )
        # Legacy /analyze rejects cross-tenant customer records
        assert (
            client.post(
                "/analyze",
                json={
                    "cafeName": "Other",
                    "customers": [_make_customer(1).model_dump()],
                },
                headers={"Authorization": "Bearer tok-owner2"},
            ).status_code
            == 403
        )


def test_auth_allows_verified_owner_and_verified_admin() -> None:
    cafe_payload = {"cafe": _make_cafe().model_dump(), "customers": [], "messages": [], "visits": [], "coupons": []}
    with patch("app.auth.id_token.verify_firebase_token", side_effect=_fake_verify(_CLAIMS)):
        r_owner = client.post(
            "/v1/analytics/cafe",
            json=cafe_payload,
            headers={"Authorization": "Bearer tok-owner1"},
        )
        assert r_owner.status_code == 200
        assert r_owner.json()["engine"] == "brewloop-analytics-af-v2"

        r_admin_cafe = client.post(
            "/v1/analytics/cafe",
            json=cafe_payload,
            headers={"Authorization": "Bearer tok-admin"},
        )
        assert r_admin_cafe.status_code == 200

        r_admin_agency = client.post(
            "/v1/analytics/agency",
            json={"cafes": [_make_cafe().model_dump()]},
            headers={"Authorization": "Bearer tok-admin"},
        )
        assert r_admin_agency.status_code == 200
        assert r_admin_agency.json()["portfolio"]["totalCafes"] == 1

        r_legacy = client.post(
            "/analyze",
            json={
                "cafeName": "Roast & Co",
                "ownerId": "uid-owner-1",
                "ownerEmail": "owner1@example.com",
                "customers": [_make_customer(1, visits=3, spent=1200).model_dump()],
                "messages": [],
            },
            headers={"Authorization": "Bearer tok-owner1"},
        )
        assert r_legacy.status_code == 200
        body = r_legacy.json()
        assert body["engine"] == "python-statistics-v1"
        assert set(body.keys()) == {
            "engine",
            "analyzedAt",
            "cafeName",
            "summary",
            "cohortCounts",
            "recommendations",
        }
        assert body["summary"]["repeatCustomers"] == 1
        assert body["summary"]["totalVerifiedVisits"] == 3


def test_legacy_analyze_unit_helper() -> None:
    ref = datetime(2026, 12, 25, 12, 0, tzinfo=IST)
    res = run_legacy_analyze(
        LegacyAnalyzeRequest(
            cafeName="Brew",
            customers=[
                _make_customer(1, dob="1998-12-27", visits=4, spent=1600),
                _make_customer(2, dob="1998-05-01", visits=1, spent=300, last_visit_at="2026-11-01T10:00:00Z"),
            ],
        ),
        reference_ist=ref,
    )
    assert res.cohortCounts.birthday == 1
    assert res.cohortCounts.inactive == 1
    assert len(res.recommendations) == 2


def test_legacy_analyze_allows_admin_owner_id_with_matching_owner_email() -> None:
    payload = {
        "cafeName": "Admin Created Cafe",
        "ownerId": "uid-admin",
        "ownerEmail": "owner1@example.com",
        "customers": [
            _make_customer(
                1,
                visits=2,
                spent=700,
                owner_id="uid-admin",
                owner_email="owner1@example.com",
            ).model_dump()
        ],
        "messages": [
            MessageInput(
                id="m-admin-1",
                ownerId="uid-admin",
                ownerEmail="owner1@example.com",
                cafeId="cafe-1",
                category="Marketing",
                costInr=1.02,
            ).model_dump()
        ],
    }
    with patch("app.auth.id_token.verify_firebase_token", side_effect=_fake_verify(_CLAIMS)):
        r_owner1 = client.post(
            "/analyze",
            json=payload,
            headers={"Authorization": "Bearer tok-owner1"},
        )
        assert r_owner1.status_code == 200
        assert r_owner1.json()["summary"]["totalCustomers"] == 1

        r_owner2 = client.post(
            "/analyze",
            json=payload,
            headers={"Authorization": "Bearer tok-owner2"},
        )
        assert r_owner2.status_code == 403
