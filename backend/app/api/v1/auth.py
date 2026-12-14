"""Authentication endpoints (SDS API table + BUILD.md section 8 additions).

NOTE: this module must NOT use ``from __future__ import annotations``.
The slowapi ``@limiter.limit`` decorator replaces the route function, and
FastAPI resolves string annotations against ``call.__globals__`` -- which for a
wrapped function is slowapi's module namespace, not ours. With postponed
annotations the request models silently degrade to query parameters and every
rate-limited endpoint 422s. Keep the annotations evaluated eagerly.
"""

import asyncio
import hashlib
import logging
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, File, HTTPException, Request, UploadFile, status

from app.config import settings
from app.core.deps import CurrentUser, DbDep
from app.core.errors import bad_request, conflict, unauthorized
from app.core.ratelimit import client_address, limit_per_ip, limit_per_user, limiter
from app.core.security import (
    TokenError,
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    token_predates_revocation,
    verify_password,
    verify_password_or_decoy,
)
from app.core.upload_io import read_capped
from app.db.mongo import Collections
from app.models.domain import User, utcnow
from app.schemas.auth import (
    AccessTokenResponse,
    ChangePasswordRequest,
    ConfirmResetRequest,
    LoginRequest,
    LogoutRequest,
    RefreshRequest,
    RegisterRequest,
    ResetPasswordRequest,
    ResetRequestResponse,
    TokenResponse,
    UpdateProfileRequest,
    UserResponse,
)
from app.schemas.common import MessageResponse
from app.services.avatars import AVATAR_MAX_MB, avatar_key, build_avatar
from app.services.images import UnsupportedFileError
from app.services.login_guard import clear_failed_logins, login_locked, record_failed_login
from app.services.storage import StorageService, get_storage

logger = logging.getLogger(__name__)

# client_address and limiter moved to core/ratelimit.py; both stay importable
# from here because tests and main.py have always found them in this module.
__all__ = ["client_address", "limiter", "router"]

router = APIRouter(prefix="/auth", tags=["auth"])

LOGIN_LOCKED = ("Too many failed sign-in attempts for this email. "
                "Please wait a few minutes and try again.")

RESET_TOKEN_TTL_MINUTES = 30


def hash_reset_token(token: str) -> str:
    """Digest a reset token for storage.

    The token is a bearer credential for the whole account. Held in the clear,
    anyone who can read the users collection -- a backup, a log shipper, a
    read-only analytics account -- can take over every account with a reset in
    flight. A plain SHA-256 is enough here (unlike a password): the token is 32
    random bytes from `secrets`, so there is no dictionary to run against it.
    """
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _revocation_stamp() -> datetime:
    """The cut-off written to ``users.tokens_valid_from``.

    Truncated to whole seconds because a JWT's ``iat`` is whole seconds. Left at
    microsecond precision, a token minted in the same second as the reset would
    compare as older than the cut-off and be rejected immediately.
    """
    return utcnow().replace(microsecond=0)


def _user_response(doc: dict) -> UserResponse:
    key = doc.get("avatar_key")
    return UserResponse(
        user_id=doc["user_id"], email=doc["email"],
        display_name=doc.get("display_name"), role=doc.get("role", "designer"),
        bio=doc.get("bio"), is_active=doc.get("is_active", True),
        avatar_url=get_storage().url_for(key) if key else None,
        created_at=doc["created_at"],
    )


def _discard(storage: StorageService, key: str | None, keep: str) -> None:
    """Drop a replaced avatar. Best effort -- an orphaned object is untidy, but
    failing someone's upload because the old one would not delete is worse.

    ``keep`` guards the re-upload of an identical picture: the key is the
    content hash, so the "previous" object is the one just written."""
    if not key or key == keep:
        return
    try:
        storage.delete(key)
    except Exception:  # noqa: BLE001 - never fail the request over cleanup
        logger.warning("Could not remove the previous avatar %s", key)


async def _issue_tokens(db, user: dict) -> TokenResponse:
    access = create_access_token(user["user_id"], user["email"])
    refresh, jti, expires_at = create_refresh_token(user["user_id"])
    await db[Collections.USERS].update_one(
        {"user_id": user["user_id"]}, {"$set": {"last_login_at": utcnow()}})
    return TokenResponse(
        access_token=access, refresh_token=refresh,
        expires_in=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        user=_user_response(user),
    )


@router.post("/register", response_model=TokenResponse,
             status_code=status.HTTP_201_CREATED,
             dependencies=[limit_per_ip("register", "REGISTER_RATE_LIMIT")])
