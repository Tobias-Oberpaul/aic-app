#!/usr/bin/env python3
"""
Agent hook for the AI Companion (Kiro and Codex). Python 3 stdlib only.

    hook.py --agent kiro|codex --event permission|prompt|stop  < hook-json

permission: forwards the approval request to the companion via the bridge
            and prints the agent-specific allow/deny decision. If the bridge
            or device is unavailable, times out or does not decide, it prints
            nothing and exits 0, so the agent shows its normal prompt.
prompt:     companion looks attentive while the agent works.
stop:       companion celebrates when the agent finishes its turn.

Never fails the agent: every error path exits 0 without a decision.
"""
import argparse
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

DEFAULT_BRIDGE = "http://127.0.0.1:8765"
BRIDGE = os.environ.get("AIC_BRIDGE_URL") or DEFAULT_BRIDGE
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
MAX_STDIN = 1024 * 1024
# Set AIC_BRIDGE_AUTOSTART=0 to never start the bridge from a hook.
AUTOSTART = os.environ.get("AIC_BRIDGE_AUTOSTART", "1") != "0"
BRIDGE_LOG = os.path.join(tempfile.gettempdir(), "ai-companion-bridge.log")
HOOK_LOG = os.path.join(tempfile.gettempdir(), "ai-companion-hook.log")
SERVICE_PLIST = os.path.expanduser("~/Library/LaunchAgents/dev.ai-companion.bridge.plist")
ALLOWED_CACHE = os.path.join(tempfile.gettempdir(), "ai-companion-allowed.json")
ALLOW_REUSE_S = 30


def warn(msg):
    print(f"[ai-companion] {msg}", file=sys.stderr)


