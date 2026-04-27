import { useEffect, useMemo, useState } from "react";
import type { DashboardEvent, DashboardSnapshot, SourceType, WindowSummary, WindowVisualization } from "@dashboard/shared";
import { useEvents } from "./useEvents";
import "./styles.css";

const emptySnapshot: DashboardSnapshot = {
  generatedAt: 0,
  latestUsage: null,
  windows: [],
  windowVisualizations: [],
  recentEvents: []
};

const sourceMeta: Record<SourceType, { label: string; short: string; description: string }> = {
  system: {
    label: "System",
    short: "SYS",
    description: "基础规则、系统指令与运行时保留上下文。"
  },
  skill: {
    label: "Skill Prompt",
    short: "SKILL",
    description: "Skill、工作流提示与任务编排带来的额外上下文。"
  },
  memory: {
    label: "Memory",
    short: "MEM",
    description: "长期记忆、会话上下文与历史状态带来的占用。"
  },
  user: {
    label: "User",
    short: "USER",
    description: "当前用户输入与问题描述占用的上下文。"
  },
  assistant: {
    label: "Assistant",
    short: "AI",
    description: "助手已有回复进入后续窗口后形成的上下文成本。"
  },
  tool: {
    label: "Tool Result",
    short: "TOOL",
    description: "Read、Bash、Edit 等工具结果写回窗口后的占用。"
  }
};

const sourceOrder: SourceType[] = ["system", "skill", "memory", "user", "assistant", "tool"];
const minimumShare = 0.035;

