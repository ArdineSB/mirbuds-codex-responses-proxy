import http from "node:http";
import { URL } from "node:url";
import { appendFileSync } from "node:fs";

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const UPSTREAM_BASE = (process.env.UPSTREAM_BASE_URL || "https://gpt4.mirbuds.com/codex").replace(/\/+$/, "");
const DEFAULT_MODEL = process.env.DEFAULT_MODEL || "gpt-5.4";
const DEFAULT_REASONING_EFFORT = process.env.DEFAULT_REASONING_EFFORT || "medium";
const LOG_FILE = process.env.PROXY_LOG_FILE || "proxy.log";
const SUPPORTED_MODELS = (process.env.SUPPORTED_MODELS || DEFAULT_MODEL)
  .split(",")
  .map((v) => v.trim())
  .filter(Boolean);

function json(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  res.end(JSON.stringify(body));
}

function logEvent(event, details = {}) {
  const entry = { time: new Date().toISOString(), event, ...details };
  try { appendFileSync(LOG_FILE, `${JSON.stringify(entry)}\n`, "utf8"); } catch { /* logging must not break the proxy */ }
  if (process.env.DEBUG_PROXY === "1") console.error("PROXY", JSON.stringify(entry));
}

function sseWrite(res, data) {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function parseSseText(rawText) {
  const events = [];
  const chunks = rawText.split(/\n\n+/);

  for (const chunk of chunks) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;

    let eventName = "message";
    const dataLines = [];
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) {
        eventName = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trim());
      }
    }

    if (dataLines.length === 0) continue;
    const dataText = dataLines.join("\n");
    try {
      events.push({ event: eventName, data: JSON.parse(dataText) });
    } catch {
      events.push({ event: eventName, data: dataText });
    }
  }

  return events;
}

function parseUpstreamPayload(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed) return {};

  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }

  const events = parseSseText(trimmed);
  let response = null;
  const outputItems = [];

  for (const entry of events) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.event === "response.output_item.done" && entry.data?.item) {
      outputItems.push(entry.data.item);
    }
    if (entry.event === "response.completed" && entry.data?.response) {
      response = entry.data.response;
    }
  }

  if (!response) {
    return {
      error: {
        message: "Unable to parse upstream SSE payload",
        type: "proxy_error",
        raw: rawText,
      },
    };
  }

  if ((!Array.isArray(response.output) || response.output.length === 0) && outputItems.length > 0) {
    response.output = outputItems;
  }

  return response;
}

function normalizeContent(content) {
  if (content == null) return [];
  if (typeof content === "string") {
    return [{ type: "input_text", text: content }];
  }
  if (!Array.isArray(content)) {
    return [{ type: "input_text", text: String(content) }];
  }

  const parts = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push({ type: "input_text", text: part });
      continue;
    }
    if (!part || typeof part !== "object") continue;

    if (part.type === "text" || part.type === "input_text") {
      parts.push({ type: "input_text", text: part.text ?? "" });
      continue;
    }
    if (part.type === "image_url") {
      const imageUrl = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
      if (imageUrl) {
        parts.push({
          type: "input_image",
          image_url: imageUrl,
          detail: part.image_url?.detail ?? part.detail ?? "auto",
        });
      }
      continue;
    }
    if (part.type === "input_image" && part.image_url) {
      parts.push({
        type: "input_image",
        image_url: part.image_url,
        detail: part.detail ?? "auto",
      });
      continue;
    }
    if (part.type === "input_file") {
      parts.push(part);
      continue;
    }
  }

  return parts.length > 0 ? parts : [{ type: "input_text", text: JSON.stringify(content) }];
}

function convertPartsForRole(role, parts) {
  if (!Array.isArray(parts)) return [];
  if (role === "assistant") {
    return parts
      .map((part) => {
        if (!part || typeof part !== "object") return null;
        if (part.type === "input_text") {
          return { type: "output_text", text: part.text ?? "" };
        }
        if (part.type === "text") {
          return { type: "output_text", text: part.text ?? "" };
        }
        return null;
      })
      .filter(Boolean);
  }
  return parts;
}

