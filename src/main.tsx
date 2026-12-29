import { displayText } from "./core/displayText";
import { currentMessage } from "./core/currentMessage";
import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { subagentAssignment, subagentColor } from "./components/subagentPresentation";
import { faceHash, personalityShape } from "./components/animatedFaceModel";
import { FaceVisual } from "./components/FaceVisual";
import { codexAdapter, genericJsonlAdapter } from "./core/adapters";
import { desktopApi, exitAppFullscreen, toggleAppFullscreen } from "./desktop";
import { formatElapsed } from "./core/reducer";
import type { AgentEvent, AgentStatus } from "./core/protocol";
import {
  observableProviders,
  providerStatusPresentation,
  visibleProviderMessage,
  type ProviderAction,
  type ProviderHealth,
} from "./core/providerPresentation";
import openaiIcon from "@lobehub/icons-static-svg/icons/openai.svg?raw";
import claudeIcon from "@lobehub/icons-static-svg/icons/claude.svg?raw";
import geminiIcon from "@lobehub/icons-static-svg/icons/gemini.svg?raw";
import cursorIcon from "@lobehub/icons-static-svg/icons/cursor.svg?raw";
import githubCopilotIcon from "@lobehub/icons-static-svg/icons/githubcopilot.svg?raw";
import grokIcon from "@lobehub/icons-static-svg/icons/grok.svg?raw";
import openCodeIcon from "@lobehub/icons-static-svg/icons/opencode.svg?raw";
import windsurfIcon from "@lobehub/icons-static-svg/icons/windsurf.svg?raw";
import qwenIcon from "@lobehub/icons-static-svg/icons/qwen.svg?raw";
import metaIcon from "@lobehub/icons-static-svg/icons/meta.svg?raw";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import {
  applySessionEvent,
  groupWorkstreams,
  isActiveStatus,
  projectWorkstreamPresentation,
  replaceSessionSnapshot,
  type AgentSession,
  type Workstream,
} from "./core/workstreams";
import "./styles.css";
import "./message-layout.css";
import { advanceRunRecap, type RunRecap } from "./core/runRecap";
import { RunCelebration } from "./components/RunCelebration";
import { useCompletionSound } from "./components/useCompletionSound";

const PROVIDER_ONBOARDING_KEY = "big-agent.provider-onboarding.v1";
const providerIds = ["codex", "claude", "grok", "cursor", "gemini", "copilot", "windsurf", "opencode"] as const;
const providerDiscoveryIcons: Record<ProviderHealth["id"], string> = {
  codex: openaiIcon,
  claude: claudeIcon,
  grok: grokIcon,
  cursor: cursorIcon,
  gemini: geminiIcon,
  copilot: githubCopilotIcon,
  windsurf: windsurfIcon,
  opencode: openCodeIcon,
};

function providerOnboardingComplete() {
  try { return window.localStorage.getItem(PROVIDER_ONBOARDING_KEY) === "complete"; } catch { return false; }
}

function rememberProviderOnboarding() {
  try { window.localStorage.setItem(PROVIDER_ONBOARDING_KEY, "complete"); } catch { /* The next launch will show discovery again. */ }
}

function providerHealthList(value: unknown): ProviderHealth[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is ProviderHealth => {
    if (!item || typeof item !== "object") return false;
    const candidate = item as Partial<ProviderHealth>;
    return providerIds.includes(candidate.id as ProviderHealth["id"]) && typeof candidate.detail === "string" && Array.isArray(candidate.actions);
  });
}

const activityLabels: Record<AgentStatus, string> = {
  idle: "IDLE", thinking: "THINKING", searching: "SEARCHING", working: "WORKING", command: "TOOL",
  editing: "EDITING", testing: "TESTING", waiting: "WAITING", approval: "APPROVAL", complete: "DONE", stopped: "STOPPED", error: "ERROR",
};

const Clock = React.createContext(0);

// One clock for elapsed-time labels. The rows and board are stable children
// so a tick doesn't rebuild the workstreams or rerender their activity.
function BoardClock({ running, children }: { running: boolean; children: React.ReactNode }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [running]);
  return <Clock.Provider value={now}>{children}</Clock.Provider>;
}

function useViewport() {
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const update = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return viewport;
}

function compactText(value: string, fallback: string) {
  const text = value.replace(/\s+/g, " ").trim();
  return text || fallback;
}


function commandName(command: string) {
  const executable = command.trim().split(/\s+/)[0] ?? "";
  return executable.split("/").pop() ?? executable;
}

function workstreamElapsed(workstream: Workstream, now: number) {
  if (workstream.startedAt === null) return 0;
  return Math.max(0, (workstream.endedAt ?? now) - workstream.startedAt);
}

function plural(count: number, one: string, many = `${one}S`) {
  return `${count} ${count === 1 ? one : many}`;
}

function providerIcon(provider: string, model: string) {
  const identity = `${provider} ${model}`.toLowerCase();
  if (identity.includes("grok") || identity.includes("xai")) return { src: grokIcon, name: "Grok", brand: "grok" };
  if (identity.includes("anthropic") || identity.includes("claude")) return { src: claudeIcon, name: "Claude", brand: "claude" };
  if (identity.includes("openai") || identity.includes("gpt") || identity.includes("o1") || identity.includes("o3")) return { src: openaiIcon, name: "OpenAI", brand: "openai" };
  if (identity.includes("google") || identity.includes("gemini")) return { src: geminiIcon, name: "Google Gemini", brand: "gemini" };
  if (identity.includes("qwen") || identity.includes("alibaba")) return { src: qwenIcon, name: "Qwen", brand: "qwen" };
  if (identity.includes("meta") || identity.includes("llama")) return { src: metaIcon, name: "Meta", brand: "meta" };
  return null;
}

