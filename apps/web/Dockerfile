# Install and build run on the build machine's own platform ($BUILDPLATFORM):
# the output is JavaScript, the same for every target, and emulating arm64 on
# an x86 builder (or the reverse) is several times slower.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.4 AS deps
WORKDIR /app

COPY package.json bun.lock ./
COPY apps/web/package.json ./apps/web/package.json
COPY packages/models/package.json ./packages/models/package.json
COPY packages/uploader/package.json ./packages/uploader/package.json
COPY packages/react/package.json ./packages/react/package.json

RUN bun install --frozen-lockfile --filter @medialit/web

FROM deps AS builder

COPY tsconfig.json ./
COPY apps/web ./apps/web
COPY packages/models ./packages/models
COPY packages/uploader ./packages/uploader
COPY packages/react ./packages/react

ENV NEXT_TELEMETRY_DISABLED=1

# The uploader and the React components resolve to their built dist, which
# is not checked in. The components need the uploader built first.
RUN bun --filter @medialit/uploader build
RUN bun --filter @medialit/react build
RUN bun --filter @medialit/web build

# Next.js copies these into the standalone server, which never loads them:
# sharp is only for its image optimizer, which next.config.js turns off
# (`unoptimized`), and the font metrics are for builds. sharp is also the only
# native module, so without it the output is the same for every platform.
RUN grep -q "unoptimized: true" apps/web/next.config.js \
    && cd apps/web/.next/standalone/node_modules/.bun \
    && rm -rf sharp@* @img+* node_modules/sharp node_modules/@img \
        next@*/node_modules/sharp next@*/node_modules/@img \
        next@*/node_modules/next/dist/server/capsize-font-metrics.json \
    && if find /app/apps/web/.next/standalone -name '*.node' | grep .; then \
        echo "The standalone server has a native module" >&2; exit 1; \
    fi

# Node.js and the libraries it needs, without npm, yarn or a package manager.
# apk installs them for the target platform into an empty directory, so
# nothing is emulated. --no-scripts: they would run on the target platform.
# That also skips the one that writes the CA list, so ca-certificates-bundle
# brings it as a file: without it every HTTPS request from Node.js fails.
# busybox-binsh is a shell for debugging.
FROM --platform=$BUILDPLATFORM alpine:3.22 AS rootfs
ARG TARGETARCH
RUN arch=$(case "$TARGETARCH" in amd64) echo x86_64 ;; arm64) echo aarch64 ;; *) echo "$TARGETARCH" ;; esac) \
    && mkdir -p /rootfs/etc/apk /rootfs/app \
    && cp /etc/apk/repositories /rootfs/etc/apk/ \
    && apk add --root /rootfs --initdb --arch "$arch" \
        --keys-dir "/usr/share/apk/keys/$arch" --no-cache --no-scripts \
        "nodejs~22" ca-certificates-bundle busybox-binsh \
    && rm -rf /rootfs/dev /rootfs/proc /rootfs/lib/apk/exec \
    && install -d -m 1777 /rootfs/tmp \
    && printf 'root:x:0:0:root:/root:/bin/sh\nnextjs:x:1001:1001::/home/nextjs:/sbin/nologin\n' > /rootfs/etc/passwd \
    && printf 'root:x:0:\nnodejs:x:1001:\n' > /rootfs/etc/group

FROM scratch
COPY --from=rootfs /rootfs/ /
WORKDIR /app

ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

COPY --from=builder --chown=1001:1001 /app/apps/web/.next/standalone ./
COPY --from=builder --chown=1001:1001 /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=1001:1001 /app/apps/web/public ./apps/web/public

USER nextjs
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
