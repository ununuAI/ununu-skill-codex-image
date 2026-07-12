#!/usr/bin/env node
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";

const DEFAULT_BASE_URL = "https://api.ununu.ai/v1";
const DEFAULT_MODEL = "openai/gpt-image-2";
const DEFAULT_BACKGROUND = "auto";
const DEFAULT_SIZE = "auto";
const DEFAULT_QUALITY = "auto";
const DEFAULT_RESPONSE_FORMAT = "b64_json";
const DEFAULT_OUTPUT_FORMAT = "png";
const BACKGROUNDS = new Set(["auto", "opaque"]);
const QUALITIES = new Set(["auto", "low", "medium", "high"]);
const MAX_EDIT_IMAGES = 5;
const MIN_PIXELS = 655_360;
const MAX_PIXELS = 8_294_400;
const MAX_EDGE = 3_840;
const UNUNU_PROVIDER_ID = "ununu-gate";

class UnunuImageError extends Error {}

main().catch((error) => {
  console.error(JSON.stringify(errorPayload(error), null, 2));
  process.exit(1);
});

async function main() {
  assertRuntime();
  const args = parseArgs(process.argv.slice(2));
  const providerConfig = await readCodexProviderConfig();
  const apiKey = resolveApiKey(args.apiKey, providerConfig);
  const baseUrl = normalizeBaseUrl(resolveBaseUrl(args.baseUrl, providerConfig));
  const outputDir = path.resolve(expandHome(args.outputDir));
  await mkdir(outputDir, { recursive: true });

  const response = args.operation === "generate"
    ? await generateImage(args, baseUrl, apiKey)
    : await editImage(args, baseUrl, apiKey);
  const result = await saveResponseOutputs(response, outputDir, args.outputPrefix, args.operation);
  console.log(JSON.stringify(result, null, 2));
}

function assertRuntime() {
  if (typeof fetch !== "function" || typeof FormData !== "function" || typeof Blob !== "function") {
    throw new UnunuImageError("Node.js 18+ is required because this script uses built-in fetch/FormData/Blob.");
  }
}

function parseArgs(argv) {
  const operation = argv[0];
  if (operation !== "generate" && operation !== "edit") {
    usage();
  }
  const args = {
    operation,
    baseUrl: undefined,
    apiKey: undefined,
    model: DEFAULT_MODEL,
    background: DEFAULT_BACKGROUND,
    size: DEFAULT_SIZE,
    quality: DEFAULT_QUALITY,
    n: 1,
    responseFormat: DEFAULT_RESPONSE_FORMAT,
    outputFormat: DEFAULT_OUTPUT_FORMAT,
    outputDir: "ununu-image-output",
    outputPrefix: "ununu-image",
    prompt: "",
    images: []
  };

  for (let index = 1; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith("--")) usage(`Unexpected argument: ${item}`);
    const key = item.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) usage(`Missing value for --${key}`);
    index += 1;
    switch (key) {
      case "base-url":
        args.baseUrl = value;
        break;
      case "api-key":
        args.apiKey = value;
        break;
      case "model":
        args.model = value;
        break;
      case "size":
        args.size = parseSize(value);
        break;
      case "background":
        args.background = parseEnum(value, "--background", BACKGROUNDS);
        break;
      case "quality":
        args.quality = parseEnum(value, "--quality", QUALITIES);
        break;
      case "n":
        args.n = parseOutputCount(value, "--n");
        break;
      case "response-format":
        if (value !== "b64_json") usage("--response-format must be b64_json");
        args.responseFormat = value;
        break;
      case "output-format":
        if (value !== "png") usage("--output-format must be png");
        args.outputFormat = value;
        break;
      case "output-dir":
        args.outputDir = value;
        break;
      case "output-prefix":
        args.outputPrefix = value;
        break;
      case "prompt":
        args.prompt = value;
        break;
      case "image":
        args.images.push(value);
        break;
      default:
        usage(`Unknown option: --${key}`);
    }
  }

  if (!args.prompt.trim()) usage("--prompt is required");
  if (args.operation === "edit" && args.images.length === 0) usage("--image is required for edit");
  if (args.images.length > MAX_EDIT_IMAGES) usage(`edit accepts at most ${MAX_EDIT_IMAGES} --image values`);
  return args;
}

