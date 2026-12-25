"""Module D: Retention, inactivity buckets, visit intervals, cohorts, and repeat trends."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime

import numpy as np

from app.analytics.common import days_since_ist, parse_iso_ist, safe_int
from app.schemas import (
    CohortRetentionPoint,
    CustomerInput,
    FirstTimeVsRepeatPoint,
    InactiveBucket,
    MonthlyCohortRow,
    RetentionAnalytics,
    VisitInput,
)

_BUCKET_SPECS: list[tuple[str, int, int | None]] = [
    ("0–7 days", 0, 7),
    ("8–14 days", 8, 14),
    ("15–30 days", 15, 30),
    ("31–60 days", 31, 60),
    ("61+ days", 61, None),
]


def _month_index(month_str: str) -> int:
    year_str, mon_str = month_str.split("-", 1)
    return int(year_str) * 12 + (int(mon_str) - 1)


def _format_month_index(idx: int) -> str:
    year = idx // 12
    month = (idx % 12) + 1
    return f"{year:04d}-{month:02d}"


def _build_inactive_buckets(
    customers: list[CustomerInput], reference_ist: datetime
) -> list[InactiveBucket]:
    counts = [0] * len(_BUCKET_SPECS)
    for cust in customers:
        last_dt = parse_iso_ist(cust.lastVisitAt) or parse_iso_ist(cust.createdAt)
        age_days = days_since_ist(last_dt, reference_ist)
        if age_days is None:
            continue
        for idx, (_label, min_d, max_d) in enumerate(_BUCKET_SPECS):
            if age_days >= min_d and (max_d is None or age_days <= max_d):
                counts[idx] += 1
                break
    return [
        InactiveBucket(label=label, minDays=min_d, maxDays=max_d, count=counts[idx])
        for idx, (label, min_d, max_d) in enumerate(_BUCKET_SPECS)
    ]


def compute_retention_analytics(
    customers: list[CustomerInput],
    visits: list[VisitInput],
    reference_ist: datetime,
) -> RetentionAnalytics:
    total_customers = len(customers)
    returning = sum(1 for c in customers if safe_int(c.visits) >= 2)
    repeat_rate_pct = (
        round((returning / total_customers) * 100.0, 1) if total_customers > 0 else 0.0
    )
    inactive_buckets = _build_inactive_buckets(customers, reference_ist)

    parsed_visits: list[tuple[datetime, VisitInput]] = []
    for visit in visits:
        dt = parse_iso_ist(visit.visitedAt) or parse_iso_ist(visit.createdAt)
        if dt is not None:
            parsed_visits.append((dt, visit))

    if not parsed_visits:
        return RetentionAnalytics(
            available=False,
            repeatVisitRatePct=repeat_rate_pct,
            avgVisitIntervalDays=None,
            medianVisitIntervalDays=None,
            inactiveBuckets=inactive_buckets,
            monthlyCohorts=[],
            firstTimeVsRepeatTrend=[],
        )

    parsed_visits.sort(key=lambda item: item[0])

    # Inter-visit intervals & cohort assignment per customer
    customer_visit_times: dict[str, list[datetime]] = defaultdict(list)
    customer_active_months: dict[str, set[int]] = defaultdict(set)
    month_first_repeat: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    latest_month_idx = _month_index(parsed_visits[-1][0].strftime("%Y-%m"))

    for dt, visit in parsed_visits:
        month_key = dt.strftime("%Y-%m")
        if visit.isFirstVisit:
            month_first_repeat[month_key][0] += 1
        else:
            month_first_repeat[month_key][1] += 1

        cust_id = (visit.customerId or "").strip()
        if cust_id:
            customer_visit_times[cust_id].append(dt)
            customer_active_months[cust_id].add(_month_index(month_key))

    intervals_days: list[float] = []
    for times in customer_visit_times.values():
        if len(times) < 2:
            continue
        times.sort()
        for prev_dt, curr_dt in zip(times, times[1:]):
            gap = (curr_dt - prev_dt).total_seconds() / 86400.0
            intervals_days.append(max(0.0, gap))

    if intervals_days:
        avg_interval: float | None = round(float(np.mean(intervals_days)), 1)
        median_interval: float | None = round(float(np.median(intervals_days)), 1)
    else:
        avg_interval = None
        median_interval = None

    # Monthly cohorts anchored on each customer's earliest ledger visit month (IST)
    cohort_members: dict[int, set[str]] = defaultdict(set)
    for cust_id, months in customer_active_months.items():
        first_month = min(months)
        cohort_members[first_month].add(cust_id)

    monthly_cohorts: list[MonthlyCohortRow] = []
    for cohort_idx in sorted(cohort_members):
        members = cohort_members[cohort_idx]
        cohort_size = len(members)
        max_offset = max(0, latest_month_idx - cohort_idx)
        retention_points: list[CohortRetentionPoint] = []
        for offset in range(max_offset + 1):
            target_month = cohort_idx + offset
            active = sum(
                1 for cid in members if target_month in customer_active_months[cid]
            )
            pct = round((active / cohort_size) * 100.0, 1) if cohort_size > 0 else 0.0
            retention_points.append(
                CohortRetentionPoint(
                    monthOffset=offset,
                    activeCustomers=active,
                    retentionPct=pct,
                )
            )
        monthly_cohorts.append(
            MonthlyCohortRow(
                cohortMonth=_format_month_index(cohort_idx),
                cohortSize=cohort_size,
                retentionByMonth=retention_points,
            )
        )

    trend = [
        FirstTimeVsRepeatPoint(
            month=month_key,
            firstTimeVisits=counts[0],
            repeatVisits=counts[1],
        )
        for month_key, counts in sorted(month_first_repeat.items())
    ]

    return RetentionAnalytics(
        available=True,
        repeatVisitRatePct=repeat_rate_pct,
        avgVisitIntervalDays=avg_interval,
        medianVisitIntervalDays=median_interval,
        inactiveBuckets=inactive_buckets,
        monthlyCohorts=monthly_cohorts,
        firstTimeVsRepeatTrend=trend,
    )
