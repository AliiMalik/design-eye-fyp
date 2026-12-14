# syntax=docker/dockerfile:1
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# glibc keeps memory that analysis threads free instead of handing it back, so
# the process only ever grows. Measured with 12 simultaneous visitors on a
# 2-CPU / 3 GB container: peak 2.6 GB -> 1.9 GB, and 2.0 GB still held after
# the rush -> 390 MB. Large arrays now come from mmap and are released on free.
ENV MALLOC_ARENA_MAX=2 \
    MALLOC_MMAP_THRESHOLD_=65536 \
    MALLOC_TRIM_THRESHOLD_=65536

WORKDIR /app

# System libraries required by opencv-headless, cairosvg (SVG), and PyMuPDF (PDF).
RUN apt-get update && apt-get install -y --no-install-recommends \
      curl \
      ffmpeg \
      libglib2.0-0 \
      libgl1 \
      libcairo2 \
      libpango-1.0-0 \
      libpangocairo-1.0-0 \
      libgdk-pixbuf-2.0-0 \
      shared-mime-info \
    && rm -rf /var/lib/apt/lists/*

# Torch comes from the CPU index: the default wheel pulls ~2GB of CUDA payload
# that a CPU-only container never uses.
COPY requirements.txt requirements-llm.txt ./
RUN pip install --upgrade pip \
    && pip install --index-url https://download.pytorch.org/whl/cpu \
         torch==2.12.0 torchvision==0.27.0 \
    && grep -vE '^(torch|torchvision)==' requirements.txt > /tmp/rest.txt \
    && pip install -r /tmp/rest.txt

# Real LLM provider SDKs are opt-in: they are only needed when LLM_PROVIDER is
# anthropic/openai/gemini, and google-generativeai alone pulls a large tree.
# Enable with: INSTALL_LLM_SDKS=true docker compose build api
ARG INSTALL_LLM_SDKS=false
RUN if [ "$INSTALL_LLM_SDKS" = "true" ]; then \
        pip install -r requirements-llm.txt ; \
    fi

COPY app ./app
COPY tests ./tests

RUN mkdir -p /app/storage

EXPOSE 8000

# Hosting platforms choose the port through $PORT (Hugging Face Spaces, Render,
# Cloud Run); docker compose leaves it unset and gets 8000.
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=5 \
  CMD curl -fsS "http://localhost:${PORT:-8000}/health" || exit 1

# --proxy-headers: behind a platform's HTTPS proxy every request otherwise
# arrives from the proxy's address, so the per-IP login limit would be shared
# by every visitor at once.
# --no-server-header: "server: uvicorn" tells a scanner which CVEs to try first.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*' --no-server-header"]