function chatMessagesToResponsesInput(messages = []) {
  const instructions = [];
  const input = [];

  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const role = message.role ?? "user";

    if (role === "system" || role === "developer") {
      const text = normalizeContent(message.content)
        .filter((part) => part.type === "input_text")
        .map((part) => part.text)
        .join("\n");
      if (text) instructions.push(text);
      continue;
    }

    if (role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
      const assistantText = normalizeContent(message.content)
        .filter((part) => part.type === "input_text")
        .map((part) => part.text)
        .join("\n");
      if (assistantText) {
        input.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: assistantText }],
        });
      }
      for (const toolCall of message.tool_calls) {
        if (toolCall?.type !== "function" || !toolCall.function?.name) continue;
        input.push({
          type: "function_call",
          call_id: toolCall.id || `call_${Math.random().toString(36).slice(2, 10)}`,
          name: toolCall.function.name,
          arguments: toolCall.function.arguments || "{}",
        });
      }
      continue;
    }

    if (role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: message.tool_call_id || `call_${Math.random().toString(36).slice(2, 10)}`,
        output: typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? ""),
      });
      continue;
    }

    input.push({
      type: "message",
      role,
      content: convertPartsForRole(role, normalizeContent(message.content)),
    });
  }

  return {
    instructions: instructions.length > 0 ? instructions.join("\n\n") : undefined,
    input,
  };
}

function mapTools(tools) {
  if (!Array.isArray(tools)) return undefined;
  const mapped = tools
    .map((tool) => {
      if (tool?.type !== "function" || !tool.function?.name) return null;
      return {
        type: "function",
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters ?? { type: "object", properties: {} },
        strict: tool.function.strict,
      };
    })
    .filter(Boolean);

  return mapped.length > 0 ? mapped : undefined;
}

function mapToolChoice(toolChoice) {
  if (!toolChoice) return undefined;
  if (typeof toolChoice === "string") {
    if (toolChoice === "auto" || toolChoice === "none" || toolChoice === "required") {
      return toolChoice;
    }
    return undefined;
  }
  if (toolChoice.type === "function" && toolChoice.function?.name) {
    return {
      type: "function",
      name: toolChoice.function.name,
    };
  }
  return undefined;
}

function buildResponsesRequest(chatReq) {
  const { instructions, input } = chatMessagesToResponsesInput(chatReq.messages || []);
  const requestedModel = chatReq.model || DEFAULT_MODEL;
  const upstreamModel = requestedModel.startsWith("mirbuds/")
    ? requestedModel.slice("mirbuds/".length)
    : requestedModel;
  const body = {
    model: upstreamModel,
    input,
    instructions,
    tools: mapTools(chatReq.tools),
    tool_choice: mapToolChoice(chatReq.tool_choice),
    max_output_tokens: chatReq.max_tokens,
    temperature: chatReq.temperature,
    top_p: chatReq.top_p,
    parallel_tool_calls: chatReq.parallel_tool_calls,
    store: false,
    stream: Boolean(chatReq.stream),
  };

  if (chatReq.reasoning_effort || chatReq.reasoningSummary || chatReq.reasoning || DEFAULT_REASONING_EFFORT !== "none") {
    body.reasoning = {
      effort: chatReq.reasoning_effort || chatReq.reasoning?.effort || DEFAULT_REASONING_EFFORT,
      summary: chatReq.reasoningSummary || chatReq.reasoning?.summary,
    };
  }

  if (chatReq.verbosity) {
    body.text = {
      format: { type: "text" },
      verbosity: chatReq.verbosity,
    };
  }

  for (const key of Object.keys(body)) {
    if (body[key] === undefined) delete body[key];
  }

  return body;
}

