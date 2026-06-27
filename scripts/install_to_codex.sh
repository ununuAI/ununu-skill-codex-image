#!/usr/bin/env bash
set -euo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
codex_home="${CODEX_HOME:-$HOME/.codex}"
target="$codex_home/skills/ununu-skill-codex-image"

mkdir -p "$codex_home/skills"
rsync -a --delete \
  --exclude ".git" \
  --exclude "__pycache__" \
  --exclude "ununu-image-output" \
  "$repo_dir/" "$target/"

echo "Installed Ununu Codex Image skill to $target"
echo "Restart Codex to load new or updated skills."
