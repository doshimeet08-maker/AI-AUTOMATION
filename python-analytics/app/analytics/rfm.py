"""Module C: Simple, explainable 1-5 RFM scoring and customer segmentation (zero ML)."""

from __future__ import annotations

from datetime import datetime

import numpy as np
import pandas as pd

from app.analytics.common import days_since_ist, parse_iso_ist, safe_float, safe_int
from app.config import MIN_QUANTILE_CUSTOMERS
from app.schemas import (
    CustomerInput,
    RfmAnalytics,
    RfmCustomerRow,
    RfmSegmentCounts,
    RfmSegmentKey,
    RfmSegmentMeta,
)

SEGMENT_META: list[RfmSegmentMeta] = [
    RfmSegmentMeta(
        key="champions",
        label="Champions",
        meaning="Visited recently, comes often, and spends well.",
        suggestedAction="Thank them with a VIP perk or early tasting invite (skip heavy discounts).",
    ),
    RfmSegmentMeta(
        key="loyal",
        label="Loyal",
        meaning="Visits regularly and spends steadily.",
        suggestedAction="Offer a size upgrade or free add-on to protect margin and keep the habit.",
    ),
    RfmSegmentMeta(
        key="potential_loyalists",
        label="Potential loyalists",
        meaning="Recent or promising guests who could become regulars.",
        suggestedAction="Invite them back within 7 days with a simple combo or stamp nudge.",
    ),
    RfmSegmentMeta(
        key="at_risk",
        label="At risk",
        meaning="Used to visit or spend well, but has slowed down lately.",
        suggestedAction="Send a friendly win-back message with a clear reason to return this week.",
    ),
    RfmSegmentMeta(
        key="lost",
        label="Lost",
        meaning="Has not visited in a long time with low recent activity.",
        suggestedAction="Send one final low-cost comeback offer, then pause frequent promos.",
    ),
]

_SEGMENT_META_BY_KEY: dict[RfmSegmentKey, RfmSegmentMeta] = {
    meta.key: meta for meta in SEGMENT_META
}


def _rule_r_score(recency_days: int | None) -> int:
    if recency_days is None:
        return 1
    if recency_days <= 7:
        return 5
    if recency_days <= 14:
        return 4
    if recency_days <= 30:
        return 3
    if recency_days <= 60:
        return 2
    return 1


def _rule_f_score(visits: int) -> int:
    if visits >= 10:
        return 5
    if visits >= 6:
        return 4
    if visits >= 4:
        return 3
    if visits >= 2:
        return 2
    return 1


def _rule_m_score(spent_inr: float) -> int:
    if spent_inr >= 3000:
        return 5
    if spent_inr >= 1500:
        return 4
    if spent_inr >= 800:
        return 3
    if spent_inr >= 350:
        return 2
    return 1


def _try_quantile_scores(
    values: np.ndarray, *, higher_is_better: bool
) -> list[int] | None:
    """Attempt clean 1-5 quintile scoring; return None if tied quantiles collapse bins."""
    series = pd.Series(values, dtype="float64")
    if series.isna().any() or series.nunique() < 5:
        return None
    # Guard against tied quintile boundaries collapsing bands.
    edges = np.unique(np.quantile(values, [0.0, 0.2, 0.4, 0.6, 0.8, 1.0]))
    if len(edges) < 6:
        return None
    try:
        bins = pd.qcut(series, q=5, duplicates="drop")
    except ValueError:
        return None
    if len(bins.cat.categories) != 5:
        return None

    # Use pandas average-tie ranks mapped into 1..5 to guarantee tie consistency without scipy.
    ranks = series.rank(method="average").to_numpy(dtype=np.float64)
    pct = ranks / float(len(values))
    raw_scores = np.clip(np.ceil(pct * 5.0).astype(int), 1, 5)
    scores = raw_scores if higher_is_better else (6 - raw_scores)
    if len(np.unique(scores)) != 5:
        return None
    return [int(s) for s in scores]


def _assign_segment(r_score: int, f_score: int, m_score: int) -> RfmSegmentKey:
    if r_score >= 4 and f_score >= 4 and m_score >= 4:
        return "champions"
    if r_score >= 3 and f_score >= 3:
        return "loyal"
    if r_score >= 3 and f_score <= 2:
        return "potential_loyalists"
    if r_score <= 2 and (f_score >= 2 or m_score >= 3):
        return "at_risk"
    return "lost"