function displayModel(model: string) {
  return model.replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function ModelIdentity({ agents }: { agents: AgentSession[] }) {
  const configurations = [...new Map(agents.map((agent) => {
    const key = `${agent.modelProvider}\u0000${agent.model}\u0000${agent.effort}`;
    return [key, agent] as const;
  })).values()];
  const primary = configurations[0];
  if (!primary || primary.model === "unknown model") return <span className="model-identity model-unknown"><span className="provider-icons"><i>◇</i></span><small>MODEL UNKNOWN</small></span>;
  const label = `${displayModel(primary.model)}${primary.effort ? ` · ${primary.effort.toUpperCase()}` : ""}`;
  const full = configurations.map((agent) => `${displayModel(agent.model)}${agent.effort ? ` · ${agent.effort.toUpperCase()}` : ""}`).join(" + ");
  return <span className="model-identity" title={full}>
    <span className="provider-icons">{configurations.slice(0, 3).map((agent) => {
      const icon = providerIcon(agent.modelProvider, agent.model);
      return <i key={`${agent.modelProvider}-${agent.model}-${agent.effort}`} className={icon ? `provider-icon provider-${icon.brand}` : "provider-icon"} aria-label={icon?.name ?? agent.modelProvider}>
        {icon ? <span className="provider-logo" dangerouslySetInnerHTML={{ __html: icon.src }} /> : "◇"}
      </i>;
    })}</span>
    <small>{label}{configurations.length > 1 ? ` +${configurations.length - 1}` : ""}</small>
  </span>;
}

function activitySteps(agent: AgentSession, privacy: boolean, limit: number, telemetryOnly = false) {
  const steps = [];
  for (const [eventIndex, event] of agent.state.recent.entries()) {
    const status = event.status ?? "working";
    if (eventIndex > 0 && event.meta?.activityClass === "telemetry" && status === "thinking" && !event.tool && !event.command) continue;
    const narrative = event.meta?.activityClass === "narrative";
    const declaredKind = event.meta?.narrativeKind;
    const narrativeKind = declaredKind === "reasoning" || event.kind === "reasoning.summary"
      ? "reasoning"
      : event.kind === "plan"
        ? "plan"
      : declaredKind === "message" || narrative
        ? "message"
        : null;
    if (telemetryOnly && narrativeKind) continue;
    const label = event.label?.toUpperCase() || activityLabels[status];
    const tool = event.tool || (event.command ? commandName(event.command) : "");
    const rawDetail = event.detail || event.command || (event.files?.length ? `Updating ${event.files.slice(0, 2).join(", ")}` : "Working");
    const detail = privacy ? "Agent activity in progress" : displayText(rawDetail, "Working");
    const target = privacy ? "" : event.target || "";
    steps.push({ id: event.id, status, phase: event.phase, label, tool, detail, target, narrativeKind });
    if (steps.length >= limit) break;
  }
  return steps;
}

type ActivityStep = ReturnType<typeof activitySteps>[number];
type RenderedActivity = {
  step: ActivityStep;
  exiting: boolean;
  depth: number;
  exitTop?: number;
};

const ACTIVITY_EXIT_MS = 300;

function headlineDetail(step: ActivityStep) {
  if (step.narrativeKind) return step.detail;
  if (step.phase === "receiving" || step.label === "RESULT RECEIVED") return "Processing a result";
  if (step.status === "testing") return "Running the test suite";
  if (step.status === "editing") return step.target ? `Updating ${step.target.split(/[\\/]/).pop()}` : "Updating the implementation";
  if (step.status === "searching") return step.target ? `Inspecting ${step.target.split(/[\\/]/).pop()}` : "Inspecting the current state";
  if (step.phase === "delegating") return "Coordinating another agent";
  // Command bodies belong in the compact telemetry trail. Promoting them to
  // the room-scale headline makes observation plumbing look like reasoning,
  // particularly for providers that have not emitted narrative text yet.
  if (step.status === "command" || step.phase === "executing") return "Executing the current step";
  return step.detail;
}

function RollingActivity({ steps }: { steps: ActivityStep[] }) {
  const signature = steps.map((step) => [step.id, step.status, step.phase, step.label, step.tool, step.detail, step.target].join("\u0000")).join("\u0001");
  const [rendered, setRendered] = useState<RenderedActivity[]>(() => steps.map((step, depth) => ({ step, exiting: false, depth })));
  const previousVisualTops = useRef(new Map<string, number>());
  const animations = useRef(new Map<string, Animation>());
  const exitTimers = useRef(new Map<string, number>());
  const previousSignature = useRef(signature);
  const animateNextLayout = useRef(true);
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (previousSignature.current === signature) return;
    previousSignature.current = signature;

    // Snapshot each row's *visual* position before cancelling an in-flight
    // animation. Feed updates can arrive faster than the transition duration,
    // so using the previous layout target makes rows jump or reverse direction.
    const root = container.current;
    const rootTop = root?.getBoundingClientRect().top ?? 0;
    const visualTops = new Map<string, number>();
    const relativeTops = new Map<string, number>();
    for (const element of [...(root?.querySelectorAll<HTMLElement>("[data-activity-id]:not(.is-exiting)") ?? [])]) {
      const id = element.dataset.activityId;
      if (!id) continue;
      const top = element.getBoundingClientRect().top;
      visualTops.set(id, top);
      relativeTops.set(id, top - rootTop);
    }
    previousVisualTops.current = visualTops;
    for (const animation of animations.current.values()) animation.cancel();
    animations.current.clear();

    const currentIds = new Set(steps.map((step) => step.id));
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const item of rendered) {
      const id = item.step.id;
      if (currentIds.has(id)) {
        const timer = exitTimers.current.get(id);
        if (timer !== undefined) window.clearTimeout(timer);
        exitTimers.current.delete(id);
      } else if (!item.exiting && !reduceMotion && !exitTimers.current.has(id)) {
        const timer = window.setTimeout(() => {
          exitTimers.current.delete(id);
          setRendered((current) => current.filter((candidate) => candidate.step.id !== id || !candidate.exiting));
        }, ACTIVITY_EXIT_MS);
        exitTimers.current.set(id, timer);
      }
    }

    animateNextLayout.current = true;
    setRendered((current) => {
      const active = steps.map((step, depth) => ({ step, exiting: false, depth }));
      if (reduceMotion) return active;
      const outgoing = current
        .filter((item) => !currentIds.has(item.step.id))
        .map((item) => item.exiting ? item : {
          ...item,
          exiting: true,
          exitTop: relativeTops.get(item.step.id) ?? item.exitTop ?? 0,
        });
      return [...active, ...outgoing];
    });
  }, [signature]);

  useLayoutEffect(() => {
    // Removing an expired absolute-positioned exit row does not change layout.
    // Re-running FLIP then would replay a nearly finished movement and create a
    // visible hitch every 300ms.
    if (!animateNextLayout.current) return;
    animateNextLayout.current = false;
    const elements = [...(container.current?.querySelectorAll<HTMLElement>("[data-activity-id]") ?? [])];
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const element of elements) {
      const id = element.dataset.activityId;
      if (!id || element.classList.contains("is-exiting")) continue;
      const top = element.getBoundingClientRect().top;
      if (reduceMotion) continue;
      const previousTop = previousVisualTops.current.get(id);
      let animation: Animation | undefined;
      if (previousTop === undefined) {
        animation = element.animate([
          { opacity: 0, transform: "translateY(-10px) scale(.985)" },
          { opacity: Number.parseFloat(getComputedStyle(element).opacity), transform: "none" },
        ], { duration: 300, easing: "cubic-bezier(.2,.8,.2,1)" });
      } else if (Math.abs(previousTop - top) > 1) {
        animation = element.animate([
          { transform: `translateY(${previousTop - top}px)` },
          { transform: "none" },
        ], { duration: 360, easing: "cubic-bezier(.2,.8,.2,1)" });
      }
      if (animation) {
        animations.current.set(id, animation);
        animation.onfinish = () => {
          if (animations.current.get(id) === animation) animations.current.delete(id);
        };
      }
    }
  }, [rendered]);

  useEffect(() => () => {
    for (const timer of exitTimers.current.values()) window.clearTimeout(timer);
    for (const animation of animations.current.values()) animation.cancel();
    exitTimers.current.clear();
    animations.current.clear();
  }, []);

  return <div ref={container} className="rolling-activity" aria-label="Recent agent activity">
    {rendered.map(({ step, exiting, depth, exitTop }) => <div
      key={step.id}
      data-activity-id={step.id}
      className={`agent-step telemetry-step telemetry-depth-${Math.min(depth, 4)} ${step.tool ? "has-tool" : "no-tool"} status-${step.status} ${exiting ? "is-exiting" : ""}`}
      style={exiting ? { top: exitTop } : undefined}
    >
      <i className="history-mark" aria-hidden="true">·</i>
      <span className="agent-number" />
      <strong>{step.label}</strong>
      {step.tool && <span className="agent-tool">· {step.tool}</span>}
      <span className="agent-detail">{step.detail}</span>
      {step.target && <span className="agent-target">{step.target}</span>}
    </div>)}
  </div>;
}

