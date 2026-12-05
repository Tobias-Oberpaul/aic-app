"""Forward opt-in, button-gated microphone PCM to a Codex realtime thread."""

import base64
import binascii
import itertools
import json
import queue
import struct
import subprocess
import threading
import time

DEVICE_RATE = 16000
CODEX_RATE = 24000
SILENCE = base64.b64encode(bytes(DEVICE_RATE * 2)).decode()


class CodexVoice:
    def __init__(self, thread_id, log, executable="codex"):
        self.thread_id = thread_id
        self.executable = executable
        self.log = log
        self.capture = None
        self.chunks = queue.Queue(maxsize=512)
        self.messages = queue.Queue()
        self.ids = itertools.count(1)
        self.process = None
        self.ready = False
        self.tail = ()
        self.failed = threading.Event()
        threading.Thread(target=self._worker, daemon=True).start()

    def handle(self, msg, send):
        session = msg.get("id")
        if msg["t"] == "voice_offer":
            if self.capture is not None or not self.chunks.empty():
                return
            self.failed.clear()
            self.capture = session
            send({"t": "voice_reply", "id": session, "action": "accept"})
            self.chunks.put_nowait(("start", None))
        elif session == self.capture and session is not None:
            if msg["t"] == "voice_end":
                self.capture = None
                if not self.failed.is_set():
                    self._queue("end", None)
            elif not self.failed.is_set():
                pcm = msg.get("pcm")
                if isinstance(pcm, str):
                    self._queue("audio", pcm)

    def reset(self):
        if self.capture is not None:
            self.capture = None
            self.failed.set()

    def _queue(self, kind, value):
        try:
            self.chunks.put_nowait((kind, value))
        except queue.Full:
            self.failed.set()
            self.log("Codex voice: audio buffer overrun")

    def _write(self, message):
        self.process.stdin.write(json.dumps(message) + "\n")
        self.process.stdin.flush()

    def _read(self, process, messages):
        for line in process.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            method = msg.get("method", "")
            if "id" in msg and method:
                # The voice channel never grants approvals.
                if process is self.process:
                    messages.put(msg)
            elif "id" in msg or method in {
                "thread/realtime/started", "thread/realtime/closed", "thread/realtime/error"
            }:
                messages.put(msg)
        messages.put({"error": "app server disconnected"})

    def _request(self, method, params):
        request_id = next(self.ids)
        self._write({"id": request_id, "method": method, "params": params})
        deadline = time.monotonic() + 10
        while True:
            msg = self.messages.get(timeout=max(0, deadline - time.monotonic()))
            if "method" in msg and "id" in msg:
                self._write({"id": msg["id"], "error": {"code": -32601, "message": "Unsupported client request"}})
            elif msg.get("id") == request_id:
                if "error" in msg:
                    raise RuntimeError(f"{method} failed ({msg['error'].get('code')})")
                return
            elif "error" in msg:
                raise RuntimeError("app server disconnected")
            elif msg.get("method") == "thread/realtime/closed":
                self.ready = False
            elif msg.get("method") == "thread/realtime/error":
                raise RuntimeError("Codex realtime reported an error")

    def _connect(self):
        if self.process is None or self.process.poll() is not None:
            self.ready = False
            self.messages = queue.Queue()
            self.process = subprocess.Popen(
                [self.executable, "app-server", "--listen", "stdio://"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, text=True, encoding="utf-8",
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            threading.Thread(target=self._read, args=(self.process, self.messages), daemon=True).start()
            self._request("initialize", {
                "clientInfo": {"name": "ai-companion", "version": "0.1.0"},
                "capabilities": {"experimentalApi": True},
            })
            self._write({"method": "initialized"})
            self._request("thread/resume", {"threadId": self.thread_id})
        if not self.ready:
            self._request("thread/realtime/start", {"threadId": self.thread_id, "outputModality": "text"})
            self.ready = True

    def _audio(self, data):
        raw = base64.b64decode(data, validate=True)
        if not raw or len(raw) % 2:
            raise ValueError("invalid PCM audio")
        samples = self.tail + struct.unpack(f"<{len(raw) // 2}h", raw)
        output = []
        end = ((len(samples) - 1) // 2) * 2
        for i in range(0, end, 2):
            a, b, c = samples[i:i + 3]
            output.extend((a, (a + 2 * b) // 3, (2 * b + c) // 3))
        self.tail = samples[end:]
        if output:
            pcm = struct.pack(f"<{len(output)}h", *output)
            self._request("thread/realtime/appendAudio", {
                "threadId": self.thread_id,
                "audio": {"data": base64.b64encode(pcm).decode(), "numChannels": 1,
                          "sampleRate": CODEX_RATE, "samplesPerChannel": len(output)},
            })

    def _worker(self):
        while True:
            kind, value = self.chunks.get()
            if self.failed.is_set():
                continue
            try:
                if kind == "start":
                    self.tail = ()
                    self._connect()
                elif kind == "audio":
                    self._audio(value)
                else:
                    # Release ends the spoken turn without ending the Codex session.
                    self._audio(SILENCE)
            except (OSError, ValueError, RuntimeError, queue.Empty, binascii.Error) as exc:
                self.failed.set()
                self.log(f"Codex voice: {exc}")
                self.close()

    def close(self):
        self.ready = False
        process, self.process = self.process, None
        if process and process.poll() is None:
            process.terminate()