function extractAssistantMessage(response) {
  const output = Array.isArray(response.output) ? response.output : [];
  const toolCalls = [];
  const contentParts = [];

  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "message" && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (!part || typeof part !== "object") continue;
        if (part.type === "output_text" && part.text) {
          contentParts.push(part.text);
        }
      }
    }
    if (item.type === "function_call") {
      toolCalls.push({
        id: item.call_id || item.id || `call_${Math.random().toString(36).slice(2, 10)}`,
        type: "function",
        function: {
          name: item.name,
          arguments: item.arguments || "{}",
        },
      });
    }
  }

  return {
    role: "assistant",
    content: contentParts.join(""),
    tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
  };
}

function mapUsage(usage) {
  if (!usage) return undefined;
  const promptTokens = usage.input_tokens ?? 0;
  const completionTokens = usage.output_tokens ?? 0;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: usage.total_tokens ?? promptTokens + completionTokens,
  };
}

function finishReasonFor(message) {
  if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
    return "tool_calls";
  }
  return "stop";
}

function responsesToChatCompletion(response) {
  const message = extractAssistantMessage(response);
  return {
    id: response.id,
    object: "chat.completion",
    created: response.created_at ?? Math.floor(Date.now() / 1000),
    model: response.model || DEFAULT_MODEL,
    choices: [
      {
        index: 0,
        message,
        finish_reason: finishReasonFor(message),
      },
    ],
    usage: mapUsage(response.usage),
  };
}

function sendChatCompletionStream(res, response, includeUsage = false) {
  const message = extractAssistantMessage(response);
  const id = response.id || `chatcmpl_${Math.random().toString(36).slice(2, 10)}`;
  const created = response.created_at ?? Math.floor(Date.now() / 1000);
  const model = response.model || DEFAULT_MODEL;

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });

  sseWrite(res, {
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
  });

  if (message.content) {
    sseWrite(res, {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta: { content: message.content }, finish_reason: null }],
    });
  }

  if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
    for (let i = 0; i < message.tool_calls.length; i += 1) {
      const toolCall = message.tool_calls[i];
      sseWrite(res, {
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: i,
                  id: toolCall.id,
                  type: "function",
                  function: {
                    name: toolCall.function.name,
                    arguments: toolCall.function.arguments,
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      });
    }
  }

  const finalChunk = {
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta: {}, finish_reason: finishReasonFor(message) }],
  };

  if (includeUsage) {
    finalChunk.usage = mapUsage(response.usage);
  }

  sseWrite(res, finalChunk);
  res.write("data: [DONE]\n\n");
  res.end();
}

async function streamUpstreamResponses(res, upstreamResponse, model, includeUsage = false) {
  const id = `chatcmpl_${Math.random().toString(36).slice(2, 10)}`;
  const created = Math.floor(Date.now() / 1000);
  const decoder = new TextDecoder();
  let buffer = "";
  let usage;

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  sseWrite(res, { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] });

  const emitText = (text) => {
    if (text && !res.writableEnded) sseWrite(res, { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] });
  };

  try {
    for await (const chunk of upstreamResponse.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const blocks = buffer.split(/\n\n+/);
      buffer = blocks.pop() || "";
      for (const block of blocks) {
        let eventName = "message";
        const dataLines = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) continue;
        try {
          const data = JSON.parse(dataLines.join("\n"));
          if (eventName === "response.output_text.delta") emitText(data.delta || "");
          if (eventName === "response.completed") usage = data.response?.usage;
        } catch { /* ignore non-JSON SSE metadata */ }
      }
    }
    if (!res.writableEnded) {
      const finalChunk = { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };
      if (includeUsage) finalChunk.usage = mapUsage(usage);
      sseWrite(res, finalChunk);
      res.write("data: [DONE]\n\n");
      res.end();
    }
  } catch (error) {
    logEvent("upstream_stream_error", { model, error: error.message, cause: error.cause?.code || error.cause?.message });
    if (!res.writableEnded) res.end();
  }
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

