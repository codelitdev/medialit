# The API and worker image. It is assembled from scratch, because the usual
# base (Debian with its ffmpeg package) is over 200 MB of libraries MediaLit
# never loads:
#
#   media   ffmpeg, ffprobe and cwebp, built from Debian's sources with only
#           what MediaLit runs, plus every library they and Bun need
#   app     the API bundled into a few files, instead of node_modules
#
# Both build on the build machine's own platform ($BUILDPLATFORM): media
# cross-compiles and the bundle is plain JavaScript, so nothing is emulated.
# After changing this file, run the integration tests against the image:
#
#   docker build -f apps/api/Dockerfile -t medialit:check .
#   MEDIALIT_STACK_IMAGE=medialit:check bun run test:integration:stack

FROM --platform=$BUILDPLATFORM debian:trixie-slim AS media
ARG TARGETARCH
# Debian's sources carry its security fixes, so rebuilding without the cache
# picks them up, as `apt-get install ffmpeg` would.
RUN sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources \
    && dpkg --add-architecture "$TARGETARCH" \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates dpkg-dev gcc libc6-dev make nasm pkgconf xz-utils \
        "crossbuild-essential-$TARGETARCH" \
        "libbz2-dev:$TARGETARCH" "libdav1d-dev:$TARGETARCH" \
        "libjpeg62-turbo-dev:$TARGETARCH" "liblzma-dev:$TARGETARCH" \
        "libpng-dev:$TARGETARCH" "libssl-dev:$TARGETARCH" \
        "libwebp-dev:$TARGETARCH" "libx264-dev:$TARGETARCH" \
        "zlib1g-dev:$TARGETARCH" \
    && mkdir /src && cd /src \
    && apt-get source --only-source ffmpeg libwebp

# Every demuxer, decoder, parser and bitstream filter stays, so files are
# detected and read exactly as Debian's ffmpeg reads them (MPEG streams, for
# one, are identified with the raw demuxers); AV1 needs dav1d. The code limits
# which formats and protocols it accepts. The lists below are only what the
# arguments in packages/images, packages/thumbnail and apps/api/src/media
# write, filter and connect with. Add to them when that code starts using something new.
RUN cd /src/ffmpeg-*/ \
    && triplet=$(dpkg-architecture -a "$TARGETARCH" -qDEB_HOST_MULTIARCH 2>/dev/null) \
    && export PKG_CONFIG_LIBDIR="/usr/lib/$triplet/pkgconfig:/usr/share/pkgconfig" \
    && ./configure \
        --prefix=/usr --libdir="/usr/lib/$triplet" --toolchain=hardened \
        --enable-cross-compile --cross-prefix="$triplet-" --target-os=linux \
        --arch="$TARGETARCH" --pkg-config=pkg-config \
        --enable-gpl --enable-version3 --enable-shared --disable-static \
        --disable-autodetect --disable-debug --disable-doc --disable-ffplay \
        --disable-avdevice --disable-postproc \
        --enable-bzlib --enable-iconv --enable-libdav1d --enable-libwebp \
        --enable-libx264 --enable-lzma --enable-openssl --enable-zlib \
        --disable-encoders --enable-encoder=aac,libwebp,libwebp_anim,libx264,pcm_s16le \
        --disable-muxers --enable-muxer=hls,image2,mp4,wav,webp \
        --disable-protocols --enable-protocol=file,http,https,tcp,tls \
        --disable-filters --enable-filter=aresample,crop,hflip,metadata,scale,signalstats,split,thumbnail,transpose,vflip \
        || { tail -n 40 ffbuild/config.log; exit 1; } \
    && make -j"$(nproc)" \
    && make install-progs install-libs DESTDIR=/built

# cwebp reads PNG and JPEG; the package's also pulls in TIFF.
RUN cd /src/libwebp-*/ \
    && triplet=$(dpkg-architecture -a "$TARGETARCH" -qDEB_HOST_MULTIARCH 2>/dev/null) \
    && "$triplet-gcc" -O2 -fstack-protector-strong -D_FORTIFY_SOURCE=3 -fPIE -pie \
        -Wl,-z,relro,-z,now -DWEBP_HAVE_PNG -DWEBP_HAVE_JPEG -I. -Isrc \
        examples/cwebp.c examples/example_util.c \
        imageio/image_dec.c imageio/imageio_util.c imageio/jpegdec.c \
        imageio/metadata.c imageio/pngdec.c imageio/pnmdec.c \
        imageio/tiffdec.c imageio/webpdec.c imageio/wicdec.c \
        -o /built/usr/bin/cwebp \
        -lwebpdemux -lwebp -lsharpyuv -lpng -ljpeg -lm

# Bun itself, for the target platform. Nothing runs in this stage.
FROM oven/bun:1.5.0 AS bun

FROM media AS rootfs
COPY --from=bun /usr/local/bin/bun /bun
COPY apps/api/docker/collect-rootfs.sh /collect-rootfs.sh
RUN sh /collect-rootfs.sh "$TARGETARCH" /rootfs

FROM --platform=$BUILDPLATFORM oven/bun:1.5.0 AS app
WORKDIR /app

COPY package.json bun.lock ./
COPY apps/api/package.json ./apps/api/package.json
COPY packages/images/package.json ./packages/images/package.json
COPY packages/thumbnail/package.json ./packages/thumbnail/package.json
COPY packages/models/package.json ./packages/models/package.json
COPY packages/utils/package.json ./packages/utils/package.json

RUN bun install --frozen-lockfile --production --omit=peer --filter @medialit/api

COPY tsconfig.json ./
COPY apps/api ./apps/api
COPY packages/images ./packages/images
COPY packages/thumbnail ./packages/thumbnail
COPY packages/models ./packages/models
COPY packages/utils ./packages/utils

# The bundle, the migrations and the package files (for `bun --filter`), plus
# the files Swagger UI serves at /docs.
RUN bun apps/api/scripts/bundle.ts /out/app \
    && cp package.json /out/app/ \
    && cp apps/api/package.json /out/app/apps/api/ \
    && cp -R apps/api/drizzle /out/app/apps/api/drizzle \
    && swagger=$(find node_modules/.bun -type d -path '*/node_modules/swagger-ui-dist' | head -n 1) \
    && test -n "$swagger" \
    && mkdir -p /out/app/node_modules \
    && cp -R "$swagger" /out/app/node_modules/swagger-ui-dist \
    && cd /out/app/node_modules/swagger-ui-dist \
    && rm -f *.map swagger-ui-es-bundle* swagger-ui.js

FROM scratch
WORKDIR /app
COPY --from=rootfs /rootfs/ /
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=app /out/ /

ENV PATH=/usr/local/bin:/usr/bin \
    NODE_ENV=production \
    BUN_RUNTIME_TRANSPILER_CACHE_PATH=0

USER bun
CMD ["bun", "apps/api/src/index.ts"]
