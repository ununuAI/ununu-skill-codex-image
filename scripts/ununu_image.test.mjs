import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "ununu_image.mjs");
const MOCK_IMAGE = Buffer.from("ununu-image-contract-test").toString("base64");

test("generation forwards every supported parameter with n fixed to one", async (t) => {
  await withCaptureServer(async ({ baseUrl, requests }) => {
    const outputDir = await tTempDir(t);
    const result = await runCli([
      "generate",
      "--base-url", baseUrl,
      "--model", "openai/gpt-image-2",
      "--prompt", "parameter matrix generation",
      "--background", "opaque",
      "--quality", "high",
      "--size", "1536x1024",
      "--n", "1",
      "--response-format", "b64_json",
      "--output-format", "png",
      "--output-prefix", "matrix",
      "--output-dir", outputDir
    ]);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "/v1/images/generations");
    assert.equal(requests[0].headers.authorization, "Bearer test-key");
    assert.equal(requests[0].headers.accept, "application/json");
    assert.equal(requests[0].headers["content-type"], "application/json");
    assert.deepEqual(JSON.parse(requests[0].body.toString("utf8")), {
      model: "openai/gpt-image-2",
      prompt: "parameter matrix generation",
      background: "opaque",
      size: "1536x1024",
      quality: "high",
      n: 1,
      response_format: "b64_json",
      output_format: "png"
    });

    const output = JSON.parse(result.stdout);
    assert.equal(output.count, 1);
    for (const item of output.outputs) {
      assert.deepEqual(await readFile(item.path), Buffer.from(MOCK_IMAGE, "base64"));
    }
  });
});

test("generation sends every background, quality, and documented size value", async (t) => {
  await withCaptureServer(async ({ baseUrl, requests }) => {
    const outputDir = await tTempDir(t);
    for (const background of ["auto", "opaque"]) {
      const result = await runCli([
        "generate", "--base-url", baseUrl, "--prompt", `background ${background}`,
        "--background", background, "--output-dir", outputDir
      ]);
      assert.equal(result.code, 0, result.stderr);
    }
    for (const quality of ["auto", "low", "medium", "high"]) {
      const result = await runCli([
        "generate", "--base-url", baseUrl, "--prompt", `quality ${quality}`,
        "--quality", quality, "--output-dir", outputDir
      ]);
      assert.equal(result.code, 0, result.stderr);
    }
    for (const size of ["auto", "1024x1024", "1536x1024", "1024x1536", "1280x512", "3840x2160", "2160x3840"]) {
      const result = await runCli([
        "generate", "--base-url", baseUrl, "--prompt", `size ${size}`,
        "--size", size, "--output-dir", outputDir
      ]);
      assert.equal(result.code, 0, result.stderr);
    }

    assert.deepEqual(requests.slice(0, 2).map(jsonBody).map((body) => body.background), [
      "auto", "opaque"
    ]);
    assert.deepEqual(requests.slice(2, 6).map(jsonBody).map((body) => body.quality), [
      "auto", "low", "medium", "high"
    ]);
    assert.deepEqual(requests.slice(6, 13).map(jsonBody).map((body) => body.size), [
      "auto", "1024x1024", "1536x1024", "1024x1536", "1280x512", "3840x2160", "2160x3840"
    ]);
  });
});

