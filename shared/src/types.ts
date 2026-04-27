export type SourceType = "system" | "user" | "assistant" | "tool" | "skill" | "memory";

export interface ContextBlock {
  id: string;
  sessionId: string;
  turnId: string;
  sourceType: SourceType;
  textPreview: string;
  tokenCount: number;
  cached: "none" | "read" | "create";
  ts: number;
}

export interface WindowContextBlock {
  id: string;
  sessionId: string;
  windowId: string;
  turnId: string;
  sourceType: SourceType;
  label: string;
  tokenCount: number;
  shareOfWindow: number;
  startedAt: number;
  updatedAt: number;
}

export type WindowTypeBreakdown = Record<SourceType, number>;

export interface WindowInsight {
  id: "largest-block" | "slowest-response" | "dominant-type" | "system-overhead";
  title: string;
  value: string;
  detail: string;
  tone: SourceType;
}

export interface WindowVisualization {
  sessionId: string;
  windowId: string;
  model: string;
  contextLimit: number;
  usedTokens: number;
  remainingTokens: number;
  capacityUsed: number;
  burnRatePerTurn: number;
  averageLatencyMs: number;
  lastLatencyMs: number;
  contentBlocks: WindowContextBlock[];
  breakdown: WindowTypeBreakdown;
  insights: WindowInsight[];
}

export interface TokenUsage {
  sessionId: string;
  windowId: string;
  turnId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  effectiveInput: number;
  requestTotal: number;
  contextLimit: number;
  remaining: number;
  latencyMs: number;
  ts: number;
}

export interface WindowSummary {
  sessionId: string;
  windowId: string;
  model: string;
  turnCount: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  effectiveInput: number;
  requestTotal: number;
  contextLimit: number;
  remaining: number;
  averageLatencyMs: number;
  lastLatencyMs: number;
  startedAt: number;
  updatedAt: number;
  lastTurnId: string;
}

export interface DashboardSnapshot {
  generatedAt: number;
  latestUsage: TokenUsage | null;
  windows: WindowSummary[];
  windowVisualizations: WindowVisualization[];
  recentEvents: DashboardEvent[];
}

interface BaseEvent {
  sessionId: string;
  windowId: string;
  turnId: string;
  ts: number;
}

export interface TurnStartEvent extends BaseEvent {
  type: "turn.start";
}

export interface StreamDeltaEvent extends BaseEvent {
  type: "stream.delta";
  delta: string;
}

export interface TokenUpdateEvent extends BaseEvent {
  type: "token.update";
  usage: TokenUsage;
  windowSummary: WindowSummary;
  visualization: WindowVisualization;
}

export interface SnapshotUpdateEvent {
  type: "snapshot.update";
  ts: number;
  snapshot: DashboardSnapshot;
}

export interface TurnEndEvent extends BaseEvent {
  type: "turn.end";
}

export interface TurnErrorEvent extends BaseEvent {
  type: "turn.error";
  error: string;
}

export type DashboardEvent =
  | TurnStartEvent
  | StreamDeltaEvent
  | TokenUpdateEvent
  | SnapshotUpdateEvent
  | TurnEndEvent
  | TurnErrorEvent;
