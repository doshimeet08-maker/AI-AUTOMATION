"""Configuration constants for the BrewLoop analytics service."""

from __future__ import annotations

import os
from datetime import timedelta, timezone, tzinfo
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def _load_ist_timezone() -> tzinfo:
    try:
        return ZoneInfo("Asia/Kolkata")
    except ZoneInfoNotFoundError:
        # IST has no DST and is permanently UTC+05:30.
        return timezone(timedelta(hours=5, minutes=30), name="Asia/Kolkata")


SERVICE_NAME: str = "brewloop-python-analytics"
ENGINE_VERSION: str = "brewloop-analytics-af-v2"
LEGACY_ENGINE_VERSION: str = "python-statistics-v1"
TIMEZONE_NAME: str = "Asia/Kolkata"
IST_TZ: tzinfo = _load_ist_timezone()

FIREBASE_PROJECT_ID: str = os.environ.get(
    "FIREBASE_PROJECT_ID", "proverbial-advice-63zd3"
).strip()
AGENCY_ADMIN_EMAIL: str = os.environ.get(
    "AGENCY_ADMIN_EMAIL", "doshimeet08@gmail.com"
).strip().lower()

ALLOWED_ORIGINS: list[str] = [
    origin.strip()
    for origin in os.environ.get("ALLOWED_ORIGINS", "").split(",")
    if origin.strip()
]

MIN_QUANTILE_CUSTOMERS: int = 20
MIN_TREND_SPAN_DAYS: int = 14
DECLINING_THRESHOLD_PCT: float = -10.0
GROWING_THRESHOLD_PCT: float = 10.0
DEFAULT_MSG_COST_INR: float = 0.86