@limiter.limit(settings.AUTH_RATE_LIMIT)
async def register(request: Request, payload: RegisterRequest, db: DbDep) -> TokenResponse:
    """Create an account (TC-01). A duplicate email is rejected (TC-02).

    The 409 does tell a caller that an address is registered. Kept on purpose:
    the sign-up form depends on it, and with no mail service there is no
    "check your inbox" flow to hide it behind. REGISTER_RATE_LIMIT bounds how
    fast it can be used to probe.
    """
    email = payload.email.lower().strip()
    if await db[Collections.USERS].find_one({"email": email}, {"_id": 1}):
        raise conflict("Email already in use.")

    user = User(
        email=email,
        display_name=payload.display_name or email.split("@")[0],
        # bcrypt is hundreds of ms of CPU; on the event loop it stalls every request.
        password_hash=await asyncio.to_thread(hash_password, payload.password),
    )
    user.tenant_prefix = user.user_id
    doc = user.to_mongo()

    try:
        await db[Collections.USERS].insert_one(dict(doc))
    except Exception as exc:  # unique index catches a concurrent duplicate
        if "duplicate" in str(exc).lower() or "E11000" in str(exc):
            raise conflict("Email already in use.") from exc
        raise

    logger.info("Registered user %s", user.user_id)
    return await _issue_tokens(db, doc)


@router.post("/login", response_model=TokenResponse)
@limiter.limit(settings.AUTH_RATE_LIMIT)
async def login(request: Request, payload: LoginRequest, db: DbDep) -> TokenResponse:
    """Exchange credentials for an access + refresh token pair."""
    email = payload.email.lower().strip()
    # Checked before the password, so a locked address costs no bcrypt and
    # the right password does not get through either.
    retry_after = await login_locked(db, email)
    if retry_after:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                            detail=LOGIN_LOCKED, headers={"Retry-After": str(retry_after)})

    user = await db[Collections.USERS].find_one({"email": email}, {"_id": 0})

    # Same generic message, same bcrypt time and the same failure count either
    # way, so the endpoint cannot enumerate accounts.
    hashed = user["password_hash"] if user else None
    if not await asyncio.to_thread(verify_password_or_decoy, payload.password, hashed):
        await record_failed_login(db, email)
        raise unauthorized("Invalid email or password.")
    if not user.get("is_active", True):
        raise unauthorized("This account is disabled.")

    await clear_failed_logins(db, email)
    return await _issue_tokens(db, user)


@router.post("/refresh", response_model=AccessTokenResponse)
async def refresh_token(payload: RefreshRequest, db: DbDep) -> AccessTokenResponse:
    """Mint a new access token from a refresh token that is not denylisted."""
    try:
        claims = decode_token(payload.refresh_token, expected_type="refresh")
    except TokenError as exc:
        raise unauthorized(str(exc)) from exc

    if await db[Collections.REFRESH_DENYLIST].find_one({"jti": claims["jti"]}, {"_id": 1}):
        raise unauthorized("This session has been revoked. Please log in again.")

    user = await db[Collections.USERS].find_one({"user_id": claims["sub"]}, {"_id": 0})
    if user is None or not user.get("is_active", True):
        raise unauthorized("Account is unavailable.")
    if token_predates_revocation(user, claims):
        raise unauthorized("This session has been revoked. Please log in again.")

    return AccessTokenResponse(
        access_token=create_access_token(user["user_id"], user["email"]),
        expires_in=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    )


@router.post("/logout", response_model=MessageResponse)
async def logout(payload: LogoutRequest, user: CurrentUser, db: DbDep) -> MessageResponse:
    """Revoke a refresh token by denylisting its jti until it would expire."""
    if payload.refresh_token:
        try:
            claims = decode_token(payload.refresh_token, expected_type="refresh")
            await db[Collections.REFRESH_DENYLIST].update_one(
                {"jti": claims["jti"]},
                {"$set": {
                    "jti": claims["jti"],
                    "user_id": claims["sub"],
                    "expires_at": datetime.fromtimestamp(claims["exp"], tz=timezone.utc),
                }},
                upsert=True,
            )
        except TokenError:
            pass  # an unusable token needs no revoking
    return MessageResponse(message="Logged out")


@router.post("/reset-password", response_model=ResetRequestResponse)
@limiter.limit(settings.AUTH_RATE_LIMIT)
async def request_password_reset(request: Request, payload: ResetPasswordRequest,
                                 db: DbDep) -> ResetRequestResponse:
    """Start a password reset.

    There is no mail service in this build, so the token is not delivered
    anywhere: it is stored as a SHA-256 digest and handed back in the response
    when EXPOSE_RESET_TOKEN is on, which is how the flow stays walkable end to
    end. See docs/DEVIATIONS.md.
    """
    email = payload.email.lower().strip()
    user = await db[Collections.USERS].find_one(
        {"email": email}, {"_id": 0, "user_id": 1})

    token: str | None = None
    if user is not None:
        token = secrets.token_urlsafe(32)
        await db[Collections.USERS].update_one(
            {"user_id": user["user_id"]},
            {"$set": {
                "reset_token_hash": hash_reset_token(token),
                "reset_token_expires": datetime.now(timezone.utc)
                + timedelta(minutes=RESET_TOKEN_TTL_MINUTES),
            },
             # Clear the plaintext column that earlier builds wrote.
             "$unset": {"reset_token": ""}},
        )
        # The user id, never the token. Server logs are routinely readable by
        # more people than a mailbox is, and this token IS the account.
        logger.info("Password reset requested for user %s", user["user_id"])

    # Identical reply whether or not the address exists, so this cannot be used
    # to enumerate accounts.
    return ResetRequestResponse(
        message="If that email is registered, a reset link has been created.",
        reset_token=token if (token and settings.expose_reset_token) else None,
    )


