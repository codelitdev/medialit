#!/usr/bin/env bash
# Boots Postgres, RustFS and Mailpit from docker-compose.local.yml, starts the
# API and the worker against a fresh database, runs the job queue tests
# against that Postgres (from the source only), and runs the REST, MCP and CLI integration tests
# against the API. CI uses this as the pull request gate; run it locally with
#
#   bun run test:integration:stack
#
# With MEDIALIT_STACK_IMAGE=<image>, the migrations, the API, the worker and
# the jobs command run in that Docker image instead of from the source. That
# checks the image itself: its ffmpeg and cwebp are built for MediaLit and its
# JavaScript is bundled, so the source passing doesn't prove the image works.
#
# It uses its own Compose project and ports, so it does not touch your dev
# stack or apps/api/.env, and removes everything when it finishes. Set
# MEDIALIT_STACK_KEEP=true to leave the stack running for debugging.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
cd "$root"

project="${MEDIALIT_STACK_PROJECT:-medialit-integration}"
export POSTGRES_PORT="${POSTGRES_PORT:-5443}"
export STORAGE_API_PORT="${STORAGE_API_PORT:-9010}"
export STORAGE_CONSOLE_PORT="${STORAGE_CONSOLE_PORT:-9011}"
export MAILPIT_SMTP_PORT="${MAILPIT_SMTP_PORT:-1035}"
export MAILPIT_HTTP_PORT="${MAILPIT_HTTP_PORT:-8035}"
api_port="${API_PORT:-8010}"
worker_port="${WORKER_PORT:-8011}"
workdir="$(mktemp -d)"
api_log="${API_LOG:-$workdir/api.log}"
worker_log="${WORKER_LOG:-$workdir/worker.log}"
image="${MEDIALIT_STACK_IMAGE:-}"
compose=(docker compose -p "$project" -f docker-compose.local.yml)
api_pid=""
worker_pid=""

cleanup() {
    status=$?
    for pid in "$api_pid" "$worker_pid"; do
        if [[ -n "$pid" ]]; then
            kill "$pid" 2>/dev/null || true
            wait "$pid" 2>/dev/null || true
        fi
    done
    if [[ $status -ne 0 && -f "$api_log" ]]; then
        echo "--- Last 100 lines of the API log ($api_log)"
        tail -n 100 "$api_log"
    fi
    if [[ $status -ne 0 && -f "$worker_log" ]]; then
        echo "--- Last 100 lines of the worker log ($worker_log)"
        tail -n 100 "$worker_log"
    fi
    if [[ "${MEDIALIT_STACK_KEEP:-false}" != "true" ]]; then
        "${compose[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
        rm -rf "$workdir"
    fi
    exit $status
}
trap cleanup EXIT

echo "--- Starting Postgres, RustFS and Mailpit ($project)"
"${compose[@]}" up -d --wait postgres storage mailpit
"${compose[@]}" run --rm storage-init

# The API's local settings, with this stack's ports.
set -a
# shellcheck source=/dev/null
source apps/api/.env.example
set +a
export DATABASE_URL="postgresql://medialit:medialit@127.0.0.1:${POSTGRES_PORT}/medialit"
export PORT="$api_port"
export PUBLIC_API_URL="http://localhost:${api_port}"
export CLOUD_ENDPOINT="http://127.0.0.1:${STORAGE_API_PORT}"
export CLOUD_ENDPOINT_PUBLIC="$CLOUD_ENDPOINT"
export CDN_ENDPOINT="${CLOUD_ENDPOINT}/medialit-public"
export EMAIL_PORT="$MAILPIT_SMTP_PORT"
export TEMP_FILE_DIR_FOR_UPLOADS="$workdir/uploads"
# Cloud mode with no billing provider: the test account is on Basic, so the
# MCP suite checks that the storage limit comes from the account's plan.
# The limit is set to an unusual value so it can't match by accident.
export MEDIALIT_DEPLOYMENT_MODE=cloud
export MAX_STORAGE_ALLOWED_NOT_SUBSCRIBED=1234567890
# The REST and CLI suites make a few hundred API-key calls from this machine
# within a minute, more than the default limit of 120 a minute allows.
export API_RATE_LIMIT_PER_MINUTE="${API_RATE_LIMIT_PER_MINUTE:-5000}"
export MCP_RATE_LIMIT_PER_MINUTE="${MCP_RATE_LIMIT_PER_MINUTE:-5000}"
mkdir -p "$TEMP_FILE_DIR_FOR_UPLOADS"
# The API seeds this key for the EMAIL user at startup, the same way a bundled
# self-hosted install gets its key. It is never logged.
api_key="ml_live_$(openssl rand -hex 32)"
export MEDIALIT_BOOTSTRAP_API_KEY="$api_key"
if [[ -n "${GITHUB_ACTIONS:-}" ]]; then
    echo "::add-mask::$api_key"