function usage(message) {
  if (message) console.error(message);
  console.error(`Usage:
  node scripts/ununu_image.mjs generate --prompt "..." [--output-dir ./out]
  node scripts/ununu_image.mjs edit --prompt "..." --image /absolute/path/source.png [--image /absolute/path/second.png]
`);
  process.exit(1);
}

function parseOutputCount(value, label) {
  const parsed = Number(value);
  if (parsed !== 1) usage(`${label} must be 1 for Codex subscription Images`);
  return parsed;
}

function parseEnum(value, label, allowed) {
  const normalized = value.trim().toLowerCase();
  if (!allowed.has(normalized)) usage(`${label} must be one of ${Array.from(allowed).join(", ")}`);
  return normalized;
}

function parseSize(value) {
  const normalized = value.trim().toLowerCase();
  if (normalized === "auto") return normalized;
  const match = normalized.match(/^(\d+)x(\d+)$/);
  if (!match) usage(sizeError());
  const width = Number(match[1]);
  const height = Number(match[2]);
  const pixels = width * height;
  if (
    width % 16 !== 0 ||
    height % 16 !== 0 ||
    Math.max(width, height) > MAX_EDGE ||
    Math.max(width, height) / Math.min(width, height) > 3 ||
    pixels < MIN_PIXELS ||
    pixels > MAX_PIXELS
  ) usage(sizeError());
  return normalized;
}

function sizeError() {
  return "--size must be auto or WIDTHxHEIGHT with edges divisible by 16, max edge 3840, aspect ratio at most 3:1, and 655360-8294400 total pixels";
}

async function readCodexProviderConfig() {
  const candidates = [];
  if (process.env.UNUNU_GATE_CODEX_CONFIG) candidates.push(expandHome(process.env.UNUNU_GATE_CODEX_CONFIG));
  const codexHome = expandHome(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));
  candidates.push(
    path.join(codexHome, `${UNUNU_PROVIDER_ID}.config.toml`),
    path.join(codexHome, "config.toml")
  );

  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    const parsed = parseCodexToml(await readFile(filePath, "utf8"));
    const provider = selectProvider(parsed);
    if (provider) return provider;
  }
  return {};
}

function parseCodexToml(text) {
  const result = {};
  let currentProvider = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.split("#", 1)[0].trim();
    if (!line) continue;
    const section = line.match(/^\[model_providers\.([A-Za-z0-9_-]+)\]$/);
    if (section) {
      currentProvider = section[1];
      result.model_providers ||= {};
      result.model_providers[currentProvider] ||= {};
      continue;
    }
    if (line.startsWith("[")) {
      currentProvider = null;
      continue;
    }
    const inlineProvider = line.match(/^model_providers\.([A-Za-z0-9_-]+)\s*=\s*\{(.+)\}$/);
    if (inlineProvider) {
      result.model_providers ||= {};
      result.model_providers[inlineProvider[1]] = parseInlineTomlObject(inlineProvider[2]);
      continue;
    }
    const match = line.match(/^([A-Za-z0-9_-]+)\s*=\s*"(.*)"$/);
    if (!match) continue;
    const [, key, value] = match;
    if (currentProvider) {
      result.model_providers ||= {};
      result.model_providers[currentProvider] ||= {};
      result.model_providers[currentProvider][key] = value;
    } else {
      result[key] = value;
    }
  }
  return result;
}

function parseInlineTomlObject(value) {
  const result = {};
  for (const part of value.split(",")) {
    const match = part.trim().match(/^([A-Za-z0-9_-]+)\s*=\s*"(.*)"$/);
    if (match) result[match[1]] = match[2];
  }
  return result;
}

function selectProvider(config) {
  if (typeof config.openai_base_url === "string" && config.openai_base_url.trim()) {
    return { base_url: config.openai_base_url };
  }
  const providers = config.model_providers;
  if (!providers || typeof providers !== "object") return undefined;
  if (providers[UNUNU_PROVIDER_ID]) return providers[UNUNU_PROVIDER_ID];
  if (typeof config.model_provider === "string" && providers[config.model_provider]) return providers[config.model_provider];
  return Object.values(providers).find((provider) => isUnunuProvider(provider));
}

