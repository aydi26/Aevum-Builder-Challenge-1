#!/usr/bin/env bash
#
# Vercel "Ignored Build Step" for this monorepo.
#
# THE EXIT CODE IS INVERTED — read this before changing anything:
#
#   exit 0  ->  SKIP the build  ("ignore this commit")
#   exit 1  ->  RUN  the build
#
# That is Vercel's contract, not ours, and it is the opposite of every other
# script in the repo. Getting it backwards means either never deploying or
# always deploying, and both look like the script "working".
#
# Scope note: `ignoreCommand` only runs for builds Vercel itself initiates.
# This project sets `git.deploymentEnabled: false`, so for ordinary pushes this
# script never executes — the real gate is the `changes` job in
# .github/workflows/deploy.yml. It still fires when somebody clicks Redeploy in
# the dashboard, which is exactly when a cheap guard is worth having.
set -uo pipefail

# Vercel runs this from the project's Root Directory, which is `app/`. Every
# path below is relative to the repository root, so move there first.
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

# Anything that can change the built output. Touching only contracts/, docs/ or
# the README cannot, so those commits are skipped.
watched=(app packages pnpm-lock.yaml pnpm-workspace.yaml package.json)

# VERCEL_GIT_PREVIOUS_SHA is the last commit Vercel built for this project. It
# is empty on the first build of a project or branch, hence the fallback.
base="${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}"

# Vercel clones with `--depth=10`, so the base commit is frequently absent from
# the local object store (and `HEAD^` does not exist at all for a root commit).
# When we cannot compute a diff we BUILD. A missing object is ignorance, not
# evidence of "nothing changed", and silently skipping a deploy is the one
# failure mode nobody notices.
if ! git cat-file -e "${base}^{commit}" 2>/dev/null; then
  echo "ignore-build: base commit '${base}' is not in this shallow clone — building to be safe."
  exit 1
fi

git diff --quiet "$base" HEAD -- "${watched[@]}"
status=$?

case "$status" in
  0)
    echo "ignore-build: no deployable path changed between ${base} and HEAD — skipping."
    printf 'ignore-build: watched paths: %s\n' "${watched[*]}"
    exit 0
    ;;
  1)
    echo "ignore-build: deployable paths changed between ${base} and HEAD — building:"
    git diff --name-only "$base" HEAD -- "${watched[@]}" | sed 's/^/  /'
    exit 1
    ;;
  *)
    echo "ignore-build: 'git diff' failed with status ${status} — building to be safe."
    exit 1
    ;;
esac
