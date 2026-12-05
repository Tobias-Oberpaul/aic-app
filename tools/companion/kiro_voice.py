"""Transcribe button-held audio locally and submit the transcript over Kiro ACP."""

import base64
import binascii
import itertools
import json
import queue
import subprocess
import threading
import time

from voice_host import RATE, VoiceHost

MAX_BYTES = 120 * RATE * 2


class KiroVoice:
    def __init__(self, executable, cwd, whisper, model, log):
        self.executable = executable
        self.cwd = str(cwd)
        self.log = log
        self.whisper = VoiceHost(str(whisper), str(model), log, audio_context=None, whisper_timeout=600)
        self.lock = threading.Lock()
        self.capture = None
        self.buffer = bytearray()
        self.busy = False
        self.closed = False
        self.process = None
        self.session = None
        self.ids = itertools.count(1)

    def handle(self, msg, send):
        session = msg.get("id")
        with self.lock:
            if self.closed:
                return
            if msg["t"] == "voice_offer":
                if self.busy or self.capture is not None:
                    return
                send({"t": "voice_reply", "id": session, "action": "accept"})
                self.capture = session
            elif session == self.capture and session is not None:
                if msg["t"] == "voice_end":
                    audio = bytes(self.buffer)
                    self._reset_capture()
                    if len(audio) >= RATE // 4 * 2 and any(audio):
                        self.busy = True
                        threading.Thread(target=self._submit, args=(audio, send), daemon=True).start()
                else:
                    try:
                        chunk = base64.b64decode(msg.get("pcm", ""), validate=True)
                    except (TypeError, ValueError, binascii.Error):
                        self._reset_capture()
                        return
                    if len(chunk) % 2 or len(self.buffer) + len(chunk) > MAX_BYTES:
                        self._reset_capture()
                        return
                    self.buffer.extend(chunk)

    def _reset_capture(self):
        self.capture = None
        self.buffer.clear()

    def reset(self):
        with self.lock:
            self._reset_capture()

    def _submit(self, audio, send):
        try:
            self.log("Kiro voice: transcribing locally")
            text = self.whisper.transcribe(audio)
            if not text:
                self.log("Kiro voice: no transcript")
                return
            if self.process is None or self.process.poll() is not None:
                self._connect()
            self.log("Kiro voice: submitting prompt")
            reply = self._request("session/prompt", {
                "sessionId": self.session, "content": [{"type": "text", "text": text}],
            }, timeout=600)
            if reply.get("stopReason") == "end_turn":
                send({"t": "status", "s": "done"})
                self.log("Kiro voice: finished")
            else:
                self.log(f"Kiro voice: stopped ({reply.get('stopReason')})")
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, queue.Empty) as exc:
            self.log(f"Kiro voice: {exc}")
            with self.lock:
                self._disconnect()
        finally:
            with self.lock:
                self.busy = False

    def _connect(self):
        with self.lock:
            if self.closed:
                raise RuntimeError("Kiro voice is closed")
            self.messages = queue.Queue()
            self.process = subprocess.Popen(
                [self.executable, "acp"], cwd=self.cwd,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                text=True, encoding="utf-8", stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            threading.Thread(target=self._read, args=(self.process.stdout, self.messages), daemon=True).start()
        reply = self._request("initialize", {
            "protocolVersion": 1, "clientCapabilities": {},
            "clientInfo": {"name": "ai-companion", "version": "0.1.0"},
        })
        if reply.get("protocolVersion") != 1:
            raise RuntimeError("unsupported Kiro ACP protocol version")
        self.session = self._request("session/new", {"cwd": self.cwd, "mcpServers": []}).get("sessionId")
        if not self.session:
            raise RuntimeError("Kiro did not create an ACP session")

    @staticmethod
    def _read(stdout, messages):
        try:
            for line in stdout:
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                if isinstance(msg, dict) and "id" in msg:
                    messages.put(msg)
                elif isinstance(msg, dict) and msg.get("method") in ("session/update", "session/notification"):
                    update = msg.get("params", {}).get("update", {})
                    content = update.get("content", {})
                    if update.get("sessionUpdate") == "agent_message_chunk" and content.get("type") == "text":
                        print(content.get("text", ""), end="", flush=True)
        finally:
            messages.put(None)

    def _write(self, payload):
        process = self.process
        if process is None:
            raise RuntimeError("Kiro ACP disconnected")
        process.stdin.write(json.dumps({"jsonrpc": "2.0", **payload}) + "\n")
        process.stdin.flush()

    def _request(self, method, params, timeout=30):
        request_id = next(self.ids)
        self._write({"id": request_id, "method": method, "params": params})
        deadline = time.monotonic() + timeout
        while True:
            msg = self.messages.get(timeout=max(0, deadline - time.monotonic()))
            if msg is None:
                raise RuntimeError("Kiro ACP disconnected")
            if msg.get("method") == "session/request_permission":
                self._write({"id": msg["id"], "result": {"outcome": {"outcome": "cancelled"}}})
                self.log("Kiro voice: tool permission requires an interactive client")
            elif "method" in msg:
                self._write({"id": msg["id"], "error": {"code": -32601, "message": "Unsupported client request"}})
            elif msg["id"] == request_id:
                if "error" in msg:
                    error = msg["error"]
                    raise RuntimeError(f"Kiro {method}: {error.get('message', 'request failed')}")
                return msg.get("result") or {}

    def _disconnect(self):
        process, self.process = self.process, None
        self.session = None
        if process and process.poll() is None:
            process.terminate()

    def close(self):
        with self.lock:
            self.closed = True
            self._reset_capture()
            self._disconnect()
