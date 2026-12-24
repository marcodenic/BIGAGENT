import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ClaudeProvider } from "./claude";
import { findExecutable } from "./executables";
import { TelemetryHub } from "../telemetry/hub";

vi.mock("./executables", () => ({ findExecutable: vi.fn() }));
let provider: ClaudeProvider | undefined;
let config: string | undefined;
afterEach(async () => {
  provider?.stop();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (config) await rm(config, { recursive: true, force: true });
});

it("starts a single polling loop when Recheck discovers Claude after startup", async () => {
  config = await mkdtemp(join(tmpdir(), "bigagent-claude-test-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", config);
  vi.useFakeTimers();
  vi.mocked(findExecutable).mockResolvedValue(undefined);
  provider = new ClaudeProvider(new TelemetryHub(), () => {});
  const reconcile = vi.spyOn(provider as unknown as { reconcile(): Promise<void> }, "reconcile").mockResolvedValue();
  await provider.start();
  await vi.advanceTimersByTimeAsync(3000);
  expect(reconcile).not.toHaveBeenCalled();

  vi.mocked(findExecutable).mockResolvedValue("/fake/claude");
  await provider.action("retry");
  expect(reconcile).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(3000);
  expect(reconcile).toHaveBeenCalledTimes(2);
  await provider.action("retry");
  expect(reconcile).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(3000);
  expect(reconcile).toHaveBeenCalledTimes(4);
  provider.stop();
  await vi.advanceTimersByTimeAsync(6000);
  expect(reconcile).toHaveBeenCalledTimes(4);
});

it("recovers a missed Desktop Stop only for observed work with a fresh idle transition, even without the CLI", async () => {
  config = await mkdtemp(join(tmpdir(), "bigagent-claude-test-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", config);
  vi.mocked(findExecutable).mockResolvedValue(undefined);
  vi.useFakeTimers();
  const hub = new TelemetryHub();
  const desktop = new ClaudeProvider(hub, () => {});
  provider = desktop;
  await desktop.start();
  const reconcile = vi.spyOn(desktop as unknown as { reconcile(): Promise<void> }, "reconcile");
  const poll = async () => {
    await vi.advanceTimersByTimeAsync(3000);
    await reconcile.mock.results.at(-1)?.value;
  };
  const recovered = () => hub.eventsBySource()["claude-agents"] ?? [];
  hub.onEvent(event => {
    if (event.meta?.source === "claude-hooks") desktop.noteHookEvent(event);
  });
  const hook = (hook_event_name: string, prompt_id: string) => hub.ingest({
    source: "claude-hooks", product: "claude", format: "hook", transport: "http",
    payload: { session_id: "root", hook_event_name, prompt_id, cwd: "/work/project" },
  });
  const dir = join(config, "sessions");
  await mkdir(dir);
  const record = (pid: number, sessionId: string, statusUpdatedAt: number) => writeFile(join(dir, pid + ".json"),
    JSON.stringify({ pid, entrypoint: "claude-desktop", kind: "interactive", sessionId, status: "idle", statusUpdatedAt }));
  const start = Date.now();
  hook("UserPromptSubmit", "first");
  await record(11, "root", start - 1000);
  await record(12, "other", start + 500);
  await writeFile(join(dir, "13.json"), "{");
  await poll();
  expect(recovered()).toEqual([]);

  await record(11, "root", start + 3500);
  await poll();
  expect(recovered()).toHaveLength(1);
  expect(recovered()[0]).toMatchObject({ kind: "turn.end", status: "idle",
    meta: { sessionId: "root", completedAtMs: start + 3500 } });

  hook("UserPromptSubmit", "second");
  await poll();
  expect(recovered()).toHaveLength(1);
  hook("StopFailure", "second");
  await record(11, "root", Date.now());
  await poll();
  expect(recovered()).toHaveLength(1);
});
