"""Password hashing and JWT issue/verify (BUILD.md section 9).

Entirely Python: passlib[bcrypt] + PyJWT. No Firebase, no Auth0, no Clerk.
"""

from __future__ import annotations

import logging
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from typing import Any, Literal

import jwt
from passlib.context import CryptContext

from app.config import settings

logger = logging.getLogger(__name__)

# passlib probes bcrypt.__about__, removed in bcrypt>=4.1; the warning is noise.
logging.getLogger("passlib.handlers.bcrypt").setLevel(logging.ERROR)

pwd_context = CryptContext(
    schemes=["bcrypt"], deprecated="auto", bcrypt__rounds=settings.BCRYPT_ROUNDS,
)

BCRYPT_MAX_BYTES = 72
TokenType = Literal["access", "refresh"]
# Every token we mint carries all of these. PyJWT checks exp only when it is
# present, so without this a validly signed token with no exp never expires,
# and one with no iat slips past the revocation cut-off.
REQUIRED_CLAIMS = ["exp", "iat", "sub", "type", "jti"]


class TokenError(Exception):
    """Raised when a token is missing, malformed, expired, or revoked."""


def hash_password(password: str) -> str:
    """Hash a plaintext password. The plaintext is never stored or logged."""
    if len(password.encode("utf-8")) > BCRYPT_MAX_BYTES:
        raise ValueError("Password exceeds the 72-byte bcrypt limit.")
    return pwd_context.hash(password)


def verify_password(plain: str, hashed: str) -> bool:
    try:
        if len(plain.encode("utf-8")) > BCRYPT_MAX_BYTES:
            return False
        return pwd_context.verify(plain, hashed)
    except Exception:  # noqa: BLE001 - a malformed hash must not 500
        return False


@lru_cache(maxsize=1)
def _decoy_hash() -> str:
    return pwd_context.hash(secrets.token_urlsafe(24))


def verify_password_or_decoy(plain: str, hashed: str | None) -> bool:
    """verify_password, spending the same bcrypt time when there is no account.

    Skipping bcrypt for an unknown email answered hundreds of ms sooner,
    which told anyone with a stopwatch which addresses are registered -- the
    identical error message did not help.
    """
    if hashed is None:
        verify_password(plain, _decoy_hash())
        return False
    return verify_password(plain, hashed)


def _create_token(subject: str, token_type: TokenType, expires: timedelta,
                  extra: dict[str, Any] | None = None) -> tuple[str, str, datetime]:
    now = datetime.now(timezone.utc)
    expires_at = now + expires
    jti = str(uuid.uuid4())
    payload: dict[str, Any] = {
        "sub": subject,
        "type": token_type,
        "jti": jti,
        "iat": int(now.timestamp()),
        "exp": int(expires_at.timestamp()),
    }
    if extra:
        payload.update(extra)
    token = jwt.encode(payload, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM)
    return token, jti, expires_at


def create_access_token(user_id: str, email: str | None = None) -> str:
    token, _, _ = _create_token(
        user_id, "access",
        timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES),
        {"email": email} if email else None,
    )
    return token


def create_refresh_token(user_id: str) -> tuple[str, str, datetime]:
    """Return (token, jti, expires_at); the jti is what logout denylists."""
    return _create_token(
        user_id, "refresh", timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
    )


def token_predates_revocation(user: dict[str, Any], claims: dict[str, Any]) -> bool:
    """True when this token was minted before the account's last revocation.

    A password reset or change stamps ``users.tokens_valid_from``; anything
    issued before that moment stops working, access and refresh alike. Without
    it a stolen token survives the very reset meant to shut it out, and the
    victim's "recovery" changes a password the attacker no longer needs.

    Absent stamp means the account has never revoked, so nothing is rejected --
    which is what keeps this backward compatible with existing documents.
    """
    cutoff = user.get("tokens_valid_from")
    issued_at = claims.get("iat")
    if cutoff is None or issued_at is None:
        return False
    if cutoff.tzinfo is None:  # Motor hands back naive datetimes
        cutoff = cutoff.replace(tzinfo=timezone.utc)
    return datetime.fromtimestamp(int(issued_at), tz=timezone.utc) < cutoff


def decode_token(token: str, expected_type: TokenType | None = None) -> dict[str, Any]:
    """Decode and validate a JWT. Raises TokenError on any failure.

    An expired token raises TokenError, which the API layer turns into 401
    (SDS test case TC-14).
    """
    try:
        payload = jwt.decode(
            token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM],
            options={"require": REQUIRED_CLAIMS},
        )
    except jwt.ExpiredSignatureError as exc:
        raise TokenError("Token has expired") from exc
    except jwt.InvalidTokenError as exc:
        raise TokenError("Invalid token") from exc

    if expected_type and payload.get("type") != expected_type:
        raise TokenError(f"Expected a {expected_type} token")
    if not payload.get("sub"):
        raise TokenError("Token is missing a subject")
    return payload
