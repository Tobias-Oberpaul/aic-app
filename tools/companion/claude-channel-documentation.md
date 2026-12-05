# Claude Code channel for the Companion

[Folder index](README.md) · [Desktop voice setup](../../apps/user/main/voice-documentation.md)

[`claude-channel.mjs`](claude-channel.mjs) runs as a per-session MCP subprocess
for Claude Code. The desktop app discovers the channel over authenticated
IPv4 loopback. A push-to-talk recording pins that channel's ID. The channel
sends the transcript as a Claude channel event on its existing MCP connection.

## Set up a terminal session

1. Configure a Claude Code MCP server named `ai-companion` with `node` as its
   stdio command and the absolute path to `claude-channel.mjs` as its argument.
   The script is in this repository and in the Windows and macOS app resources.
   Use the repository or another stable copy with the portable Windows EXE.
2. Set `AIC_CLAUDE_CHANNEL_PORT` to an unused loopback port and
   `AIC_CLAUDE_CHANNEL_TOKEN` to a random secret of at least 24 characters in
   the server environment. Optionally set `AIC_CLAUDE_CHANNEL_NAME` to the label
   you want to see in the selector. To keep the same selection when resuming
   the same Claude session, set `AIC_CLAUDE_CHANNEL_SESSION_ID` to its stable
   session ID on every launch. Otherwise each channel launch gets a random ID.
3. Start or resume the Claude Code terminal session with the MCP configuration
   and `--dangerously-load-development-channels server:ai-companion`. Review
   the local development prompt in Claude Code. The flag is the vendor's
   documented opt-in for a custom channel in the research preview.
4. Launch the User App with the same `AIC_CLAUDE_CHANNEL_TOKEN` and with
   `AIC_CLAUDE_CHANNEL_PORTS` set to the port. For multiple concurrent Claude
   Code sessions, give each channel a unique port and put all their ports in
   the app's comma-separated list. Select the target under Voice or in CHAT
   on the ESP. Claude Code channels without a latest user-message timestamp
   can be selected manually even when another provider has newer activity.

The app acknowledges handoff after the notification is written to the local
MCP transport. It cannot infer when Claude begins processing it or when a
message becomes visible in the terminal. The Companion does not auto-enable
the channel in already open Claude sessions. A simulated STDIO MCP client
verified the routing and notification. Native desktop integration and
end-to-end testing with a genuine Claude session remain open.

[Claude Code Channels](https://code.claude.com/docs/en/channels) ·
[Custom channel reference](https://code.claude.com/docs/en/channels-reference)