function planStepState(step: string, index: number) {
  if (/^\s*(?:\[x\]|✓|done\b|complete\b)/i.test(step)) return "complete";
  if (/^\s*(?:\[-\]|\[~\]|in progress\b|working\b)/i.test(step)) return "current";
  return index === 0 ? "current" : "upcoming";
}

function planStepText(step: string) {
  return displayText(step.replace(/^\s*(?:\[[xX ~-]\]|✓|done\s*[:.-]?|complete\s*[:.-]?|in progress\s*[:.-]?)\s*/i, ""), "Plan step");
}

function AgentPlan({ plan, privacy }: { plan: string[]; privacy: boolean }) {
  if (!plan.length) return null;
  const steps = plan.slice(0, 3);
  return <section className="agent-plan" aria-label="Current plan">
    <ol>{steps.map((step, index) => {
      const state = planStepState(step, index);
      return <li key={`${step}-${index}`} data-state={state}>
        <i aria-hidden="true">{state === "complete" ? "✓" : index + 1}</i>
        <span>{privacy ? "Plan step hidden" : planStepText(step)}</span>
      </li>;
    })}</ol>
  </section>;
}

function latestImagePath(agent: AgentSession) {
  return agent.state.recent.find((event) => event.tool === "view_image" && typeof event.target === "string")?.target ?? "";
}

