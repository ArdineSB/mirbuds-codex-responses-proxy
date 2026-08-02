# Mirbuds Codex Responses Proxy

Lightweight bridge for apps that speak OpenAI-style Chat Completions but need to talk to a Codex-style upstream that only exposes the Responses API.

This repo is useful for clients like OpenClaw, Continue, Kilo, or OpenCode when they expect:

`POST /v1/chat/completions`

but the upstream only supports:

`POST /responses`

## What It Does

- Accepts `POST /v1/chat/completions`
- Accepts `POST /chat/completions`
- Exposes `GET /v1/models`
- Exposes `GET /healthz`
- Converts chat history into Responses API input
- Maps tools and tool calls between formats
- Supports normal responses and streaming responses
- Includes an interactive TUI for API key, model, and reasoning configuration

## Requirements

- Node.js 20+
- A valid `CODEX_API_KEY`

## Files

- `server.mjs`: proxy server
- `start-proxy.ps1`: runs the proxy in the current PowerShell session
- `start-proxy-background.ps1`: starts the proxy in the background and writes logs
- `.env.example`: environment template

## Quick Start

1. Copy `.env.example` to `.env`
2. Fill in `CODEX_API_KEY`
3. Start the proxy

PowerShell:

```powershell
cd C:\path\to\mirbuds-codex-responses-proxy
Copy-Item .env.example .env
powershell -ExecutionPolicy Bypass -File .\start-proxy.ps1
```

If you prefer to run it directly with Node:

```powershell
cd C:\path\to\mirbuds-codex-responses-proxy
$env:CODEX_API_KEY="sk-..."
node .\server.mjs
```

## Environment Variables

- `CODEX_API_KEY`: bearer token for the upstream provider
- `UPSTREAM_BASE_URL`: defaults to `https://gpt4.mirbuds.com/codex`
- `DEFAULT_MODEL`: defaults to `gpt-5.4`
- `DEFAULT_REASONING_EFFORT`: defaults to `medium`; use `low`, `medium`, `high`, or `xhigh`
- `SUPPORTED_MODELS`: comma-separated models exposed by `/v1/models`
- `HOST`: defaults to `127.0.0.1`
- `PORT`: defaults to `8787`
- `DEBUG_PROXY`: set to `1` for debug logging

## Endpoints

- `GET /healthz`
- `GET /v1/models`
- `POST /v1/chat/completions`
- `POST /chat/completions`

## TUI

Run the interactive configuration screen:

```powershell
npm run tui
```

The TUI can set the API key, check the candidate model IDs against the upstream
`/models` endpoint, select a default model, select a default reasoning level,
start the proxy in the background, test it, and stop it. Reasoning is selected
by number: `1=low`, `2=medium`, `3=high`, `4=xhigh`. The key is passed to the child process through the
`CODEX_API_KEY` environment variable and is not written to disk.

The main menu is:

```text
1. Set API key
2. Verify model names
3. Select model
4. Select reasoning
5. Start proxy in background
6. Test proxy
7. Stop proxy
8. Exit
```

Starting the proxy asks for the proxy type. The available type is currently
`1. OpenAI style (Chat Completions)`. It keeps the TUI open while the proxy
runs as a detached background process and stores its process ID in `proxy.pid`.
Use menu item 7 before starting another instance.

The initial candidate IDs are:

- `gpt-5.5`
- `gpt-5.6-luna`
- `gpt-5.6-terra`
- `gpt-5.6-sol`

These are only candidates until the TUI verifies them against the upstream.
If Cursor sends `model` or `reasoning_effort` in a request, those request values
override the TUI defaults. This means you can keep Cursor pointed at the local
proxy and change either setting from Cursor when its integration exposes those
fields; otherwise use the TUI default.

The current proxy type is `OpenAI style`. When the proxy is running, configure
an app with:

- Base URL: `http://127.0.0.1:8787/v1`
- API: `openai-completions`
- API key: the key configured in the TUI

