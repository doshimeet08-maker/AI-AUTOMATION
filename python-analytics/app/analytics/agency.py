"""Module F: Agency-wide multi-cafe portfolio overview and declining-cafe detection."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta

from app.analytics.common import parse_iso_ist, safe_float, safe_int
from app.config import (
    DECLINING_THRESHOLD_PCT,
    ENGINE_VERSION,
    GROWING_THRESHOLD_PCT,
    MIN_TREND_SPAN_DAYS,
    TIMEZONE_NAME,
)
from app.schemas import (
    AgencyAnalyticsRequest,
    AgencyAnalyticsResponse,
    AgencyCafeRow,
    AgencyDataReadiness,
    AgencyPortfolioSummary,
    CafeInput,
    CouponInput,
    CustomerInput,
    MessageInput,
    TrendStatus,
    VisitInput,
)

_TREND_SORT_ORDER: dict[TrendStatus, int] = {
    "declining": 0,
    "insufficient_data": 1,
    "stable": 2,
    "growing": 3,
}


def compute_agency_analytics(
    payload: AgencyAnalyticsRequest,
    reference_ist: datetime,
) -> AgencyAnalyticsResponse:
    cafes: list[CafeInput] = payload.cafes
    cafe_ids = {c.id for c in cafes if (c.id or "").strip()}

    customers_by_cafe: dict[str, list[CustomerInput]] = defaultdict(list)
    messages_by_cafe: dict[str, list[MessageInput]] = defaultdict(list)
    visits_by_cafe: dict[str, list[VisitInput]] = defaultdict(list)
    coupons_by_cafe: dict[str, list[CouponInput]] = defaultdict(list)

    unmatched_records = 0
    for c in payload.customers:
        if c.cafeId in cafe_ids:
            customers_by_cafe[c.cafeId].append(c)
        else:
            unmatched_records += 1
    for m in payload.messages:
        if m.cafeId in cafe_ids:
            messages_by_cafe[m.cafeId].append(m)
        else:
            unmatched_records += 1
    for v in payload.visits:
        if v.cafeId in cafe_ids:
            visits_by_cafe[v.cafeId].append(v)
        else:
            unmatched_records += 1
    for cp in payload.coupons:
        if cp.cafeId in cafe_ids:
            coupons_by_cafe[cp.cafeId].append(cp)
        else:
            unmatched_records += 1

    warnings: list[str] = []
    if unmatched_records > 0:
        warnings.append(
            f"Ignored {unmatched_records} record(s) whose cafeId did not match any provided cafe."
        )

    ref_date = reference_ist.date()
    recent_start = ref_date - timedelta(days=29)
    prior_start = ref_date - timedelta(days=59)
    prior_end = ref_date - timedelta(days=30)

    cafe_rows: list[AgencyCafeRow] = []
    cafes_with_visit_ledger = 0
    total_returning_customers = 0
    active_cafes = 0
    pilot_cafes = 0
    paused_cafes = 0

    for cafe in cafes:
        status_norm = (cafe.status or "pilot").strip().lower()
        if status_norm == "active":
            active_cafes += 1
        elif status_norm == "paused":
            paused_cafes += 1
        else:
            pilot_cafes += 1

        c_customers = customers_by_cafe[cafe.id]
        c_messages = messages_by_cafe[cafe.id]
        c_visits = visits_by_cafe[cafe.id]
        c_coupons = coupons_by_cafe[cafe.id]

        num_customers = len(c_customers)
        returning = sum(1 for cu in c_customers if safe_int(cu.visits) >= 2)
        total_returning_customers += returning
        repeat_rate = (
            round((returning / num_customers) * 100.0, 1) if num_customers > 0 else 0.0
        )

        wa_cost = round(sum(max(0.0, safe_float(m.costInr)) for m in c_messages), 2)
        coupons_issued = len(c_coupons)
        coupons_redeemed = sum(
            1 for cp in c_coupons if (cp.status or "").strip().lower() == "redeemed"
        )

        dated_visits: list[tuple[datetime, float]] = []
        for v in c_visits:
            dt = parse_iso_ist(v.visitedAt) or parse_iso_ist(v.createdAt)
            if dt is not None:
                dated_visits.append((dt, max(0.0, safe_float(v.netAmountInr))))

        if not dated_visits:
            total_rev = 0.0
            recent_30d_rev = 0.0
            prior_30d_rev = 0.0
            aov = 0.0
            rev_change_pct: float | None = None
            trend_status: TrendStatus = "insufficient_data"
            trend_note = (
                "No visit ledger recorded yet — log visits at reception to track trends."
            )
            warnings.append(
                f"{cafe.name or cafe.id} has no visit ledger yet; sales and trend tracking require dated visits."
            )
        else:
            cafes_with_visit_ledger += 1
            total_rev = round(sum(net for _, net in dated_visits), 2)
            aov = round(total_rev / len(dated_visits), 2)

            dates = [dt.date() for dt, _ in dated_visits]
            span_days = max(0, (max(dates) - min(dates)).days)

            recent_30d_rev = round(
                sum(net for dt, net in dated_visits if recent_start <= dt.date() <= ref_date),
                2,
            )
            prior_30d_rev = round(
                sum(net for dt, net in dated_visits if prior_start <= dt.date() <= prior_end),
                2,
            )

            if span_days < MIN_TREND_SPAN_DAYS or prior_30d_rev <= 0:
                rev_change_pct = None
                trend_status = "insufficient_data"
                trend_note = (
                    f"Only {span_days} day(s) of visit history or no prior 30-day baseline yet "
                    f"(needs >= {MIN_TREND_SPAN_DAYS} days and prior revenue)."
                )
            else:
                rev_change_pct = round(
                    ((recent_30d_rev - prior_30d_rev) / prior_30d_rev) * 100.0, 1
                )
                if rev_change_pct <= DECLINING_THRESHOLD_PCT:
                    trend_status = "declining"
                    trend_note = (
                        f"Sales are down {abs(rev_change_pct):.1f}% vs the prior 30 days."
                    )
                elif rev_change_pct >= GROWING_THRESHOLD_PCT:
                    trend_status = "growing"
                    trend_note = (
                        f"Sales are up {rev_change_pct:.1f}% vs the prior 30 days."
                    )
                else:
                    trend_status = "stable"
                    trend_note = (
                        f"Sales are steady ({rev_change_pct:+.1f}% vs the prior 30 days)."
                    )

        cafe_rows.append(
            AgencyCafeRow(
                cafeId=cafe.id,
                cafeName=cafe.name or "Cafe",
                city=cafe.city or "",
                status=cafe.status or "pilot",
                totalCustomers=num_customers,
                totalRevenueInr=total_rev,
                recent30dRevenueInr=recent_30d_rev,
                prior30dRevenueInr=prior_30d_rev,
                revenueChangePct=rev_change_pct,
                repeatRatePct=repeat_rate,
                avgOrderValueInr=aov,
                whatsappCostInr=wa_cost,
                couponsIssued=coupons_issued,
                couponsRedeemed=coupons_redeemed,
                trendStatus=trend_status,
                trendNote=trend_note,
            )
        )

    cafe_rows.sort(
        key=lambda r: (
            _TREND_SORT_ORDER[r.trendStatus],
            -r.totalRevenueInr,
            r.cafeName.lower(),
        )
    )

    total_customers = sum(r.totalCustomers for r in cafe_rows)
    portfolio_repeat = (
        round((total_returning_customers / total_customers) * 100.0, 1)
        if total_customers > 0
        else 0.0
    )

    portfolio = AgencyPortfolioSummary(
        totalCafes=len(cafe_rows),
        activeCafes=active_cafes,
        pilotCafes=pilot_cafes,
        pausedCafes=paused_cafes,
        totalCustomers=total_customers,
        totalRevenueInr=round(sum(r.totalRevenueInr for r in cafe_rows), 2),
        avgRepeatRatePct=portfolio_repeat,
        totalWhatsAppCostInr=round(sum(r.whatsappCostInr for r in cafe_rows), 2),
        totalCouponsIssued=sum(r.couponsIssued for r in cafe_rows),
        totalCouponsRedeemed=sum(r.couponsRedeemed for r in cafe_rows),
        decliningCafeCount=sum(1 for r in cafe_rows if r.trendStatus == "declining"),
    )

    return AgencyAnalyticsResponse(
        engine=ENGINE_VERSION,
        analyzedAt=reference_ist.isoformat(),
        timezone=TIMEZONE_NAME,
        dataReadiness=AgencyDataReadiness(
            totalCafes=len(cafe_rows),
            cafesWithVisitLedger=cafes_with_visit_ledger,
            warnings=warnings,
        ),
        portfolio=portfolio,
        cafes=cafe_rows,
    )
