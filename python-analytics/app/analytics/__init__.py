"""Orchestration helpers combining modules A-F and legacy /analyze summary."""

from __future__ import annotations

from datetime import datetime

import numpy as np

from app.analytics.agency import compute_agency_analytics
from app.analytics.common import (
    build_messaging_summary,
    build_recommendations,
    now_ist,
    safe_float,
    safe_int,
)
from app.analytics.coupons import compute_coupon_analytics
from app.analytics.customers import compute_customer_analytics
from app.analytics.retention import compute_retention_analytics
from app.analytics.rfm import compute_rfm_analytics
from app.analytics.sales import compute_sales_analytics
from app.config import ENGINE_VERSION, LEGACY_ENGINE_VERSION, TIMEZONE_NAME
from app.schemas import (
    AgencyAnalyticsRequest,
    AgencyAnalyticsResponse,
    CafeAnalyticsRequest,
    CafeAnalyticsResponse,
    CafeDataReadiness,
    LegacyAnalyzeRequest,
    LegacyAnalyzeResponse,
    LegacyCohortCounts,
    LegacySummary,
)


def _filter_for_cafe(cafe_id: str, items: list) -> tuple[list, int]:
    """Keep records belonging to cafe_id (or untagged records if cafe_id empty)."""
    target = (cafe_id or "").strip()
    if not target:
        return list(items), 0
    kept = []
    dropped = 0
    for item in items:
        item_cafe = (getattr(item, "cafeId", "") or "").strip()
        if item_cafe and item_cafe != target:
            dropped += 1
            continue
        kept.append(item)
    return kept, dropped


def run_cafe_analytics(
    payload: CafeAnalyticsRequest,
    reference_ist: datetime | None = None,
) -> CafeAnalyticsResponse:
    ref = reference_ist or now_ist()
    cafe = payload.cafe
    cafe_id = cafe.id or ""
    cafe_name = cafe.name or "Cafe"

    customers, drop_c = _filter_for_cafe(cafe_id, payload.customers)
    messages, drop_m = _filter_for_cafe(cafe_id, payload.messages)
    visits, drop_v = _filter_for_cafe(cafe_id, payload.visits)
    coupons, drop_cp = _filter_for_cafe(cafe_id, payload.coupons)
    dropped_cross_cafe = drop_c + drop_m + drop_v + drop_cp

    sales_result = compute_sales_analytics(visits, ref)
    customer_analytics = compute_customer_analytics(customers, ref)
    rfm_analytics = compute_rfm_analytics(customers, ref)
    retention_analytics = compute_retention_analytics(customers, visits, ref)
    coupon_analytics = compute_coupon_analytics(coupons, visits)
    messaging = build_messaging_summary(messages)
    _cohort_counts, recommendations = build_recommendations(cafe_name, customers, ref)

    warnings: list[str] = []
    if dropped_cross_cafe > 0:
        warnings.append(
            f"Ignored {dropped_cross_cafe} record(s) belonging to a different cafeId."
        )
    if sales_result.dropped_invalid_timestamps > 0:
        warnings.append(
            f"Ignored {sales_result.dropped_invalid_timestamps} visit record(s) with missing or invalid timestamps."
        )
    if not sales_result.analytics.available:
        warnings.append(
            "No visit ledger records yet. Daily, weekly, monthly sales charts and cohorts will unlock after logging visits."
        )
    if not coupon_analytics.available:
        warnings.append(
            "No coupon ledger records yet. Campaign redemption and ROI metrics will unlock after issuing offers."
        )
    if rfm_analytics.scoringMethod == "rule_1_5":
        warnings.append(rfm_analytics.note)

    data_readiness = CafeDataReadiness(
        hasVisitLedger=sales_result.analytics.available,
        hasCouponLedger=coupon_analytics.available,
        visitCount=sales_result.valid_visit_count,
        couponCount=len(coupons),
        messageCount=len(messages),
        dateSpanDays=sales_result.date_span_days,
        earliestVisitAt=sales_result.earliest_visit_at,
        latestVisitAt=sales_result.latest_visit_at,
        warnings=warnings,
    )

    return CafeAnalyticsResponse(
        engine=ENGINE_VERSION,
        analyzedAt=ref.isoformat(),
        timezone=TIMEZONE_NAME,
        cafeId=cafe_id,
        cafeName=cafe_name,
        dataReadiness=data_readiness,
        sales=sales_result.analytics,
        customers=customer_analytics,
        rfm=rfm_analytics,
        retention=retention_analytics,
        coupons=coupon_analytics,
        messaging=messaging,
        recommendations=recommendations,
    )


def run_agency_analytics(
    payload: AgencyAnalyticsRequest,
    reference_ist: datetime | None = None,
) -> AgencyAnalyticsResponse:
    return compute_agency_analytics(payload, reference_ist or now_ist())


def run_legacy_analyze(
    payload: LegacyAnalyzeRequest,
    reference_ist: datetime | None = None,
) -> LegacyAnalyzeResponse:
    ref = reference_ist or now_ist()
    cafe_name = payload.cafeName or "Cafe"
    avg_order_default = max(0.0, safe_float(payload.avgOrderInr, 350.0))
    customers = payload.customers
    messages = payload.messages

    total_customers = len(customers)
    visits_list = [max(0, safe_int(c.visits)) for c in customers]
    spend_list = [max(0.0, safe_float(c.totalSpentInr)) for c in customers]

    physical_count = sum(
        1 for c in customers if (c.cardType or "qr").strip().lower() == "physical"
    )
    qr_count = total_customers - physical_count
    repeat_customers = sum(1 for v in visits_list if v >= 2)

    total_visits = sum(visits_list)
    total_spend = sum(spend_list)
    mean_visits = (
        round(float(np.mean(visits_list)), 2) if visits_list else 0.0
    )
    median_visits = (
        round(float(np.median(visits_list)), 2) if visits_list else 0.0
    )
    repeat_rate_pct = (
        round((repeat_customers / total_customers) * 100.0, 1)
        if total_customers > 0
        else 0.0
    )
    avg_ticket = (
        round(total_spend / total_visits, 0)
        if total_visits > 0 and total_spend > 0
        else round(avg_order_default, 0)
    )

    messaging = build_messaging_summary(messages)
    cohort_counts, recommendations = build_recommendations(cafe_name, customers, ref)

    return LegacyAnalyzeResponse(
        engine=LEGACY_ENGINE_VERSION,
        analyzedAt=ref.isoformat(),
        cafeName=cafe_name,
        summary=LegacySummary(
            totalCustomers=total_customers,
            qrMembers=qr_count,
            physicalCardMembers=physical_count,
            repeatCustomers=repeat_customers,
            repeatRatePct=repeat_rate_pct,
            totalVerifiedVisits=total_visits,
            meanVisitsPerCustomer=mean_visits,
            medianVisitsPerCustomer=median_visits,
            totalRevenueInr=round(total_spend, 2),
            avgTicketInr=avg_ticket,
            totalMessagesSent=messaging.totalMessagesSent,
            marketingMessages=messaging.marketingMessages,
            utilityMessages=messaging.utilityMessages,
            totalWhatsAppCostInr=messaging.totalWhatsAppCostInr,
        ),
        cohortCounts=LegacyCohortCounts(**cohort_counts),
        recommendations=recommendations,
    )


__all__ = [
    "run_cafe_analytics",
    "run_agency_analytics",
    "run_legacy_analyze",
]
