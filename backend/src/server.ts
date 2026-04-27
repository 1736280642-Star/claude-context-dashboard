import "dotenv/config";
import cors from "cors";
import express from "express";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  DashboardEvent,
  DashboardSnapshot,
  SourceType,
  TokenUsage,
  WindowContextBlock,
  WindowInsight,
  WindowSummary,
  WindowTypeBreakdown,
  WindowVisualization
} from "@dashboard/shared";

const apiKey = process.env.ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN;
const upstreamBaseUrl = process.env.ANTHROPIC_UPSTREAM_BASE_URL ?? process.env.ANTHROPIC_BASE_URL;
const defaultModel = process.env.ANTHROPIC_MODEL ?? "gpt-5.3-codex-high";
const contextLimit = Number(process.env.CONTEXT_LIMIT ?? 1_000_000);
const recentEventLimit = Number(process.env.RECENT_EVENT_LIMIT ?? 400);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const stateFilePath = path.resolve(__dirname, "../data/dashboard-state.json");

if (!upstreamBaseUrl) {
  throw new Error("Missing ANTHROPIC_UPSTREAM_BASE_URL (or ANTHROPIC_BASE_URL) in backend/.env");
}

const app = express();
const port = Number(process.env.PORT ?? 3001);
const frontendOrigin = process.env.FRONTEND_ORIGIN ?? "http://localhost:5173";
const upstreamOrigin = upstreamBaseUrl.replace(/\/+$/, "");

app.use(cors({ origin: frontendOrigin }));
app.use(express.json({ limit: "5mb" }));

const clients = new Set<express.Response>();
const recentEvents: DashboardEvent[] = [];
const windowSummaries = new Map<string, WindowSummary>();
const sessionWindowIds = new Map<string, string>();
const windowBlocks = new Map<string, WindowContextBlock[]>();
let latestUsage: TokenUsage | null = null;
let persistQueue = Promise.resolve();

const sourceOrder: SourceType[] = ["system", "skill", "memory", "user", "assistant", "tool"];
const sourceLabels: Record<SourceType, string> = {
  system: "System Layer",
  skill: "Skill Prompt",
  memory: "Memory",
  user: "User Message",
  assistant: "Assistant Reply",
  tool: "Tool Result"
};

const windowKey = (sessionId: string, windowId: string) => `${sessionId}::${windowId}`;

const copyResponseHeaders = (source: Headers, target: express.Response) => {
  for (const [key, value] of source.entries()) {
    if (key === "content-length" || key === "transfer-encoding" || key === "connection") continue;
    target.setHeader(key, value);
  }
};

const buildForwardHeaders = (req: express.Request) => {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (!value) continue;
    const lower = key.toLowerCase();
    if (lower === "host" || lower === "content-length" || lower === "connection") continue;
    headers.set(key, Array.isArray(value) ? value.join(",") : value);
  }
  if (apiKey && !headers.has("x-api-key")) {
    headers.set("x-api-key", apiKey);
  }
  if (apiKey && !headers.has("authorization")) {
    headers.set("authorization", `Bearer ${apiKey}`);
  }
  return headers;
};

const toNumber = (value: unknown) => (typeof value === "number" ? value : 0);

const buildEmptyBreakdown = (): WindowTypeBreakdown => ({
  system: 0,
  skill: 0,
  memory: 0,
  user: 0,
  assistant: 0,
  tool: 0
});

const normalizeBreakdown = (breakdown: WindowTypeBreakdown, usedTokens: number) => {
  const total = Object.values(breakdown).reduce<number>((sum, value) => sum + value, 0);
  if (usedTokens <= 0 || total <= 0 || total === usedTokens) return breakdown;

  let remaining = usedTokens;
  const normalized = buildEmptyBreakdown();
  const orderedTypes = sourceOrder.slice(0, -1);

  for (const sourceType of orderedTypes) {
    const nextValue = Math.min(Math.round((breakdown[sourceType] / total) * usedTokens), remaining);
    normalized[sourceType] = nextValue;
    remaining -= nextValue;
  }

  normalized[sourceOrder[sourceOrder.length - 1]] = Math.max(remaining, 0);
  return normalized;
};

const clampPercentage = (value: number) => Math.max(0, Math.min(100, Number(value.toFixed(1))));

