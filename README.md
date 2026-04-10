# Mirbuds Codex Responses Proxy

![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)
![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![API Bridge](https://img.shields.io/badge/bridge-chat--completions%20to%20responses-orange)
![Status](https://img.shields.io/badge/status-working-success)

A lightweight compatibility bridge that translates OpenAI-style Chat Completions requests into the Responses API format required by Codex-style upstream providers.

This project is intended for clients such as Kilo, Continue, OpenCode, and OpenClaw when they expect `POST /v1/chat/completions`, while the upstream provider only supports `POST /responses`.

## Why This Exists

Many AI coding clients still assume an OpenAI-compatible Chat Completions surface:

- `POST /v1/chat/completions`

Some Codex-style providers, including the Mirbuds upstream used for this project, expose a Responses API surface instead:

- `POST /responses`

This proxy acts as a translation layer between the two interfaces.

## Features

- Supports `POST /v1/chat/completions`
- Supports `POST /chat/completions`
- Supports `GET /v1/models`
- Supports `GET /healthz`
- Converts multi-turn chat history
- Converts function tools and tool calls
- Converts tool outputs back into Responses API format
- Supports streaming output in `chat.completion.chunk` format

## Architecture

```mermaid
flowchart LR
    A[Client App<br/>Kilo / Continue / OpenCode / OpenClaw] -->|POST /v1/chat/completions| B[Mirbuds Codex Responses Proxy]
    B -->|POST /responses| C[Mirbuds Codex Upstream]
```

## Request Flow

```mermaid
sequenceDiagram
    participant Client as Client App
    participant Proxy as Local Proxy
    participant Upstream as Mirbuds Codex

    Client->>Proxy: POST /v1/chat/completions
    Proxy->>Proxy: Convert messages and tools into Responses API format
    Proxy->>Upstream: POST /responses
    Upstream-->>Proxy: Responses API output
    Proxy->>Proxy: Convert output into chat.completion format
    Proxy-->>Client: chat.completion or streamed chunks
```

## Visual Overview

### Architecture Diagram

![Architecture Diagram](docs/images/architecture.png)

### Request / Response Example

![Request Response Example](docs/images/request-response.png)

## Requirements

- Node.js 20 or newer

## Project Structure

```text
mirbuds-codex-responses-proxy/
├── .env.example
├── .gitignore
├── Dockerfile
├── LICENSE
├── README.md
├── docker-compose.yml
├── package.json
├── server.mjs
└── systemd/
    └── chat-responses-proxy.service.example
```

## Quick Start

```bash
cd /home/nidra/chat-responses-proxy
cp .env.example .env
node server.mjs
```

Or run it directly:

```bash
cd /home/nidra/chat-responses-proxy
CODEX_API_KEY=sk-... node server.mjs
```

## Environment Variables

- `CODEX_API_KEY`: bearer token for the upstream provider
- `UPSTREAM_BASE_URL`: defaults to `https://gpt4.mirbuds.com/codex`
- `DEFAULT_MODEL`: defaults to `gpt-5.4`
- `SUPPORTED_MODELS`: comma-separated model list exposed by `/v1/models`
- `HOST`: defaults to `127.0.0.1`
- `PORT`: defaults to `8787`
- `DEBUG_PROXY`: set to `1` to log upstream payloads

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

Set the provider base URL to:

```text
http://127.0.0.1:8787/v1
```

Use the following model:

```text
gpt-5.4
```

## OpenClaw Example

For OpenClaw custom providers, point the client to this proxy rather than directly to the upstream Responses API.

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

Build the image:

```bash
docker build -t mirbuds-codex-responses-proxy .
```

Run the container:

```bash
docker run --rm -p 8787:8787 \
  -e CODEX_API_KEY=sk-... \
  -e UPSTREAM_BASE_URL=https://gpt4.mirbuds.com/codex \
  mirbuds-codex-responses-proxy
```

## Docker Compose

Start with Docker Compose:

```bash
docker compose up -d
```

Example `docker-compose.yml`:

```yaml
services:
  mirbuds-codex-responses-proxy:
    build: .
    container_name: mirbuds-codex-responses-proxy
    restart: unless-stopped
    ports:
      - "8787:8787"
    environment:
      CODEX_API_KEY: ${CODEX_API_KEY}
      UPSTREAM_BASE_URL: ${UPSTREAM_BASE_URL:-https://gpt4.mirbuds.com/codex}
      DEFAULT_MODEL: ${DEFAULT_MODEL:-gpt-5.4}
      SUPPORTED_MODELS: ${SUPPORTED_MODELS:-gpt-5.4}
      HOST: 0.0.0.0
      PORT: 8787
```

## systemd

An example service file is provided at:

```text
systemd/chat-responses-proxy.service.example
```

## Limitations

- Downstream streaming is synthesized from the final upstream response rather than passed through token-by-token
- The primary focus is text and function calling
- Audio and advanced multimodal edge cases are not the current target

## Publishing Notes

This repository is structured to be easy to publish, deploy, and adapt for self-hosted environments.

## Future Integrations

Planned follow-up integrations include:

- OpenClaw
- Continue
- OpenCode

These are intentionally left for a later step.
