---
name: ununu-skill-codex-image
description: Generate and edit images from Codex through Ununu Gate. Use when the user asks Codex to create images, generate pictures, edit or inpaint an image, use reference images, turn text into images, or call Ununu/OpenAI-compatible /v1/images/generations and /v1/images/edits instead of Codex hosted image_generation.
---

# Ununu Codex Image

Use this skill to call Ununu Gate image APIs from Codex when Codex's hosted `image_generation` tool is unavailable or when the user explicitly wants Ununu image generation/editing.

## Quick Start

Run the bundled Node.js script. Resolve paths relative to this `SKILL.md`.

```bash
node scripts/ununu_image.mjs generate \
  --prompt "A clean product mockup on a white desk" \
  --output-dir ./ununu-image-output
```

For image edits or reference-image generation:

```bash
node scripts/ununu_image.mjs edit \
  --prompt "Keep the composition, change the product color to matte black" \
  --image /absolute/path/source.png \
  --output-dir ./ununu-image-output
```

After the script finishes, show the generated local image path to the user. In the Codex desktop app, render the image with a Markdown image tag using the absolute path.

## Credentials

Never hardcode, print, or commit API keys.

The script resolves credentials in this order:

1. `--api-key`
2. `UNUNU_GATE_API_KEY`
3. `CODEX_API_KEY`
4. The `env_key` from `~/.codex/ununu-gate.config.toml` or `~/.codex/config.toml`, then that environment variable's value
5. `experimental_bearer_token` from the legacy Codex `ununu-gate` provider config

This means the same `unu-...` key used by Codex API key login can be reused by this image skill.

## Base URL

The script resolves the API base URL in this order:

1. `--base-url`
2. `UNUNU_GATE_BASE_URL`
3. `openai_base_url` from `~/.codex/config.toml`
4. `base_url` from the legacy `ununu-gate` model provider in `~/.codex/ununu-gate.config.toml` or `~/.codex/config.toml`
5. `https://api.ununu.ai/v1`

Use an OpenAI-compatible `/v1` base URL. If the URL omits `/v1`, the script appends it for image endpoints.

## Operation Choice

- Use `generate` for pure text-to-image requests.
- Use `edit` when the user provides one to five source/reference images.
- Use model `openai/gpt-image-2` unless the user names another supported Ununu image model.
- Require Node.js 18+ because the script uses built-in `fetch`, `FormData`, and `Blob`.
- Prefer `response_format=b64_json`; the script saves returned base64 images as PNG files.
- Match the current `gpt-image-2` contract: `background=auto|opaque`, `quality=auto|low|medium|high`, validated `size`, and `n=1`. Size and quality are independent; do not force quality to auto when size is explicit.
- The Codex client type accepts `n`, but the real subscription Images endpoint returned only one output for `n=2`; this skill therefore rejects any `n` other than `1`.
- Image edits accept at most five source images. Do not send `mask`; the current Codex internal Images edit request has no mask field.
- `gpt-image-2` does not support true transparent output. Reject `background=transparent` instead of silently returning an opaque image.
- `response_format` is compatibility-only and must be `b64_json`; `output_format` is compatibility-only and must be `png`.
- If the provider returns an HTTP error, surface the status and response body without rewriting the provider message.

## Install Help

If the user asks how to install this skill into Codex, read `references/install.md`.