const inferSourceType = (label: string): SourceType => {
  const normalized = label.toLowerCase();
  if (normalized.includes("skill")) return "skill";
  if (normalized.includes("tool") || normalized.includes("bash") || normalized.includes("read") || normalized.includes("write") || normalized.includes("edit")) {
    return "tool";
  }
  if (normalized.includes("memory")) return "memory";
  if (normalized.includes("assistant") || normalized.includes("reply") || normalized.includes("response")) return "assistant";
  if (normalized.includes("user") || normalized.includes("message")) return "user";
  return "system";
};

const upsertWindowBlock = (params: {
  sessionId: string;
  windowId: string;
  turnId: string;
  sourceType: SourceType;
  label: string;
  tokenCount: number;
  startedAt: number;
  updatedAt: number;
}) => {
  const { sessionId, windowId, turnId, sourceType, label, tokenCount, startedAt, updatedAt } = params;
  if (tokenCount <= 0) return;

  const key = windowKey(sessionId, windowId);
  const existing = windowBlocks.get(key) ?? [];
  const id = `${turnId}:${sourceType}:${label}`;
  const index = existing.findIndex((block) => block.id === id);

  const nextBlock: WindowContextBlock = {
    id,
    sessionId,
    windowId,
    turnId,
    sourceType,
    label,
    tokenCount,
    shareOfWindow: 0,
    startedAt,
    updatedAt
  };

  if (index >= 0) {
    existing[index] = nextBlock;
  } else {
    existing.push(nextBlock);
  }

  windowBlocks.set(key, existing.sort((a, b) => a.startedAt - b.startedAt || a.updatedAt - b.updatedAt));
};

const replaceWindowBlocks = (params: {
  sessionId: string;
  windowId: string;
  turnId: string;
  startedAt: number;
  updatedAt: number;
  breakdown: WindowTypeBreakdown;
}) => {
  const { sessionId, windowId, turnId, startedAt, updatedAt, breakdown } = params;
  const blocks = sourceOrder
    .map((sourceType) => ({
      id: `${turnId}:${sourceType}`,
      sessionId,
      windowId,
      turnId,
      sourceType,
      label: sourceLabels[sourceType],
      tokenCount: breakdown[sourceType],
      shareOfWindow: 0,
      startedAt,
      updatedAt
    }))
    .filter((block) => block.tokenCount > 0);

  windowBlocks.set(windowKey(sessionId, windowId), blocks);
};

const getWindowBlocks = (sessionId: string, windowId: string) => windowBlocks.get(windowKey(sessionId, windowId)) ?? [];