export default function App() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot>(emptySnapshot);
  const [connected, setConnected] = useState(false);
  const [followLatest, setFollowLatest] = useState(true);
  const [selectedWindowId, setSelectedWindowId] = useState<string | null>(null);

  useEvents(
    (event) => {
      setSnapshot((prev) => applyEvent(prev, event));
    },
    (status) => setConnected(status)
  );

  const latestWindowId = snapshot.latestUsage?.windowId ?? snapshot.windows[0]?.windowId ?? null;

  useEffect(() => {
    if (followLatest) {
      setSelectedWindowId(latestWindowId);
    } else if (selectedWindowId && !snapshot.windows.some((window) => window.windowId === selectedWindowId)) {
      setSelectedWindowId(latestWindowId);
    }
  }, [followLatest, latestWindowId, selectedWindowId, snapshot.windows]);

  const activeWindowId = followLatest ? latestWindowId : selectedWindowId ?? latestWindowId;

  const activeWindow = useMemo(
    () => snapshot.windows.find((window) => window.windowId === activeWindowId) ?? snapshot.windows[0] ?? null,
    [activeWindowId, snapshot.windows]
  );

  const activeVisualization = useMemo(
    () => snapshot.windowVisualizations.find((visual) => visual.windowId === activeWindow?.windowId) ?? snapshot.windowVisualizations[0] ?? null,
    [activeWindow, snapshot.windowVisualizations]
  );

  const compositionSegments = useMemo(() => {
    const breakdown = activeVisualization?.breakdown;
    const usedTokens = activeVisualization?.usedTokens ?? 0;

    if (!breakdown || usedTokens <= 0) return [];

    const nonZeroSegments = sourceOrder
      .map((sourceType) => {
        const tokenCount = breakdown[sourceType] ?? 0;
        const share = usedTokens > 0 ? tokenCount / usedTokens : 0;
        return {
          sourceType,
          label: sourceMeta[sourceType].label,
          tokenCount,
          rawShare: share
        };
      })
      .filter((segment) => segment.tokenCount > 0);

    if (nonZeroSegments.length === 0) return [];

    const adjustedSegments = nonZeroSegments.map((segment) => ({
      ...segment,
      displayShare: segment.rawShare < minimumShare ? minimumShare : segment.rawShare
    }));

    const totalDisplayShare = adjustedSegments.reduce((sum, segment) => sum + segment.displayShare, 0);

    return adjustedSegments.map((segment) => ({
      ...segment,
      displayShare: segment.displayShare / totalDisplayShare
    }));
  }, [activeVisualization]);

  const activeModel = activeVisualization?.model ?? activeWindow?.model ?? snapshot.latestUsage?.model ?? "-";
  const usedTokens = activeVisualization?.usedTokens ?? activeWindow?.effectiveInput ?? snapshot.latestUsage?.effectiveInput ?? 0;
  const remainingTokens = activeVisualization?.remainingTokens ?? activeWindow?.remaining ?? snapshot.latestUsage?.remaining ?? 0;
  const capacityUsed = activeVisualization?.capacityUsed ?? 0;
  const averageLatency = activeVisualization?.averageLatencyMs ?? activeWindow?.averageLatencyMs ?? 0;
  const lastLatency = activeVisualization?.lastLatencyMs ?? activeWindow?.lastLatencyMs ?? snapshot.latestUsage?.latencyMs ?? 0;
  const burnRate = activeVisualization?.burnRatePerTurn ?? 0;
  const contextLimit = activeVisualization?.contextLimit ?? activeWindow?.contextLimit ?? snapshot.latestUsage?.contextLimit ?? 0;
  const hasWindowData = snapshot.windows.length > 0;
  const hasCompositionData = compositionSegments.length > 0;
  const insights = activeVisualization?.insights ?? [];

  return (
    <main className="dashboard-shell">
      <section className="hero-panel">
        <div>
          <div className="eyebrow">
            <span className={connected ? "live-dot live-dot--active" : "live-dot"} />
            LIVE WINDOW · {formatDate(snapshot.generatedAt)}
          </div>
          <h1 className="hero-title">Context Window</h1>
          <p className="hero-copy">聚焦当前窗口 token 结构、响应速度与上下文占比，不再用无限增长的堆叠历史干扰判断。</p>
          <p className={`connection-status ${connected ? "is-connected" : "is-disconnected"}`}>
            {connected
              ? "SSE 连接正常，正在接收实时上下文更新。"
              : "SSE 连接已断开。请检查 backend 服务与 VITE_API_BASE_URL 配置。"}
          </p>
        </div>
        <div className="hero-meta">
          <div><span>Model:</span><strong>{activeModel}</strong></div>
          <div><span>Limit:</span><strong>{formatNumber(contextLimit)} tokens</strong></div>
          <div><span>Window:</span><strong>{shortWindowId(activeWindow?.windowId)}</strong></div>
        </div>
      </section>

      <section className="metric-strip">
        <MetricCard label="Tokens Used" value={formatNumber(usedTokens)} tone="system" />
        <MetricCard label="Remaining" value={formatNumber(remainingTokens)} tone="assistant" />
        <MetricCard label="Capacity Used" value={`${capacityUsed.toFixed(1)}%`} tone="memory" />
        <MetricCard label="Burn Rate / Turn" value={`${formatNumber(burnRate)} tok`} tone="skill" />
        <MetricCard label="Response Speed" value={`${lastLatency} ms`} hint={`avg ${averageLatency} ms`} tone="tool" />
      </section>

      <section className="capacity-panel">
        <div className="section-title-row">
          <h2>Window Switcher</h2>
          <button
            className={`follow-button ${followLatest ? "is-active" : ""}`}
            onClick={() => {
              setFollowLatest(true);
              setSelectedWindowId(latestWindowId);
            }}
            type="button"
          >
            Follow Current Window
          </button>
        </div>
        <div className="window-switcher">
          {hasWindowData ? (
            snapshot.windows.map((window) => {
              const selected = window.windowId === activeWindow?.windowId;
              return (
                <button
                  key={`${window.sessionId}-${window.windowId}`}
                  className={`window-chip ${selected ? "is-selected" : ""}`}
                  onClick={() => {
                    setFollowLatest(false);
                    setSelectedWindowId(window.windowId);
                  }}
                  type="button"
                >
                  <span className="window-chip__id">{shortWindowId(window.windowId)}</span>
                  <span className="window-chip__meta">{window.model} · {formatNumber(window.effectiveInput)} tok</span>
                </button>
              );
            })
          ) : (
            <div className="empty-card section-empty">暂无窗口数据。请先将请求发送到 backend 的 /v1/messages。</div>
          )}
        </div>
        <div className="capacity-header">
          <span>Context Capacity ({formatNumber(contextLimit)} tokens)</span>
          <span>{capacityUsed.toFixed(1)}%</span>
        </div>
        <div className="capacity-bar">
          <div className="capacity-bar__fill" style={{ width: `${capacityUsed}%` }} />
        </div>
        <div className="legend-row">
          {sourceOrder.map((sourceType) => (
            <div className="legend-item" key={sourceType}>
              <span className={`legend-swatch source-${sourceType}`} />
              {sourceMeta[sourceType].label}
            </div>
          ))}
        </div>
      </section>

      <section className="visual-grid">
        <div className="stack-panel">
          <div className="section-title-row">
            <h2>Current Window Composition</h2>
            <span className="section-note">固定高度展示当前窗口中各类型 token 占比</span>
          </div>
          <div className="stack-layout">
            <div className="stack-scale">
              <span>{formatNumber(usedTokens)} used</span>
              <span>{formatNumber(contextLimit)} limit</span>
            </div>
            <div className="composition-shell">
              {hasCompositionData ? (
                <div className="context-stack" role="list" aria-label="Current window token composition">
                  {compositionSegments.map((segment) => (
                    <div
                      key={segment.sourceType}
                      className={`stack-segment source-${segment.sourceType}`}
                      style={{ height: `${segment.displayShare * 100}%` }}
                    >
                      <span className="stack-segment__label">{segment.label}</span>
                      <span className="stack-segment__value">{(segment.rawShare * 100).toFixed(1)}%</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="empty-card section-empty">暂无可视化构成数据。收到 token.update 后将自动展示。</div>
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="breakdown-panel">
        <div className="section-title-row">
          <h2>Token Breakdown by Type</h2>
          <span className="section-note">看清不同类型在当前窗口中的占比</span>
        </div>
        <div className="breakdown-grid">
          {hasCompositionData ? (
            sourceOrder.map((sourceType) => {
              const amount = activeVisualization?.breakdown[sourceType] ?? 0;
              const share = usedTokens > 0 ? (amount / usedTokens) * 100 : 0;
              return (
                <div className="breakdown-card" key={sourceType}>
                  <div className="breakdown-card__head">
                    <span className={`legend-swatch source-${sourceType}`} />
                    <span>{sourceMeta[sourceType].label}</span>
                  </div>
                  <strong>{formatNumber(amount)} tok</strong>
                  <div className="mini-bar"><div className={`mini-bar__fill source-${sourceType}`} style={{ width: `${share}%` }} /></div>
                  <span className="breakdown-card__share">{share.toFixed(1)}%</span>
                </div>
              );
            })
          ) : (
            <div className="empty-card section-empty">暂无类型拆分数据。收到窗口 token 构成后将显示 breakdown。</div>
          )}
        </div>
      </section>

      <section className="insight-panel">
        <div className="section-title-row">
          <h2>Why Your Tokens Are Expensive</h2>
          <span className="section-note">用总结卡解释当前窗口的主要消耗</span>
        </div>
        <div className="insight-grid">
          {insights.length > 0 ? (
            insights.map((insight) => (
              <div className="insight-card" key={insight.id}>
                <div className={`detail-chip source-${insight.tone}`}>{sourceMeta[insight.tone].short}</div>
                <h3>{insight.title}</h3>
                <strong>{insight.value}</strong>
                <p>{insight.detail}</p>
              </div>
            ))
          ) : (
            <div className="empty-card section-empty">暂无洞察卡片。请先通过代理发送请求，系统会基于窗口数据生成 insights。</div>
          )}
        </div>
      </section>
    </main>
  );
}

function MetricCard({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone: SourceType }) {
  return (
    <div className="metric-card">
      <span className="metric-card__label">{label}</span>
      <strong className={`metric-card__value source-text-${tone}`}>{value}</strong>
      {hint ? <span className="metric-card__hint">{hint}</span> : null}
    </div>
  );
}

function formatNumber(value: number | undefined) {
  return new Intl.NumberFormat("en-US").format(value ?? 0);
}

function formatDate(value: number | undefined) {
  if (!value) return "—";
  return new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }).toUpperCase();
}

function formatTime(value: number | undefined) {
  if (!value) return "—";
  return new Date(value).toLocaleTimeString();
}

function shortWindowId(value: string | undefined) {
  if (!value) return "-";
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

function applyEvent(previous: DashboardSnapshot, event: DashboardEvent): DashboardSnapshot {
  if (event.type === "snapshot.update") {
    return event.snapshot;
  }

  const nextEvents = [...previous.recentEvents, event].slice(-400);

  if (event.type === "token.update") {
    return {
      generatedAt: event.ts,
      latestUsage: event.usage,
      windows: updateWindows(previous.windows, event.windowSummary),
      windowVisualizations: updateVisualizations(previous.windowVisualizations, event.visualization),
      recentEvents: nextEvents
    };
  }

  return {
    ...previous,
    generatedAt: event.ts,
    recentEvents: nextEvents
  };
}

function updateWindows(previous: WindowSummary[], summary: WindowSummary) {
  const next = previous.filter((window) => !(window.sessionId === summary.sessionId && window.windowId === summary.windowId));
  next.unshift(summary);
  return next.sort((a, b) => b.updatedAt - a.updatedAt);
}

function updateVisualizations(previous: WindowVisualization[], visualization: WindowVisualization) {
  const next = previous.filter((item) => !(item.sessionId === visualization.sessionId && item.windowId === visualization.windowId));
  next.unshift(visualization);
  return next;
}
