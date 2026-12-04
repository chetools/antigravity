#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE="origin"
BRANCH="gh-pages"
BASE_PREFIX="/antigravity"
SKIP_TESTS=0
NO_PUSH=0
ONLY_TARGETS=()

usage() {
  cat <<'EOF'
Usage: scripts/deploy-gh-pages.sh [options]

Builds static assets directly onto an orphan GitHub Pages branch (without GitHub Actions).

Options:
  --only <target>       Deploy only specific targets (repeatable):
                        "hub" (or "site") for site/, or any app directory name
                        (e.g. "clickcut", "liquid-level-estimator").
                        Preserves all other directories already on gh-pages.
  --skip-tests          Skip running npm test before building apps.
  --no-push             Create/update the local gh-pages branch commit without pushing.
  --remote <name>       Git remote name (default: origin).
  --branch <name>       Target pages branch name (default: gh-pages).
  --base-prefix <path>  URL base path prefix for apps (default: /antigravity).
  -h, --help            Show this help message.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --only)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Error: --only requires a target name." >&2
        exit 1
      fi
      ONLY_TARGETS+=("${2%/}")
      shift 2
      ;;
    --skip-tests)
      SKIP_TESTS=1
      shift
      ;;
    --no-push)
      NO_PUSH=1
      shift
      ;;
    --remote)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Error: --remote requires a value." >&2
        exit 1
      fi
      REMOTE="$2"
      shift 2
      ;;
    --branch)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Error: --branch requires a value." >&2
        exit 1
      fi
      BRANCH="$2"
      shift 2
      ;;
    --base-prefix)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Error: --base-prefix requires a value." >&2
        exit 1
      fi
      BASE_PREFIX="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown option '$1'" >&2
      usage >&2
      exit 1
      ;;
  esac
done

BASE_PREFIX="${BASE_PREFIX%/}"

discover_apps() {
  local d name
  for d in "$REPO_ROOT"/*/; do
    [[ -d "$d" ]] || continue
    name="$(basename "$d")"
    case "$name" in
      .git|node_modules|site|scripts) continue ;;
    esac
    if [[ -f "$d/package.json" ]] && compgen -G "$d/vite.config.*" >/dev/null; then
      printf '%s\n' "$name"
    fi
  done | LC_ALL=C sort
}

TMP_DIR="$(mktemp -d)"
STAGE_DIR="$TMP_DIR/stage"
mkdir -p "$STAGE_DIR"
trap 'rm -rf "$TMP_DIR"' EXIT

build_app() {
  local app="$1"
  local app_dir="$REPO_ROOT/$app"
  local stage_dest="$STAGE_DIR/$app"

  if [[ ! -d "$app_dir" || ! -f "$app_dir/package.json" ]]; then
    echo "Error: unknown app target '$app' (missing $app_dir/package.json)." >&2
    exit 1
  fi

  echo "==> Building $app (VITE_BASE_PATH=${BASE_PREFIX}/${app}/)"
  (
    cd "$app_dir"
    if [[ ! -d node_modules ]]; then
      if [[ -f package-lock.json ]]; then
        npm ci
      else
        npm install
      fi
    fi
    if [[ "$SKIP_TESTS" -eq 0 ]] && node -e "const p=require('./package.json'); process.exit(p.scripts && p.scripts.test ? 0 : 1)"; then
      npm test
    fi
    VITE_BASE_PATH="${BASE_PREFIX}/${app}/" npm run build
  )

  if [[ ! -d "$app_dir/dist" ]]; then
    echo "Error: build for '$app' did not produce $app_dir/dist" >&2
    exit 1
  fi

  rm -rf "$stage_dest"
  mkdir -p "$stage_dest"
  cp -r "$app_dir/dist/." "$stage_dest/"
}

if [[ ${#ONLY_TARGETS[@]} -gt 0 ]]; then
  echo "==> Fetching existing ${REMOTE}/${BRANCH} snapshot to preserve untouched apps..."
  git -C "$REPO_ROOT" fetch "$REMOTE" "+refs/heads/${BRANCH}:refs/remotes/${REMOTE}/${BRANCH}" 2>/dev/null || true
  if git -C "$REPO_ROOT" show-ref --verify --quiet "refs/remotes/${REMOTE}/${BRANCH}"; then
    git -C "$REPO_ROOT" archive "refs/remotes/${REMOTE}/${BRANCH}" | tar -x -C "$STAGE_DIR"
  elif git -C "$REPO_ROOT" show-ref --verify --quiet "refs/heads/${BRANCH}"; then
    git -C "$REPO_ROOT" archive "refs/heads/${BRANCH}" | tar -x -C "$STAGE_DIR"
  fi
  touch "$STAGE_DIR/.nojekyll"

  PROCESSED=""
  TARGETS_LABEL=""
  for target in "${ONLY_TARGETS[@]}"; do
    normalized="$target"
    if [[ "$normalized" == "site" ]]; then
      normalized="hub"
    fi
    if [[ " $PROCESSED " == *" $normalized "* ]]; then
      continue
    fi
    PROCESSED="$PROCESSED $normalized"
    TARGETS_LABEL="${TARGETS_LABEL:+${TARGETS_LABEL},}${normalized}"

    if [[ "$normalized" == "hub" ]]; then
      echo "==> Updating root hub files from site/"
      cp -r "$REPO_ROOT/site/." "$STAGE_DIR/"
    else
      build_app "$normalized"
    fi
  done
  MODE_LABEL="only:${TARGETS_LABEL}"
else
  echo "==> Staging full rebuild from site/ and discovered apps..."
  cp -r "$REPO_ROOT/site/." "$STAGE_DIR/"
  touch "$STAGE_DIR/.nojekyll"

  mapfile -t APPS < <(discover_apps)
  if [[ ${#APPS[@]} -eq 0 ]]; then
    echo "Warning: no Vite app directories found under $REPO_ROOT" >&2
  fi
  for app in "${APPS[@]}"; do
    build_app "$app"
  done
  MODE_LABEL="full"
fi

rm -f "$TMP_DIR/index"
GIT_DIR="$REPO_ROOT/.git" GIT_INDEX_FILE="$TMP_DIR/index" GIT_WORK_TREE="$STAGE_DIR" git add -A -f
TREE_SHA="$(GIT_DIR="$REPO_ROOT/.git" GIT_INDEX_FILE="$TMP_DIR/index" git write-tree)"
SOURCE_SHA="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo 'local')"
COMMIT_MSG="deploy: ${SOURCE_SHA} (${MODE_LABEL})"
NEW_COMMIT="$(GIT_DIR="$REPO_ROOT/.git" git commit-tree "$TREE_SHA" -m "$COMMIT_MSG")"
git -C "$REPO_ROOT" update-ref "refs/heads/${BRANCH}" "$NEW_COMMIT"

echo "==> Created orphan ${BRANCH} commit: ${NEW_COMMIT:0:7} (${COMMIT_MSG})"
echo "==> Top-level staged entries:"
ls -1A "$STAGE_DIR" | sed 's/^/    - /'

if [[ "$NO_PUSH" -eq 0 ]]; then
  echo "==> Pushing ${BRANCH} to ${REMOTE}..."
  git -C "$REPO_ROOT" push --force "$REMOTE" "refs/heads/${BRANCH}:refs/heads/${BRANCH}"
  echo "==> Published to https://chetools.github.io${BASE_PREFIX}/"
else
  echo "==> Dry run (--no-push): local branch '${BRANCH}' updated; nothing pushed to ${REMOTE}."
fi
