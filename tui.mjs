import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, unlinkSync, openSync } from "node:fs";

const candidates = ["gpt-5.5", "gpt-5.6-luna", "gpt-5.6-terra", "gpt-5.6-sol"];
const reasoningLevels = ["low", "medium", "high", "xhigh"];
const upstream = (process.env.UPSTREAM_BASE_URL || "https://gpt4.mirbuds.com/codex").replace(/\/+$/, "");
const pidFile = "proxy.pid";
const proxyUrl = `http://${process.env.HOST || "127.0.0.1"}:${process.env.PORT || 8787}`;

const rl = readline.createInterface({ input, output });
let apiKey = process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY || "";
let model = process.env.DEFAULT_MODEL || candidates[0];
let reasoning = process.env.DEFAULT_REASONING_EFFORT || "medium";
let proxyType = "OpenAI style";

function proxyPid() {
  if (!existsSync(pidFile)) return null;
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function line(title, value) {
  console.log(`${title}: ${value || "(not set)"}`);
}

function appModelId(value) {
  return value.startsWith("mirbuds/") ? value : `mirbuds/${value}`;
}

function showConnectionDetails() {
  line("Base URL", `${proxyUrl}/v1`);
  line("API", "openai-completions");
  line("API key", apiKey ? "use the configured key" : "not set");
}

async function verifyModels() {
  console.log(`\nChecking model catalog at ${upstream}/models ...`);
  if (!apiKey) {
    console.log("  Missing API key; cannot verify model names.\n");
    return;
  }
  try {
    const response = await fetch(`${upstream}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const body = await response.text();
    if (!response.ok) {
      console.log(`  Upstream returned HTTP ${response.status}: ${body.slice(0, 240)}\n`);
      return;
    }
    const parsed = JSON.parse(body);
    const ids = new Set((parsed.data || []).map((entry) => entry.id));
    if (!ids.size) {
      console.log("  Upstream returned no model IDs; names remain unverified.\n");
      return;
    }
    for (const candidate of candidates) {
      console.log(`  ${ids.has(candidate) ? "[OK]" : "[--]"} ${appModelId(candidate)} (upstream: ${candidate})`);
    }
    console.log(`  Upstream models: ${[...ids].join(", ")}\n`);
  } catch (error) {
    console.log(`  Verification failed: ${error.message}\n`);
  }
}

async function setKey() {
  const value = await rl.question("OpenAI/Codex API key (hidden input is not supported by Node readline): ");
  if (value.trim()) apiKey = value.trim();
}

async function chooseModel() {
  console.log("\nCandidate models:");
  candidates.forEach((value, index) => console.log(`  ${index + 1}. ${appModelId(value)}`));
  const answer = await rl.question(`Choose model [current: ${model}]: `);
  const index = Number(answer) - 1;
  if (candidates[index]) model = candidates[index];
}

async function chooseReasoning() {
  console.log("\nReasoning levels:");
  reasoningLevels.forEach((value, index) => console.log(`  ${index + 1}. ${value}`));
  const answer = Number(await rl.question(`Choose level [current: ${reasoning}]: `));
  if (reasoningLevels[answer - 1]) reasoning = reasoningLevels[answer - 1];
}

async function chooseProxyType() {
  console.log("\nProxy types:");
  console.log("  1. OpenAI style (Chat Completions)");
  const answer = await rl.question("Choose proxy type [1]: ");
  if (answer.trim() === "1" || !answer.trim()) proxyType = "OpenAI style";
  return proxyType;
}

async function startProxy() {
  if (proxyPid()) { console.log("\nProxy is already running."); return; }
  await chooseProxyType();
  const env = {
    ...process.env,
    CODEX_API_KEY: apiKey,
    DEFAULT_MODEL: model,
    DEFAULT_REASONING_EFFORT: reasoning,
    SUPPORTED_MODELS: candidates.join(","),
    PROXY_LOG_FILE: "proxy.log",
  };
  const stdoutLog = openSync("proxy.stdout.log", "a");
  const stderrLog = openSync("proxy.stderr.log", "a");
  const child = spawn(process.execPath, ["server.mjs"], { detached: true, stdio: ["ignore", stdoutLog, stderrLog], env });
  writeFileSync(pidFile, String(child.pid), "utf8");
  child.unref();
  console.log(`\nProxy started in background (PID ${child.pid})`);
  console.log(`Type: ${proxyType}`);
  console.log(`Model ID: ${appModelId(model)} | reasoning: ${reasoning}`);
  showConnectionDetails();
}

function stopProxy() {
  const pid = proxyPid();
  if (!pid) { console.log("\nProxy is not running."); return; }
  try { process.kill(pid); console.log(`\nStopped proxy (PID ${pid}).`); }
  catch (error) { console.log(`\nCould not stop PID ${pid}: ${error.message}`); }
  unlinkSync(pidFile);
}

async function testProxy() {
  console.log(`\nTesting ${model} with reasoning=${reasoning} ...`);
  try {
    const response = await fetch(`${proxyUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, reasoning_effort: reasoning, max_tokens: 16, messages: [{ role: "user", content: "Reply exactly OK" }] }),
    });
    const body = await response.text();
    if (!response.ok) console.log(`  FAIL HTTP ${response.status}: ${body.slice(0, 240)}\n`);
    else console.log("  OK: proxy and selected model/reasoning are working.\n");
  } catch (error) { console.log(`  FAIL: ${error.message}\n`); }
}

async function main() {
  while (true) {
    console.log("\n=== Mirbuds Responses Proxy ===");
    line("API key", apiKey ? "configured" : "not set");
    line("Default model ID", appModelId(model));
    line("Reasoning", reasoning);
    line("Proxy", proxyPid() ? `running (PID ${proxyPid()})` : "stopped");
    if (proxyPid()) showConnectionDetails();
    console.log("\n1. Set API key\n2. Verify model names\n3. Select model\n4. Select reasoning\n5. Start proxy in background\n6. Test proxy\n7. Stop proxy\n8. Exit");
    const choice = (await rl.question("\nSelect: ")).trim();
    if (choice === "1") await setKey();
    else if (choice === "2") await verifyModels();
    else if (choice === "3") await chooseModel();
    else if (choice === "4") await chooseReasoning();
    else if (choice === "5") await startProxy();
    else if (choice === "6") await testProxy();
    else if (choice === "7") stopProxy();
    else if (choice === "8") { rl.close(); return; }
  }
}

main().catch((error) => { console.error(error); rl.close(); process.exit(1); });
