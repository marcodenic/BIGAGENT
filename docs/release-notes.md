# BIG AGENT 0.1.27 preview

- Completed Claude Desktop turns now drop off the board after 20 seconds, even when BIG AGENT misses a stop event and the CLI omits the session. Late output and scheduled wakeups no longer keep finished turns on screen.
- Claude subagents can now clear when the parent confirms there are no background tasks left. Pending approvals and errors stay visible.
- BIG AGENT detects the renamed Grok Build app on Mac. Choose **SET UP DESKTOP** for the Agents Window or **SET UP GROK** for the CLI. Grok Bot chats remain unsupported.
- Grok Build conversations stay separate, and the board distinguishes cancelled turns, failed turns and recoverable tool errors.

## Downloads

- **Apple Silicon Mac** users can open `BIG-AGENT-0.1.27-mac-arm64.dmg` and move BIG AGENT to Applications.
- **Windows x64** users can run `BIG-AGENT-0.1.27-win-x64.exe`.

Verify either installer against `SHA256SUMS`. These preview builds are unsigned. If macOS blocks the app, follow the [unsigned Mac preview instructions](https://github.com/marcodenic/BIGAGENT#opening-the-unsigned-mac-preview).