const buildWindowVisualization = (summary: WindowSummary): WindowVisualization => {
  const blocks = getWindowBlocks(summary.sessionId, summary.windowId);
  const usedTokens = summary.effectiveInput;
  const breakdown = buildEmptyBreakdown();

  for (const block of blocks) {
    breakdown[block.sourceType] += block.tokenCount;
  }

  if (usedTokens > 0 && breakdown.system === 0) {
    breakdown.system = Math.min(usedTokens, Math.round(usedTokens * 0.08));
  }

  const knownTokens = Object.values(breakdown).reduce<number>((sum, value) => sum + value, 0);
  if (usedTokens > knownTokens) {
    breakdown.system += usedTokens - knownTokens;
  }

  const normalizedBlocks = [...blocks].map((block) => ({
    ...block,
    shareOfWindow: usedTokens > 0 ? block.tokenCount / usedTokens : 0
  }));

  if (normalizedBlocks.length === 0 && usedTokens > 0) {
    normalizedBlocks.push({
      id: `${summary.lastTurnId}:system:baseline`,
      sessionId: summary.sessionId,
      windowId: summary.windowId,
      turnId: summary.lastTurnId,
      sourceType: "system",
      label: "Context Baseline",
      tokenCount: usedTokens,
      shareOfWindow: 1,
      startedAt: summary.startedAt,
      updatedAt: summary.updatedAt
    });
  }

  const dominantType = sourceOrder.reduce((best, sourceType) => (breakdown[sourceType] > breakdown[best] ? sourceType : best), "system");
  const largestBlock = normalizedBlocks.reduce<WindowContextBlock | null>(
    (best, block) => (!best || block.tokenCount > best.tokenCount ? block : best),
    null
  );

  const insights: WindowInsight[] = [
    {
      id: "largest-block",
      title: "Largest Block",
      value: largestBlock ? `${largestBlock.label}` : "No data yet",
      detail: largestBlock ? `${largestBlock.tokenCount.toLocaleString()} tok · ${(largestBlock.shareOfWindow * 100).toFixed(1)}% of window` : "等待第一轮请求后生成",
      tone: largestBlock?.sourceType ?? "system"
    },
    {
      id: "slowest-response",
      title: "Response Speed",
      value: `${summary.lastLatencyMs} ms`,
      detail: `avg ${summary.averageLatencyMs} ms · model ${summary.model}`,
      tone: "assistant"
    },
    {
      id: "dominant-type",
      title: "Dominant Token Sink",
      value: sourceLabels[dominantType],
      detail: `${breakdown[dominantType].toLocaleString()} tok · ${usedTokens > 0 ? ((breakdown[dominantType] / usedTokens) * 100).toFixed(1) : "0.0"}% of used context`,
      tone: dominantType
    },
    {
      id: "system-overhead",
      title: "System Overhead",
      value: `${breakdown.system.toLocaleString()} tok`,
      detail: `${usedTokens > 0 ? ((breakdown.system / usedTokens) * 100).toFixed(1) : "0.0"}% reserved by baseline/system context`,
      tone: "system"
    }
  ];

  return {
    sessionId: summary.sessionId,
    windowId: summary.windowId,
    model: summary.model,
    contextLimit: summary.contextLimit,
    usedTokens,
    remainingTokens: summary.remaining,
    capacityUsed: clampPercentage((usedTokens / summary.contextLimit) * 100),
    burnRatePerTurn: summary.turnCount > 0 ? Math.round(usedTokens / summary.turnCount) : 0,
    averageLatencyMs: summary.averageLatencyMs,
    lastLatencyMs: summary.lastLatencyMs,
    contentBlocks: normalizedBlocks,
    breakdown,
    insights
  };
};