async function proxyChatCompletions(req, res) {
  const startedAt = Date.now();
  let chatReq;
  try {
    chatReq = await readJsonBody(req);
  } catch (error) {
    return json(res, 400, {
      error: {
        message: `Invalid JSON body: ${error.message}`,
        type: "invalid_request_error",
      },
    });
  }

  const authHeader = req.headers.authorization || `Bearer ${process.env.CODEX_API_KEY || ""}`;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return json(res, 401, {
      error: {
        message: "Missing bearer token",
        type: "invalid_request_error",
      },
    });
  }

  const upstreamBody = buildResponsesRequest(chatReq);
  logEvent("request", {
    method: req.method,
    path: req.url,
    model: upstreamBody.model,
    reasoning: upstreamBody.reasoning?.effort || DEFAULT_REASONING_EFFORT,
    stream: Boolean(chatReq.stream),
  });
  if (process.env.DEBUG_PROXY === "1") {
    console.error("UPSTREAM_BODY", JSON.stringify(upstreamBody, null, 2));
  }
  let upstreamResponse;
  try {
    upstreamResponse = await fetch(`${UPSTREAM_BASE}/responses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authHeader,
      },
      body: JSON.stringify(upstreamBody),
    });
  } catch (error) {
    logEvent("upstream_fetch_error", { model: upstreamBody.model, duration_ms: Date.now() - startedAt, error: error.message });
    return json(res, 502, {
      error: {
        message: `Upstream fetch failed: ${error.message}`,
        type: "proxy_error",
      },
    });
  }

  if (chatReq.stream && upstreamResponse.ok) {
    logEvent("upstream_stream_started", { model: upstreamBody.model, status: upstreamResponse.status });
    return streamUpstreamResponses(res, upstreamResponse, upstreamBody.model, Boolean(chatReq.stream_options?.include_usage));
  }

  let rawText;
  try {
    rawText = await upstreamResponse.text();
  } catch (error) {
    logEvent("upstream_read_error", {
      model: upstreamBody.model,
      status: upstreamResponse.status,
      duration_ms: Date.now() - startedAt,
      error: error.message,
      cause: error.cause?.code || error.cause?.message,
    });
    return json(res, 502, {
      error: {
        message: `Upstream response was interrupted: ${error.message}`,
        type: "proxy_error",
      },
    });
  }
  logEvent("upstream_response", {
    model: upstreamBody.model,
    status: upstreamResponse.status,
    duration_ms: Date.now() - startedAt,
    bytes: rawText.length,
  });
  let parsed;
  try {
    parsed = parseUpstreamPayload(rawText);
  } catch (error) {
    parsed = {
      error: {
        message: `Failed to parse upstream payload: ${error.message}`,
        type: "proxy_error",
        raw: rawText,
      },
    };
  }

  if (!upstreamResponse.ok) {
    return json(res, upstreamResponse.status, parsed);
  }

  if (chatReq.stream) {
    return sendChatCompletionStream(res, parsed, Boolean(chatReq.stream_options?.include_usage));
  }

  return json(res, 200, responsesToChatCompletion(parsed));
}

function listModels() {
  return {
    object: "list",
    data: SUPPORTED_MODELS.map((id) => ({
      id: id.startsWith("mirbuds/") ? id : `mirbuds/${id}`,
      object: "model",
      created: 0,
      owned_by: "chat-responses-proxy",
    })),
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "authorization, content-type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    });
    res.end();
    return;
  }

  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/healthz")) {
    json(res, 200, {
      ok: true,
      upstream_base_url: UPSTREAM_BASE,
      default_model: DEFAULT_MODEL,
      default_reasoning_effort: DEFAULT_REASONING_EFFORT,
      supported_models: SUPPORTED_MODELS,
    });
    return;
  }

  if (req.method === "GET" && (url.pathname === "/v1/models" || url.pathname === "/models")) {
    json(res, 200, listModels());
    return;
  }

  if (req.method === "POST" && (url.pathname === "/v1/chat/completions" || url.pathname === "/chat/completions")) {
    await proxyChatCompletions(req, res);
    return;
  }

  json(res, 404, {
    error: {
      message: `Not found: ${url.pathname}`,
      type: "invalid_request_error",
    },
  });
});

server.listen(PORT, HOST, () => {
  console.log(`chat-responses-proxy listening on http://${HOST}:${PORT}`);
  console.log(`proxying chat/completions -> ${UPSTREAM_BASE}/responses`);
});
