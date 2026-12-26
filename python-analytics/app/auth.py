"""Firebase ID token verification and tenant authorization helpers."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

from fastapi import Depends, Header, HTTPException, status
from google.auth import exceptions as google_auth_exceptions
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token

from app.config import AGENCY_ADMIN_EMAIL, FIREBASE_PROJECT_ID
from app.schemas import CafeInput, CustomerInput, MessageInput


@dataclass(frozen=True)
class VerifiedCaller:
    uid: str
    email: str
    email_verified: bool
    is_admin: bool


_REQUEST_ADAPTER = google_requests.Request()


def extract_bearer_token(authorization: str | None) -> str:
    if not authorization:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Authorization Bearer token",
        )
    parts = authorization.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid Authorization header format",
        )
    token = parts[1].strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Empty Bearer token",
        )
    return token


def verify_firebase_id_token(token: str) -> VerifiedCaller:
    """Verify a Firebase ID token against the configured GCP project."""
    try:
        claims = id_token.verify_firebase_token(
            token,
            _REQUEST_ADAPTER,
            audience=FIREBASE_PROJECT_ID,
        )
    except google_auth_exceptions.TransportError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication certificate service temporarily unavailable",
        ) from exc
    except (ValueError, google_auth_exceptions.GoogleAuthError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired Firebase ID token",
        ) from exc

    uid = str(claims.get("user_id") or claims.get("sub") or "").strip()
    if not uid:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token missing user identifier",
        )

    email = str(claims.get("email") or "").strip().lower()
    email_verified = claims.get("email_verified") is True
    is_admin = bool(email_verified and email and email == AGENCY_ADMIN_EMAIL)
    return VerifiedCaller(
        uid=uid,
        email=email,
        email_verified=email_verified,
        is_admin=is_admin,
    )


def get_verified_caller(
    authorization: str | None = Header(default=None, alias="Authorization"),
) -> VerifiedCaller:
    token = extract_bearer_token(authorization)
    return verify_firebase_id_token(token)


def require_admin(
    caller: VerifiedCaller = Depends(get_verified_caller),
) -> VerifiedCaller:
    if not caller.is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Agency admin privileges required",
        )
    return caller


def _owner_binding_matches(owner_id: str, owner_email: str, caller: VerifiedCaller) -> bool:
    """Require a supplied UID or email binding to match the verified caller."""
    normalized_id = (owner_id or "").strip()
    normalized_email = (owner_email or "").strip().lower()
    return bool(normalized_id and normalized_id == caller.uid) or bool(
        normalized_email and normalized_email == caller.email
    )


def require_cafe_access(caller: VerifiedCaller, cafe: CafeInput) -> None:
    """Allow verified agency admin, or verified owner matching ownerId/ownerEmail."""
    if caller.is_admin:
        return
    if not caller.email_verified:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Verified email required to access cafe analytics",
        )

    if not _owner_binding_matches(cafe.ownerId, cafe.ownerEmail, caller):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have access to this cafe",
        )


def require_legacy_payload_access(
    caller: VerifiedCaller,
    owner_id: str,
    owner_email: str,
    customers: Iterable[CustomerInput],
    messages: Iterable[MessageInput],
) -> None:
    """Enforce verified ownership checks for legacy POST /analyze."""
    if caller.is_admin:
        return
    if not caller.email_verified:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Verified email required to access cafe analytics",
        )

    if not _owner_binding_matches(owner_id, owner_email, caller):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have access to this cafe",
        )

    for record in (*customers, *messages):
        if not _owner_binding_matches(record.ownerId, record.ownerEmail, caller):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Cross-tenant or unscoped record rejected",
            )
