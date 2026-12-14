"""FastAPI application entrypoint."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from slowapi.errors import RateLimitExceeded

from app.api.v1.router import api_router
from app.config import settings
from app.core.handlers import unhandled_exception_handler, validation_exception_handler
from app.core.middleware import BodySizeLimitMiddleware, SecurityHeadersMiddleware
from app.core.ratelimit import limiter, rate_limit_exceeded_handler
from app.db.indexes import ensure_indexes
from app.db.mongo import close_mongo_connection, connect_to_mongo
from app.ml.inference import get_model_meta, load_model
from app.services.recovery import fail_interrupted_analyses

logging.basicConfig(
    level=getattr(logging, settings.LOG_LEVEL.upper(), logging.INFO),
    format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
)
logger = logging.getLogger(__name__)

API_PREFIX = "/api/v1"


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Connect the database and load the model once, at process start."""
    logger.info("Starting %s v%s (env=%s, dev_mode=%s)",
                settings.APP_NAME, settings.APP_VERSION,
                settings.APP_ENV, settings.DEV_MODE)
    if settings.EXPOSE_RESET_TOKEN and not settings.expose_reset_token:
        logger.warning("EXPOSE_RESET_TOKEN is set but ignored: APP_ENV is production")

    try:
        db = await connect_to_mongo()
        await ensure_indexes(db)
        if settings.DEV_MODE:
            await fail_interrupted_analyses(db)
    except Exception as exc:  # noqa: BLE001 - surface via /health, do not crash
        logger.error("MongoDB unavailable at startup: %s", exc)

    try:
        load_model(settings.MODEL_PATH)
        meta = get_model_meta()
        logger.info("Model ready | version=%s epoch=%s device=%s",
                    meta.get("checkpoint_model_version"), meta.get("epoch"),
                    meta.get("device"))
        if meta.get("val"):
            logger.info("Checkpoint validation metrics: %s", meta["val"])
    except Exception as exc:  # noqa: BLE001
        logger.error("Model failed to load: %s", exc)

    yield

    await close_mongo_connection()
    logger.info("Shutdown complete")


# The interactive docs list every endpoint. Useful locally, not for the public.
_DOCS = settings.APP_ENV != "production"

app = FastAPI(
    title="DesignEye API",
    description=(
        "Predictive visual-attention analysis for static UI mockups. "
        "Upload a mockup, receive a saliency heatmap, Clarity Score, Focus "
        "Order, and grounded design suggestions."
    ),
    version=settings.APP_VERSION,
    lifespan=lifespan,
    docs_url="/docs" if _DOCS else None,
    redoc_url="/redoc" if _DOCS else None,
    openapi_url="/openapi.json" if _DOCS else None,
)

app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, rate_limit_exceeded_handler)
app.add_exception_handler(RequestValidationError, validation_exception_handler)
app.add_exception_handler(Exception, unhandled_exception_handler)

# Order matters; the last one added runs first. The size cap sits inside CORS
# so a 413 still carries Access-Control-Allow-Origin and the browser can read
# it; the security headers sit outside everything, preflights included.
UPLOAD_PATHS = (f"{API_PREFIX}/upload", f"{API_PREFIX}/upload/batch",
                f"{API_PREFIX}/auth/me/avatar")
app.add_middleware(BodySizeLimitMiddleware, upload_paths=UPLOAD_PATHS)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,   # explicit allow-list, never "*"
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)
app.add_middleware(SecurityHeadersMiddleware)

app.include_router(api_router, prefix=API_PREFIX)


if settings.STORAGE_BACKEND == "local":
    storage_dir = Path(settings.STORAGE_LOCAL_DIR)
    storage_dir.mkdir(parents=True, exist_ok=True)
    app.mount("/storage", StaticFiles(directory=str(storage_dir)), name="storage")


@app.get("/", include_in_schema=False)
async def root() -> dict:
    return {
        "service": settings.APP_NAME,
        "version": settings.APP_VERSION,
        "docs": "/docs",
        "api": API_PREFIX,
    }


@app.get("/health", include_in_schema=False)
async def health_alias():
    """Unprefixed alias so container healthchecks have a stable path."""
    from app.api.v1.health import health

    return await health()
