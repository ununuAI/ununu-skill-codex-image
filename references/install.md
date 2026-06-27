# Install Ununu Codex Image Skill

Install into the current Codex home:

```bash
mkdir -p "${CODEX_HOME:-$HOME/.codex}/skills"
git clone https://github.com/ununuAI/ununu-skill-codex-image.git \
  "${CODEX_HOME:-$HOME/.codex}/skills/ununu-skill-codex-image"
```

For local development from this repo:

```bash
mkdir -p "${CODEX_HOME:-$HOME/.codex}/skills"
rsync -a --delete ./ "${CODEX_HOME:-$HOME/.codex}/skills/ununu-skill-codex-image/"
```

Use the same key as the Ununu Codex provider:

```bash
export UNUNU_GATE_API_KEY="unu-..."
```

Optional local override:

```bash
export UNUNU_GATE_BASE_URL="http://localhost:3501/v1"
```

Restart Codex after installing or updating skills.
