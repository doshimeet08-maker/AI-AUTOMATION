"""Shared IST timezone, birthday-window, and legacy recommendation helpers."""

from __future__ import annotations

import math
from datetime import date, datetime, timezone
from typing import Any

from app.config import IST_TZ
from app.schemas import CustomerInput, MessageInput, MessagingSummary, RecommendationItem

IST = IST_TZ


def now_ist() -> datetime:
    return datetime.now(IST)


def safe_float(value: Any, default: float = 0.0) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    if math.isnan(num) or math.isinf(num):
        return default
    return num


def safe_int(value: Any, default: int = 0) -> int:
    try:
        num = int(float(value))
    except (TypeError, ValueError):
        return default
    return num


def parse_iso_ist(ts: str | None) -> datetime | None:
    """Parse an ISO-8601 timestamp into IST, returning None if absent/invalid.

    Naive timestamps are treated as UTC (matching JS Date.toISOString semantics)
    before converting to Asia/Kolkata (IST).
    """
    if not ts:
        return None
    cleaned = str(ts).strip()
    if not cleaned:
        return None
    if cleaned.endswith("Z"):
        cleaned = f"{cleaned[:-1]}+00:00"
    try:
        dt = datetime.fromisoformat(cleaned)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(IST)


def days_since_ist(earlier: datetime | None, reference_ist: datetime) -> int | None:
    """Return IST calendar day delta clamped to >= 0, or None if timestamp missing."""
    if earlier is None:
        return None
    delta = (reference_ist.astimezone(IST).date() - earlier.astimezone(IST).date()).days
    return max(0, delta)


def safe_date_for_year(year: int, month: int, day: int) -> date | None:
    """Build a calendar date in `year`, mapping Feb 29 to Feb 28 in non-leap years."""
    if not (1 <= month <= 12 and 1 <= day <= 31):
        return None
    try:
        return date(year, month, day)
    except ValueError:
        if month == 2 and day == 29:
            return date(year, 2, 28)
        return None


def is_birthday_window(
    dob: str | None,
    reference_ist: datetime,
    days_before: int = 2,
    days_after: int = 7,
) -> bool:
    """Check if DOB falls inside [-days_before, +days_after] IST days.

    Handles both Feb 29 birthdays in non-leap years (mapped to Feb 28) and
    December-to-January year-boundary wraparound.
    """
    if not dob:
        return False
    parts = str(dob).strip().split("-")
    if len(parts) != 3:
        return False
    try:
        month = int(parts[1])
        day = int(parts[2])
    except ValueError:
        return False

    ref_date = reference_ist.astimezone(IST).date()
    for candidate_year in (ref_date.year - 1, ref_date.year, ref_date.year + 1):
        candidate = safe_date_for_year(candidate_year, month, day)
        if candidate is None:
            continue
        diff_days = (candidate - ref_date).days
        if -days_before <= diff_days <= days_after:
            return True
    return False


def build_messaging_summary(messages: list[MessageInput]) -> MessagingSummary:
    total_cost = round(sum(max(0.0, safe_float(m.costInr)) for m in messages), 2)
    marketing = sum(1 for m in messages if (m.category or "").strip() == "Marketing")
    utility = sum(1 for m in messages if (m.category or "").strip() == "Utility")
    return MessagingSummary(
        totalMessagesSent=len(messages),
        marketingMessages=marketing,
        utilityMessages=utility,
        totalWhatsAppCostInr=total_cost,
    )


def classify_legacy_customer(c: CustomerInput, ref_ist: datetime) -> str:
    if is_birthday_window(c.dob, ref_ist):
        return "birthday"
    last_dt = parse_iso_ist(c.lastVisitAt) or parse_iso_ist(c.createdAt)
    days_since = days_since_ist(last_dt, ref_ist)
    if days_since is not None and days_since >= 21:
        return "inactive"
    if safe_int(c.visits) >= 3:
        return "regular"
    return "new"


def build_recommendations(
    cafe_name: str,
    customers: list[CustomerInput],
    ref_ist: datetime,
) -> tuple[dict[str, int], list[RecommendationItem]]:
    cohorts: dict[str, list[CustomerInput]] = {
        "birthday": [],
        "inactive": [],
        "regular": [],
        "new": [],
    }
    for cust in customers:
        cohorts[classify_legacy_customer(cust, ref_ist)].append(cust)

    recommendations: list[RecommendationItem] = []
    if cohorts["birthday"]:
        names = ", ".join(
            (c.name or "Guest").split()[0] for c in cohorts["birthday"][:3]
        )
        count = len(cohorts["birthday"])
        recommendations.append(
            RecommendationItem(
                trigger="birthday",
                title=f"Birthday Cohort Ready ({count})",
                summary=f"Send group-invite birthday coffee offer to {names}.",
                estCostInr=round(count * 1.02, 2),
                sampleCopy=(
                    f"Happy Birthday Week from {cafe_name}! Bring 2 friends & enjoy a FREE signature coffee. "
                    f"Show your Loyalty/Card ID at reception."
                ),
            )
        )
    if cohorts["inactive"]:
        count = len(cohorts["inactive"])
        recommendations.append(
            RecommendationItem(
                trigger="winback",
                title=f"Win-Back At-Risk Guests ({count})",
                summary="21+ days since last visit — send ₹100 callback offer before weekend.",
                estCostInr=round(count * 1.02, 2),
                sampleCopy=(
                    f"We miss you at {cafe_name}! Drop in before Sunday for flat ₹100 OFF orders above ₹299. "
                    f"Share your Loyalty/Card ID at the counter."
                ),
            )
        )
    if cohorts["regular"]:
        count = len(cohorts["regular"])
        recommendations.append(
            RecommendationItem(
                trigger="regular",
                title=f"Reward Weekly Regulars ({count})",
                summary="Send margin-friendly size upgrade perk (protects cafe profit margin).",
                estCostInr=round(count * 1.02, 2),
                sampleCopy=(
                    f"VIP Regular Perk at {cafe_name}! Enjoy a FREE drink size upgrade or brownie add-on today."
                ),
            )
        )

    counts = {k: len(v) for k, v in cohorts.items()}
    return counts, recommendations