function isUnunuProvider(provider) {
  if (!provider || typeof provider !== "object") return false;
  const baseUrl = String(provider.base_url || "").toLowerCase();
  const envKey = String(provider.env_key || "");
  return baseUrl.includes("ununu") || envKey === "UNUNU_GATE_API_KEY";
}

function resolveApiKey(cliApiKey, providerConfig) {
  const candidates = [
    cliApiKey,
    process.env.UNUNU_GATE_API_KEY,
    process.env.CODEX_API_KEY,
    providerConfig.env_key ? process.env[String(providerConfig.env_key)] : undefined,
    providerConfig.experimental_bearer_token
  ];
  const value = candidates.find((candidate) => typeof candidate === "string" && candidate.trim());
  if (!value) {
    throw new UnunuImageError("Missing API key. Export UNUNU_GATE_API_KEY or CODEX_API_KEY with the same unu-key used by Codex API key login.");
  }
  return value;
}

function resolveBaseUrl(cliBaseUrl, providerConfig) {
  return cliBaseUrl || process.env.UNUNU_GATE_BASE_URL || providerConfig.base_url || DEFAULT_BASE_URL;
}

function normalizeBaseUrl(value) {
  const base = String(value).replace(/\/+$/, "");
  return base.endsWith("/v1") ? base : `${base}/v1`;
}

async function generateImage(args, baseUrl, apiKey) {
  const payload = {
    model: args.model,
    prompt: args.prompt,
    background: args.background,
    size: args.size,
    quality: args.quality,
    n: args.n,
    response_format: args.responseFormat,
    output_format: args.outputFormat
  };
  return postJson(`${baseUrl}/images/generations`, apiKey, payload);
}

async function editImage(args, baseUrl, apiKey) {
  const form = new FormData();
  form.append("model", args.model);
  form.append("prompt", args.prompt);
  form.append("background", args.background);
  form.append("size", args.size);
  form.append("quality", args.quality);
  form.append("n", String(args.n));
  form.append("response_format", args.responseFormat);
  form.append("output_format", args.outputFormat);
  for (const imagePath of args.images) {
    await appendFile(form, "image", imagePath);
  }
  return sendRequest(`${baseUrl}/images/edits`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    body: form
  });
}

async function appendFile(form, fieldName, filePath) {
  const resolved = path.resolve(expandHome(filePath));
  const info = await stat(resolved).catch(() => undefined);
  if (!info?.isFile()) throw new UnunuImageError(`Image file not found: ${resolved}`);
  const buffer = await readFile(resolved);
  const blob = new Blob([buffer], { type: mimeTypeForPath(resolved) });
  form.append(fieldName, blob, path.basename(resolved));
}

async function postJson(url, apiKey, payload) {
  return sendRequest(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify(payload)
  });
}

async function sendRequest(url, init) {
  const response = await fetch(url, init);
  const text = await response.text();
  if (!response.ok) throw new UnunuImageError(`HTTP ${response.status}: ${text}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new UnunuImageError(`Response is not JSON: ${text.slice(0, 500)}`);
  }
}

async function saveResponseOutputs(response, outputDir, outputPrefix, operation) {
  const data = Array.isArray(response?.data) ? response.data : [];
  const timestamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "");
  const outputs = [];
  for (let index = 0; index < data.length; index += 1) {
    const item = data[index] || {};
    const b64 = item.b64_json;
    if (typeof b64 === "string" && b64.trim()) {
      const filePath = path.join(outputDir, `${outputPrefix}-${operation}-${timestamp}-${index + 1}.png`);
      await writeFile(filePath, Buffer.from(b64, "base64"));
      outputs.push({
        path: filePath,
        revised_prompt: item.revised_prompt
      });
      continue;
    }
    if (typeof item.url === "string" && item.url.trim()) {
      outputs.push({
        url: item.url,
        revised_prompt: item.revised_prompt
      });
      continue;
    }
    outputs.push({ raw: item });
  }
  return { ok: true, operation, count: outputs.length, outputs };
}

function mimeTypeForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "application/octet-stream";
}

function expandHome(value) {
  if (!value) return value;
  return value === "~" || value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value;
}

function errorPayload(error) {
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error)
  };
}
