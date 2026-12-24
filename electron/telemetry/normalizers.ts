import { commandActivity } from "../command-activity";
import { isAgentEvent, normalizeSimpleEvent, type AgentEvent, type AgentPhase, type AgentStatus, type EventKind, type SimpleEvent } from "../../src/core/protocol";

export type TelemetryFormat = "protocol" | "hook" | "otlp-traces" | "otlp-logs" | "otlp-metrics" | "opencode" | "acp" | "codex-app-server" | "codex-json";

export interface TelemetryEnvelope {
  source: string;
  product: string;
  transport: string;
  format: TelemetryFormat;
  payload: unknown;
  receivedAt?: number;
  direction?: "client-to-agent" | "agent-to-client";
}

type Json = Record<string, unknown>;

function object(value: unknown): Json {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(...values: unknown[]) {
  return values.find((value): value is string => typeof value === "string" && value.trim().length > 0)?.trim();
}

function planSteps(...values: unknown[]) {
  const steps = values.flatMap(array).map((value) => {
    if (typeof value === "string") return value.trim();
    const item = object(value);
    const content = text(item.content, item.step, item.title, item.description, item.text, item.label) ?? "";
    const status = key(item.status);
    if (!content) return "";
    if (/complete|done/.test(status)) return `[x] ${content}`;
    if (/progress|active|working/.test(status)) return `[~] ${content}`;
    return content;
  }).filter(Boolean);
  return steps.length ? [...new Set(steps)].slice(0, 6) : undefined;
}

function uniqueTextParts(value: unknown) {
  const seen = new Set<string>();
  return array(value)
    .map((part) => typeof part === "string" ? part.trim() : text(object(part).text) ?? "")
    .filter((part) => part.length > 0 && !seen.has(part) && Boolean(seen.add(part)));
}

function numberValue(...values: unknown[]) {
  return values.find((value): value is number => typeof value === "number" && Number.isFinite(value));
}

function key(value: unknown) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function stableToken(value: string) {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function timestamp(value: unknown, fallback: number) {
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
    if (/^\d+$/.test(value)) value = Number(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const milliseconds = value > 1e15 ? value / 1e6 : value > 1e12 ? value : value * 1e3;
    return new Date(milliseconds).toISOString();
  }
  return new Date(fallback).toISOString();
}

function nested(value: Json, name: string) {
  return object(value[name]);
}

function firstNestedText(value: Json, names: string[]) {
  for (const name of names) {
    const direct = text(value[name]);
    if (direct) return direct;
  }
  return undefined;
}

function sessionMetadata(payload: Json, envelope: TelemetryEnvelope, extra: Json = {}) {
  const session = nested(payload, "session");
  const thread = nested(payload, "thread");
  const project = nested(payload, "project");
  const agent = nested(payload, "agent");
  const model = nested(payload, "model");
  const workspaceRoots = array(payload.workspace_roots ?? payload.workspaceRoots);
  const modelParams = array(payload.model_params ?? payload.modelParams).map(object);
  const claudeParentId = envelope.format === "hook" && envelope.product === "claude" ? text(payload.session_id, payload.sessionId) : undefined;
  const claudeAgentId = claudeParentId ? text(payload.agent_id, payload.agentId) : undefined;
  const sessionId = claudeAgentId ?? firstNestedText(payload, ["session_id", "sessionId", "conversation_id", "conversationId", "trajectory_id", "trajectoryId", "thread_id", "threadId", "task_id", "taskId"])
    ?? text(session.id, thread.id, extra.sessionId);
  const parentSessionId = claudeAgentId ? claudeParentId : firstNestedText(payload, ["parent_session_id", "parentSessionId", "parent_thread_id", "parentThreadId", "parent_id", "parentId", "parentID"]);
  const workstreamId = firstNestedText(payload, ["workstream_id", "workstreamId", "project_id", "projectId"])
    ?? (claudeAgentId ? claudeParentId : parentSessionId)
    ?? text(project.id, extra.workstreamId, sessionId);
  const cwd = firstNestedText(payload, ["cwd", "directory", "workspace", "workspace_path", "workspacePath", "workspace_root", "workspaceRoot"])
    ?? text(workspaceRoots[0]);
  const effort = modelParams.find((item) => key(item.id) === "effort");
  return {
    source: envelope.source,
    product: envelope.product,
    transport: envelope.transport,
    direction: envelope.direction,
    sessionId,
    parentSessionId,
    threadId: claudeAgentId ? claudeParentId : text(thread.id, payload.thread_id, payload.threadId),
    // Claude's prompt ID is shared by lifecycle, tool and message hooks.
    // MessageDisplay also has a turn_id; preferring that only for messages
    // makes every subsequent tool hook appear to start a different run.
    turnId: text(envelope.product === "claude" && envelope.format === "hook" ? text(payload.prompt_id, payload.promptId) : undefined,
      payload.turn_id, payload.turnId, payload.execution_id, payload.executionId, payload.prompt_id, payload.promptId, payload.generation_id, payload.generationId, extra.turnId),
    workstreamId,
    workstreamName: text(project.name, payload.project_name, payload.projectName, cwd?.split(/[\\/]/).filter(Boolean).pop()),
    project: text(project.name, payload.project_name, payload.projectName, cwd),
    sessionTitle: text(payload.session_title, payload.sessionTitle, payload.custom_title, payload.customTitle, session.title, thread.title, extra.sessionTitle),
    agentName: text(agent.name, payload.agent_name, payload.agentName, claudeAgentId ? payload.agent_type ?? payload.agentType : undefined, extra.agentName, claudeAgentId ? undefined : envelope.product),
    agentRole: text(payload.agentRole, payload.agent_role, agent.role, claudeAgentId ? payload.agent_type ?? payload.agentType : undefined, extra.agentRole),
    agentPath: text(payload.agentPath, payload.agent_path, extra.agentPath),
    agentTaskTitle: text(payload.agentTaskTitle, extra.agentTaskTitle),
    modelProvider: text(model.provider, payload.model_provider, payload.modelProvider, extra.modelProvider, envelope.product),
    model: text(model.id, model.name, payload.model_id, payload.modelId, payload.model_name, payload.modelName, payload.model, extra.model),
    effort: text(payload.reasoning_effort, payload.reasoningEffort, payload.effort, nested(payload, "output_config").effort, effort?.value, extra.effort),
    ...extra,
  };
}

function makeEvent(
  envelope: TelemetryEnvelope,
  payload: Json,
  status: AgentStatus,
  kind: EventKind,
  options: Partial<AgentEvent> & { identity?: string } = {},
): AgentEvent {
  const receivedAt = envelope.receivedAt ?? Date.now();
  const { identity: explicitIdentity, meta: optionMeta, ...eventOptions } = options;
  const meta = { ...sessionMetadata(payload, envelope), ...object(optionMeta) };
  const identity = explicitIdentity ?? [
    envelope.source,
    kind,
    status,
    meta.sessionId,
    payload.id,
    payload.event_id,
    payload.eventId,
    payload.timestamp,
    payload.time,
    options.tool,
    options.detail,
  ].map((value) => String(value ?? "")).join("|");
  return {
    version: 1,
    id: `${envelope.source}-${stableToken(identity)}`,
    timestamp: timestamp(payload.timestamp ?? payload.time ?? payload.created_at ?? payload.createdAt, receivedAt),
    kind,
    status,
    ...eventOptions,
    meta,
  };
}

function toolActivity(toolName: string | undefined, detail?: string) {
  const normalized = key(toolName);
  if (/^task(create|update|list|get)$/.test(normalized)) return { status: "working" as const, phase: "planning" as const, label: "TASKS", detail: detail || "Updating task list", tool: toolName };
  if (/search|web|browser|fetch|grep|find/.test(normalized)) return { status: "searching" as const, phase: "searching" as const, label: "SEARCHING", detail: detail || "Searching", tool: toolName };
  if (/edit|write|patch|replace|notebook|filechange/.test(normalized)) return { status: "editing" as const, phase: "editing" as const, label: "EDITING", detail: detail || "Updating files", tool: toolName };
  if (/test|vitest|jest|pytest|check|lint/.test(normalized)) return { status: "testing" as const, phase: "testing" as const, label: "RUNNING TESTS", detail: detail || "Running tests", tool: toolName };
  if (/spawn|^task$|subagent|delegate/.test(normalized)) return { status: "working" as const, phase: "delegating" as const, label: "DELEGATING", detail: detail || "Starting another agent", tool: toolName };
  return { status: "command" as const, phase: "executing" as const, label: "RUNNING", detail: detail || (toolName ? `Using ${toolName}` : "Using a tool"), tool: toolName };
}

function protocolEvents(envelope: TelemetryEnvelope): AgentEvent[] {
  return array(envelope.payload).length && Array.isArray(envelope.payload)
    ? envelope.payload.flatMap((payload) => protocolEvents({ ...envelope, payload }))
    : (() => {
      if (isAgentEvent(envelope.payload)) {
        return [{ ...envelope.payload, meta: { ...envelope.payload.meta, source: envelope.source, product: envelope.product, transport: envelope.transport } }];
      }
      const payload = object(envelope.payload);
      if (!("status" in payload)) return [];
      const normalized = normalizeSimpleEvent(payload as unknown as SimpleEvent, `${envelope.source}-${stableToken(JSON.stringify(payload))}`);
      normalized.meta = { ...sessionMetadata(payload, envelope), ...normalized.meta };
      return [normalized];
    })();
}

function hookEvents(envelope: TelemetryEnvelope) {
  const payload = object(envelope.payload);
  const toolInfo = object(payload.tool_info ?? payload.toolInfo);
  const toolInput = object(payload.tool_input ?? payload.toolInput ?? toolInfo.tool_input ?? toolInfo.toolInput);
  const rawName = text(payload.hook_event_name, payload.hookEventName, payload.agent_action_name, payload.agentActionName, payload.event_name, payload.eventName, payload.event, payload.type, payload.name) ?? "hook";
  const eventName = key(rawName);
  const toolName = text(payload.tool_name, payload.toolName, toolInfo.mcp_tool_name, toolInfo.mcpToolName, nested(payload, "tool").name);
  const command = text(payload.command, toolInput.command, toolInfo.command_line, toolInfo.commandLine);
  const description = text(payload.description, toolInput.description);
  const target = text(payload.file_path, payload.filePath, toolInfo.file_path, toolInfo.filePath);
  const parentSessionId = text(payload.session_id, payload.sessionId, payload.trajectory_id, payload.trajectoryId);
  const agentId = text(payload.agent_id, payload.agentId);
  const agentType = text(payload.agent_type, payload.agentType);
  const messageId = text(payload.message_id, payload.messageId);
  const messageIndex = numberValue(payload.index);
  const hookCanRepeatWithoutId = /sessionstart|sessionend|userpromptsubmit|beforesubmitprompt|subagentstart|permissionrequest|notification|precompact|postcompact|stop|subagentstop/.test(eventName);
  const identity = text(payload.event_id, payload.eventId, payload.id) ?? [
    rawName,
    text(payload.session_id, payload.sessionId, payload.conversation_id, payload.conversationId),
    text(payload.turn_id, payload.turnId, payload.execution_id, payload.executionId, payload.prompt_id, payload.promptId, payload.generation_id, payload.generationId),
    agentId,
    messageId,
    messageIndex,
    text(payload.tool_use_id, payload.toolUseId),
    text(payload.timestamp),
    toolName,
    text(payload.source, payload.reason),
    text(payload.trigger),
    String(payload.stop_hook_active ?? payload.stopHookActive ?? ""),
    stableToken(JSON.stringify(toolInput)),
    hookCanRepeatWithoutId ? envelope.receivedAt : "",
  ].join("|");
  const common = { identity, meta: { rawEventName: rawName } };
  const subagentMeta = {
    rawEventName: rawName,
    sessionId: agentId,
    threadId: parentSessionId,
    workstreamId: parentSessionId,
    agentName: agentType ?? (/subagentstart|subagentcreated/.test(eventName) ? `${envelope.product === "claude" ? "Claude" : "Codex"} subagent` : undefined),
    parentSessionId,
    lastMessage: text(payload.last_assistant_message, payload.lastAssistantMessage),
  };
  const narrative = (() => {
    const raw = text(
      payload.text,
      payload.prompt_response,
      payload.promptResponse,
      payload.last_assistant_message,
      payload.lastAssistantMessage,
      toolInfo.response,
    );
    if (!raw) return undefined;
    if (/postcascaderesponse/.test(eventName)) {
      const planner = [...raw.matchAll(/###\s+Planner Response\s*\n([\s\S]*?)(?=\n###\s+|$)/gi)]
        .map((match) => match[1].trim()).filter(Boolean).at(-1);
      return (planner || raw).replace(/\s+/g, " ").trim().slice(0, 1_000);
    }
    return raw.replace(/\s+/g, " ").trim().slice(0, 1_000);
  })();
  const narrativeEvent = (kind: "reasoning" | "message") => makeEvent(envelope, payload, "working", "activity", {
    identity: `${identity}|narrative|${kind}`,
    phase: kind === "reasoning" ? "planning" : "responding",
    label: kind === "reasoning" ? "THINKING" : "RESPONDING",
    detail: narrative || (kind === "reasoning" ? "Planning the next step" : "Writing a response"),
    meta: { rawEventName: rawName, activityClass: "narrative", narrativeKind: kind },
  });
  if (envelope.product === "claude" && eventName === "notification") {
    const type = key(payload.notification_type ?? payload.notificationType);
    if (type === "permissionprompt") return [makeEvent(envelope, payload, "approval", "approval.requested", {
      ...common, phase: "waiting", detail: "Permission required", tool: toolName,
    })];
    if (["agentneedsinput", "elicitationdialog", "elicitationurldialog"].includes(type)) {
      return [makeEvent(envelope, payload, "waiting", "input.requested", { ...common, phase: "waiting", detail: "Claude needs input" })];
    }
    // Authentication, plugin notices and background-session announcements
    // are not evidence that the foreground turn is working.
    if (type !== "idleprompt" && type !== "quotaautoresumefired") return [];
  }
  // A tool can fail while the agent continues the same turn. Keep raw tool
  // errors out of the public message.
  if (["claude", "grok", "cursor"].includes(envelope.product) && eventName === "posttoolusefailure") {
    const interrupted = payload.is_interrupt === true || payload.isInterrupt === true;
    return [makeEvent(envelope, payload, "working", "command.end", {
      ...common, phase: "receiving", tool: toolName, label: interrupted ? "TOOL INTERRUPTED" : "TOOL FAILED",
      detail: `${toolName ?? "Tool"} ${interrupted ? "was interrupted" : "failed"}`,
    })];
  }
  if (/permissiondenied/.test(eventName)) return [makeEvent(envelope, payload, "working", "activity", { ...common, phase: "receiving", label: "DENIED", detail: "Permission denied", tool: toolName })];
  if (/permission|approval/.test(eventName)) return [makeEvent(envelope, payload, "approval", "approval.requested", { ...common, phase: "waiting", label: "NEEDS YOU", detail: "Permission required", tool: toolName })];
  if (/question|inputrequested|userinput/.test(eventName)) return [makeEvent(envelope, payload, "waiting", "input.requested", { ...common, phase: "waiting", label: "NEEDS YOU", detail: "Input required" })];
  if (/error|failure|failed/.test(eventName)) return [makeEvent(envelope, payload, "error", "error", { ...common, phase: "failed", detail: text(payload.error, payload.message, nested(payload, "error").message) || "Agent reported an error" })];
  if (/subagentstart|subagentcreated/.test(eventName) && agentId) return [makeEvent(envelope, payload, "thinking", "session.start", { identity, meta: subagentMeta, phase: "starting", label: "STARTING", detail: agentType ? `${agentType} started` : "Subagent started" })];
  if (/subagentstop|subagentend/.test(eventName) && agentId) return [makeEvent(envelope, payload, "complete", "session.end", { identity, meta: { ...subagentMeta, stopHookActive: payload.stop_hook_active ?? payload.stopHookActive }, phase: "completing", label: "DONE", detail: agentType ? `${agentType} completed` : "Subagent completed" })];
  if (/subagentstart|subagentcreated/.test(eventName)) return [makeEvent(envelope, payload, "working", "activity", { ...common, phase: "delegating", label: "DELEGATING", detail: "Starting another agent" })];
  if (/subagentstop|subagentend/.test(eventName)) return [makeEvent(envelope, payload, "working", "activity", { ...common, phase: "receiving", label: "RECEIVING", detail: "Subagent result received" })];
  if (/userpromptsubmit/.test(eventName)) return [makeEvent(envelope, payload, "thinking", "turn.start", { ...common, phase: "starting", label: "STARTING", detail: "New request received" })];
  if (/messagedisplay/.test(eventName)) {
    const delta = typeof payload.delta === "string" ? payload.delta : "";
    return [makeEvent(envelope, payload, "working", "activity", {
      ...common,
      phase: "responding",
      label: "RESPONDING",
      detail: delta.trim(),
      meta: {
        rawEventName: rawName,
        activityClass: "narrative",
        narrativeKind: "message",
        messageId,
        messageIndex,
        messageFinal: payload.final === true,
        messageDelta: delta,
      },
    })];
  }
  if (/afteragentthought/.test(eventName)) return [narrativeEvent("reasoning")];
  if (/afteragentresponse/.test(eventName)) return [narrativeEvent("message")];
  if (/afteragent|postcascaderesponse/.test(eventName)) return [
    narrativeEvent("message"),
    makeEvent(envelope, payload, "idle", "turn.end", {
      identity: `${identity}|turn-end`,
      phase: "idle",
      label: "READY",
      detail: "Turn finished",
      meta: { rawEventName: rawName, lastMessage: narrative },
    }),
  ];
  if (/sessionstart/.test(eventName)) {
    const startSource = key(payload.source);
    if (startSource === "compact") return [makeEvent(envelope, payload, "thinking", "activity", { ...common, phase: "retrying", label: "LOADING", detail: "Compacting context" })];
    return [makeEvent(envelope, payload, "idle", "session.start", { ...common, phase: "idle", label: "READY", detail: startSource ? `Session ${startSource}` : "Session available" })];
  }
  if (/taskcreated|taskstart/.test(eventName)) return [makeEvent(envelope, payload, "working", "activity", { ...common, phase: "planning", label: "TASKS", detail: text(payload.task_subject, payload.taskSubject, payload.subject, payload.task_description, payload.taskDescription, payload.description) || "Task created" })];
  if (/taskcompleted|taskcomplete|taskend/.test(eventName)) return [makeEvent(envelope, payload, "working", "activity", { ...common, phase: "planning", label: "TASKS", detail: text(payload.task_subject, payload.taskSubject, payload.subject, payload.task_description, payload.taskDescription, payload.description) || "Task completed" })];
  if (/teammateidle/.test(eventName)) return [makeEvent(envelope, payload, "working", "activity", { ...common, phase: "receiving", label: "WORKING", detail: text(payload.teammate_name, payload.teammateName) ? `${text(payload.teammate_name, payload.teammateName)} is idle` : "Teammate is idle" })];
  if (/turnstart|beforeagent|preuserprompt|beforesubmitprompt/.test(eventName)) return [makeEvent(envelope, payload, "thinking", "turn.start", { ...common, phase: "starting", label: "STARTING", detail: "Agent started" })];
  if (/sessionend/.test(eventName)) return [makeEvent(envelope, payload, "complete", "session.end", { ...common, phase: "completing", detail: "Agent session completed", meta: { rawEventName: rawName, lastMessage: text(payload.last_assistant_message, payload.lastAssistantMessage) } })];
  if (/notification/.test(eventName) && key(payload.notification_type ?? payload.notificationType) === "idleprompt") {
    return [makeEvent(envelope, payload, "idle", "turn.end", { ...common, phase: "idle", label: "READY", detail: "Agent is idle" })];
  }
  if (/turnend|stop$|stopcancelled/.test(eventName)) {
    if (envelope.product === "grok" || envelope.product === "cursor") {
      const outcome = key(payload.status);
      if (outcome === "error" || outcome === "failed") return [makeEvent(envelope, payload, "error", "error", {
        ...common, phase: "failed", detail: "Agent turn failed",
      })];
      if (eventName === "stopcancelled" || ["aborted", "cancelled", "canceled"].includes(outcome)) {
        return [makeEvent(envelope, payload, "stopped", "turn.end", { ...common, phase: "idle", detail: "Agent turn stopped" })];
      }
    }
    // A scheduled Claude wakeup is future work, not a running task.
    const backgroundWork = [...array(payload.background_tasks), ...array(payload.backgroundTasks)];
    if (envelope.product !== "claude") backgroundWork.push(...array(payload.session_crons), ...array(payload.sessionCrons));
    if (backgroundWork.length) return [makeEvent(envelope, payload, "working", "activity", { ...common, phase: "executing", label: "WORKING", detail: "Background work continues" })];
    // Claude's flag describes an earlier hook continuation, not the outcome
    // of this Stop. Treat this boundary as ended until new activity arrives.
    if (envelope.product !== "claude" && (payload.stop_hook_active === true || payload.stopHookActive === true)) {
      return [makeEvent(envelope, payload, "working", "activity", { ...common, phase: "responding", label: "WORKING", detail: narrative || "Agent may be continuing after a stop hook" })];
    }
    const ended = makeEvent(envelope, payload, "idle", "turn.end", {
      ...common,
      phase: "idle",
      label: "READY",
      detail: "Turn finished",
      meta: {
        rawEventName: rawName, lastMessage: narrative,
        noBackgroundTasks: envelope.product === "claude" && Array.isArray(payload.background_tasks ?? payload.backgroundTasks),
      },
    });
    return narrative ? [narrativeEvent("message"), ended] : [ended];
  }
  if (/prereadcode/.test(eventName)) return [makeEvent(envelope, payload, "searching", "command.start", { ...common, phase: "searching", label: "SEARCHING", detail: target ? `Reading ${target}` : "Reading code", target })];
  if (/prewritecode/.test(eventName)) return [makeEvent(envelope, payload, "editing", "command.start", { ...common, phase: "editing", label: "EDITING", detail: target ? `Editing ${target}` : "Editing code", target })];
  if (/postreadcode/.test(eventName)) return [makeEvent(envelope, payload, "working", "command.end", { ...common, phase: "receiving", label: "RECEIVING", detail: target ? `Read ${target}` : "Code read finished", target })];
  if (/postwritecode/.test(eventName)) return [makeEvent(envelope, payload, "working", "command.end", { ...common, phase: "receiving", label: "RECEIVING", detail: target ? `Updated ${target}` : "Code update finished", target })];
  if (/preruncommand|premcptooluse/.test(eventName)) {
    const activity = toolActivity(toolName, command ?? description);
    return [makeEvent(envelope, payload, activity.status, "command.start", { ...common, ...activity, command, target })];
  }
  if (/postruncommand|postmcptooluse/.test(eventName)) return [makeEvent(envelope, payload, "working", "command.end", { ...common, phase: "receiving", label: "RECEIVING", detail: command ?? (toolName ? `${toolName} finished` : "Tool result received"), command, tool: toolName, target })];
  if (/pretool|beforetool|toolstart|beforecommand|precommand/.test(eventName)) {
    const activity = toolActivity(toolName, command ?? description);
    return [makeEvent(envelope, payload, activity.status, "command.start", { ...common, ...activity, command })];
  }
  if (/posttool|aftertool|toolend|toolcomplete|aftercommand|postcommand/.test(eventName)) return [makeEvent(envelope, payload, "working", "command.end", { ...common, phase: "receiving", label: "RECEIVING", detail: command ?? (toolName ? `${toolName} finished` : "Tool result received"), command, tool: toolName })];
  if (/beforemodel|premodel|userprompt|promptsubmit|promptsubmitted/.test(eventName)) return [makeEvent(envelope, payload, "thinking", "turn.start", { ...common, phase: "planning", detail: "Planning the next step" })];
  if (/aftermodel|postmodel|response|thought/.test(eventName)) return [narrativeEvent(/thought/.test(eventName) ? "reasoning" : "message")];
  if (/upload/.test(eventName)) return [makeEvent(envelope, payload, "working", "activity", { ...common, phase: "uploading", label: "UPLOADING", detail: "Uploading a result" })];
  if (/compact|retry|backoff/.test(eventName)) return [makeEvent(envelope, payload, "thinking", "activity", { ...common, phase: "retrying", label: "LOADING", detail: "Preparing more context" })];
  if (/notification/.test(eventName)) return [makeEvent(envelope, payload, "working", "activity", { ...common, phase: "notifying", label: "NOTIFYING", detail: text(payload.message) || "Agent notification" })];
  return [makeEvent(envelope, payload, "working", "activity", { ...common, phase: "receiving", detail: rawName.replace(/[_./-]+/g, " ") })];
}

function anyValue(value: unknown): unknown {
  const item = object(value);
  if ("stringValue" in item) return item.stringValue;
  if ("intValue" in item) return typeof item.intValue === "string" ? Number(item.intValue) : item.intValue;
  if ("doubleValue" in item) return item.doubleValue;
  if ("boolValue" in item) return item.boolValue;
  if ("bytesValue" in item) return item.bytesValue;
  if ("arrayValue" in item) return array(object(item.arrayValue).values).map(anyValue);
  if ("kvlistValue" in item) return attributes(object(item.kvlistValue).values);
  return value;
}

function attributes(value: unknown) {
  const result: Json = {};
  for (const attribute of array(value).map(object)) {
    const name = text(attribute.key);
    if (name) result[name] = anyValue(attribute.value);
  }
  return result;
}

function attributeText(values: Json, ...names: string[]) {
  return text(...names.map((name) => values[name]));
}

function otlpActivity(name: string, values: Json, ended: boolean) {
  const operation = key(attributeText(values, "gen_ai.operation.name", "event.name", "event_name") ?? name);
  const toolName = attributeText(values, "gen_ai.tool.name", "tool.name", "tool_name");
  const error = attributeText(values, "error.message", "exception.message");
  if (error || /error|failure|failed/.test(operation)) return { status: "error" as const, kind: "error" as const, phase: "failed" as const, detail: error || "Agent reported an error", tool: toolName };
  if (/permission|approval/.test(operation)) return { status: "approval" as const, kind: "approval.requested" as const, phase: "waiting" as const, detail: "Permission required", tool: toolName };
  if (/inputrequested|question/.test(operation)) return { status: "waiting" as const, kind: "input.requested" as const, phase: "waiting" as const, detail: "Input required", tool: toolName };
  if (/createagent|subagent|delegate|spawn/.test(operation)) return { status: "working" as const, kind: "activity" as const, phase: "delegating" as const, detail: "Starting another agent", tool: toolName };
  if (/tool|execute|command/.test(operation) || toolName) {
    if (ended) return { status: "working" as const, kind: "command.end" as const, phase: "receiving" as const, detail: toolName ? `${toolName} finished` : "Tool result received", tool: toolName };
    return { ...toolActivity(toolName), kind: "command.start" as const };
  }
  if (/search|retriev/.test(operation)) return { status: "searching" as const, kind: "activity" as const, phase: "searching" as const, detail: "Searching", tool: toolName };
  if (/response|message|completion|chat/.test(operation)) return { status: "working" as const, kind: "activity" as const, phase: "responding" as const, detail: "Writing a response", tool: toolName };
  if (/upload/.test(operation)) return { status: "working" as const, kind: "activity" as const, phase: "uploading" as const, detail: "Uploading a result", tool: toolName };
  if (/notification|notify/.test(operation)) return { status: "working" as const, kind: "activity" as const, phase: "notifying" as const, detail: "Agent notification", tool: toolName };
  if (/retry|backoff|compact/.test(operation)) return { status: "thinking" as const, kind: "activity" as const, phase: "retrying" as const, detail: "Preparing more context", tool: toolName };
  if (/sessionstart|agentstart|invokeagent|turnstart/.test(operation)) return { status: "thinking" as const, kind: "turn.start" as const, phase: "starting" as const, detail: "Agent started", tool: toolName };
  if (/sessionend|agentend/.test(operation)) return { status: "complete" as const, kind: "session.end" as const, phase: "completing" as const, detail: "Agent session completed", tool: toolName };
  if (/turnend|stop/.test(operation)) return { status: "idle" as const, kind: "turn.end" as const, phase: "idle" as const, detail: "Agent turn finished", tool: toolName };
  if (/complete/.test(operation)) return { status: "working" as const, kind: "activity" as const, phase: "receiving" as const, detail: "Operation completed", tool: toolName };
  return { status: "thinking" as const, kind: "activity" as const, phase: "planning" as const, detail: "Agent is working", tool: toolName };
}

function otlpEvents(envelope: TelemetryEnvelope) {
  if (envelope.format === "otlp-metrics") return [];
  const root = object(envelope.payload);
  const events: AgentEvent[] = [];
  const resourceGroups = envelope.format === "otlp-traces" ? array(root.resourceSpans) : array(root.resourceLogs);
  for (const resourceGroupValue of resourceGroups) {
    const resourceGroup = object(resourceGroupValue);
    const resourceAttributes = attributes(nested(resourceGroup, "resource").attributes);
    const scopes = envelope.format === "otlp-traces" ? array(resourceGroup.scopeSpans) : array(resourceGroup.scopeLogs);
    for (const scopeValue of scopes) {
      const scope = object(scopeValue);
      const records = envelope.format === "otlp-traces" ? array(scope.spans) : array(scope.logRecords);
      for (const recordValue of records) {
        const record = object(recordValue);
        const recordAttributes = attributes(record.attributes);
        const values = { ...resourceAttributes, ...recordAttributes };
        const body = anyValue(record.body);
        const bodyObject = object(body);
        const safeBodyName = typeof body === "string" && /^[a-zA-Z0-9_.:/-]{1,80}$/.test(body) ? body : undefined;
        const rawName = text(record.name, values["event.name"], values.event_name, bodyObject.name, safeBodyName) ?? "telemetry event";
        const ended = Boolean(record.endTimeUnixNano || record.end_time_unix_nano);
        const activity = otlpActivity(rawName, values, ended);
        const traceId = text(record.traceId, record.trace_id);
        const spanId = text(record.spanId, record.span_id);
        const payload: Json = {
          ...record,
          sessionId: attributeText(values, "session.id", "session_id", "gen_ai.conversation.id", "gen_ai.session.id", "conversation_id") ?? traceId,
          workstreamId: attributeText(values, "project.id", "project_id", "workspace.id"),
          projectName: attributeText(values, "project.name", "workspace.name", "service.namespace"),
          agentName: attributeText(values, "gen_ai.agent.name", "agent.name"),
          modelProvider: attributeText(values, "gen_ai.provider.name", "gen_ai.system"),
          model: attributeText(values, "gen_ai.request.model", "gen_ai.response.model"),
          timestamp: record.timeUnixNano ?? record.startTimeUnixNano ?? record.observedTimeUnixNano,
        };
        const product = attributeText(values, "service.name", "gen_ai.provider.name") ?? envelope.product;
        events.push(makeEvent({ ...envelope, product }, payload, activity.status, activity.kind, {
          ...activity,
          identity: `${envelope.source}|${traceId}|${spanId}|${rawName}|${payload.timestamp}`,
          meta: { rawEventName: rawName, traceId, spanId, telemetryScope: nested(scope, "scope").name },
        }));
        if (envelope.format === "otlp-traces") {
          for (const spanEventValue of array(record.events)) {
            const spanEvent = object(spanEventValue);
            const spanValues = { ...values, ...attributes(spanEvent.attributes) };
            const spanName = text(spanEvent.name) ?? "span event";
            const spanActivity = otlpActivity(spanName, spanValues, false);
            events.push(makeEvent({ ...envelope, product }, { ...payload, timestamp: spanEvent.timeUnixNano }, spanActivity.status, spanActivity.kind, {
              ...spanActivity,
              identity: `${envelope.source}|${traceId}|${spanId}|${spanName}|${spanEvent.timeUnixNano}`,
              meta: { rawEventName: spanName, traceId, spanId },
            }));
          }
        }
      }
    }
  }
  return events;
}

function opencodeEvents(envelope: TelemetryEnvelope) {
  const outer = object(envelope.payload);
  const globalPayload = object(outer.payload);
  const root = typeof globalPayload.type === "string" ? globalPayload : outer;
  const wrapped = object(root.data);
  const payload = Object.keys(wrapped).length ? wrapped : object(root.properties);
  const rawName = text(root.event, root.type, payload.type) ?? "opencode.event";
  const eventName = key(rawName);
  const info = object(payload.info);
  const part = object(payload.part);
  const partState = object(part.state);
  const sessionId = text(payload.sessionID, payload.sessionId, info.sessionID, info.sessionId, part.sessionID, part.sessionId, info.id);
  const parentSessionId = text(payload.parentID, payload.parentId, info.parentID, info.parentId);
  const basePayload = {
    ...payload,
    sessionId,
    parentSessionId,
    workstreamId: parentSessionId ?? sessionId,
    sessionTitle: text(info.title, payload.title),
    directory: text(payload.directory, info.directory, root.cwd, outer.directory),
  };
  const openCodeNaturalId = text(root.id, root.timestamp, part.id);
  const common = { identity: openCodeNaturalId ?? `${rawName}|${sessionId}|${text(info.id)}|${stableToken(JSON.stringify({ status: payload.status, partState: part.state, plan: payload.plan }))}|${envelope.receivedAt}`, meta: { rawEventName: rawName } };
  if (["serverconnected", "serverheartbeat"].includes(eventName)) return [];
  if (/permissionasked|permissionupdated/.test(eventName)) return [makeEvent(envelope, basePayload, "approval", "approval.requested", { ...common, phase: "waiting", detail: "Permission required" })];
  if (/questionasked/.test(eventName)) return [makeEvent(envelope, basePayload, "waiting", "input.requested", { ...common, phase: "waiting", detail: "Input required" })];
  if (/sessionerror/.test(eventName)) return [makeEvent(envelope, basePayload, "error", "error", { ...common, phase: "failed", detail: text(payload.error, nested(payload, "error").message) || "OpenCode reported an error" })];
  if (/sessioncreated/.test(eventName)) return [makeEvent(envelope, basePayload, "idle", "session.start", { ...common, phase: "idle", label: "READY", detail: "OpenCode session available" })];
  if (/sessiondeleted/.test(eventName)) return [makeEvent(envelope, basePayload, "complete", "session.end", { ...common, phase: "completing", detail: "OpenCode session ended" })];
  if (/sessionidle/.test(eventName)) return [makeEvent(envelope, basePayload, "idle", "turn.end", { ...common, phase: "idle", label: "READY", detail: "OpenCode is idle" })];
  if (/sessionstatus/.test(eventName)) {
    const status = key(object(payload.status).type || payload.status);
    if (/retry/.test(status)) return [makeEvent(envelope, basePayload, "thinking", "activity", { ...common, phase: "retrying", label: "RETRYING", detail: text(object(payload.status).message) || "OpenCode is retrying" })];
    if (/idle/.test(status)) return [makeEvent(envelope, basePayload, "idle", "turn.end", { ...common, phase: "idle", label: "READY", detail: "OpenCode is idle" })];
    return [makeEvent(envelope, basePayload, "thinking", "activity", { ...common, phase: "planning", detail: "OpenCode is working" })];
  }
  if (/sessiondiff/.test(eventName)) return [makeEvent(envelope, basePayload, "editing", "files.changed", { ...common, phase: "editing", detail: "Updating files" })];
  if (/todoupdated|plan/.test(eventName)) return [makeEvent(envelope, basePayload, "thinking", "plan", { ...common, phase: "planning", detail: "Updating the plan", plan: planSteps(payload.plan, payload.steps, payload.items, info.plan, info.steps) })];
  if (/commandexecuted/.test(eventName)) {
    const command = text(payload.command, payload.arguments, payload.name);
    return [makeEvent(envelope, basePayload, "command", "command.start", { ...common, phase: "executing", command, detail: command || "Running a command" })];
  }
  if (/messagepart/.test(eventName)) {
    const partType = key(part.type);
    const partText = text(payload.delta, part.text);
    const partCommon = { ...common, identity: `${rawName}|${sessionId}|${text(part.id)}|${partType}|${stableToken(partText || "")}` };
    if (/reasoning|stepstart/.test(partType)) return [makeEvent(envelope, basePayload, "thinking", "reasoning.summary", {
      ...partCommon,
      phase: "planning",
      label: "THINKING",
      detail: partText || "Reasoning",
      meta: { rawEventName: rawName, activityClass: "narrative", narrativeKind: "reasoning" },
    })];
    if (/text/.test(partType)) return [makeEvent(envelope, basePayload, "working", "activity", {
      ...partCommon,
      phase: "responding",
      label: "RESPONDING",
      detail: partText || "Writing a response",
      meta: { rawEventName: rawName, activityClass: "narrative", narrativeKind: "message" },
    })];
    if (/tool/.test(partType)) {
      const toolName = text(part.tool, part.name);
      const state = key(partState.status);
      const toolCommon = { ...partCommon, identity: `${partCommon.identity}|${state || "running"}` };
      const command = text(object(partState.input).command);
      if (/complete/.test(state)) return [makeEvent(envelope, basePayload, "working", "command.end", { ...toolCommon, phase: "receiving", detail: command ?? (toolName ? `${toolName} finished` : "Tool result received"), command, tool: toolName })];
      if (/error|failed/.test(state)) return [makeEvent(envelope, basePayload, "error", "error", { ...toolCommon, phase: "failed", detail: text(partState.error) || "Tool failed", tool: toolName })];
      const activity = toolActivity(toolName, command);
      return [makeEvent(envelope, basePayload, activity.status, "command.start", { ...toolCommon, ...activity, command })];
    }
    if (/subtask|task/.test(partType)) return [makeEvent(envelope, basePayload, "working", "activity", { ...common, phase: "delegating", label: "DELEGATING", detail: "Starting another agent" })];
  }
  return [makeEvent(envelope, basePayload, "working", "activity", { ...common, phase: "receiving", detail: rawName.replace(/[._/-]+/g, " ") })];
}

function acpEvents(envelope: TelemetryEnvelope) {
  const payload = object(envelope.payload);
  const method = text(payload.method) ?? "";
  const params = object(payload.params);
  const update = object(params.update);
  const updateType = key(update.sessionUpdate || update.type);
  const basePayload = { ...params, sessionId: text(params.sessionId, params.session_id) };
  const acpNaturalId = text(payload.id, update.toolCallId, update.id, update.timestamp);
  const common = { identity: `${acpNaturalId ?? `notification-${envelope.receivedAt}`}|${method}|${updateType}|${text(update.status)}|${stableToken(JSON.stringify({ plan: update.plan, steps: update.steps }))}`, meta: { rawEventName: method || updateType } };
  if (method === "session/new") return [makeEvent(envelope, basePayload, "idle", "session.start", { ...common, phase: "idle", label: "READY", detail: "ACP agent session available" })];
  if (method === "session/prompt") return [makeEvent(envelope, basePayload, "thinking", "turn.start", { ...common, phase: "planning", detail: "Agent is planning" })];
  if (/requestpermission/.test(key(method))) return [makeEvent(envelope, basePayload, "approval", "approval.requested", { ...common, phase: "waiting", detail: "Permission required" })];
  if (method !== "session/update") return [];
  if (/agentmessagechunk|agentthoughtchunk/.test(updateType)) return [makeEvent(envelope, basePayload, updateType.includes("thought") ? "thinking" : "working", "activity", { ...common, phase: updateType.includes("thought") ? "planning" : "responding", label: updateType.includes("thought") ? "THINKING" : "RESPONDING", detail: updateType.includes("thought") ? "Reasoning" : "Writing a response" })];
  if (/plan/.test(updateType)) return [makeEvent(envelope, basePayload, "thinking", "plan", { ...common, phase: "planning", detail: "Updating the plan", plan: planSteps(update.plan, update.steps, update.items, params.plan, params.steps) })];
  if (/toolcall/.test(updateType)) {
    const toolName = text(update.title, update.name, update.kind);
    const status = key(update.status);
    if (/complete/.test(status)) return [makeEvent(envelope, basePayload, "working", "command.end", { ...common, phase: "receiving", detail: toolName ? `${toolName} finished` : "Tool result received", tool: toolName })];
    if (/failed|error/.test(status)) return [makeEvent(envelope, basePayload, "error", "error", { ...common, phase: "failed", detail: text(update.error) || "Tool failed", tool: toolName })];
    const activity = toolActivity(toolName);
    return [makeEvent(envelope, basePayload, activity.status, "command.start", { ...common, ...activity })];
  }
  if (/usage/.test(updateType)) return [makeEvent(envelope, basePayload, "working", "usage", { ...common, phase: "receiving", usage: { inputTokens: numberValue(update.inputTokens, update.input_tokens), outputTokens: numberValue(update.outputTokens, update.output_tokens) } })];
  return [];
}

function codexEvents(envelope: TelemetryEnvelope) {
  const root = object(envelope.payload);
  const params = object(root.params);
  const result = object(root.result);
  const item = object(params.item || root.item);
  const rawType = text(root.method, root.type, root.event, item.type) ?? "codex.event";
  const eventType = key(rawType);
  const itemType = key(item.type);
  const thread = object(params.thread || result.thread);
  // Approval reviewers are internal helpers, not user-visible coding agents.
  if (text(thread.model, result.model) === "codex-auto-review") return [];
  const turn = object(params.turn || result.turn);
  const threadCwd = text(thread.cwd, params.cwd);
  const basePayload = {
    ...params,
    sessionId: text(params.threadId, params.thread_id, thread.id, root.thread_id),
    threadId: text(params.threadId, params.thread_id, thread.id, root.thread_id),
    turnId: text(params.turnId, params.turn_id, turn.id, root.turn_id),
    parentSessionId: text(thread.parentThreadId),
    workstreamId: text(thread.sessionId, thread.parentThreadId, params.threadId, params.thread_id, thread.id, root.thread_id),
    // App Server's thread name is the task/chat title, not the project name.
    // Prefer the workspace directory so the board remains grouped and titled
    // by the actual project, matching the original Codex session adapter.
    projectName: text(threadCwd?.split(/[\\/]/).filter(Boolean).pop(), thread.name),
    sessionTitle: text(thread.name),
    cwd: threadCwd,
    agentName: text(thread.agentNickname, thread.agentRole),
    agentRole: text(thread.agentRole),
    agentPath: text(thread.agentPath),
    agentTaskTitle: text(thread.name),
    modelProvider: text(thread.modelProvider),
    model: text(thread.model, result.model),
    reasoningEffort: text(thread.reasoningEffort, result.reasoningEffort),
    timestamp: root.emittedAtMs,
  };
  const threadId = text(basePayload.threadId);
  const turnId = text(basePayload.turnId);
  const codexOccurrence = root.emittedAtMs ?? params.timestamp ?? (/threadstarted|threadstatuschanged|threadclosed|threadarchived|threaddeleted|^error$/.test(eventType) ? envelope.receivedAt : "");
  const common = {
    identity: `${text(root.id) ?? "notification"}|${rawType}|${threadId}|${turnId}|${text(item.id)}|${codexOccurrence}|${stableToken(JSON.stringify({ status: params.status, turnStatus: turn.status, plan: params.plan, itemStatus: item.status, willRetry: params.willRetry, delta: params.delta, text: item.text, summary: item.summary }))}`,
    meta: { rawEventName: rawType },
  };
  if (/threadstarted|threadstart/.test(eventType)) return [makeEvent(envelope, basePayload, envelope.format === "codex-json" ? "thinking" : "idle", "session.start", { ...common, phase: envelope.format === "codex-json" ? "starting" : "idle", label: envelope.format === "codex-json" ? "STARTING" : "READY", detail: "Codex session started" })];
  if (/threadclosed|threadarchived|threaddeleted/.test(eventType)) return [makeEvent(envelope, basePayload, "complete", "session.end", { ...common, phase: "completing", label: "DONE", detail: "Codex session ended" })];
  if (/threadunarchived/.test(eventType)) return [makeEvent(envelope, basePayload, "idle", "session.start", { ...common, phase: "idle", label: "READY", detail: "Codex session available" })];
  if (/threadstatuschanged/.test(eventType)) {
    const runtime = object(params.status);
    const statusType = key(runtime.type ?? params.status);
    const activeFlags = array(runtime.activeFlags).map(key);
    if (statusType === "systemerror") return [makeEvent(envelope, basePayload, "error", "error", { ...common, phase: "failed", detail: "Codex session encountered a system error" })];
    if (statusType === "notloaded") return [makeEvent(envelope, basePayload, "complete", "session.end", { ...common, phase: "completing", label: "DONE", detail: "Codex session closed" })];
    if (statusType === "idle") return [makeEvent(envelope, basePayload, "idle", "turn.end", { ...common, phase: "idle", label: "READY", detail: "Codex is idle" })];
    if (activeFlags.includes("waitingonuserinput")) return [makeEvent(envelope, basePayload, "waiting", "input.requested", { ...common, phase: "waiting", label: "NEEDS YOU", detail: "Codex needs input" })];
    if (activeFlags.some((flag) => /approval/.test(flag))) return [makeEvent(envelope, basePayload, "approval", "approval.requested", { ...common, phase: "waiting", label: "NEEDS YOU", detail: "Codex needs approval" })];
    if (statusType === "active") return [makeEvent(envelope, basePayload, "thinking", "activity", { ...common, phase: "planning", label: "THINKING", detail: "Codex is active" })];
  }
  if (/requestapproval|approvalrequest/.test(eventType)) return [makeEvent(envelope, basePayload, "approval", "approval.requested", { ...common, phase: "waiting", label: "NEEDS YOU", detail: "Codex needs approval", tool: text(item.tool, item.name, params.tool) })];
  if (/requestuserinput|userinputrequest/.test(eventType)) return [makeEvent(envelope, basePayload, "waiting", "input.requested", { ...common, phase: "waiting", label: "NEEDS YOU", detail: "Codex needs input" })];
  if (/turnstarted|turnstart/.test(eventType)) return [makeEvent(envelope, basePayload, "thinking", "turn.start", { ...common, phase: "planning", detail: "Codex is planning" })];
  if (/turncompleted|turncomplete/.test(eventType)) {
    const status = key(turn.status || params.status);
    if (/fail|error/.test(status)) return [makeEvent(envelope, basePayload, "error", "error", { ...common, phase: "failed", detail: text(nested(turn, "error").message) || "Codex stopped with an error" })];
    if (/interrupt|cancel|abort/.test(status)) return [makeEvent(envelope, basePayload, "stopped", "turn.end", { ...common, phase: "idle", label: "STOPPED", detail: "Codex turn was stopped" })];
    if (envelope.format === "codex-json") return [makeEvent(envelope, basePayload, "complete", "session.end", { ...common, phase: "completing", detail: /interrupt/.test(status) ? "Codex was interrupted" : "Codex completed" })];
    return [makeEvent(envelope, basePayload, "idle", "turn.end", { ...common, phase: "idle", label: "READY", detail: /interrupt/.test(status) ? "Codex turn interrupted" : "Codex turn completed" })];
  }
  // Text and command-output delta notifications are transport fragments, not
  // stable activity steps. Promoting each fragment makes the headline flicker
  // token-by-token and floods the trail. Final item/completed notifications
  // carry the complete public reasoning summary or agent response below.
  if (/delta$/.test(eventType)) return [];
  if (/plan/.test(eventType) || itemType === "plan") return [makeEvent(envelope, basePayload, "thinking", "plan", { ...common, phase: "planning", detail: "Updating the plan", plan: planSteps(item.plan, item.steps, item.items, params.plan, params.steps, root.plan) })];
  if (itemType === "imageview") return [makeEvent(envelope, basePayload, "searching", "activity", {
    ...common, phase: "searching", label: "INSPECTING", tool: "view_image", target: text(item.path), detail: "Inspecting an image",
  })];
  if (/agentmessage/.test(eventType) || itemType === "agentmessage") {
    const detail = text(item.text);
    if (!detail) return /itemstarted/.test(eventType)
      ? [makeEvent(envelope, basePayload, "working", "activity", { ...common, phase: "responding", label: "RESPONDING", detail: "Writing a response" })] : [];
    return [makeEvent(envelope, basePayload, "working", "activity", { ...common, phase: "responding", label: "RESPONDING", detail, meta: { rawEventName: rawType, activityClass: "narrative", narrativeKind: "message" } })];
  }
  if (/reasoning/.test(eventType) || itemType === "reasoning") {
    const summary = uniqueTextParts(item.summary).join(" ");
    if (!summary) return [makeEvent(envelope, basePayload, /itemcompleted/.test(eventType) ? "working" : "thinking", "activity", {
      ...common, phase: /itemcompleted/.test(eventType) ? "receiving" : "planning",
      label: /itemcompleted/.test(eventType) ? "WORKING" : "THINKING",
      detail: /itemcompleted/.test(eventType) ? "Reasoning finished" : "Planning the next step",
    })];
    return [makeEvent(envelope, basePayload, "thinking", "reasoning.summary", { ...common, phase: "planning", detail: summary, meta: { rawEventName: rawType, activityClass: "narrative", narrativeKind: "reasoning" } })];
  }
  if (/filechange|patch/.test(eventType) || itemType === "filechange") {
    const changes = array(item.changes).map(object);
    const files = changes.map((change) => text(change.path)).filter((value): value is string => Boolean(value));
    return [makeEvent(envelope, basePayload, "editing", "files.changed", { ...common, phase: "editing", files, tool: "apply_patch", detail: files.length ? `Updating ${files.slice(0, 2).join(", ")}` : "Updating files" })];
  }
  if (/websearch/.test(eventType) || itemType === "websearch") return [makeEvent(envelope, basePayload, "searching", "activity", { ...common, phase: "searching", tool: "web", detail: "Searching the web" })];
  if (/commandexecution/.test(eventType) || itemType === "commandexecution") {
    const command = text(item.command, params.command);
    const finished = /completed|itemcompleted/.test(eventType);
    if (finished) return [makeEvent(envelope, basePayload, "working", "command.end", { ...common, phase: "receiving", command, detail: "Command finished" })];
    const activity = { ...commandActivity(command ?? ""), detail: command || "Running command" };
    return [makeEvent(envelope, basePayload, activity.status, "command.start", { ...common, ...activity, command })];
  }
  if (itemType === "collabagenttoolcall") {
    const toolName = text(item.tool) ?? "collaboration";
    const spawning = key(toolName) === "spawnagent";
    const finished = /completed/.test(eventType) || item.status === "completed" || item.status === "failed";
    const states = object(item.agentsStates);
    const receivers = new Set([...array(item.receiverThreadIds).filter((id): id is string => typeof id === "string"), ...Object.keys(states)]);
    const events = [makeEvent(envelope, basePayload, "working", finished ? "command.end" : "command.start", {
      ...common, tool: toolName,
      phase: finished ? "receiving" : spawning ? "delegating" : "executing",
      label: finished ? "RECEIVING" : spawning ? "DELEGATING" : "WORKING",
      detail: `${toolName} ${finished ? "finished" : "in progress"}`,
    })];
    for (const childId of receivers) {
      const child = object(states[childId]);
      const state = key(child.status);
      const stopped = ["interrupted", "shutdown", "notfound"].includes(state);
      const complete = state === "completed";
      const failed = state === "errored";
      if (!state && (!spawning || item.status === "failed")) continue;
      const status = stopped ? "stopped" : complete ? "complete" : failed ? "error" : "thinking";
      const parent = spawning ? text(item.senderThreadId, threadId) : undefined;
      const meta = { rawEventName: rawType, sessionId: childId, threadId: childId, turnId: undefined,
        parentSessionId: parent, workstreamId: spawning ? text(thread.sessionId, parent) : undefined,
        agentName: spawning ? "Codex subagent" : undefined, modelProvider: undefined,
        childStateObservation: true, childMayResume: ["resumeagent", "sendinput"].includes(key(toolName)),
        model: spawning ? text(item.model) : undefined, reasoningEffort: spawning ? text(item.reasoningEffort) : undefined,
        lastMessage: complete ? text(child.message) : undefined };
      events.push(makeEvent(envelope, { timestamp: basePayload.timestamp }, status,
        // Parent observations have no child turn ID. Keep an already observed
        // child turn intact when the spawn result arrives after its own start.
        stopped || complete ? "turn.end" : failed ? "error" : "activity", {
          identity: `${common.identity}|child|${childId}|${state}`, meta,
          phase: stopped ? "idle" : complete ? "completing" : failed ? "failed" : "planning",
          label: stopped ? "STOPPED" : complete ? "DONE" : failed ? "SOMETHING BROKE" : "WORKING",
          detail: text(child.message) ?? `Subagent ${state || "started"}`,
        }));
    }
    return events;
  }
  if (itemType === "collabtoolcall") {
    const toolName = text(item.tool, item.name);
    const childThreadId = text(item.newThreadId, item.new_thread_id);
    const finished = /completed|itemcompleted/.test(eventType);
    const spawning = key(toolName) === "spawnagent";
    const parentEvent = makeEvent(envelope, basePayload, finished ? "working" : spawning ? "working" : "command", finished ? "command.end" : "command.start", {
      ...common,
      phase: finished ? "receiving" : spawning ? "delegating" : "executing",
      label: finished ? "RECEIVING" : spawning ? "DELEGATING" : "RUNNING",
      detail: finished ? `${toolName ?? "Collaboration tool"} finished` : spawning ? "Starting another agent" : `Using ${toolName ?? "collaboration tool"}`,
      tool: toolName,
      meta: { rawEventName: rawType, childThreadId },
    });
    if (!spawning || !childThreadId || finished) return [parentEvent];
    const childEvent = makeEvent(envelope, { ...basePayload, sessionId: childThreadId, threadId: childThreadId, parentSessionId: text(item.senderThreadId) ?? threadId, workstreamId: text(thread.sessionId, basePayload.workstreamId), turnId: undefined }, "thinking", "session.start", {
      identity: `${common.identity}|child|${childThreadId}`,
      phase: "starting", label: "STARTING", detail: "Subagent started",
      meta: { rawEventName: rawType, sessionId: childThreadId, threadId: childThreadId, parentSessionId: text(item.senderThreadId) ?? threadId, workstreamId: text(thread.sessionId, basePayload.workstreamId), agentName: "Codex subagent" },
    });
    return [parentEvent, childEvent];
  }
  if (/toolcall|mcptool|dynamictool/.test(eventType) || /toolcall/.test(itemType)) {
    const toolName = text(item.tool, item.name, params.tool);
    const finished = /completed|itemcompleted/.test(eventType);
    if (finished) return [makeEvent(envelope, basePayload, "working", "command.end", { ...common, phase: "receiving", tool: toolName, detail: toolName ? `${toolName} finished` : "Tool result received" })];
    const activity = toolActivity(toolName);
    return [makeEvent(envelope, basePayload, activity.status, "command.start", { ...common, ...activity })];
  }
  if (eventType === "error" && params.willRetry === true) return [makeEvent(envelope, basePayload, "working", "activity", {
    ...common, phase: "retrying", label: "RETRYING", detail: "Codex is retrying",
    meta: { ...common.meta, activityClass: "telemetry" },
  })];
  if (/error|failed/.test(eventType)) return [makeEvent(envelope, basePayload, "error", "error", { ...common, phase: "failed", detail: text(nested(params, "error").message, params.message, root.message) || "Codex reported an error" })];
  return [];
}

export function normalizeTelemetry(envelope: TelemetryEnvelope): AgentEvent[] {
  if (envelope.format === "protocol") return protocolEvents(envelope);
  if (envelope.format === "hook") return hookEvents(envelope);
  if (envelope.format.startsWith("otlp-")) return otlpEvents(envelope);
  if (envelope.format === "opencode") return opencodeEvents(envelope);
  if (envelope.format === "acp") return acpEvents(envelope);
  if (envelope.format === "codex-app-server" || envelope.format === "codex-json") return codexEvents(envelope);
  return [];
}