Model IDs to enter in apps use the `mirbuds/` prefix:

- `mirbuds/gpt-5.5`
- `mirbuds/gpt-5.6-luna`
- `mirbuds/gpt-5.6-terra`
- `mirbuds/gpt-5.6-sol`

The proxy removes this prefix before forwarding the model ID upstream.

Runtime logs are written to `proxy.log`. Background process stdout and stderr
are also captured in `proxy.stdout.log` and `proxy.stderr.log`.

For Hermes or Cursor, use the OpenAI-compatible settings shown by the TUI:

```text
Base URL: http://127.0.0.1:8787/v1
API: openai-completions
Model: mirbuds/gpt-5.6-luna
```

The proxy accepts both streaming and non-streaming Chat Completions requests.
Streaming requests are forwarded to the upstream Responses API incrementally,
which avoids buffering large responses before returning them to the client.

If an app reports `connection error`, check that the process is running and
inspect `proxy.log`. `upstream_response` with status `504` means the upstream
timed out. `upstream_stream_error` or `upstream_read_error` means the upstream
closed the connection while sending its response; the proxy remains alive and
records the model, reasoning level, duration, and socket error.

## Smoke Test

Health check:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/healthz
```

Basic completion:

```powershell
$body = @{
  model = "gpt-5.4"
  messages = @(
    @{ role = "user"; content = "Reply with exactly OK" }
  )
} | ConvertTo-Json -Depth 10

Invoke-RestMethod `
  -Method Post `
  -Uri http://127.0.0.1:8787/v1/chat/completions `
  -ContentType "application/json" `
  -Headers @{ Authorization = "Bearer $env:CODEX_API_KEY" } `
  -Body $body
```

## OpenClaw Setup

This proxy is intended to be added as a custom provider in OpenClaw.

Example provider config:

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
            "name": "GPT-5.4 (Mirbuds)",
            "input": ["text"],
            "contextWindow": 200000,
            "maxTokens": 8192
          }
        ]
      }
    }
  }
}
```

### Recommended OpenClaw Pattern

If you want GitHub Copilot to stay as the default model and Mirbuds only as a manual fallback:

- Keep your primary model on a Copilot model
- Add Mirbuds as a custom provider
- Select `mirbuds/gpt-5.4` only when you want to use the proxy

Example default section:

```json
{
  "agents": {
    "defaults": {
      "model": {
        "primary": "github-copilot/gemini-2.5-pro"
      },
      "models": {
        "mirbuds/gpt-5.4": {},
        "github-copilot/gemini-2.5-pro": {}
      }
    }
  }
}
```

### How To Use In OpenClaw

1. Start the proxy first
2. Open OpenClaw
3. Leave your default model on Copilot for normal use
4. When you want Mirbuds, switch the active model to `mirbuds/gpt-5.4`

Important:

- Use `mirbuds/gpt-5.4`, not plain `gpt-5.4`
- If OpenClaw was already running, restart the app or gateway after config changes
- If responses feel slow, check whether Telegram integration or another plugin is slowing startup before blaming the proxy

## Background Mode

To start the proxy in the background:

```powershell
powershell -ExecutionPolicy Bypass -File .\start-proxy-background.ps1
```

Logs are written to:

- `proxy.stdout.log`
- `proxy.stderr.log`

## Known Notes

- The proxy can be healthy while OpenClaw still feels slow if another channel or plugin is blocking startup
- In one verified setup, OpenClaw slowness came from Telegram startup timeouts rather than the local Mirbuds proxy
- The proxy is only involved when the selected model actually points to `mirbuds/...`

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

## systemd

An example service file is provided at:

```text
systemd/chat-responses-proxy.service.example
```

## Limitations

- Streaming is adapted from upstream Responses output into chat-completions style chunks
- Main focus is text plus tool-calling flows
- Advanced multimodal edge cases are not the current target