function AgentPreview({ path }: { path: string }) {
  const [source, setSource] = useState("");
  const [aspectRatio, setAspectRatio] = useState("16 / 9");
  useEffect(() => {
    const desktop = desktopApi();
    let disposed = false;
    setSource("");
    setAspectRatio("16 / 9");
    if (!desktop) return;
    desktop.imagePreview(path).then((value) => { if (!disposed) setSource(value); }).catch(() => undefined);
    return () => { disposed = true; };
  }, [path]);
  if (!source) return null;
  const name = path.split(/[\\/]/).pop() || "Visual context";
  return <figure className="agent-preview">
    <div className="agent-preview-media" style={{ aspectRatio }}>
      <img src={source} alt={`Latest image inspected: ${name}`} onLoad={(event) => {
        const image = event.currentTarget;
        if (image.naturalWidth && image.naturalHeight) setAspectRatio(`${image.naturalWidth} / ${image.naturalHeight}`);
      }} onError={() => setSource("")} />
    </div>
    <figcaption><span>VIEWING</span><b>{name}</b></figcaption>
  </figure>;
}

function fitMessage(focus: HTMLElement, copy: HTMLElement) {
  const { height } = focus.getBoundingClientRect();
  if (!height) return;

  // Measure the full paragraph before deciding whether it needs an ellipsis.
  let low = 16;
  let high = Math.floor(height);
  focus.style.fontSize = `${low}px`;
  copy.style.webkitLineClamp = "";
  copy.style.overflowWrap = "";
  // Allow breaks inside paths or identifiers too wide even at the minimum.
  if (copy.scrollWidth > copy.clientWidth) copy.style.overflowWrap = "anywhere";
  if (copy.getBoundingClientRect().height > height) {
    const style = getComputedStyle(copy);
    const available = height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    copy.style.webkitLineClamp = String(Math.max(1, Math.floor(available / parseFloat(style.lineHeight))));
    return;
  }

  while (low < high) {
    const size = Math.ceil((low + high) / 2);
    focus.style.fontSize = `${size}px`;
    if (copy.getBoundingClientRect().height <= height && copy.scrollWidth <= copy.clientWidth) low = size;
    else high = size - 1;
  }
  focus.style.fontSize = `${low}px`;
}

const AgentLine = memo(function AgentLine({ agent, privacy }: { agent: AgentSession; privacy: boolean }) {
  const message = currentMessage(agent, privacy);
  const focus = useRef<HTMLDivElement>(null);
  const copy = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = focus.current;
    const text = copy.current;
    if (!element || !text || !message) return;
    const fit = () => fitMessage(element, text);
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    document.fonts.addEventListener("loadingdone", fit);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", fit);
      element.style.fontSize = "";
      text.style.webkitLineClamp = "";
      text.style.overflowWrap = "";
    };
  }, [message]);
  const telemetry = activitySteps(agent, privacy, 1, true);
  return <li className={`agent-message status-${agent.state.status}`}>
    <div ref={focus} className={`message-focus ${message ? "" : "awaiting-update"}`}>
      <span ref={copy} className="message-copy" title={message}>{message || "Waiting for an update"}</span>
    </div>
    <RollingActivity steps={telemetry} />
  </li>;
});

function WorkstreamElapsed({ workstream }: { workstream: Workstream }) {
  const now = React.useContext(Clock);
  return <time>{formatElapsed(workstreamElapsed(workstream, now))}</time>;
}

