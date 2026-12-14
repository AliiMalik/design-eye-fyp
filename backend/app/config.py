"""Application settings, loaded from environment / .env (Pydantic v2)."""

from __future__ import annotations

from functools import lru_cache

from limits import parse_many
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Values that have shipped in this repo's examples and tests. Each is public, so
# a deployment signing tokens with one is a deployment anyone can log in to.
_PLACEHOLDER_SECRETS = frozenset({
    "", "change-me-in-production", "replace-with-a-random-48-byte-secret",
    "test-secret-not-for-production", "changeme", "change-me", "secret",
    "jwt-secret", "your-secret-key",
})
MIN_JWT_SECRET_LENGTH = 32
# HMAC only. The secret is shared, so an asymmetric or "none" entry here would
# either fail every login or accept unsigned tokens.
_ALLOWED_JWT_ALGORITHMS = frozenset({"HS256", "HS384", "HS512"})


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore",
        case_sensitive=False,
    )

    # --- app ---
    APP_ENV: str = "development"
    APP_NAME: str = "DesignEye"
    APP_VERSION: str = "1.0.0"
    DEV_MODE: bool = True
    LOG_LEVEL: str = "INFO"

    # --- cors ---
    # The Chrome extension calls the same API from a chrome-extension:// origin.
    # Its id is pinned by the "key" field in extension/manifest.json, so this
    # stays an explicit allow-list entry rather than a wildcard.
    CORS_ORIGINS: str = (
        "http://localhost:3000,"
        "chrome-extension://illaijihjmgpodgbpbpiagnaplnjbdnf"
    )

    # --- database ---
    MONGODB_URI: str = "mongodb://localhost:27017"
    MONGODB_DB: str = "designeye"
    REDIS_URL: str = "redis://localhost:6379/0"

    # --- auth ---
    JWT_SECRET: str = "change-me-in-production"
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7
    BCRYPT_ROUNDS: int = 12

    # --- storage ---
    STORAGE_BACKEND: str = "local"
    STORAGE_LOCAL_DIR: str = "./storage"
    PUBLIC_BASE_URL: str = "http://localhost:8000"
    CLOUDINARY_CLOUD_NAME: str = ""
    CLOUDINARY_API_KEY: str = ""
    CLOUDINARY_API_SECRET: str = ""

    # --- model ---
    MODEL_PATH: str = "app/ml/weights/stage3_ui_best_val.pth"
    MODEL_VERSION: str = "stage3-ui-v1"
    MAX_UPLOAD_MB: int = 10
    # A real multi-screen Figma export runs well past 10MB, and unlike an image
    # the PDF itself is never stored -- only the rasterised pages are.
    MAX_PDF_UPLOAD_MB: int = 20
    MAX_IMAGE_LONG_SIDE: int = 8000
    # A full-page export is legitimately enormous down one axis -- seven phone
    # screens at 900px wide is 13650px tall. Capping the LONG side at 8000
    # rejected exactly the uploads viewport segmentation exists to handle, and it
    # was a poor proxy for cost anyway: 900x13650 is 12M pixels, while the
    # permitted 8000x8000 is 64M. The short side and the total pixel count
    # are the limits that actually bound the work.
    MAX_SCROLL_LONG_SIDE: int = 30000
    # Memory, measured in a container capped at the live host's 1.75 GB: a
    # 587 KB PNG declaring 14000x14000 was OOM-killed while decoding, and an
    # in-limits 1280x30000 page was killed mid-analysis. Anything over
    # MAX_DECODE_PIXELS is refused from its header, before a byte is decoded;
    # anything over MAX_ANALYSIS_PIXELS is scaled down (aspect kept) so long
    # pages still work.
    MAX_DECODE_PIXELS: int = 80_000_000
    MAX_ANALYSIS_PIXELS: int = 16_000_000
    # Shapes an SVG may draw once every <use> is expanded (services/svg_guard).
    # A UI export is a few thousand; a 2 KB file of nested <use> can ask for
    # a hundred million, and cairosvg spends seconds per ten thousand.
    MAX_SVG_ELEMENTS: int = 10_000

    # --- llm ---
    LLM_PROVIDER: str = "mock"
    LLM_MODEL: str = ""
    ANTHROPIC_API_KEY: str = ""
    OPENAI_API_KEY: str = ""
    GEMINI_API_KEY: str = ""
    LLM_RATE_LIMIT_PER_DAY: int = 50
    # Across every account together, counted next to the per-user allowance.
    # Per-user limits do nothing against many throwaway accounts, and the
    # provider bill (or free-tier quota) is shared. 0 switches the cap off.
    LLM_GLOBAL_DAILY_CAP: int = 1500
    # gemini-3.5-flash-lite answers in about 3 s; slower tiers were measured at
    # 15-91 s, and a visitor will not wait a minute and a half. See DEVIATIONS 16.
    LLM_TIMEOUT_SECONDS: int = 45

    # --- password reset ---
    # There is no mail service in this build, so the reset token is returned in
    # the API response instead. That is the only way to walk the flow, and it
    # hands any anonymous caller who knows an email address that account -- so
    # it defaults to off and must be switched on deliberately.
    #
    # Deliberately NOT tied to DEV_MODE. DEV_MODE means "run inference inline
    # instead of through Celery" -- a wholly unrelated concern, and one you may
    # well want switched on somewhere this would be indefensible.
    EXPOSE_RESET_TOKEN: bool = False

    # --- rate limiting ---
    # Counted per client IP. At an event every visitor shares the venue's Wi-Fi
    # address, so 10/minute locked a stand full of people out of sign-up after
    # the tenth registration. 30 still stops password guessing cold.
    AUTH_RATE_LIMIT: str = "30/minute"
    # Sign-ups per client IP, on top of AUTH_RATE_LIMIT. Generous because a
    # whole venue shares one address; it only has to stop a script minting
    # accounts to multiply every per-user limit below.
    REGISTER_RATE_LIMIT: str = "200/hour"

    # Per signed-in user (see core/ratelimit.py), so a busy venue IP is never
    # the thing that runs out. A visitor uses a handful of each; the limits
    # sit above a presenter's day and above what the live API suite and the
    # Playwright suite send for one account.
    UPLOAD_RATE_LIMIT: str = "40/minute;400/day"
    BATCH_UPLOAD_RATE_LIMIT: str = "10/minute;60/day"
    RERUN_RATE_LIMIT: str = "20/minute;200/day"
    COMPARE_RATE_LIMIT: str = "30/minute;300/day"
    SUGGESTIONS_RATE_LIMIT: str = "12/minute;150/day"
    EXPORT_RATE_LIMIT: str = "20/minute;300/day"
    AVATAR_RATE_LIMIT: str = "10/minute;50/day"
    # Change-password checks the current password with bcrypt. Without a limit
    # a stolen session can guess it for as long as the session lives.
    PASSWORD_CHANGE_RATE_LIMIT: str = "10/hour"

    # Failed logins for ONE email address, whichever IP they come from. Keyed
    # the same way whether or not the account exists.
    LOGIN_LOCKOUT_ATTEMPTS: int = 10
    LOGIN_LOCKOUT_MINUTES: int = 15

    # --- request size ---
    # Bodies are refused from their Content-Length, before a byte is read; a
    # chunked body is cut off when it passes the same figure. The upload
    # endpoints get the largest file plus this much multipart framing and
    # form fields; every other endpoint takes JSON and gets MAX_JSON_BODY_KB.
    REQUEST_BODY_OVERHEAD_KB: int = 1024
    MAX_JSON_BODY_KB: int = 1024

    @field_validator(
        "AUTH_RATE_LIMIT", "REGISTER_RATE_LIMIT", "UPLOAD_RATE_LIMIT",
        "BATCH_UPLOAD_RATE_LIMIT", "RERUN_RATE_LIMIT", "COMPARE_RATE_LIMIT",
        "SUGGESTIONS_RATE_LIMIT", "EXPORT_RATE_LIMIT", "AVATAR_RATE_LIMIT",
        "PASSWORD_CHANGE_RATE_LIMIT",
    )
    @classmethod
    def _valid_rate_limit(cls, v: str) -> str:
        # A typo in an app setting should stop the deploy, not 500 every upload.
        try:
            if not parse_many(v):
                raise ValueError(v)
        except ValueError as exc:
            raise ValueError(f"Not a rate limit (expected e.g. '30/minute;300/day'): {v!r}") from exc
        return v

    @field_validator("JWT_ALGORITHM")
    @classmethod
    def _valid_algorithm(cls, v: str) -> str:
        if v not in _ALLOWED_JWT_ALGORITHMS:
            raise ValueError(f"JWT_ALGORITHM must be one of {sorted(_ALLOWED_JWT_ALGORITHMS)}")
        return v

    def check_production_safety(self) -> None:
        """Refuse to run a public deployment on a guessable signing key.

        Deliberately not a pydantic validator: a model-level validation error
        prints the settings it was given, and that includes every secret.
        """
        if self.APP_ENV != "production":
            return
        secret = self.JWT_SECRET.strip()
        if secret.lower() in _PLACEHOLDER_SECRETS or len(secret) < MIN_JWT_SECRET_LENGTH:
            raise RuntimeError(
                "Refusing to start: JWT_SECRET is missing, a published placeholder, or "
                f"shorter than {MIN_JWT_SECRET_LENGTH} characters. Generate one with "
                "python -c \"import secrets; print(secrets.token_urlsafe(48))\"."
            )

    @field_validator("STORAGE_BACKEND")
    @classmethod
    def _valid_storage(cls, v: str) -> str:
        allowed = {"local", "cloudinary"}
        if v not in allowed:
            raise ValueError(f"STORAGE_BACKEND must be one of {allowed}")
        return v

    @field_validator("LLM_PROVIDER")
    @classmethod
    def _valid_llm(cls, v: str) -> str:
        allowed = {"anthropic", "openai", "gemini", "mock", "none"}
        if v not in allowed:
            raise ValueError(f"LLM_PROVIDER must be one of {allowed}")
        return v

    @property
    def cors_origin_list(self) -> list[str]:
        """CORS allow-list; never '*' (BUILD.md section 9)."""
        return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]

    @property
    def max_upload_request_bytes(self) -> int:
        """The largest body an upload endpoint can legitimately receive.

        One file per request (a batch is one PDF), so the largest single file
        plus framing. Per-format ceilings stay in services/images.size_limit_mb().
        """
        largest_mb = max(self.MAX_UPLOAD_MB, self.MAX_PDF_UPLOAD_MB)
        return largest_mb * 1024 * 1024 + self.REQUEST_BODY_OVERHEAD_KB * 1024

    @property
    def expose_reset_token(self) -> bool:
        """EXPOSE_RESET_TOKEN, never honoured in production: it hands an account
        to anyone who knows its email address."""
        return self.EXPOSE_RESET_TOKEN and self.APP_ENV != "production"


@lru_cache
def get_settings() -> Settings:
    loaded = Settings()
    loaded.check_production_safety()
    return loaded


settings = get_settings()
