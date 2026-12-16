#!/usr/bin/env bash
set -Eeuo pipefail

# --- Config ------------------------------------------------------------------
DEV_BRANCH="dev"
RELEASE_BRANCH="master"
PROD_REMOTE="production"
ORIGIN_REMOTE="origin"
ORIGIN_GITHUB="github"
# Optional: purge only these URLs instead of everything (space-separated), e.g.
# PURGE_URLS="https://example.com/sw.js https://example.com/index.html"
PURGE_URLS="${PURGE_URLS:-}"

# --- State used by the cleanup trap --------------------------------------------
MASTER_SHA=""
MERGED=0
PUSHED=0
PUSH_LOG=""

log()  { echo "$@"; }
die()  { echo "Error: $*" >&2; exit 1; }
warn() { echo "Warning: $*" >&2; }

cleanup() {
    local code=$?
    trap - EXIT
    [ -z "$PUSH_LOG" ] || rm -f "$PUSH_LOG"
    if [ "$code" -ne 0 ]; then
        echo "--- Build FAILED (exit $code): restoring repository state ---" >&2
        # Abort a half-done merge, if any
        if [ -f "$(git rev-parse --git-dir)/MERGE_HEAD" ]; then
            git merge --abort || true
        fi
        # Merge happened locally but never reached production: drop it
        if [ "$MERGED" -eq 1 ] && [ "$PUSHED" -eq 0 ] && [ -n "$MASTER_SHA" ]; then
            git checkout "$RELEASE_BRANCH" >/dev/null 2>&1 || true
            git reset --hard "$MASTER_SHA" || true
            echo "Local $RELEASE_BRANCH reset to $MASTER_SHA (merge never pushed)." >&2
        fi
        git checkout "$DEV_BRANCH" >/dev/null 2>&1 || true
        if [ "$PUSHED" -eq 1 ]; then
            echo "NOTE: $RELEASE_BRANCH was already pushed to production; only the later steps failed." >&2
        fi
    fi
    exit "$code"
}
trap cleanup EXIT

log "--- Starting PWA Build Process ---"

# --- 0. Preflight ----------------------------------------------------------------
[ -f .env ] || die ".env not found."
# shellcheck disable=SC1091
source .env
: "${ZONE_ID:?ZONE_ID missing in .env}"
: "${API_TOKEN:?API_TOKEN missing in .env}"

git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "Not in a Git repository."

CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD)
[ "$CURRENT_BRANCH" = "$DEV_BRANCH" ] || die "You must be on '$DEV_BRANCH' (currently on '$CURRENT_BRANCH')."

if ! git diff --quiet || ! git diff --cached --quiet; then
    die "Working tree has uncommitted changes. Commit or stash them first."
fi

# log "0. Fetching remotes..."
# git fetch "$ORIGIN_REMOTE"
# git fetch "$PROD_REMOTE"
# 
# # Local master must already contain everything on production/master, otherwise the push will be rejected.
# if git rev-parse --verify -q "refs/remotes/$PROD_REMOTE/$RELEASE_BRANCH" >/dev/null; then
#     git merge-base --is-ancestor "$PROD_REMOTE/$RELEASE_BRANCH" "$RELEASE_BRANCH" \
#         || die "Local $RELEASE_BRANCH is behind or diverged from $PROD_REMOTE/$RELEASE_BRANCH. Sync it first."
# fi
# # Same for dev vs its remote
# if git rev-parse --verify -q "refs/remotes/$ORIGIN_REMOTE/$DEV_BRANCH" >/dev/null; then
#     git merge-base --is-ancestor "$ORIGIN_REMOTE/$DEV_BRANCH" "$DEV_BRANCH" \
#         || die "Local $DEV_BRANCH is behind or diverged from $ORIGIN_REMOTE/$DEV_BRANCH. Pull/rebase first."
# fi

# --- 1. Syncing tags with remotes ------------------------------------------------
log "1. Syncing tags with remotes..."
git push --tags "$ORIGIN_REMOTE" "$DEV_BRANCH"     || warn "Failed to push tags/$DEV_BRANCH to $ORIGIN_REMOTE."
git push --tags "$ORIGIN_REMOTE" "$RELEASE_BRANCH" || warn "Failed to push tags/$RELEASE_BRANCH to $ORIGIN_REMOTE."
# git push --tags "$ORIGIN_GITHUB" "$RELEASE_BRANCH" || warn "Failed to push tags/$RELEASE_BRANCH to $ORIGIN_GITHUB."

# --- 2. Merge dev into master ----------------------------------------------------
log "2. Merging $DEV_BRANCH into $RELEASE_BRANCH..."
git checkout "$RELEASE_BRANCH"
MASTER_SHA=$(git rev-parse HEAD)
MERGED=1
git merge "$DEV_BRANCH" --no-ff -m "Merge branch '$DEV_BRANCH' into $RELEASE_BRANCH for release"

# --- 3. Push to production -------------------------------------------------------
log "3. Pushing $RELEASE_BRANCH to $PROD_REMOTE..."
PUSH_LOG=$(mktemp)
# --follow-tags: annotated tags reachable from master reach production too, so the
# hook's `git describe` gives the same version string as dev. pipefail makes a
# rejected push abort here with PUSHED=0 (the trap then resets local master).
git push --follow-tags "$PROD_REMOTE" "$RELEASE_BRANCH" 2>&1 | tee "$PUSH_LOG"
# From here on production's master ref HAS moved: never reset local master.
PUSHED=1
# git ignores the exit status of post-receive, so the hook reports success with a
# "DEPLOY_OK <release>" line. Without it the build/restart failed (or was rolled back).
if ! grep -Eq '^remote: +DEPLOY_OK ' "$PUSH_LOG"; then
    die "Production accepted $RELEASE_BRANCH but the deploy hook did not report DEPLOY_OK (see 'remote:' output above); Cloudflare NOT purged. After fixing the cause run on the production host: \$HOME/git/mycoRegister/hooks/post-receive --redeploy"
fi

# --- 4. Back to dev, sync remotes (non-fatal: production is already updated) -----
log "4. Syncing remote branches..."
git checkout "$DEV_BRANCH"
git push "$ORIGIN_REMOTE" "$DEV_BRANCH"     || warn "Failed to push $DEV_BRANCH to $ORIGIN_REMOTE."
git push "$ORIGIN_REMOTE" "$RELEASE_BRANCH" || warn "Failed to push $RELEASE_BRANCH to $ORIGIN_REMOTE."
# git push "$ORIGIN_GITHUB" "$RELEASE_BRANCH" || warn "Failed to push $RELEASE_BRANCH to $ORIGIN_GITHUB."

# --- 5. Purge Cloudflare cache ---------------------------------------------------
log "5. Cleaning Cloudflare cache..."
if [ -n "$PURGE_URLS" ]; then
    FILES_JSON=$(printf '%s\n' $PURGE_URLS | sed 's/.*/"&"/' | paste -sd, -)
    PAYLOAD="{\"files\":[${FILES_JSON}]}"
else
    PAYLOAD='{"purge_everything":true}'
fi

RESPONSE=$(curl -fsS -X POST "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/purge_cache" \
    -H "Authorization: Bearer ${API_TOKEN}" \
    -H "Content-Type: application/json" \
    --data "$PAYLOAD") || die "Cloudflare request failed (HTTP/network error)."

if ! grep -Eq '"success"[[:space:]]*:[[:space:]]*true' <<<"$RESPONSE"; then
    echo "$RESPONSE" >&2
    die "Cloudflare purge reported failure."
fi

log "--- PWA Build Process Complete! ---"