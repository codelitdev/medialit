# The transcription worker (pipelines-phase-2.md, D3): the API image plus
# Python and faster-whisper. It runs the ordinary MediaLit worker for the
# `transcribe` job class only. Build from the repository root:
#
#   docker build -f apps/transcribe/Dockerfile \
#     --build-arg API_IMAGE=codelit/medialit:<tag> -t codelit/medialit-transcribe:<tag> .
#
# CI builds it with the API image of the same release tag, so the worker
# code always matches the API.
ARG API_IMAGE=codelit/medialit:latest
FROM ${API_IMAGE}

USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv \
    && rm -rf /var/lib/apt/lists/*

COPY apps/transcribe/requirements.txt /opt/transcribe/requirements.txt
RUN python3 -m venv /opt/transcribe/venv \
    && /opt/transcribe/venv/bin/pip install --no-cache-dir \
        -r /opt/transcribe/requirements.txt

# The model isn't in the image. The worker downloads it when it starts, into
# TRANSCRIBE_MODEL_CACHE_DIR (mount a persistent volume there), pinned to a
# repository and commit (apps/api/src/transcription/model.ts).
RUN mkdir -p /var/lib/medialit/models && chown bun:bun /var/lib/medialit/models
COPY apps/transcribe/download_model.py /opt/transcribe/download_model.py
COPY apps/transcribe/transcribe.py /opt/transcribe/transcribe.py

ENV TRANSCRIBE_PYTHON=/opt/transcribe/venv/bin/python \
    TRANSCRIBE_SCRIPT=/opt/transcribe/transcribe.py \
    TRANSCRIBE_DOWNLOAD_SCRIPT=/opt/transcribe/download_model.py \
    TRANSCRIBE_MODEL_CACHE_DIR=/var/lib/medialit/models \
    WORKER_CLASSES=transcribe \
    HF_HUB_OFFLINE=1

USER bun
CMD ["bun", "apps/api/src/worker.ts"]
