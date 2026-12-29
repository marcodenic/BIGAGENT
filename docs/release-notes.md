# BIG AGENT 0.1.28 preview

- **Lower CPU use between runs.** The Ready and All Done screens settle into still expressions after a short animation. Hidden faces stop drawing immediately.
- **Less work on busy boards.** Live characters animate together at up to 30 frames per second. Elapsed timers share one clock, and the board skips activity text and previews that would be hidden.
- **Lower memory use during Codex sessions.** BIG AGENT reads large log updates in chunks and releases old turns, file diffs and unused tool inputs. The local monitor still checks for new activity every 250 milliseconds.
- **Smaller image previews.** BIG AGENT uses system thumbnails for large still PNG and JPEG images when available. Original files stay untouched.

## Downloads

- **Apple Silicon Mac** users can open `BIG-AGENT-0.1.28-mac-arm64.dmg` and move BIG AGENT to Applications.
- **Windows x64** users can run `BIG-AGENT-0.1.28-win-x64.exe`.

Verify either installer against `SHA256SUMS`. The Windows preview is unsigned. The Mac app has a local ad hoc signature and lacks Apple Developer ID signing and notarization. If macOS blocks the app, follow the [Mac preview instructions](https://github.com/marcodenic/BIGAGENT#opening-the-unsigned-mac-preview).