def load_policy():
    try:
        with open(os.path.join(HERE, "policy.json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        warn(f"policy.json unreadable ({e}), asking for everything")
        return {"always_ask": [".*"], "timeout_seconds": 100}


def post(path, payload, timeout):
    req = urllib.request.Request(
        BRIDGE + path,
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"{}")


def health(timeout=3.0):
    """Health of the first bridge that answers (AIC_BRIDGE_URL, then the
    default), so a stale AIC_BRIDGE_URL cannot silently cut the device off."""
    global BRIDGE
    for url in dict.fromkeys([BRIDGE, DEFAULT_BRIDGE]):
        try:
            with urllib.request.urlopen(url + "/v1/health", timeout=timeout) as r:
                data = json.loads(r.read() or b"{}")
            if url != BRIDGE:
                trace(f"  AIC_BRIDGE_URL={BRIDGE} not reachable, using {url}")
                BRIDGE = url
            return data
        except (urllib.error.URLError, OSError, ValueError):
            continue
    return None


def ensure_bridge(wait_s):
    """
    Start the bridge in the background if it is not running and a companion
    is plugged in (USB). Returns True once the device answers. The bridge
    keeps running after the hook exits; tools/fw.sh flash pauses it.
    """
    h = health()
    if h is not None and h.get("connected"):
        return True
    if h is None:
        # The background service (tools/fw.sh service install) restarts the
        # bridge itself; a second copy started here would fight it for the port.
        # Installed by the AI Companion app (no repository next to it): the app is the bridge.
        if not AUTOSTART or os.path.exists(SERVICE_PLIST) or not glob.glob("/dev/cu.usbmodem*") \
                or not os.path.exists(os.path.join(ROOT, "tools", "fw.sh")):
            return False
        try:
            with open(BRIDGE_LOG, "ab") as logf:
                subprocess.Popen(
                    [os.path.join(ROOT, "tools", "fw.sh"), "bridge"],
                    cwd=ROOT, stdin=subprocess.DEVNULL, stdout=logf, stderr=subprocess.STDOUT,
                    start_new_session=True,          # survives the hook process
                )
            warn(f"bridge started (log: {BRIDGE_LOG})")
        except OSError as e:
            warn(f"could not start the bridge: {e}")
            return False
    # Bridge up but the device not answering yet (booting, reconnecting): wait.
    deadline = time.monotonic() + wait_s
    while time.monotonic() < deadline:
        time.sleep(0.4)
        h = health()
        if h and h.get("connected"):
            return True
    return False


def describe(event):
    """Short, human-readable text for the companion screen."""
    tool = str(event.get("tool_name", "tool"))
    ti = event.get("tool_input")
    ti = ti if isinstance(ti, dict) else {}
    perm = event.get("permission") if isinstance(event.get("permission"), dict) else {}
    target = (ti.get("command") or perm.get("command") or ti.get("path")
              or (perm.get("paths") or [None])[0] or ti.get("url") or "")
    if not target and ti:
        target = json.dumps(ti, ensure_ascii=True)[:100]
    if tool in ("execute_bash", "execute_pwsh", "executeBash", "Bash", "shell", "bash"):
        text = f"$ {target}"
    elif tool in ("apply_patch", "Edit", "Write", "fs_write", "str_replace"):
        first = str(target).splitlines()[0] if target else ""
        text = f"EDIT {first}"
    else:
        text = f"{tool} {target}".strip()
    return tool, " ".join(str(text).split())   # collapse newlines/whitespace


def risky(policy, tool, text):
    for pattern in policy.get("always_ask", []):
        try:
            if re.search(pattern, f"{tool} {text}", re.IGNORECASE):
                return True
        except re.error:
            warn(f"bad policy pattern: {pattern}")
            return True
    return False


def where(event):
    """Workspace and short session id for the log, so each Kiro window can be told apart."""
    cwd = event.get("cwd") or (event.get("workspace_roots") or [None])[0] or ""
    session = str(event.get("session_id") or event.get("conversation_id") or "")[:8]
    name = os.path.basename(str(cwd).rstrip("/")) if cwd else "?"
    return f"[{name}{' ' + session if session else ''}]"


def trace(line):
    """One line per hook call in $TMPDIR/ai-companion-hook.log (to see if hooks fire)."""
    try:
        with open(HOOK_LOG, "a", encoding="utf-8") as f:
            f.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')}  {line}\n")
    except OSError:
        pass


def remember_allowed(tool, text):
    """A PreToolUse allow covers the PermissionRequest that may follow for the same call."""
    try:
        data = {}
        if os.path.exists(ALLOWED_CACHE):
            with open(ALLOWED_CACHE, encoding="utf-8") as f:
                data = json.load(f)
        now = time.time()
        data = {k: v for k, v in data.items() if now - v < ALLOW_REUSE_S}
        data[f"{tool} {text}"] = now
        with open(ALLOWED_CACHE, "w", encoding="utf-8") as f:
            json.dump(data, f)
    except (OSError, ValueError):
        pass


def recently_allowed(tool, text):
    try:
        with open(ALLOWED_CACHE, encoding="utf-8") as f:
            t = json.load(f).get(f"{tool} {text}")
        return t is not None and time.time() - t < ALLOW_REUSE_S
    except (OSError, ValueError):
        return False


def ask_device(agent, policy, tool, text, wait_s):
    """Show the request on the companion. Returns 'allow', 'deny' or None."""
    if not ensure_bridge(wait_s=wait_s):
        warn("companion not connected, using the normal prompt")
        trace("  -> companion not connected")
        return None
    timeout = float(os.environ.get("AIC_TIMEOUT_S") or policy.get("timeout_seconds", 100))
    res = post("/v1/request", {
        "agent": agent,
        "text": text,
        "ask": risky(policy, tool, text),
        "timeout": timeout,
    }, timeout=timeout + 5)
    decision = res.get("decision")
    trace(f"  -> {decision} ({res.get('by')})")
    return decision if decision in ("allow", "deny") else None


def decision_output(agent, decision):
    if decision == "allow":
        d = {"behavior": "allow"}
    else:
        d = {"behavior": "deny", "message": "Denied on the AI Companion."}
    out = {"hookSpecificOutput": {"decision": d}}
    if agent == "codex":
        out["hookSpecificOutput"]["hookEventName"] = "PermissionRequest"
    return out


def main():
    """Returns the process exit code (2 = block the tool call, PreToolUse only)."""
    ap = argparse.ArgumentParser()
    ap.add_argument("--agent", choices=["kiro", "codex"], required=True)
    ap.add_argument("--event", choices=["permission", "pretool", "prompt", "stop"], required=True)
    args = ap.parse_args()

    try:
        raw = sys.stdin.read(MAX_STDIN)
        event = json.loads(raw) if raw.strip() else {}
        if not isinstance(event, dict):
            event = {}
    except (OSError, json.JSONDecodeError):
        event = {}

    try:
        if args.event == "prompt":
            trace(f"{args.agent} prompt {where(event)}")
            # First prompt of a session brings the bridge up (if plugged in),
            # so later permission prompts reach the device without delay.
            # Chat detection belongs to the desktop bridge even when the ESP is offline.
            bridge_available = args.agent == "codex" and health() is not None
            if bridge_available or ensure_bridge(wait_s=4.0):
                session_id = event.get("session_id")
                payload = {"state": "working"}
                if args.agent == "codex" and isinstance(session_id, str):
                    payload.update(agent="Codex", chatId=session_id)
                    prompt = event.get("prompt")
                    if isinstance(prompt, str) and prompt.strip():
                        payload["promptHash"] = hashlib.sha256(prompt.strip().encode("utf-8")).hexdigest()
                post("/v1/status", payload, timeout=2)
            return 0
        if args.event == "stop":
            trace(f"{args.agent} stop {where(event)}")
            payload = {"state": "done"}
            session_id = event.get("session_id")
            if args.agent == "codex" and isinstance(session_id, str):
                payload.update(agent="Codex", chatId=session_id)
            post("/v1/status", payload, timeout=2)
            return 0

        policy = load_policy()
        tool, text = describe(event)

        if args.event == "pretool":
            # Fires before every tool call, also ones the agent would run
            # without asking. Only calls in scope go to the companion:
            # "risky" = policy always_ask matches (default), "all" = every
            # call that reaches this hook (see the hook matcher), "off".
            scope = policy.get("pretool_scope", "risky")
            if scope == "off" or (scope == "risky" and not risky(policy, tool, text)):
                return 0
            trace(f"{args.agent} pretool {where(event)} {tool}: {text[:100]}")
            decision = ask_device(args.agent, policy, tool, text, wait_s=8.0)
            if decision == "allow":
                remember_allowed(tool, text)
                print(json.dumps({"hookSpecificOutput": {"permissionDecision": "allow"}}))
                return 0
            if decision == "deny":
                print("Denied on the AI Companion.", file=sys.stderr)
                return 2
            # No decision: let the person decide in the IDE as usual.
            print(json.dumps({"hookSpecificOutput": {
                "permissionDecision": "ask",
                "permissionDecisionReason": "AI Companion: no decision on the device",
            }}))
            return 0

        # permission: Kiro / Codex is about to show its approval prompt.
        trace(f"{args.agent} permission {where(event)} {tool}: {text[:100]}")
        if recently_allowed(tool, text):
            trace("  -> allow (already allowed on the device)")
            print(json.dumps(decision_output(args.agent, "allow")))
            return 0
        decision = ask_device(args.agent, policy, tool, text, wait_s=8.0)
        if decision:
            print(json.dumps(decision_output(args.agent, decision)))
        else:
            warn("no decision, using the normal prompt")
    except (urllib.error.URLError, OSError, ValueError) as e:
        trace(f"  -> bridge unavailable ({e})")
        warn(f"bridge unavailable ({e}), using the normal prompt")
    return 0


if __name__ == "__main__":
    code = 0
    try:
        code = main()
    except Exception as e:  # never break the agent
        warn(f"unexpected error: {e}")
    sys.exit(code)