@router.post("/reset-password/confirm", response_model=MessageResponse)
@limiter.limit(settings.AUTH_RATE_LIMIT)
async def confirm_password_reset(request: Request, payload: ConfirmResetRequest,
                                 db: DbDep) -> MessageResponse:
    user = await db[Collections.USERS].find_one(
        {"reset_token_hash": hash_reset_token(payload.token)}, {"_id": 0})
    if user is None:
        raise bad_request("This reset link is invalid or has already been used.")

    expires = user.get("reset_token_expires")
    if expires is None or expires.replace(tzinfo=timezone.utc) < datetime.now(timezone.utc):
        raise bad_request("This reset link has expired. Please request a new one.")

    await db[Collections.USERS].update_one(
        {"user_id": user["user_id"]},
        {"$set": {"password_hash": await asyncio.to_thread(hash_password,
                                                           payload.new_password),
                  "updated_at": utcnow(),
                  # Every token minted before now stops working. Without this a
                  # stolen refresh token outlives the reset meant to shut it
                  # out -- for up to REFRESH_TOKEN_EXPIRE_DAYS.
                  "tokens_valid_from": _revocation_stamp()},
         "$unset": {"reset_token": "", "reset_token_hash": "",
                    "reset_token_expires": ""}},
    )
    return MessageResponse(message="Password updated. You can now log in.")


@router.get("/me", response_model=UserResponse)
async def get_me(user: CurrentUser) -> UserResponse:
    return _user_response(user)


@router.patch("/me", response_model=UserResponse)
async def update_me(payload: UpdateProfileRequest, user: CurrentUser,
                    db: DbDep) -> UserResponse:
    updates = payload.model_dump(exclude_unset=True, exclude_none=True)
    if updates:
        updates["updated_at"] = utcnow()
        await db[Collections.USERS].update_one({"user_id": user["user_id"]},
                                               {"$set": updates})
    fresh = await db[Collections.USERS].find_one({"user_id": user["user_id"]}, {"_id": 0})
    return _user_response(fresh)


@router.post("/me/avatar", response_model=UserResponse,
             dependencies=[limit_per_user("avatar", "AVATAR_RATE_LIMIT")])
async def upload_avatar(user: CurrentUser, db: DbDep,
                        file: UploadFile = File(...)) -> UserResponse:
    """Replace the signed-in user's profile picture."""
    raw = await read_capped(file, AVATAR_MAX_MB)
    try:
        data = await asyncio.to_thread(build_avatar, raw)
    except UnsupportedFileError as exc:
        raise bad_request(str(exc)) from exc

    storage = get_storage()
    key = avatar_key(user["user_id"], data)
    await asyncio.to_thread(storage.save_bytes, key, data, "image/png")
    await db[Collections.USERS].update_one(
        {"user_id": user["user_id"]},
        {"$set": {"avatar_key": key, "updated_at": utcnow()}},
    )
    _discard(storage, user.get("avatar_key"), key)

    fresh = await db[Collections.USERS].find_one({"user_id": user["user_id"]}, {"_id": 0})
    return _user_response(fresh)


@router.delete("/me/avatar", response_model=UserResponse)
async def remove_avatar(user: CurrentUser, db: DbDep) -> UserResponse:
    await db[Collections.USERS].update_one(
        {"user_id": user["user_id"]},
        {"$unset": {"avatar_key": ""}, "$set": {"updated_at": utcnow()}},
    )
    _discard(get_storage(), user.get("avatar_key"), "")

    fresh = await db[Collections.USERS].find_one({"user_id": user["user_id"]}, {"_id": 0})
    return _user_response(fresh)


@router.post("/change-password", response_model=MessageResponse,
             dependencies=[limit_per_user("change-password", "PASSWORD_CHANGE_RATE_LIMIT")])
async def change_password(payload: ChangePasswordRequest, user: CurrentUser,
                          db: DbDep) -> MessageResponse:
    if not await asyncio.to_thread(verify_password, payload.current_password,
                                   user["password_hash"]):
        raise bad_request("Your current password is incorrect.")
    await db[Collections.USERS].update_one(
        {"user_id": user["user_id"]},
        {"$set": {"password_hash": await asyncio.to_thread(hash_password,
                                                           payload.new_password),
                  "updated_at": utcnow(),
                  # Changing your password is also how you throw out a session
                  # you think someone else is holding.
                  "tokens_valid_from": _revocation_stamp()}},
    )
    return MessageResponse(message="Password updated")