fi

# run_api <script> [arguments]: runs a script of the API package, from the
# source or in the image. In the image it gets the settings above, on the
# host's network. Call it in a subshell: it replaces the shell, so in the
# background its process ID is bun's, or the docker client's, which passes
# signals on.
stack_env=()
if [[ -n "$image" ]]; then
    export TEMP_FILE_DIR_FOR_UPLOADS=/tmp/medialit-uploads
    # The image runs in production mode, which refuses this stack's http://
    # URLs.
    stack_env+=(--env NODE_ENV=development)
    for name in $(sed -n 's/^\([A-Z][A-Z0-9_]*\)=.*/\1/p' apps/api/.env.example) \
        MEDIALIT_BOOTSTRAP_API_KEY MEDIALIT_DEPLOYMENT_MODE \
        MAX_STORAGE_ALLOWED_NOT_SUBSCRIBED API_RATE_LIMIT_PER_MINUTE \
        MCP_RATE_LIMIT_PER_MINUTE PROCESSING_MINUTES_FREE WORKER_PORT \
        WORKER_CLASSES TRANSCRIBER; do
        stack_env+=(--env "$name")
    done
fi
run_api() {
    if [[ -n "$image" ]]; then
        set -- docker run --rm --network host "${stack_env[@]}" "$image" \
            bun "apps/api/$1" "${@:2}"
    else
        cd apps/api
        set -- bun "$@"
    fi
    exec "$@"
}

echo "--- Migrating the database"
(run_api src/db/migrate.ts)

# They run from the source either way, so checking an image doesn't repeat them.
if [[ -z "$image" ]]; then
    echo "--- Running the job queue tests against this Postgres"
    # They create and drop databases of their own on the same server.
    (cd apps/api && JOBS_TEST_DATABASE_URL="$DATABASE_URL" bun run test:pg)
fi

# wait_ready <name> <pid> <port>
wait_ready() {
    for _ in $(seq 1 60); do
        if curl -sf "http://localhost:$3/ready" >/dev/null; then
            return 0
        fi
        if ! kill -0 "$2" 2>/dev/null; then
            echo "The $1 exited while starting"
            exit 1
        fi
        sleep 1
    done
    echo "The $1 was not ready after 60 seconds"
    exit 1
}

# The video suite's encodes and captions take about 8 minutes, more than the
# free allowance. Set after the Postgres tests, which expect the default.
export PROCESSING_MINUTES_FREE=30

echo "--- Starting the API on port $api_port"
(run_api src/index.ts) >"$api_log" 2>&1 &
api_pid=$!
wait_ready API "$api_pid" "$api_port"

echo "--- Adding a read-only key to the bootstrap key's app"
# The REST suite checks it can read but not change anything. Only its hash is
# stored, the same as a key made in the dashboard.
readonly_key="ml_live_$(openssl rand -hex 32)"
if [[ -n "${GITHUB_ACTIONS:-}" ]]; then
    echo "::add-mask::$readonly_key"
