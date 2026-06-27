#!/usr/bin/env python3
from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import os
from pathlib import Path
import re
import sys
import time
import urllib.error
import urllib.request
import uuid

try:
    import tomllib
except ModuleNotFoundError:  # pragma: no cover - Python < 3.11 fallback
    tomllib = None


DEFAULT_BASE_URL = "http://localhost:3501/v1"
DEFAULT_MODEL = "openai/gpt-image-2"
DEFAULT_SIZE = "1024x1024"
DEFAULT_QUALITY = "medium"
DEFAULT_RESPONSE_FORMAT = "b64_json"
UNUNU_PROVIDER_ID = "ununu-gate"


class UnunuImageError(RuntimeError):
    pass


def main() -> int:
    parser = argparse.ArgumentParser(description="Call Ununu Gate image generation and edit APIs.")
    subparsers = parser.add_subparsers(dest="operation", required=True)

    generate = subparsers.add_parser("generate", help="Create image(s) from text.")
    add_common_options(generate)
    generate.add_argument("--prompt", required=True)

    edit = subparsers.add_parser("edit", help="Edit or use reference image(s).")
    add_common_options(edit)
    edit.add_argument("--prompt", required=True)
    edit.add_argument("--image", action="append", required=True, help="Source/reference image path. Repeat for multiple images.")
    edit.add_argument("--mask", help="Optional mask image path.")

    args = parser.parse_args()

    try:
        provider_config = read_codex_provider_config()
        api_key = resolve_api_key(args.api_key, provider_config)
        base_url = normalize_base_url(resolve_base_url(args.base_url, provider_config))
        output_dir = Path(args.output_dir).expanduser().resolve()
        output_dir.mkdir(parents=True, exist_ok=True)

        if args.operation == "generate":
            response = generate_image(args, base_url, api_key)
        else:
            response = edit_image(args, base_url, api_key)

        result = save_response_outputs(response, output_dir, args.output_prefix, args.operation)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except Exception as exc:
        print(json.dumps(error_payload(exc), ensure_ascii=False, indent=2), file=sys.stderr)
        return 1


def add_common_options(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--base-url", help="OpenAI-compatible base URL. Defaults to UNUNU_GATE_BASE_URL or Codex provider config.")
    parser.add_argument("--api-key", help="API key. Prefer UNUNU_GATE_API_KEY instead of passing secrets on the command line.")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--size", default=DEFAULT_SIZE)
    parser.add_argument("--quality", default=DEFAULT_QUALITY)
    parser.add_argument("--n", type=int, default=1)
    parser.add_argument("--response-format", default=DEFAULT_RESPONSE_FORMAT, choices=["b64_json", "url"])
    parser.add_argument("--output-dir", default="ununu-image-output")
    parser.add_argument("--output-prefix", default="ununu-image")


def read_codex_provider_config() -> dict[str, str]:
    candidates = []
    explicit = os.environ.get("UNUNU_GATE_CODEX_CONFIG")
    if explicit:
        candidates.append(Path(explicit).expanduser())
    codex_home = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")).expanduser()
    candidates.extend([
        codex_home / f"{UNUNU_PROVIDER_ID}.config.toml",
        codex_home / "config.toml",
    ])

    for path in candidates:
        if not path.exists():
            continue
        parsed = parse_codex_toml(path)
        provider = select_provider(parsed)
        if provider:
            return provider
    return {}


def parse_codex_toml(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    if tomllib is not None:
        return tomllib.loads(text)
    return parse_codex_toml_fallback(text)


def parse_codex_toml_fallback(text: str) -> dict:
    result: dict[str, object] = {}
    current_provider: str | None = None
    for raw_line in text.splitlines():
        line = raw_line.split("#", 1)[0].strip()
        if not line:
            continue
        section = re.fullmatch(r"\[model_providers\.([A-Za-z0-9_-]+)\]", line)
        if section:
            current_provider = section.group(1)
            result.setdefault("model_providers", {}).setdefault(current_provider, {})
            continue
        if line.startswith("["):
            current_provider = None
            continue
        match = re.fullmatch(r"([A-Za-z0-9_-]+)\s*=\s*\"(.*)\"", line)
        if not match:
            continue
        key, value = match.group(1), match.group(2)
        if current_provider:
            result.setdefault("model_providers", {}).setdefault(current_provider, {})[key] = value
        else:
            result[key] = value
    return result


def select_provider(config: dict) -> dict[str, str]:
    providers = config.get("model_providers")
    if not isinstance(providers, dict):
        return {}

    if isinstance(providers.get(UNUNU_PROVIDER_ID), dict):
        return providers[UNUNU_PROVIDER_ID]

    provider_id = config.get("model_provider")
    if isinstance(provider_id, str) and isinstance(providers.get(provider_id), dict):
        return providers[provider_id]

    for provider in providers.values():
        if isinstance(provider, dict) and is_ununu_provider(provider):
            return provider
    return {}


def is_ununu_provider(provider: dict) -> bool:
    base_url = str(provider.get("base_url", ""))
    env_key = str(provider.get("env_key", ""))
    return "ununu" in base_url.lower() or env_key == "UNUNU_GATE_API_KEY"


def resolve_api_key(cli_api_key: str | None, provider_config: dict[str, str]) -> str:
    candidates = [
        cli_api_key,
        os.environ.get("UNUNU_GATE_API_KEY"),
    ]
    env_key = provider_config.get("env_key")
    if env_key:
        candidates.append(os.environ.get(str(env_key)))
    candidates.append(provider_config.get("experimental_bearer_token"))
    for value in candidates:
        if value:
            return value
    raise UnunuImageError(
        "Missing API key. Export UNUNU_GATE_API_KEY with the same key used by the Ununu Codex provider."
    )


def resolve_base_url(cli_base_url: str | None, provider_config: dict[str, str]) -> str:
    return (
        cli_base_url
        or os.environ.get("UNUNU_GATE_BASE_URL")
        or str(provider_config.get("base_url") or "")
        or DEFAULT_BASE_URL
    )


def normalize_base_url(base_url: str) -> str:
    base = base_url.rstrip("/")
    if base.endswith("/v1"):
        return base
    return f"{base}/v1"


def api_url(base_url: str, path: str) -> str:
    return f"{base_url}{path}"


def generate_image(args: argparse.Namespace, base_url: str, api_key: str) -> dict:
    payload = {
        "model": args.model,
        "prompt": args.prompt,
        "size": args.size,
        "quality": args.quality,
        "n": args.n,
        "response_format": args.response_format,
    }
    return post_json(api_url(base_url, "/images/generations"), api_key, payload)


def edit_image(args: argparse.Namespace, base_url: str, api_key: str) -> dict:
    files: list[tuple[str, Path]] = []
    for image_path in args.image:
        files.append(("image", require_file(image_path)))
    if args.mask:
        files.append(("mask", require_file(args.mask)))
    fields = {
        "model": args.model,
        "prompt": args.prompt,
        "size": args.size,
        "quality": args.quality,
        "n": str(args.n),
        "response_format": args.response_format,
    }
    return post_multipart(api_url(base_url, "/images/edits"), api_key, fields, files)


def require_file(path: str) -> Path:
    resolved = Path(path).expanduser().resolve()
    if not resolved.is_file():
        raise UnunuImageError(f"Image file not found: {resolved}")
    return resolved


def post_json(url: str, api_key: str, payload: dict) -> dict:
    body = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )
    return send_request(request)


def post_multipart(
    url: str,
    api_key: str,
    fields: dict[str, str],
    files: list[tuple[str, Path]],
) -> dict:
    boundary = f"----ununu-image-{uuid.uuid4().hex}"
    body = build_multipart_body(boundary, fields, files)
    request = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "Accept": "application/json",
        },
    )
    return send_request(request)


