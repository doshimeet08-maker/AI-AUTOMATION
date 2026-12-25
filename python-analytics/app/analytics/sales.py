"""Module A: Sales tracking analytics from the append-only visits ledger (IST)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

import pandas as pd

from app.analytics.common import parse_iso_ist, safe_float
from app.config import MIN_TREND_SPAN_DAYS
from app.schemas import (
    BestDayPoint,
    DailySalesPoint,
    MonthlySalesPoint,
    SalesAnalytics,
    VisitInput,
    WeeklySalesPoint,
)

_WEEKDAY_ORDER = {
    "Monday": 0,
    "Tuesday": 1,
    "Wednesday": 2,
    "Thursday": 3,
    "Friday": 4,
    "Saturday": 5,
    "Sunday": 6,
}


@dataclass(frozen=True)
class SalesComputationResult:
    analytics: SalesAnalytics
    date_span_days: int
    earliest_visit_at: str | None
    latest_visit_at: str | None
    valid_visit_count: int
    dropped_invalid_timestamps: int


def compute_sales_analytics(
    visits: list[VisitInput],
    reference_ist: datetime,
) -> SalesComputationResult:
    if not visits:
        return SalesComputationResult(
            analytics=SalesAnalytics(
                available=False,
                totalRevenueInr=0.0,
                totalGrossInr=0.0,
                totalDiscountInr=0.0,
                totalTransactions=0,
                avgOrderValueInr=0.0,
                salesGrowthPct=None,
                daily=[],
                weekly=[],
                monthly=[],
                bestDays=[],
            ),
            date_span_days=0,
            earliest_visit_at=None,
            latest_visit_at=None,
            valid_visit_count=0,
            dropped_invalid_timestamps=0,
        )

    rows: list[dict[str, object]] = []
    dropped = 0
    for visit in visits:
        dt = parse_iso_ist(visit.visitedAt) or parse_iso_ist(visit.createdAt)
        if dt is None:
            dropped += 1
            continue
        iso_cal = dt.isocalendar()
        rows.append(
            {
                "dt": dt,
                "date_obj": dt.date(),
                "date": dt.strftime("%Y-%m-%d"),
                "week": f"{iso_cal.year}-W{iso_cal.week:02d}",
                "month": dt.strftime("%Y-%m"),
                "day": dt.strftime("%A"),
                "gross": max(0.0, safe_float(visit.grossAmountInr)),
                "discount": max(0.0, safe_float(visit.discountAmountInr)),
                "net": max(0.0, safe_float(visit.netAmountInr)),
            }
        )

    if not rows:
        return SalesComputationResult(
            analytics=SalesAnalytics(
                available=False,
                totalRevenueInr=0.0,
                totalGrossInr=0.0,
                totalDiscountInr=0.0,
                totalTransactions=0,
                avgOrderValueInr=0.0,
                salesGrowthPct=None,
                daily=[],
                weekly=[],
                monthly=[],
                bestDays=[],
            ),
            date_span_days=0,
            earliest_visit_at=None,
            latest_visit_at=None,
            valid_visit_count=0,
            dropped_invalid_timestamps=dropped,
        )

    df = pd.DataFrame(rows)
    total_revenue = round(float(df["net"].sum()), 2)
    total_gross = round(float(df["gross"].sum()), 2)
    total_discount = round(float(df["discount"].sum()), 2)
    total_tx = int(len(df))
    aov = round(total_revenue / total_tx, 2) if total_tx > 0 else 0.0

    earliest_dt: datetime = df["dt"].min()
    latest_dt: datetime = df["dt"].max()
    date_span_days = max(0, (latest_dt.date() - earliest_dt.date()).days)

    ref_date = reference_ist.date()
    recent_start = ref_date - timedelta(days=29)
    prior_start = ref_date - timedelta(days=59)
    prior_end = ref_date - timedelta(days=30)

    recent_rev = float(
        df.loc[(df["date_obj"] >= recent_start) & (df["date_obj"] <= ref_date), "net"].sum()
    )
    prior_rev = float(
        df.loc[(df["date_obj"] >= prior_start) & (df["date_obj"] <= prior_end), "net"].sum()
    )
    if date_span_days >= MIN_TREND_SPAN_DAYS and prior_rev > 0:
        sales_growth_pct: float | None = round(
            ((recent_rev - prior_rev) / prior_rev) * 100.0, 1
        )
    else:
        sales_growth_pct = None

    daily_df = (
        df.groupby("date", sort=True)
        .agg(revenueInr=("net", "sum"), transactions=("net", "count"))
        .reset_index()
    )
    daily = [
        DailySalesPoint(
            date=str(row["date"]),
            revenueInr=round(float(row["revenueInr"]), 2),
            transactions=int(row["transactions"]),
        )
        for row in daily_df.to_dict(orient="records")
    ]

    weekly_df = (
        df.groupby("week", sort=True)
        .agg(revenueInr=("net", "sum"), transactions=("net", "count"))
        .reset_index()
    )
    weekly = [
        WeeklySalesPoint(
            week=str(row["week"]),
            revenueInr=round(float(row["revenueInr"]), 2),
            transactions=int(row["transactions"]),
        )
        for row in weekly_df.to_dict(orient="records")
    ]

    monthly_df = (
        df.groupby("month", sort=True)
        .agg(revenueInr=("net", "sum"), transactions=("net", "count"))
        .reset_index()
    )
    monthly = [
        MonthlySalesPoint(
            month=str(row["month"]),
            revenueInr=round(float(row["revenueInr"]), 2),
            transactions=int(row["transactions"]),
        )
        for row in monthly_df.to_dict(orient="records")
    ]

    best_df = (
        df.groupby("day", sort=False)
        .agg(revenueInr=("net", "sum"), transactions=("net", "count"))
        .reset_index()
    )
    best_records = best_df.to_dict(orient="records")
    best_records.sort(
        key=lambda r: (
            -float(r["revenueInr"]),
            -int(r["transactions"]),
            _WEEKDAY_ORDER.get(str(r["day"]), 7),
        )
    )
    best_days = [
        BestDayPoint(
            day=str(row["day"]),
            revenueInr=round(float(row["revenueInr"]), 2),
            transactions=int(row["transactions"]),
        )
        for row in best_records
    ]

    return SalesComputationResult(
        analytics=SalesAnalytics(
            available=True,
            totalRevenueInr=total_revenue,
            totalGrossInr=total_gross,
            totalDiscountInr=total_discount,
            totalTransactions=total_tx,
            avgOrderValueInr=aov,
            salesGrowthPct=sales_growth_pct,
            daily=daily,
            weekly=weekly,
            monthly=monthly,
            bestDays=best_days,
        ),
        date_span_days=date_span_days,
        earliest_visit_at=earliest_dt.isoformat(),
        latest_visit_at=latest_dt.isoformat(),
        valid_visit_count=total_tx,
        dropped_invalid_timestamps=dropped,
    )
