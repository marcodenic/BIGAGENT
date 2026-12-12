// A synthetic desktop feed for the offscreen renderer. No live hooks or session files.
const { contextBridge } = require("electron");
const count = Number(new URL(location.href).searchParams.get("count"));
const sessions = Array.from({ length: count }, (_, index) => ({
  version: 1, id: String(index), timestamp: new Date().toISOString(), kind: "command.end",
  status: "working", tool: "view_image", target: "preview.svg",
  meta: { sessionId: `layout-${index}`, workstreamId: `row-${index}`, project: "Layout test", source: "fixture" },
}));
localStorage.setItem("big-agent.provider-onboarding.v1", "complete");
const subscribe = () => () => {};
contextBridge.exposeInMainWorld("bigAgentDesktop", {
  getSessions: async () => sessions,
  getProviders: async () => [],
  imagePreview: async () => 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"/>',
  setScreenAwake: async () => {},
  onSessions: subscribe, onEvent: subscribe, onProviders: subscribe,
});