fi
readonly_hash="$(printf '%s' "$readonly_key" | sha256sum | cut -d' ' -f1)"
inserted="$("${compose[@]}" exec -T postgres psql -U medialit -d medialit -qAtc \
    "INSERT INTO api_keys (id, api_key_id, app_id, name, key_hash, key_prefix, access, created_by_type, created_at)
     SELECT gen_random_uuid()::text, 'ak_integration_readonly', app_id, 'Integration read-only',
            '$readonly_hash', '${readonly_key:0:12}', 'read', 'user', now()
     FROM api_keys WHERE created_by_type = 'bootstrap' AND revoked_at IS NULL LIMIT 1
     RETURNING 1")"
if [[ "$inserted" != "1" ]]; then
    echo "Could not add the read-only key: the bootstrap key was not found"
    exit 1
fi

echo "--- Starting the worker on port $worker_port"
# One worker for every class, captions included, with the fake transcriber:
# the real one runs in its own image, checked by check-transcriber.sh.
(export WORKER_PORT="$worker_port" \
    WORKER_CLASSES=cpu,io,video,transcribe TRANSCRIBER=fake
    run_api src/worker.ts) >"$worker_log" 2>&1 &
worker_pid=$!
wait_ready worker "$worker_pid" "$worker_port"

echo "--- Building the SDK, uploader and CLI"
bun --filter medialit --filter @medialit/uploader --filter @medialit/cli build >/dev/null

echo "--- Loading the built SDK with require() and import"
(
    cd packages/medialit
    node -e 'if (typeof require("medialit").MediaLit !== "function") process.exit(1)'
    node --input-type=module -e 'import { MediaLit } from "medialit"; new MediaLit({ apiKey: "x" })'
)

echo "--- Running the integration tests"
MEDIALIT_APIKEY="$api_key" MEDIALIT_SERVER="http://localhost:${api_port}" \
    MEDIALIT_READONLY_APIKEY="$readonly_key" \
    MEDIALIT_EXPECTED_MAX_STORAGE="$MAX_STORAGE_ALLOWED_NOT_SUBSCRIBED" \
    bun --filter @medialit/integration-tests test:all

echo "--- Running the sync engine tests"
MEDIALIT_APIKEY="$api_key" MEDIALIT_SERVER="http://localhost:${api_port}" \
    bun --filter @medialit/sync-core test:integration

echo "--- Checking that the worker ran the periodic cleanup jobs"
for type in uploads.tus_cleanup media.temp_cleanup media.stale_upload_cleanup jobs.prune; do
    ran=""
    for _ in $(seq 1 30); do
        ran="$("${compose[@]}" exec -T postgres psql -U medialit -d medialit -Atc \
            "SELECT count(*) FROM jobs WHERE type = '$type' AND status = 'succeeded'")"
        [[ "$ran" -ge 1 ]] && break
        sleep 1
    done
    if [[ "$ran" -lt 1 ]]; then
        echo "The worker did not run $type"
        exit 1
    fi
done

echo "--- Checking the jobs command against the stack's Postgres"
stats="$(run_api scripts/jobs.ts stats)"
echo "$stats"
grep -Eq "^jobs\.prune +[0-9]+ +[0-9]+ +[1-9]" <<<"$stats" || {
    echo "jobs stats did not count the succeeded jobs.prune run"
    exit 1
}
grep -q "Live workers: 1" <<<"$stats" || {
    echo "jobs stats did not count the running worker"
    exit 1
}
(run_api scripts/jobs.ts workers) | grep -Eq "cpu,io,video,transcribe .* yes$" || {
    echo "jobs workers did not list the running worker as live"
    exit 1
}
(run_api scripts/jobs.ts list --status succeeded --type jobs.prune) |
    grep -q "jobs.prune" || {
    echo "jobs list did not find the jobs.prune run"
    exit 1
}
