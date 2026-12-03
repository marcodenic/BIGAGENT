import { displayText } from "./displayText";
import type { AgentEvent } from "./protocol";
import type { AgentSession } from "./workstreams";

export interface MessageStream {
  id: string;
  chunks: Record<number, string>;
}

/** MessageDisplay delivers new lines, not the full message; its final delta
 * can be empty. Keep batches independently so retries and reordered delivery
 * cannot duplicate or discard text. Retain at most 64 KiB for display. */
export function streamedMessage(event: AgentEvent, previous?: MessageStream) {
  const id = event.meta?.messageId;
  const index = event.meta?.messageIndex;
  const delta = event.meta?.messageDelta;
  if (typeof id !== "string" || typeof index !== "number" || !Number.isInteger(index) || index < 0
    || typeof delta !== "string") return undefined;
  const chunks = { ...(previous?.id === id ? previous.chunks : {}), [index]: delta };
  const retained: Record<number, string> = {};
  let text = "";
  for (const key of Object.keys(chunks).map(Number).sort((a, b) => a - b).slice(0, 1024)) {
    const chunk = chunks[key].slice(0, 65_536 - text.length);
    retained[key] = chunk;
    text += chunk;
    if (text.length === 65_536) break;
  }
  return { stream: { id, chunks: retained }, text: usefulMessage(text) };
}

export function usefulMessage(value: string) {
  const text = displayText(value, "");
  return /^(?:planning (?:the )?next step|thinking|working|waiting for (?:an? )?agent|running(?: command)?|processing (?:a )?result)[.!…\s]*$/i.test(text) ? "" : text;
}

/** Retain public updates, never command bodies or generic transport status. */
export function narrativeMessage(event: AgentEvent) {
  if (event.meta?.activityClass === "narrative" || event.kind === "reasoning.summary"
    || (event.kind === "activity" && event.meta?.product !== "claude" && event.meta?.activityClass !== "telemetry" && !event.tool && !event.command)) {
    return usefulMessage(event.detail ?? "");
  }
  return "";
}

export function currentMessage(agent: AgentSession, privacy: boolean) {
  if (privacy) return "Agent activity in progress";
  const state = agent.state;
  const latest = state.recent[0];
  const claude = latest?.meta?.product === "claude";
  if (state.attention || state.status === "stopped" || (state.status === "complete" && !claude)) {
    return displayText(state.detail, state.label);
  }
  const message = agent.latestNarrative || usefulMessage(agent.lastMessage);
  if (message || !claude) return message;
  if (latest.command) {
    const tool = latest.tool || "command";
    return latest.kind === "command.end" ? `${tool} finished` : `Running ${tool}`;
  }
  return displayText(state.detail, state.label);
}
