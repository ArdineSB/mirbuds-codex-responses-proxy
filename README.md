# Chat Responses Proxy

Bridge lokal/server kecil buat nerjemahin request OpenAI-style `chat/completions` ke upstream yang cuma expose `responses`.

Use case utama:
- Kilo
- Continue
- OpenCode
- OpenClaw
- client lain yang maunya `chat/completions`
- upstream provider yang ternyata cuma jalan di `responses`

## Kenapa project ini ada

Sebagian app AI coding assistant masih pakai surface API:
- `POST /v1/chat/completions`

Tapi provider Codex-style tertentu, termasuk setup upstream ini, justru expect:
- `POST /responses`

Proxy ini jadi adapter di tengah:

```text
Client (Kilo/OpenClaw/Continue)
  -> /v1/chat/completions
Proxy ini
  -> /responses
Upstream provider
```

## Features

- Support `POST /v1/chat/completions`
- Support `POST /chat/completions`
- Support `GET /v1/models`
- Support `GET /healthz`
- Convert multi-turn chat history
- Convert function tools / tool calls
- Convert tool outputs balik ke Responses API format
- Support streaming output ke format `chat.completion.chunk`

## Limitations

- Streaming ke downstream disintesis dari hasil final upstream, bukan token passthrough mentah
- Fokus untuk text + tool calling
- Belum ditujukan untuk audio / multimodal edge cases yang kompleks

## Requirements

- Node.js 20+

## Quick Start

```bash
cd /home/nidra/chat-responses-proxy
cp .env.example .env
node server.mjs
```

Atau langsung:

```bash
cd /home/nidra/chat-responses-proxy
CODEX_API_KEY=sk-... node server.mjs
```

## Environment Variables

- `CODEX_API_KEY`: bearer token ke upstream
- `UPSTREAM_BASE_URL`: default `https://gpt4.mirbuds.com/codex`
- `DEFAULT_MODEL`: default `gpt-5.4`
- `SUPPORTED_MODELS`: comma-separated model list untuk endpoint `/v1/models`
- `HOST`: default `127.0.0.1`
- `PORT`: default `8787`
- `DEBUG_PROXY`: set `1` buat log payload upstream

## Endpoints

- `GET /healthz`
- `GET /v1/models`
- `POST /v1/chat/completions`
- `POST /chat/completions`

## Example Request

```bash
curl -X POST http://127.0.0.1:8787/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $CODEX_API_KEY" \
  -d '{
    "model": "gpt-5.4",
    "messages": [
      { "role": "user", "content": "Reply with exactly OK" }
    ]
  }'
```

## Example Response

```json
{
  "id": "resp_...",
  "object": "chat.completion",
  "created": 1775743894,
  "model": "gpt-5.4",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "OK"
      },
      "finish_reason": "stop"
    }
  ]
}
```

## Kilo Example

Set provider base URL ke:

```text
http://127.0.0.1:8787/v1
```

Dengan model:

```text
gpt-5.4
```

## OpenClaw Example

Untuk custom provider OpenClaw, arahkan ke proxy ini, bukan langsung ke upstream `responses`.

Contoh:

```json
{
  "models": {
    "providers": {
      "mirbuds": {
        "baseUrl": "http://127.0.0.1:8787/v1",
        "apiKey": "${CODEX_API_KEY}",
        "api": "openai-completions",
        "models": [
          {
            "id": "gpt-5.4",
            "name": "GPT-5.4 (Mirbuds)"
          }
        ]
      }
    }
  }
}
```

## Docker

Build:

```bash
docker build -t chat-responses-proxy .
```

Run:

```bash
docker run --rm -p 8787:8787 \
  -e CODEX_API_KEY=sk-... \
  -e UPSTREAM_BASE_URL=https://gpt4.mirbuds.com/codex \
  chat-responses-proxy
```

## systemd

Lihat contoh service:

```text
systemd/chat-responses-proxy.service.example
```

## Project Structure

```text
chat-responses-proxy/
├── .env.example
├── .gitignore
├── Dockerfile
├── README.md
├── package.json
├── server.mjs
└── systemd/
    └── chat-responses-proxy.service.example
```

## Publish to GitHub

Project ini sudah rapi untuk dipush ke GitHub. Tinggal:

```bash
git init
git add .
git commit -m "Initial chat-responses proxy"
```

Lalu push ke repo tujuan.