def compute_rfm_analytics(
    customers: list[CustomerInput],
    reference_ist: datetime,
) -> RfmAnalytics:
    if not customers:
        return RfmAnalytics(
            scoringMethod="insufficient",
            note="Add customers to generate simple 1–5 RFM guest groups.",
            segmentCounts=RfmSegmentCounts(),
            segmentMeta=SEGMENT_META,
            customers=[],
        )

    records: list[dict[str, object]] = []
    has_missing_recency = False
    for cust in customers:
        last_dt = parse_iso_ist(cust.lastVisitAt) or parse_iso_ist(cust.createdAt)
        recency_days = days_since_ist(last_dt, reference_ist)
        if recency_days is None:
            has_missing_recency = True
        visits = max(0, safe_int(cust.visits))
        spent = round(max(0.0, safe_float(cust.totalSpentInr)), 2)
        records.append(
            {
                "id": cust.id,
                "loyaltyId": cust.loyaltyId,
                "name": cust.name or "Guest",
                "recencyDays": recency_days,
                "visits": visits,
                "totalSpentInr": spent,
            }
        )

    scoring_method: str
    note: str
    r_scores: list[int]
    f_scores: list[int]
    m_scores: list[int]

    if len(records) < MIN_QUANTILE_CUSTOMERS:
        scoring_method = "rule_1_5"
        note = (
            f"Using simple rule-based 1–5 scoring because this cafe has fewer than "
            f"{MIN_QUANTILE_CUSTOMERS} customers."
        )
        r_scores = [_rule_r_score(r["recencyDays"]) for r in records]  # type: ignore[arg-type]
        f_scores = [_rule_f_score(int(r["visits"])) for r in records]
        m_scores = [_rule_m_score(float(r["totalSpentInr"])) for r in records]
    elif has_missing_recency:
        scoring_method = "rule_1_5"
        note = (
            "Using simple rule-based 1–5 scoring because one or more customers are "
            "missing valid visit timestamps."
        )
        r_scores = [_rule_r_score(r["recencyDays"]) for r in records]  # type: ignore[arg-type]
        f_scores = [_rule_f_score(int(r["visits"])) for r in records]
        m_scores = [_rule_m_score(float(r["totalSpentInr"])) for r in records]
    else:
        r_arr = np.array([int(r["recencyDays"]) for r in records], dtype=np.float64)  # type: ignore[arg-type]
        f_arr = np.array([int(r["visits"]) for r in records], dtype=np.float64)
        m_arr = np.array([float(r["totalSpentInr"]) for r in records], dtype=np.float64)

        q_r = _try_quantile_scores(r_arr, higher_is_better=False)
        q_f = _try_quantile_scores(f_arr, higher_is_better=True)
        q_m = _try_quantile_scores(m_arr, higher_is_better=True)

        if q_r is not None and q_f is not None and q_m is not None:
            scoring_method = "quantile_1_5"
            note = (
                "Using 1–5 quintile scoring ranked against this cafe's own customer base."
            )
            r_scores, f_scores, m_scores = q_r, q_f, q_m
        else:
            scoring_method = "rule_1_5"
            note = (
                "Using simple rule-based 1–5 scoring because tied values prevented "
                "5 distinct quantile bands."
            )
            r_scores = [_rule_r_score(r["recencyDays"]) for r in records]  # type: ignore[arg-type]
            f_scores = [_rule_f_score(int(r["visits"])) for r in records]
            m_scores = [_rule_m_score(float(r["totalSpentInr"])) for r in records]

    counts: dict[str, int] = {
        "champions": 0,
        "loyal": 0,
        "potential_loyalists": 0,
        "at_risk": 0,
        "lost": 0,
    }
    output_rows: list[RfmCustomerRow] = []

    for rec, r_s, f_s, m_s in zip(records, r_scores, f_scores, m_scores, strict=True):
        seg = _assign_segment(r_s, f_s, m_s)
        meta = _SEGMENT_META_BY_KEY[seg]
        counts[seg] += 1
        output_rows.append(
            RfmCustomerRow(
                id=str(rec["id"]),
                loyaltyId=str(rec["loyaltyId"]),
                name=str(rec["name"]),
                rScore=r_s,
                fScore=f_s,
                mScore=m_s,
                rfmTotal=r_s + f_s + m_s,
                recencyDays=rec["recencyDays"],  # type: ignore[arg-type]
                visits=int(rec["visits"]),
                totalSpentInr=float(rec["totalSpentInr"]),
                segment=seg,
                segmentLabel=meta.label,
                suggestedAction=meta.suggestedAction,
            )
        )

    output_rows.sort(
        key=lambda row: (-row.rfmTotal, -row.totalSpentInr, row.name.lower())
    )

    return RfmAnalytics(
        scoringMethod=scoring_method,  # type: ignore[arg-type]
        note=note,
        segmentCounts=RfmSegmentCounts(**counts),
        segmentMeta=SEGMENT_META,
        customers=output_rows,
    )
