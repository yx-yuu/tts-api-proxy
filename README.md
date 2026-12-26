# TTS API Proxy (Cloudflare Workers)

一个部署在 **Cloudflare Workers** 上的轻量级纯文本转语音（TTS）API 代理，兼容 OpenAI `/v1/audio/speech` 接口风格，无前端页面，开箱即用。

## 一键部署

点击下方按钮可直接将本项目克隆并部署到你的 Cloudflare Workers 账号：

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/YOUR_USERNAME/YOUR_REPO)

> **提示**：上传到你自己的 GitHub 仓库后，请将上方链接中的 `YOUR_USERNAME/YOUR_REPO` 替换为你的实际仓库地址。

---

## 功能特性

- **无服务器部署**：单文件运行于 Cloudflare Workers，零服务器运维成本
- **OpenAI 接口风格**：暴露标准 `POST /v1/audio/speech` 接口，支持 JSON 与 `.txt` 文件上传
- **可选 API Key 鉴权**：配置 `API_KEY` 环境变量即可开启 `Bearer Token` / `x-api-key` 保护
- **长文本自动分块**：超过 1500 字符自动按中英文标点分块、批量限流合成并拼接返回
- **多参数与格式支持**：支持自定义音色、语速、音调、音量、情感风格以及 `mp3` / `opus` / `wav` 输出格式

---

## 其他部署方式

### 1. 使用 Wrangler CLI 本地部署

```bash
# 登录 Cloudflare 账号
npx wrangler login

# 部署到生产环境
npx wrangler deploy
```

### 2. 配置可选鉴权密钥（推荐）

如果不希望公开接口被他人调用，可以设置 `API_KEY` 环境变量（不设置则默认开放访问）：

- **方式 A（命令行）**：

  ```bash
  npx wrangler secret put API_KEY
  ```

- **方式 B（控制台）**：进入 Worker 面板的 **Settings → Variables and Secrets**，添加名为 `API_KEY` 的加密变量并重新部署。

---

## 接口说明

### 1. 健康检查

- **请求**：`GET /` 或 `GET /health`
- **响应**：`{"status":"ok","endpoint":"/v1/audio/speech"}`

### 2. 语音合成

- **请求**：`POST /v1/audio/speech`
- **请求头**：
  - `Content-Type: application/json`（或 `multipart/form-data` 上传 `.txt` 文件）
  - `Authorization: Bearer <API_KEY>`（仅在配置了 `API_KEY` 时必填）

#### JSON 请求参数

| 参数              | 类型   | 必填 | 默认值                 | 说明                                          |
| :---------------- | :----- | :--- | :--------------------- | :-------------------------------------------- |
| `input`           | string | 是   | -                      | 待合成文本（单次上限 40 个分块）              |
| `voice`           | string | 否   | `zh-CN-XiaoxiaoNeural` | 微软 Neural 音色名                            |
| `speed`           | number | 否   | `1.0`                  | 语速倍率（如 `0.75`、`1.25`、`1.5`）          |
| `pitch`           | number | 否   | `0`                    | 音调偏移（单位 `Hz`，如 `-25`、`25`）         |
| `volume`          | number | 否   | `0`                    | 音量偏移比例（如 `0.2` 表示 `+20%`）          |
| `style`           | string | 否   | `general`              | 情感风格（如 `chat`、`newscast`、`cheerful`） |
| `response_format` | string | 否   | `mp3`                  | 支持 `mp3`、`opus`、`wav` 或微软原生格式名    |

---

## 调用示例

### cURL

```bash
curl -X POST "https://你的域名/v1/audio/speech" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer 你的API_KEY" \
  -d '{
    "input": "你好，这是一条通过 Cloudflare Workers 合成的测试语音。",
    "voice": "zh-CN-YunxiNeural",
    "speed": 1.0,
    "pitch": 0,
    "style": "chat",
    "response_format": "mp3"
  }' \
  --output speech.mp3
```

### Python

```python
import requests

response = requests.post(
    "https://你的域名/v1/audio/speech",
    headers={"Authorization": "Bearer 你的API_KEY"},
    json={
        "input": "你好，这是测试文本。",
        "voice": "zh-CN-XiaoxiaoNeural",
        "speed": 1.0,
        "style": "general",
        "response_format": "mp3",
    },
    timeout=60,
)
response.raise_for_status()

with open("speech.mp3", "wb") as f:
    f.write(response.content)
```

---

## 常用音色参考

- `zh-CN-XiaoxiaoNeural`（女声·温柔）
- `zh-CN-YunxiNeural`（男声·清朗）
- `zh-CN-YunyangNeural`（男声·阳光）
- `zh-CN-XiaoyiNeural`（女声·甜美）
- `zh-CN-YunjianNeural`（男声·稳重）
- `en-US-JennyNeural`（美式英语·女声）
- `en-US-GuyNeural`（美式英语·男声）
