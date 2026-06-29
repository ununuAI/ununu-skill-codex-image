# Ununu Codex Image Skill

让 Codex 通过 Ununu Gate 调用图片生成和图片编辑接口。

这个 skill 适合在 Codex 官方自定义 provider 不能直接使用 hosted `image_generation` 工具时使用。它会调用 Ununu 的 OpenAI 兼容图片接口：

- `POST /v1/images/generations`
- `POST /v1/images/edits`

默认模型是 `openai/gpt-image-2`。

运行脚本需要 Node.js 18+，使用内置 `fetch`、`FormData` 和 `Blob`，不需要额外 npm 依赖。

## 安装到 Codex

Linux / macOS:

```bash
mkdir -p "${CODEX_HOME:-$HOME/.codex}/skills"
git clone https://github.com/ununuAI/ununu-skill-codex-image.git \
  "${CODEX_HOME:-$HOME/.codex}/skills/ununu-skill-codex-image"
```

如果已经安装过，更新即可：

```bash
cd "${CODEX_HOME:-$HOME/.codex}/skills/ununu-skill-codex-image"
git pull
```

安装或更新后，重新打开 Codex。

## 配置 Key

推荐复用你当前 Codex 接入 Ununu Gate 的同一个 key。

```bash
export UNUNU_GATE_API_KEY="unu-..."
```

默认 Base URL 是正式 API：

```bash
export UNUNU_GATE_BASE_URL="https://api.ununu.ai/v1"
```

本地开发时才覆盖成本地 Gate：

```bash
export UNUNU_GATE_BASE_URL="http://localhost:3501/v1"
```

如果你的 Codex 用 API key 登录，也可以在单次执行环境里复用 `CODEX_API_KEY`。如果你的旧 Codex provider 使用 `env_key = "UNUNU_GATE_API_KEY"`，这个 skill 也会继续复用同一个环境变量。

脚本还会尝试读取 Codex 配置里的 Ununu provider：

- `${CODEX_HOME:-$HOME/.codex}/ununu-gate.config.toml`
- `${CODEX_HOME:-$HOME/.codex}/config.toml`

支持读取新配置里的 `openai_base_url`，也兼容旧配置里的 `base_url`、`env_key`、`experimental_bearer_token`。

不要把真实 key 提交到仓库。

## 在 Codex 里使用

安装后，直接在 Codex 里说：

```text
使用 $ununu-skill-codex-image 生成一张白底黑字 UNUNU 的测试图。
```

或者：

```text
使用 $ununu-skill-codex-image 根据 /path/to/source.png 编辑图片，把背景改成纯白。
```

Codex 会读取 `SKILL.md`，然后调用 `scripts/ununu_image.mjs`。

## 命令行测试

进入 skill 目录：

```bash
cd "${CODEX_HOME:-$HOME/.codex}/skills/ununu-skill-codex-image"
```

生成图片：

```bash
node scripts/ununu_image.mjs generate \
  --prompt "A clean black UNUNU wordmark on a white background" \
  --output-dir ./ununu-image-output
```

编辑或参考图片：

```bash
node scripts/ununu_image.mjs edit \
  --prompt "Keep the subject, change the background to pure white" \
  --image /absolute/path/source.png \
  --output-dir ./ununu-image-output
```

成功后脚本会输出本地图片路径，例如：

```json
{
  "ok": true,
  "operation": "generate",
  "count": 1,
  "outputs": [
    {
      "path": "/absolute/path/ununu-image-output/ununu-image-generate-20260627-181058-1.png"
    }
  ]
}
```

## 常用参数

```bash
node scripts/ununu_image.mjs generate \
  --model openai/gpt-image-2 \
  --prompt "..." \
  --size 1024x1024 \
  --quality medium \
  --n 1 \
  --output-dir ./ununu-image-output
```

可用参数：

- `--model`：默认 `openai/gpt-image-2`
- `--size`：默认 `1024x1024`
- `--quality`：默认 `medium`
- `--n`：默认 `1`
- `--response-format`：默认 `b64_json`
- `--base-url`：覆盖 `UNUNU_GATE_BASE_URL`
- `--api-key`：覆盖 `UNUNU_GATE_API_KEY`，不推荐在命令行明文传 key

## 错误处理

如果上游或 Ununu Gate 返回错误，脚本会原样显示 HTTP 状态和响应 body，方便定位：

```json
{
  "ok": false,
  "error": "HTTP 404: {\"error\":{\"code\":\"model_not_available\"}}"
}
```

## 本仓库结构

```text
ununu-skill-codex-image/
├── SKILL.md
├── agents/openai.yaml
├── scripts/ununu_image.mjs
├── scripts/install_to_codex.sh
└── references/install.md
```

`SKILL.md` 是 Codex 运行时读取的核心说明；`README.md` 是 GitHub 首页和人工安装说明。