function AgentTeam({ agents, privacy, family }: { agents: AgentSession[]; privacy: boolean; family: number }) {
  const [expanded, setExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const selected = agents.find(agent => agent.id === selectedId);
  const ordered = [...agents.filter(agent => isActiveStatus(agent.state.status) || agent.state.attention), ...agents.filter(agent => !isActiveStatus(agent.state.status) && !agent.state.attention)];
  const visible = expanded ? ordered : ordered.slice(0, 3);
  const finished = agents.filter(agent => agent.state.status === "complete" || agent.state.status === "stopped").length;
  const active = agents.filter(agent => isActiveStatus(agent.state.status)).length;
  return <section className="agent-team" aria-label="Subagents">
    <div className="team-heading"><span>TEAM · {active} ACTIVE{finished ? ` · ${finished} FINISHED` : ""}</span>
      {agents.length > 3 && <button onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>{expanded ? "LESS" : `+${agents.length - 3} MORE`}</button>}
    </div>
    <div className="team-members">{visible.map(agent => <button key={agent.id} className={`team-member ${agent.state.attention ? "team-attention" : ""}`} aria-pressed={selectedId === agent.id} onClick={() => setSelectedId(selectedId === agent.id ? "" : agent.id)}>
      <span className="baby-bot"><FaceVisual status={agent.state.status} phase={agent.state.phase} label={agent.state.label} seed={faceHash(agent.id)} personality={faceHash(agent.id)} shape={personalityShape(family)} color={subagentColor(agent)} attention={agent.state.attention} /></span>
      <span className="team-copy"><b>{privacy ? "SUBAGENT" : agent.agentName}</b>{!privacy && subagentAssignment(agent) && <span className="team-assignment" title={subagentAssignment(agent)}>{subagentAssignment(agent)}</span>}<span className="team-status">{agent.state.label}</span><ModelIdentity agents={[agent]} /></span>
    </button>)}</div>
    {selected && <div className="team-detail"><div><b>{privacy ? "SUBAGENT" : selected.agentName}</b><button onClick={() => setSelectedId("")} aria-label="Close subagent activity">×</button></div>{!privacy && <p className="team-assignment">{subagentAssignment(selected)}{selected.agentRole ? ` · Role: ${selected.agentRole}` : ""}</p>}<p>{privacy ? "Activity hidden" : selected.state.detail}</p><ol>{activitySteps(selected, privacy, 3).map((step, index) => <li key={index}>{headlineDetail(step)}</li>)}</ol></div>}
  </section>;
}

const WorkstreamRow = memo(function WorkstreamRow({ workstream, personality, privacy, agentLimit, showPreview }: { workstream: Workstream; personality: number; privacy: boolean; agentLimit: number; showPreview: boolean }) {
  const children = workstream.agents.filter(agent => Boolean(agent.parentSessionId));
  const parents = workstream.agents.filter(agent => !agent.parentSessionId);
  const visibleAgents = parents.slice(0, agentLimit);
  const extra = parents.length - visibleAgents.length;
  const previewPath = showPreview && !privacy ? workstream.agents.map(latestImagePath).find(Boolean) : undefined;
  const titledAgents = parents.some((agent) => agent.sessionTitle) ? parents : workstream.agents;
  const sessionTitles = [...new Set(titledAgents.map((agent) => displayText(agent.sessionTitle, "")).filter((title) => title && title.toLowerCase() !== workstream.name.toLowerCase()))];
  const sessionTitle = privacy || !sessionTitles.length ? "" : `${sessionTitles[0]}${sessionTitles.length > 1 ? ` +${sessionTitles.length - 1}` : ""}`;
  return <article className={`workstream message-first status-${workstream.status} ${children.length ? "has-team" : "single-agent"} ${workstream.attention ? "needs-attention" : ""}`}>
    <aside className="agent-sidebar">
      <div className="project-heading"><h2>{privacy ? "WORKSTREAM" : workstream.name}</h2><span>×{workstream.agents.length}</span></div>
      <WorkstreamElapsed workstream={workstream} />
      <div className="agent-stage">
        <FaceVisual status={parents[0]?.state.status ?? workstream.status} phase={parents[0]?.state.phase ?? workstream.phase} label={workstream.label} seed={personality} personality={personality} attention={workstream.attention} />
        {previewPath && <AgentPreview path={previewPath} />}
      </div>
      <div className="sidebar-status">
        <strong>{workstream.label}</strong>
        <span aria-hidden={workstream.phase !== "planning"}>Planning the next step</span>
      </div>
    </aside>
    <div className="message-heading">
      {sessionTitle && <span className="message-task" title={sessionTitles.join(" + ")}>{sessionTitle}</span>}
      <span className="message-agent-name">{privacy ? "AGENT" : parents[0]?.agentName ?? "AGENT"}</span>
      <ModelIdentity agents={parents.length ? parents : workstream.agents.slice(0, 1)} />
    </div>
    <div className="message-panel">
      <ol>{visibleAgents.map(agent => <AgentLine key={agent.id} agent={agent} privacy={privacy} />)}</ol>
      {extra > 0 && <p className="extra-agents">+ {extra} MORE AGENTS</p>}
      {children.length > 0 && <AgentTeam agents={children} privacy={privacy} family={personality} />}
    </div>
  </article>;
}, (previous, next) => {
  if (previous.personality !== next.personality || previous.privacy !== next.privacy
    || previous.agentLimit !== next.agentLimit || previous.showPreview !== next.showPreview) return false;
  const a = previous.workstream;
  const b = next.workstream;
  return a.id === b.id && a.name === b.name && a.status === b.status && a.phase === b.phase
    && a.label === b.label && a.attention === b.attention && a.startedAt === b.startedAt
    && a.endedAt === b.endedAt && a.updatedAt === b.updatedAt && a.agents.length === b.agents.length
    && a.agents.every((agent, index) => agent === b.agents[index]);
});

function ProviderDiscovery({ providers, busy, onboarding, onAction, onContinue }: {
  providers: ProviderHealth[];
  busy: string;
  onboarding: boolean;
  onAction: (provider: ProviderHealth["id"], action: ProviderAction["id"]) => void;
  onContinue: () => void;
}) {
  const visible = observableProviders(providers);
  const discovering = providers.length === 0;
  const found = visible.length > 0;
  return <section className="empty-state provider-ready-state" aria-live="polite">
    <i className={`idle-dot ${found ? "is-live" : ""}`} />
    <h1>FIND MY AGENTS</h1>
    <p className="provider-intro">Checking supported agent connections on this machine</p>
    <div className="provider-readiness" aria-label="Agent provider telemetry status">
      {providers.map((provider) => {
        const status = providerStatusPresentation(provider.state);
        return <article key={provider.id} className={`provider-health state-${provider.state}`}>
          <div className="provider-health-heading">
            <span className={`provider-health-logo provider-${provider.id}`} dangerouslySetInnerHTML={{ __html: providerDiscoveryIcons[provider.id] }} />
            <div><b>{provider.label}</b><small>{provider.transport}</small></div>
            <span className={`provider-status-chip tone-${status.tone}`}><i aria-hidden="true" />{status.label}</span>
          </div>
          <p>{provider.detail}</p>
          {provider.actions.length > 0 && <div className="provider-actions">{provider.actions.map((action) => {
            const key = `${provider.id}:${action.id}`;
            return <button key={action.id} className={action.id === "remove" ? "is-remove" : undefined} disabled={busy === key} onClick={() => onAction(provider.id, action.id)}>{busy === key ? "WORKING…" : action.label}</button>;
          })}</div>}
        </article>;
      })}
      {providers.length === 0 && <article className="provider-health state-connecting"><div className="provider-health-heading"><div><b>DISCOVERING PROVIDERS</b><small>LOCAL TELEMETRY</small></div><span className="provider-status-chip tone-neutral"><i aria-hidden="true" />CONNECTING</span></div><p>Checking official app servers, hooks, plugins, telemetry, and event streams</p></article>}
    </div>
    <div className={`provider-discovery-result ${found ? "has-agents" : discovering ? "is-discovering" : "has-no-agents"}`}>
      <div className="empty-face provider-ready-face"><FaceVisual
        status={found ? "complete" : "idle"}
        phase={found ? "completing" : "idle"}
        label={found ? "FOUND" : discovering ? "SEARCHING" : "NO AGENTS"}
        seed={found ? 29 : 17}
        personality={found ? 1 : 7}
        attention={false}
        shape={found ? "blob" : discovering ? "egg" : "wedge"}
        color={found ? "green" : discovering ? "gray" : "red"}
        expression={found ? "celebrate" : discovering ? "radar" : "confused"}
      /></div>
      <p>{discovering ? "Looking for supported agents…" : visibleProviderMessage(providers)}</p>
    </div>
    <button className="provider-continue" onClick={onContinue}>{onboarding ? "CONTINUE TO BIGAGENT" : "DONE"}</button>
  </section>;
}

function OperationalReady() {
  return <section className="empty-state operational-ready" aria-live="polite">
    <i className="idle-dot" />
    <h1>READY</h1>
    <p>Waiting for an agent</p>
    <div className="empty-face"><FaceVisual status="idle" phase="idle" label="READY" seed={41} personality={3} attention={false} shape="egg" color="blue" expression="idle" /></div>
  </section>;
}

function ControlIcon({ name }: { name: "connections" | "fullscreen" | "lock" | "unlock" | "status" | "sound" | "muted" | "pin" }) {
  const paths = {
    sound: "M11 4 6 8H3v8h3l5 4V4Zm4 4a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14",
    muted: "M11 4 6 8H3v8h3l5 4V4Zm5 5 5 6m0-6-5 6",
    connections: "M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-12 0V8Zm6 9v4",
    fullscreen: "M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5",
    pin: "M7 3h10l-1.5 7 3.5 3.5V15H5v-1.5L8.5 10 7 3ZM12 15v6",
    lock: "M6 10h12v11H6V10Zm2 0V6a4 4 0 0 1 8 0v4",
    unlock: "M6 10h12v11H6V10Zm2 0V6a4 4 0 0 1 8 0",
    status: "M3 12h4l3-8 4 16 3-8h4",
  };
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

const pinPreference = "big-agent.always-on-top.v1";

function WindowPin() {
  const desktop = desktopApi();
  const [pinned, setPinned] = useState(false);
  const [pending, setPending] = useState(true);
  const [failed, setFailed] = useState(false);

  async function applyPin(next: boolean) {
    if (!desktop?.setAlwaysOnTop) return;
    setPending(true);
    try {
      const applied = await desktop.setAlwaysOnTop(next);
      setPinned(applied);
      setFailed(applied !== next);
      if (applied === next) {
        try { localStorage.setItem(pinPreference, applied ? "on" : "off"); } catch { /* Keep the choice for this window. */ }
      }
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    let saved = false;
    try { saved = localStorage.getItem(pinPreference) === "on"; } catch { /* Unpinned by default. */ }
    void applyPin(saved);
  }, []);

  if (!desktop?.setAlwaysOnTop) return null;
  return <button className={`window-pin ${pinned ? "is-active" : ""}`} disabled={pending}
    onClick={() => void applyPin(!pinned)} aria-label="Always on top" aria-pressed={pinned}
    title={failed ? "Could not change Always on top. Click to retry." : pinned ? "Unpin window" : "Keep window on top"}>
    <ControlIcon name="pin" />
  </button>;
}

function App() {
  const [runState, setRunState] = useState<{ sessions: Record<string, AgentSession>; recap: RunRecap | null }>({ sessions: {}, recap: null });
  const { sessions, recap } = runState;
  const setSessions = (update: (old: Record<string, AgentSession>) => Record<string, AgentSession>) => setRunState(old => {
    const sessions = update(old.sessions);
    if (sessions === old.sessions) return old;
    return { sessions, recap: advanceRunRecap(old.recap, sessions, Date.now()) };
  });
  const showRecap = recap?.status === "complete" && !Object.values(sessions).some(agent => agent.state.status === "error");
  const [inspection, setInspection] = useState(false);
  const [help, setHelp] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [syncError, setSyncError] = useState("");
  const [providers, setProviders] = useState<ProviderHealth[]>([]);
  const [providerBusy, setProviderBusy] = useState("");
  const [providerOnboardingDone, setProviderOnboardingDone] = useState(providerOnboardingComplete);
  const [providerSetupOpen, setProviderSetupOpen] = useState(() => !providerOnboardingComplete());
  const completionSound = useCompletionSound(recap?.status, Boolean(showRecap) && !providerSetupOpen);
  const [expiryTick, setExpiryTick] = useState(0);
  const now = useMemo(() => Date.now(), [sessions, expiryTick]);
  const viewport = useViewport();
  const workstreams = useMemo(() => groupWorkstreams(sessions, now), [sessions, now]);
  const {
    liveWorkstreams,
    liveAgents,
    attentionCount,
    recentlyDone,
    boardWorkstreams,
    nextExpiry,
  } = useMemo(() => projectWorkstreamPresentation(workstreams, now), [workstreams, now]);
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const delay = Math.max(0, Math.min(nextExpiry - Date.now(), 2_147_483_647));
    const timer = window.setTimeout(() => setExpiryTick(tick => tick + 1), delay);
    return () => window.clearTimeout(timer);
  }, [nextExpiry, expiryTick]);
  const useAgentTiles = boardWorkstreams.length > 5;
  const displayWorkstreams = boardWorkstreams;
  const rowBudget = (viewport.height - 64) / Math.max(1, useAgentTiles ? Math.ceil(displayWorkstreams.length / 3) : displayWorkstreams.length);
  const agentLimit = viewport.width < 700 ? 1 : rowBudget >= 300 ? 4 : rowBudget >= 220 ? 3 : rowBudget >= 155 ? 2 : 1;

  const apply = (event: AgentEvent, source = "protocol") => setSessions((old) => applySessionEvent(old, event, Date.now(), source));

  useEffect(() => {
    const desktop = desktopApi();
    if (!desktop) return;
    let disposed = false;
    let stopSnapshots: (() => void) | undefined;
    let stopProtocol: (() => void) | undefined;
    const sourceFor = (event: AgentEvent, fallback: string) => typeof event.meta?.source === "string" && event.meta.source ? event.meta.source : fallback;
    const replaceSnapshot = (payloads: unknown, fallbackSource = "codex-desktop-fallback", authoritativeSources?: string[]) => {
      if (disposed || !Array.isArray(payloads)) return;
      const events = payloads.map((payload) => genericJsonlAdapter.ingest(payload)).filter((event): event is AgentEvent => event !== null).map((event) => {
        const source = sourceFor(event, fallbackSource);
        return { ...event, meta: { ...event.meta, source } };
      });
      const sources = authoritativeSources ?? [...new Set(events.map((event) => sourceFor(event, fallbackSource)))];
      setSessions((old) => replaceSessionSnapshot(old, events, sources));
      setSyncError("");
    };
    const connect = async () => {
      try {
        stopSnapshots = desktop.onSessions((payloads) => replaceSnapshot(payloads, "codex-desktop-fallback", ["codex-desktop-fallback"]));
        stopProtocol = desktop.onEvent((payload) => {
          const event = genericJsonlAdapter.ingest(payload) ?? codexAdapter.ingest(payload);
          if (event) apply(event, sourceFor(event, "protocol"));
        });
        const payloads = await desktop.getSessions();
        replaceSnapshot(payloads);
      } catch (error) {
        if (!disposed) setSyncError(error instanceof Error ? error.message : String(error));
      }
    };
    connect();
    return () => {
      disposed = true;
      stopSnapshots?.();
      stopProtocol?.();
    };
  }, []);

  useEffect(() => {
    const desktop = desktopApi();
    if (!desktop || !providerSetupOpen) return;
    let disposed = false;
    const update = (payload: unknown) => { if (!disposed) setProviders(providerHealthList(payload)); };
    const stop = desktop.onProviders(update);
    desktop.getProviders().then(update).catch((error) => {
      if (!disposed) setSyncError(error instanceof Error ? error.message : String(error));
    });
    return () => { disposed = true; stop(); };
  }, [providerSetupOpen]);

  const providerAction = (provider: ProviderHealth["id"], action: ProviderAction["id"]) => {
    const desktop = desktopApi();
    if (!desktop) return;
    if (action === "remove" && !window.confirm("Remove BIG AGENT's observation integration for this provider? Your other hooks and settings will be preserved.")) return;
    const key = `${provider}:${action}`;
    setProviderBusy(key);
    setSyncError("");
    desktop.providerAction(provider, action).then((payload) => setProviders(providerHealthList(payload))).catch((error) => {
      setSyncError(error instanceof Error ? error.message : String(error));
    }).finally(() => setProviderBusy(""));
  };

  const finishProviderSetup = () => {
    rememberProviderOnboarding();
    setProviderOnboardingDone(true);
    setProviderSetupOpen(false);
  };

  useEffect(() => {
    const desktop = desktopApi();
    if (!desktop) return;
    desktop.setScreenAwake(liveAgents.length > 0).catch(() => undefined);
  }, [liveAgents.length]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "f") toggleAppFullscreen().catch(() => undefined);
      if (event.key === "Escape") { exitAppFullscreen().catch(() => undefined); setHelp(false); setProviderSetupOpen(false); setInspection(false); }
      if (event.key.toLowerCase() === "i") { setProviderSetupOpen(false); setInspection((value) => !value); }
      if (event.key === "?") setHelp((value) => !value);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const summary = showRecap
    ? `${plural(Object.keys(recap.participants).length, "AGENT")} COMPLETED`
    : liveWorkstreams.length > 0
    ? `${plural(liveWorkstreams.length, "WORKSTREAM")} · ${plural(liveAgents.filter(agent => !agent.parentSessionId).length, "LEAD")} · ${plural(liveAgents.filter(agent => agent.parentSessionId).length, "SUBAGENT")}${attentionCount ? ` · ${attentionCount} NEEDS YOU` : ""}${recentlyDone ? ` · ${recentlyDone} RECENTLY DONE` : ""}`
    : boardWorkstreams.length > 0
      ? attentionCount
        ? `${plural(boardWorkstreams.length, "WORKSTREAM")} · ${attentionCount} NEEDS YOU`
        : `${plural(boardWorkstreams.length, "WORKSTREAM")} · ${recentlyDone} RECENTLY DONE`
    : "WAITING FOR AN AGENT";

  return <main className={`app board-count-${Math.min(Math.max(displayWorkstreams.length, 1), 9)} ${useAgentTiles ? "agent-tile-board" : ""} ${rowBudget < 190 ? "layout-compact" : ""} ${viewport.width < 700 ? "layout-narrow" : ""} ${viewport.width / viewport.height < .78 ? "layout-portrait" : ""} ${attentionCount ? "has-attention" : ""}`}>
    {providerSetupOpen
      ? <ProviderDiscovery providers={providers} busy={providerBusy} onboarding={!providerOnboardingDone} onAction={providerAction} onContinue={finishProviderSetup} />
      : showRecap
        ? <RunCelebration key={recap.startedAt} recap={recap} />
      : displayWorkstreams.length > 0
      ? <BoardClock running={liveAgents.length > 0}>
          <section className="workstream-board" aria-live="polite">{displayWorkstreams.map((workstream) => <WorkstreamRow key={workstream.id} workstream={workstream} personality={faceHash(workstream.agents[0].workstreamId)} privacy={privacy} agentLimit={agentLimit} showPreview={!useAgentTiles && viewport.width > 620} />)}</section>
        </BoardClock>
      : <OperationalReady />}

    <nav className="board-controls" aria-label="Display controls">
      <button className={`board-status ${inspection ? "is-active" : ""} ${syncError ? "has-feed-error" : ""}`} onClick={() => { setProviderSetupOpen(false); setInspection(value => !value); }} aria-label="Activity and status" aria-expanded={inspection} aria-controls="activity-panel" title="Activity and status (I)">
        <ControlIcon name="status" /><span>{syncError ? "Feed issue" : providerSetupOpen ? "Connections" : showRecap ? "Run complete" : liveWorkstreams.length ? `${plural(liveWorkstreams.length, "task", "tasks")} · ${plural(liveAgents.length, "agent", "agents")}` : "Ready"}</span>
      </button>
      <button className={providerSetupOpen ? "is-active" : ""} onClick={() => { setInspection(false); setProviderSetupOpen(value => !value); }} aria-label="Manage agent connections" aria-pressed={providerSetupOpen} title="Agent connections"><ControlIcon name="connections" /></button>
      <WindowPin />
      <button onClick={() => toggleAppFullscreen().catch(() => undefined)} aria-label="Toggle fullscreen" title="Fullscreen (F)"><ControlIcon name="fullscreen" /></button>
      <button onClick={completionSound.toggle} aria-label="Completion sound" aria-pressed={completionSound.enabled} title={completionSound.enabled ? "Completion sound on" : "Completion sound off"}><ControlIcon name={completionSound.enabled ? "sound" : "muted"} /></button>
      <button className={privacy ? "is-active" : ""} onClick={() => setPrivacy(value => !value)} aria-label="Toggle privacy" aria-pressed={privacy} title={privacy ? "Privacy on" : "Privacy off"}><ControlIcon name={privacy ? "lock" : "unlock"} /></button>
    </nav>

    {inspection && <aside className="inspection" id="activity-panel" aria-label="Activity and status">
      <div className="inspection-heading"><h2>ACTIVITY & STATUS</h2><button onClick={() => setInspection(false)} aria-label="Close activity and status">×</button></div>
      <div className="completion-sound-controls"><span>Completion sound {completionSound.enabled ? "on" : "off"}</span><button onClick={() => void completionSound.preview()}>Preview chime</button>{completionSound.error && <p role="status">{completionSound.error}</p>}</div>
      <div className="inspection-status"><p>{summary}</p>{syncError && <p role="alert">{syncError}</p>}<p className="quiet">{privacy ? "Privacy on · activity text hidden" : "Privacy off · activity text visible"}</p></div>
      {(showRecap ? groupWorkstreams(recap.participants, recap.endedAt ?? now, Infinity) : workstreams).map((workstream) => <section key={workstream.id}><h3>{privacy ? "WORKSTREAM" : workstream.name}</h3>{workstream.agents.map((agent) => <article key={agent.id}><b>{privacy ? agent.state.label : `${agent.agentName} · ${agent.state.label}`}</b><span>{privacy ? "Activity hidden" : displayText((showRecap && agent.lastMessage) || agent.state.detail || agent.state.command || agent.state.status, agent.state.label)}</span><AgentPlan plan={agent.state.plan} privacy={privacy} /><ol className="inspection-history">{activitySteps(agent, privacy, 10).map(step => <li key={step.id}>{step.label} · {step.detail}</li>)}</ol></article>)}</section>)}
      {!showRecap && workstreams.length === 0 && <p className="quiet">No live activity.</p>}
    </aside>}

    {help && <div className="help" role="dialog"><button onClick={() => setHelp(false)}>×</button><h2>SHORTCUTS</h2><p><kbd>F</kbd> fullscreen <kbd>Esc</kbd> exit</p><p><kbd>I</kbd> inspection</p><p><kbd>?</kbd> this guide</p></div>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<App />);
