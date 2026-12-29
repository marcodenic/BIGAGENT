import { parentPort, workerData } from "node:worker_threads";
import { isDeepStrictEqual } from "node:util";
import { codexDesktopSessions, codexSessionStoreAvailable, codexSourceSignature } from "./codex-sessions";

if (!parentPort) throw new Error("Codex monitor requires a worker thread");
const port = parentPort;
if (workerData?.smoke) {
  port.postMessage({ type: "ready" });
} else {
  let signature = "";
  let previousEvents: ReturnType<typeof codexDesktopSessions> | undefined;
  let safetyRefreshAt = 0;
  let available: boolean | undefined;
  let failed = false;
  const refresh = (force = false) => {
    try {
      const nextSignature = codexSourceSignature();
      if (!force && !failed && nextSignature === signature && Date.now() < safetyRefreshAt) return;
      const events = codexDesktopSessions();
      const nextAvailable = codexSessionStoreAvailable();
      // The session cache reuses unchanged event objects. Compare those
      // directly so every log write doesn't serialize the entire feed again.
      if (failed || nextAvailable !== available || !isDeepStrictEqual(events, previousEvents)) {
        port.postMessage({ type: "snapshot", events, available: nextAvailable });
      }
      signature = nextSignature;
      previousEvents = events;
      available = nextAvailable;
      failed = false;
      safetyRefreshAt = Date.now() + 15_000;
    } catch (error) {
      if (!failed || force) port.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
      failed = true;
    }
  };
  port.on("message", () => refresh(true));
  refresh(true);
  setInterval(refresh, 250);
}