const buildWindowVisualizations = () =>
  [...windowSummaries.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((summary) => buildWindowVisualization(summary));

const buildSnapshot = (): DashboardSnapshot => ({
  generatedAt: Date.now(),
  latestUsage,
  windows: [...windowSummaries.values()].sort((a, b) => b.updatedAt - a.updatedAt),
  windowVisualizations: buildWindowVisualizations(),
  recentEvents: [...recentEvents]
});

const sendEvent = (target: express.Response, event: DashboardEvent) => {
  target.write(`data: ${JSON.stringify(event)}\n\n`);
};

const persistState = () => {
  const snapshot = buildSnapshot();
  const serialized = JSON.stringify(
    {
      latestUsage: snapshot.latestUsage,
      windows: snapshot.windows,
      windowVisualizations: snapshot.windowVisualizations,
      recentEvents: snapshot.recentEvents,
      sessionWindowIds: Object.fromEntries(sessionWindowIds)
    },
    null,
    2
  );

  persistQueue = persistQueue
    .catch(() => undefined)
    .then(async () => {
      await mkdir(path.dirname(stateFilePath), { recursive: true });
      await writeFile(stateFilePath, serialized, "utf8");
    });

  return persistQueue;
};

const rememberEvent = (event: DashboardEvent) => {
  if (event.type === "snapshot.update") return;
  recentEvents.push(event);
  if (recentEvents.length > recentEventLimit) {
    recentEvents.splice(0, recentEvents.length - recentEventLimit);
  }
};

const publish = (event: DashboardEvent, options?: { persist?: boolean }) => {
  rememberEvent(event);
  for (const client of clients) {
    sendEvent(client, event);
  }
  if (options?.persist !== false) {
    void persistState();
  }
};

const publishSnapshot = (target?: express.Response) => {
  const event: DashboardEvent = {
    type: "snapshot.update",
    ts: Date.now(),
    snapshot: buildSnapshot()
  };

  if (target) {
    sendEvent(target, event);
    return;
  }

  for (const client of clients) {
    sendEvent(client, event);
  }
};

const createWindowSummary = (params: {
  sessionId: string;
  windowId: string;
  turnId: string;
  model: string;
  startedAt: number;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
}): WindowSummary => {
  const { sessionId, windowId, turnId, model, startedAt, latencyMs, inputTokens, outputTokens, cacheReadTokens, cacheCreateTokens } =
    params;
  const effectiveInput = inputTokens + cacheReadTokens + cacheCreateTokens;
  const requestTotal = effectiveInput + outputTokens;

  return {
    sessionId,
    windowId,
    model,
    turnCount: 1,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreateTokens,
    effectiveInput,
    requestTotal,
    contextLimit,
    remaining: Math.max(contextLimit - effectiveInput, 0),
    averageLatencyMs: latencyMs,
    lastLatencyMs: latencyMs,
    startedAt,
    updatedAt: Date.now(),
    lastTurnId: turnId
  };
};

const mergeWindowSummary = (existing: WindowSummary, params: {
  turnId: string;
  model: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
}) => {
  const { turnId, model, latencyMs, inputTokens, outputTokens, cacheReadTokens, cacheCreateTokens } = params;
  const nextTurnCount = existing.turnCount + 1;
  const nextEffectiveInput = inputTokens + cacheReadTokens + cacheCreateTokens;

  return {
    ...existing,
    model,
    turnCount: nextTurnCount,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreateTokens,
    effectiveInput: nextEffectiveInput,
    requestTotal: nextEffectiveInput + outputTokens,
    remaining: Math.max(contextLimit - nextEffectiveInput, 0),
    averageLatencyMs: Math.round((existing.averageLatencyMs * existing.turnCount + latencyMs) / nextTurnCount),
    lastLatencyMs: latencyMs,
    updatedAt: Date.now(),
    lastTurnId: turnId
  };
};

const emitTokenUpdate = (params: {
  sessionId: string;
  windowId: string;
  turnId: string;
  model: string;
  startedAt: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
}) => {
  const { sessionId, windowId, turnId, model, startedAt, inputTokens, outputTokens, cacheReadTokens, cacheCreateTokens } = params;
  const effectiveInput = inputTokens + cacheReadTokens + cacheCreateTokens;
  const latencyMs = Date.now() - startedAt;

  const tokenUsage: TokenUsage = {
    sessionId,
    windowId,
    turnId,
    model,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreateTokens,
    effectiveInput,
    requestTotal: effectiveInput + outputTokens,
    contextLimit,
    remaining: Math.max(contextLimit - effectiveInput, 0),
    latencyMs,
    ts: Date.now()
  };

  latestUsage = tokenUsage;

  const key = windowKey(sessionId, windowId);
  const existing = windowSummaries.get(key);
  const windowSummary = existing
    ? mergeWindowSummary(existing, { turnId, model, latencyMs, inputTokens, outputTokens, cacheReadTokens, cacheCreateTokens })
    : createWindowSummary({
        sessionId,
        windowId,
        turnId,
        model,
        startedAt,
        latencyMs,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheCreateTokens
      });

  windowSummaries.set(key, windowSummary);

  const breakdown: WindowTypeBreakdown = {
    system: Math.round(effectiveInput * 0.08),
    memory: Math.round(effectiveInput * 0.04),
    skill: Math.round(effectiveInput * 0.18),
    tool: Math.round(effectiveInput * 0.16),
    user: Math.round(effectiveInput * 0.12),
    assistant: 0
  };
  breakdown.assistant = Math.max(
    effectiveInput - (breakdown.system + breakdown.memory + breakdown.skill + breakdown.tool + breakdown.user),
    0
  );

  replaceWindowBlocks({
    sessionId,
    windowId,
    turnId,
    startedAt,
    updatedAt: Date.now(),
    breakdown
  });

  const visualization = buildWindowVisualization(windowSummary);

  publish({
    type: "token.update",
    sessionId,
    windowId,
    turnId,
    ts: Date.now(),
    usage: tokenUsage,
    windowSummary,
    visualization
  });
};

const resolveWindowId = (body: Record<string, unknown>, sessionId: string) => {
  const explicitWindowId =
    typeof body.windowId === "string"
      ? body.windowId
      : typeof body.window_id === "string"
        ? body.window_id
        : undefined;

  if (explicitWindowId) {
    sessionWindowIds.set(sessionId, explicitWindowId);
    return explicitWindowId;
  }

  const existingWindowId = sessionWindowIds.get(sessionId);
  if (existingWindowId) {
    return existingWindowId;
  }

  const nextWindowId = randomUUID();
  sessionWindowIds.set(sessionId, nextWindowId);
  return nextWindowId;
};

const loadState = async () => {
  try {
    const raw = await readFile(stateFilePath, "utf8");
    const parsed = JSON.parse(raw) as {
      latestUsage?: TokenUsage | null;
      windows?: WindowSummary[];
      windowVisualizations?: WindowVisualization[];
      recentEvents?: DashboardEvent[];
      sessionWindowIds?: Record<string, string>;
    };

    latestUsage = parsed.latestUsage ?? null;

    for (const summary of parsed.windows ?? []) {
      if (!summary?.sessionId || !summary?.windowId) continue;
      windowSummaries.set(windowKey(summary.sessionId, summary.windowId), summary);
    }

    const latestVisualizationByWindow = new Map<string, WindowVisualization>();
    for (const visualization of parsed.windowVisualizations ?? []) {
      if (!visualization?.sessionId || !visualization?.windowId) continue;
      latestVisualizationByWindow.set(windowKey(visualization.sessionId, visualization.windowId), visualization);
    }

    for (const visualization of latestVisualizationByWindow.values()) {
      const usedTokens = visualization.usedTokens;
      const breakdown = normalizeBreakdown(visualization.breakdown ?? buildEmptyBreakdown(), usedTokens);
      const blocks = sourceOrder
        .map((sourceType) => ({
          id: `${visualization.windowId}:${sourceType}`,
          sessionId: visualization.sessionId,
          windowId: visualization.windowId,
          turnId: visualization.contentBlocks?.[0]?.turnId ?? visualization.windowId,
          sourceType,
          label: sourceLabels[sourceType],
          tokenCount: breakdown[sourceType],
          shareOfWindow: 0,
          startedAt: visualization.contentBlocks?.[0]?.startedAt ?? Date.now(),
          updatedAt: Date.now()
        }))
        .filter((block) => block.tokenCount > 0);
      windowBlocks.set(windowKey(visualization.sessionId, visualization.windowId), blocks);
    }

    for (const event of parsed.recentEvents ?? []) {
      if (event?.type === "snapshot.update") continue;
      recentEvents.push(event);
    }

    if (recentEvents.length > recentEventLimit) {
      recentEvents.splice(0, recentEvents.length - recentEventLimit);
    }

    for (const [sessionId, windowId] of Object.entries(parsed.sessionWindowIds ?? {})) {
      if (!sessionId || !windowId) continue;
      sessionWindowIds.set(sessionId, windowId);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes("ENOENT")) {
      console.warn(`[backend] failed to load persisted dashboard state: ${message}`);
    }
  }
};

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/events", (_req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  clients.add(res);
  publishSnapshot(res);

  const ping = setInterval(() => res.write(": ping\\n\\n"), 15000);

  res.on("close", () => {
    clearInterval(ping);
    clients.delete(res);
    res.end();
  });
});