def build_multipart_body(boundary: str, fields: dict[str, str], files: list[tuple[str, Path]]) -> bytes:
    chunks: list[bytes] = []
    for name, value in fields.items():
        chunks.extend([
            f"--{boundary}\r\n".encode(),
            f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode(),
            str(value).encode(),
            b"\r\n",
        ])
    for field_name, path in files:
        content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        chunks.extend([
            f"--{boundary}\r\n".encode(),
            f'Content-Disposition: form-data; name="{field_name}"; filename="{path.name}"\r\n'.encode(),
            f"Content-Type: {content_type}\r\n\r\n".encode(),
            path.read_bytes(),
            b"\r\n",
        ])
    chunks.append(f"--{boundary}--\r\n".encode())
    return b"".join(chunks)


def send_request(request: urllib.request.Request) -> dict:
    try:
        with urllib.request.urlopen(request, timeout=300) as response:
            body = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise UnunuImageError(f"HTTP {exc.code}: {body}") from exc
    except urllib.error.URLError as exc:
        raise UnunuImageError(f"Request failed: {exc.reason}") from exc

    try:
        parsed = json.loads(body)
    except json.JSONDecodeError as exc:
        raise UnunuImageError(f"Non-JSON response: {body[:1000]}") from exc
    return parsed


def save_response_outputs(response: dict, output_dir: Path, output_prefix: str, operation: str) -> dict:
    data = response.get("data")
    if not isinstance(data, list):
        raise UnunuImageError(f"Response does not contain data[]: {redact_large_response(response)}")

    saved: list[dict[str, str]] = []
    timestamp = time.strftime("%Y%m%d-%H%M%S")
    for index, item in enumerate(data, start=1):
        if not isinstance(item, dict):
            continue
        stem = f"{output_prefix}-{operation}-{timestamp}-{index}"
        b64_json = item.get("b64_json")
        if isinstance(b64_json, str) and b64_json:
            path = output_dir / f"{stem}.png"
            path.write_bytes(base64.b64decode(b64_json))
            saved.append({
                "path": str(path),
                "revised_prompt": str(item.get("revised_prompt") or ""),
            })
            continue

        url = item.get("url")
        if isinstance(url, str) and url:
            saved.append({
                "url": url,
                "revised_prompt": str(item.get("revised_prompt") or ""),
            })

    if not saved:
        raise UnunuImageError(f"No images found in response: {redact_large_response(response)}")

    return {
        "ok": True,
        "operation": operation,
        "count": len(saved),
        "outputs": saved,
    }


def redact_large_response(value: object) -> str:
    text = json.dumps(value, ensure_ascii=False)
    text = re.sub(r'"b64_json"\s*:\s*"[^"]+"', '"b64_json":"[base64 omitted]"', text)
    return text[:2000]


def error_payload(exc: Exception) -> dict[str, str]:
    return {
        "ok": False,
        "error": str(exc),
    }


if __name__ == "__main__":
    raise SystemExit(main())
