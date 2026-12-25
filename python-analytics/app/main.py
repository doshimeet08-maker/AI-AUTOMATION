"""FastAPI application entrypoint for the BrewLoop statistical analytics engine."""

from __future__ import annotations

import json
import logging
import sys
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import AsyncIterator

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.analytics import run_agency_analytics, run_cafe_analytics, run_legacy_analyze
from app.auth import (
    VerifiedCaller,
    get_verified_caller,
    require_admin,
    require_cafe_access,
    require_legacy_payload_access,
)
from app.config import ALLOWED_ORIGINS, ENGINE_VERSION, SERVICE_NAME, TIMEZONE_NAME
from app.schemas import (
    AgencyAnalyticsRequest,
    AgencyAnalyticsResponse,
    CafeAnalyticsRequest,
    CafeAnalyticsResponse,
    HealthResponse,
    LegacyAnalyzeRequest,
    LegacyAnalyzeResponse,
)


class _JsonLogFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, object] = {
            "severity": record.levelname,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "logger": record.name,
            "message": record.getMessage(),
        }
        extra_fields = getattr(record, "fields", None)
        if isinstance(extra_fields, dict):
            payload.update(extra_fields)
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=False)


def _configure_logging() -> logging.Logger:
    logger = logging.getLogger("brewloop.analytics")
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(_JsonLogFormatter())
        logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    return logger


logger = _configure_logging()


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    logger.info(
        "Starting analytics engine",
        extra={
            "fields": {
                "service": SERVICE_NAME,
                "engine": ENGINE_VERSION,
                "timezone": TIMEZONE_NAME,
            }
        },
    )
    yield
    logger.info("Stopping analytics engine", extra={"fields": {"service": SERVICE_NAME}})


app = FastAPI(
    title="BrewLoop Analytics Engine",
    version="2.0.0",
    docs_url=None,
    redoc_url=None,
    lifespan=lifespan,
)

if ALLOWED_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )


@app.middleware("http")
async def log_requests(request: Request, call_next):  # type: ignore[no-untyped-def]
    started = time.perf_counter()
    response = await call_next(request)
    duration_ms = round((time.perf_counter() - started) * 1000.0, 2)
    logger.info(
        "request_completed",
        extra={
            "fields": {
                "method": request.method,
                "path": request.url.path,
                "status": response.status_code,
                "durationMs": duration_ms,
            }
        },
    )
    return response


@app.exception_handler(HTTPException)
async def http_exception_handler(_request: Request, exc: HTTPException) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": str(exc.detail), "status": exc.status_code},
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(
    _request: Request, exc: RequestValidationError
) -> JSONResponse:
    errors = [
        {"loc": list(err.get("loc", ())), "msg": err.get("msg", "Invalid value")}
        for err in exc.errors()
    ]
    return JSONResponse(
        status_code=422,
        content={"error": "Invalid request payload", "details": errors, "status": 422},
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.exception(
        "unhandled_error",
        extra={"fields": {"method": request.method, "path": request.url.path}},
    )
    return JSONResponse(
        status_code=500,
        content={"error": "Internal analytics error", "status": 500},
    )


@app.get("/", response_model=HealthResponse)
@app.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    return HealthResponse(status="ok", service=SERVICE_NAME, engine=ENGINE_VERSION)


@app.post("/v1/analytics/cafe", response_model=CafeAnalyticsResponse)
async def analytics_cafe(
    payload: CafeAnalyticsRequest,
    caller: VerifiedCaller = Depends(get_verified_caller),
) -> CafeAnalyticsResponse:
    require_cafe_access(caller, payload.cafe)
    return run_cafe_analytics(payload)


@app.post("/v1/analytics/agency", response_model=AgencyAnalyticsResponse)
async def analytics_agency(
    payload: AgencyAnalyticsRequest,
    _admin: VerifiedCaller = Depends(require_admin),
) -> AgencyAnalyticsResponse:
    return run_agency_analytics(payload)


@app.post("/analyze", response_model=LegacyAnalyzeResponse)
async def legacy_analyze(
    payload: LegacyAnalyzeRequest,
    caller: VerifiedCaller = Depends(get_verified_caller),
) -> LegacyAnalyzeResponse:
    require_legacy_payload_access(
        caller,
        owner_id=payload.ownerId,
        owner_email=payload.ownerEmail,
        customers=payload.customers,
        messages=payload.messages,
    )
    return run_legacy_analyze(payload)
