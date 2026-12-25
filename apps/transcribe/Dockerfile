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
FROM ${API_IMAGE} AS api

# The API image has no package manager, so Python is put together here, on the
# build machine's own platform, and copied over it.
FROM --platform=$BUILDPLATFORM debian:trixie-slim AS python
ARG TARGETARCH
RUN dpkg --add-architecture "$TARGETARCH" \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        binutils-aarch64-linux-gnu binutils-x86-64-linux-gnu ca-certificates \
        python3 python3-pip
COPY --from=api / /api
COPY apps/transcribe/requirements.txt apps/transcribe/av_stub.py apps/transcribe/build-python.sh /
RUN sh /build-python.sh "$TARGETARCH" /requirements.txt /api /rootfs \
    && install -d -o 1000 -g 1000 /rootfs/var/lib/medialit/models

FROM api
COPY --from=python /rootfs/ /

# The model isn't in the image. The worker downloads it when it starts, into
# TRANSCRIBE_MODEL_CACHE_DIR (mount a persistent volume there), pinned to a
# repository and commit (apps/api/src/transcription/model.ts).
COPY apps/transcribe/download_model.py /opt/transcribe/download_model.py
COPY apps/transcribe/transcribe.py /opt/transcribe/transcribe.py

ENV TRANSCRIBE_PYTHON=/opt/transcribe/venv/bin/python \
    TRANSCRIBE_SCRIPT=/opt/transcribe/transcribe.py \
    TRANSCRIBE_DOWNLOAD_SCRIPT=/opt/transcribe/download_model.py \
    TRANSCRIBE_MODEL_CACHE_DIR=/var/lib/medialit/models \
    WORKER_CLASSES=transcribe \
    HF_HUB_OFFLINE=1

CMD ["bun", "apps/api/src/worker.ts"]
