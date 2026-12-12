# extension
Loopback endpoint per Kiro window that submits voice prompts with Kiro's chat command.
- `extension.js` — Loopback endpoint per Kiro window that submits voice prompts with Kiro's chat command.
Related documentation [kiro-voice-extension](kiro-voice-extension-documentation.md).
[Local navigation](kiro-voice-extension-documentation.md)
Kiro offers no public API or deep link for chat prompts. The extension runs inside the IDE and calls `kiroAgent.focusChatInput` with `{ prompt, reference: '', submit: true, ensureSession: true }`, the command behind Cmd+L. The prompt goes into the current session, or a new one if none is open. It appears in the chat history like a typed message, and the conversation continues in the IDE. The empty reference keeps Kiro from attaching the editor selection. Text already in the chat input stays and is sent with the prompt.

Security: the server listens on `127.0.0.1` with a random port and a 256-bit token. It checks the exact Host header and accepts at most 8000 characters per prompt. The endpoint file is mode 0600 in a 0700 folder and is removed when the window closes. Tool approvals still run through the Kiro hooks and the device.

Submitting takes a second call, 250 ms later. In an open session, Kiro 1.5.49 checks "input empty" from the chat's last render, so a submit in the same call as the text is dropped and the prompt stays in the input.