test("edit sends every supported parameter and all five repeated image fields", async (t) => {
  await withCaptureServer(async ({ baseUrl, requests }) => {
    const tempDir = await tTempDir(t);
    const images = [];
    for (let index = 0; index < 5; index += 1) {
      const imagePath = path.join(tempDir, `source-${index + 1}.png`);
      await writeFile(imagePath, Buffer.from(`source-${index + 1}`));
      images.push(imagePath);
    }
    const outputDir = path.join(tempDir, "output");
    const args = [
      "edit",
      "--base-url", baseUrl,
      "--model", "openai/gpt-image-2",
      "--prompt", "parameter matrix edit",
      "--background", "opaque",
      "--quality", "medium",
      "--size", "1024x1536",
      "--n", "1",
      "--response-format", "b64_json",
      "--output-format", "png",
      "--output-dir", outputDir
    ];
    for (const imagePath of images) args.push("--image", imagePath);

    const result = await runCli(args);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "/v1/images/edits");
    assert.match(requests[0].headers["content-type"] ?? "", /^multipart\/form-data; boundary=/);
    const body = requests[0].body.toString("latin1");
    assertMultipartText(body, "model", "openai/gpt-image-2");
    assertMultipartText(body, "prompt", "parameter matrix edit");
    assertMultipartText(body, "background", "opaque");
    assertMultipartText(body, "quality", "medium");
    assertMultipartText(body, "size", "1024x1536");
    assertMultipartText(body, "n", "1");
    assertMultipartText(body, "response_format", "b64_json");
    assertMultipartText(body, "output_format", "png");
    assert.equal(body.match(/name="image"; filename="source-\d\.png"/g)?.length, 5);
    assert.equal(JSON.parse(result.stdout).count, 1);
  });
});

test("CLI rejects every invalid or unsupported parameter boundary before HTTP", async (t) => {
  const tempDir = await tTempDir(t);
  const imagePaths = [];
  for (let index = 0; index < 6; index += 1) {
    const imagePath = path.join(tempDir, `${index}.png`);
    await writeFile(imagePath, Buffer.from("image"));
    imagePaths.push(imagePath);
  }
  const invalidCases = [
    [["generate", "--prompt", "x", "--background", "solid"], /--background must be one of/],
    [["generate", "--prompt", "x", "--background", "transparent"], /--background must be one of/],
    [["generate", "--prompt", "x", "--quality", "ultra"], /--quality must be one of/],
    [["generate", "--prompt", "x", "--n", "0"], /--n must be 1/],
    [["generate", "--prompt", "x", "--n", "1.5"], /--n must be 1/],
    [["generate", "--prompt", "x", "--n", "2"], /--n must be 1/],
    [["generate", "--prompt", "x", "--size", "1025x1024"], /--size must be auto or WIDTHxHEIGHT/],
    [["generate", "--prompt", "x", "--size", "512x512"], /--size must be auto or WIDTHxHEIGHT/],
    [["generate", "--prompt", "x", "--size", "3840x3840"], /--size must be auto or WIDTHxHEIGHT/],
    [["generate", "--prompt", "x", "--response-format", "url"], /--response-format must be b64_json/],
    [["generate", "--prompt", "x", "--output-format", "webp"], /--output-format must be png/],
    [["generate", "--model", "openai/gpt-image-2"], /--prompt is required/],
    [["edit", "--prompt", "x"], /--image is required for edit/],
    [["generate", "--prompt", "x", "--unknown", "value"], /Unknown option: --unknown/],
    [["edit", "--prompt", "x", ...imagePaths.flatMap((imagePath) => ["--image", imagePath])], /at most 5 --image values/]
  ];

  for (const [args, expected] of invalidCases) {
    const result = await runCli(args);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, expected);
  }
});

async function withCaptureServer(run) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    requests.push({
      url: request.url,
      headers: request.headers,
      body
    });
    const n = request.headers["content-type"]?.startsWith("application/json")
      ? Number(jsonBody({ body }).n ?? 1)
      : Number(multipartText(body.toString("latin1"), "n") ?? 1);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      created: 1783880000,
      data: Array.from({ length: n }, () => ({ b64_json: MOCK_IMAGE }))
    }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await run({ baseUrl: `http://127.0.0.1:${address.port}/v1`, requests });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: ROOT,
      env: {
        ...process.env,
        UNUNU_GATE_API_KEY: "test-key",
        CODEX_HOME: path.join(os.tmpdir(), "ununu-image-test-empty-codex-home")
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function jsonBody(request) {
  return JSON.parse(request.body.toString("utf8"));
}

function assertMultipartText(body, name, value) {
  assert.equal(multipartText(body, name), value, `multipart field ${name}`);
}

function multipartText(body, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return body.match(new RegExp(`name="${escaped}"\\r\\n\\r\\n([^\\r]*)\\r\\n`))?.[1];
}

async function tTempDir(t) {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "ununu-image-contract-"));
  t.after(async () => rm(tempDir, { recursive: true, force: true }));
  return tempDir;
}