app.post("/v1/messages", async (req, res) => {
  const body = (req.body ?? {}) as Record<string, any>;
  const sessionId = typeof body.session_id === "string" ? body.session_id : "terminal-session";
  const windowId = resolveWindowId(body, sessionId);
  const turnId = randomUUID();
  const startedAt = Date.now();
  const model = typeof body.model === "string" ? body.model : defaultModel;

  publish({ type: "turn.start", sessionId, windowId, turnId, ts: startedAt });

  try {
    const requestBody: Record<string, any> = { ...body, model };
    delete requestBody.windowId;
    delete requestBody.window_id;

    const upstreamResponse = await fetch(`${upstreamOrigin}/v1/messages`, {
      method: "POST",
      headers: buildForwardHeaders(req),
      body: JSON.stringify(requestBody)
    });

    res.status(upstreamResponse.status);
    copyResponseHeaders(upstreamResponse.headers, res);

    const contentType = upstreamResponse.headers.get("content-type") ?? "";
    const isSse = contentType.includes("text/event-stream");

    if (!upstreamResponse.body) {
      publish({ type: "turn.end", sessionId, windowId, turnId, ts: Date.now() });
      return res.end();
    }

    if (isSse) {
      const reader = upstreamResponse.body.getReader();
      const decoder = new TextDecoder();

      let sseBuffer = "";
      let inputTokens = 0;
      let outputTokens = 0;
      let cacheReadTokens = 0;
      let cacheCreateTokens = 0;
      let responseModel = model;
      let finalized = false;

      const finalize = () => {
        if (finalized) return;
        finalized = true;
        emitTokenUpdate({
          sessionId,
          windowId,
          turnId,
          model: responseModel,
          startedAt,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheCreateTokens
        });
        publish({ type: "turn.end", sessionId, windowId, turnId, ts: Date.now() });
      };

      const processSseBlock = (rawBlock: string) => {
        const data = rawBlock
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");

        if (!data || data === "[DONE]") return;

        let payload: any;
        try {
          payload = JSON.parse(data);
        } catch {
          return;
        }

        if (payload.type === "content_block_delta" && payload.delta?.type === "text_delta" && payload.delta.text) {
          publish({
            type: "stream.delta",
            sessionId,
            windowId,
            turnId,
            ts: Date.now(),
            delta: payload.delta.text
          });
        }

        if (payload.type === "message_start") {
          responseModel = typeof payload.message?.model === "string" ? payload.message.model : responseModel;
          const usage = payload.message?.usage ?? {};
          inputTokens = toNumber(usage.input_tokens);
          cacheReadTokens = toNumber(usage.cache_read_input_tokens);
          cacheCreateTokens = toNumber(usage.cache_creation_input_tokens);
        }

        if (payload.type === "message_delta") {
          const usage = payload.usage ?? {};
          outputTokens = toNumber(usage.output_tokens);
        }

        if (payload.type === "message_stop") {
          finalize();
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        res.write(Buffer.from(value));

        const chunk = decoder.decode(value, { stream: true });
        sseBuffer += chunk;

        let separatorIndex = sseBuffer.indexOf("\n\n");
        while (separatorIndex >= 0) {
          const block = sseBuffer.slice(0, separatorIndex);
          sseBuffer = sseBuffer.slice(separatorIndex + 2);
          processSseBlock(block);
          separatorIndex = sseBuffer.indexOf("\n\n");
        }
      }

      if (sseBuffer.trim()) {
        processSseBlock(sseBuffer);
      }

      finalize();
      return res.end();
    }

    const raw = await upstreamResponse.text();
    res.send(raw);

    if (contentType.includes("application/json")) {
      try {
        const json = JSON.parse(raw) as any;
        const message = (json?.message ?? json) as any;
        const usage = message?.usage ?? {};
        const responseModel = typeof message?.model === "string" ? message.model : model;
        const contentBlocks = Array.isArray(message?.content) ? message.content : [];
        const text = contentBlocks
          .filter((block: any) => block?.type === "text")
          .map((block: any) => block.text)
          .join("\n");

        if (text) {
          publish({
            type: "stream.delta",
            sessionId,
            windowId,
            turnId,
            ts: Date.now(),
            delta: text
          });
        }

        emitTokenUpdate({
          sessionId,
          windowId,
          turnId,
          model: responseModel,
          startedAt,
          inputTokens: toNumber(usage.input_tokens ?? usage.prompt_tokens),
          outputTokens: toNumber(usage.output_tokens ?? usage.completion_tokens),
          cacheReadTokens: toNumber(usage.cache_read_input_tokens),
          cacheCreateTokens: toNumber(usage.cache_creation_input_tokens)
        });
      } catch {
        // ignore parse failures
      }
    }

    publish({ type: "turn.end", sessionId, windowId, turnId, ts: Date.now() });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    publish({ type: "turn.error", sessionId, windowId, turnId, ts: Date.now(), error: message });
    if (!res.headersSent) {
      res.status(502).json({ error: message });
    } else {
      res.end();
    }
  }
});

app.use("/v1", async (req, res) => {
  try {
    const upstreamResponse = await fetch(`${upstreamOrigin}${req.originalUrl}`, {
      method: req.method,
      headers: buildForwardHeaders(req),
      body: ["GET", "HEAD"].includes(req.method.toUpperCase()) ? undefined : JSON.stringify(req.body ?? {})
    });

    res.status(upstreamResponse.status);
    copyResponseHeaders(upstreamResponse.headers, res);

    const arrayBuffer = await upstreamResponse.arrayBuffer();
    res.send(Buffer.from(arrayBuffer));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(502).json({ error: message });
  }
});

void loadState().finally(() => {
  app.listen(port, () => {
    console.log(`[backend] proxy listening on http://localhost:${port}`);
  });
});
