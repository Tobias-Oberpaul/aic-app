#!/usr/bin/env python3
"""
AI Companion bridge.

Connects over Bluetooth LE or USB serial and offers a small HTTP API on
127.0.0.1 for agent hooks (tools/companion/hook.py). Device log lines are
printed to stdout, so the bridge doubles as a serial monitor.

    tools/fw.sh bridge            # uses the ESP-IDF Python (has pyserial)

HTTP API (JSON, localhost only, no authentication: any local process may ask
for an approval, but only a person on the device can grant it in ASK mode):

    POST /v1/request  {"agent","text","ask","timeout"} -> {"decision","by"}
    POST /v1/status   {"state": "working"|"done"|"idle"}
    POST /v1/command  {"command": "sing"|"volume_up"|"volume_down"|"mute"|
                       "unmute"|"mute_toggle"|"brighter"|"darker"}
    GET  /v1/health   -> {"connected","port","mode","pending","fw","proto","board"}
    GET  /v1/settings[?since=REV] -> {"rev","settings":{"v","color","muted"}|null,"connected"}
                       (with since: waits up to 25 s for a change)
    POST /v1/settings {"v": {name: number}, "color": 0xRRGGBB, "muted": bool}
    POST /v1/settings/reset   factory settings
    POST /v1/pause    release the serial port (flashing)
    POST /v1/resume   reopen it
"""
import argparse
import itertools
import json
import secrets
import shutil
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

try:
    import serial  # pyserial
    from serial.tools import list_ports
except ImportError:  # pragma: no cover
    sys.exit("pyserial missing: run via 'tools/fw.sh bridge' (ESP-IDF Python)")

PREFIX = "@AIC "
ESPRESSIF_VID = 0x303A           # USB-Serial/JTAG of the ESP32-S3
VERIFY_TRIES = 4                 # x 2 s ping after opening (boot takes ~2 s)
IGNORE_S = 60
MAX_BODY = 64 * 1024
# Device voice/host commands (df_command_from_name in dotface.c).
COMMANDS = {"sing", "volume_up", "volume_down", "mute", "unmute", "mute_toggle", "brighter", "darker"}
MAX_TIMEOUT_S = 600


class Device:
    """Serial connection with automatic reconnect and request/response matching."""

    def __init__(self, port_hint, voice=None, agent_voice=None, bluetooth=None):
        self.port_hint = port_hint
        self.bluetooth = bluetooth
        self.voice = voice
        self.agent_voice = agent_voice
        self.port = None
        self.ser = None
        self.paused = False
        self.tx_lock = threading.Lock()
        self.state_lock = threading.Lock()
        self.waiters = {}            # id -> {"event": Event, "result": dict|None}
        self.ids = itertools.count(secrets.randbelow(1 << 30) + 1)
        self.info = {"mode": None, "pending": 0, "fw": None, "proto": None, "board": None}
        self.pong = threading.Event()
        # Latest "settings" report (protocol 2); rev counts every change for long-polls.
        self.settings = None
        self.settings_rev = 0
        self.settings_cv = threading.Condition()
        self.ignored = {}            # port -> monotonic time until it is skipped

    # ---- connection -----------------------------------------------------

    def _find_port(self):
        """
        The companion's USB port: Espressif USB-Serial/JTAG (VID 0x303A).
        Ports that did not answer like a companion are skipped for a while,
        so other ESP32 boards or serial devices are left alone.
        """
        if self.port_hint:
            return self.port_hint
        now = time.monotonic()
        self.ignored = {p: t for p, t in self.ignored.items() if t > now}
        for info in sorted(list_ports.comports(), key=lambda i: i.device):
            if info.vid == ESPRESSIF_VID and (sys.platform == "win32" or info.device.startswith("/dev/cu.")) \
                    and info.device not in self.ignored:
                return info.device
        return None

    def _open(self):
        if self.bluetooth:
            try:
                from bluetooth_stream import BluetoothStream
                stream = BluetoothStream.open(None if self.bluetooth == "auto" else self.bluetooth)
            except ImportError:
                if self.bluetooth != "auto":
                    raise OSError("Bluetooth requires bleak; install with: python -m pip install bleak")
                log("Bluetooth requires bleak; using USB. Install with: python -m pip install bleak")
                self.bluetooth = None
                stream = None
            except OSError as exc:
                log(str(exc))
                stream = None
            if stream:
                if self.paused:
                    stream.close()
                    return False
                self.ser, self.port = stream, stream.port
                log(f"opened {stream.port}, waiting for the companion")
                threading.Thread(target=self._verify, args=(stream, stream.port), daemon=True).start()
                return True
            if self.bluetooth and self.bluetooth != "auto":
                return False
        port = self._find_port()
        if not port:
            return False
        s = serial.Serial()
        s.port = port
        s.baudrate = 115200
        s.timeout = 0.2
        # USB-Serial/JTAG resets the ESP32-S3 while RTS is asserted and DTR
        # is not. macOS asserts both on open, and pyserial then applies DTR
        # before RTS, so dtr=False/rts=False passes through exactly that reset
        # state. Apply DTR=1 first (both asserted: no reset), then drop RTS,
        # then DTR: the reset combination never occurs.
        s.dtr = True
        s.rts = False
        s.open()
        s.dtr = False
        if self.paused:              # paused while opening: give it back
            s.close()
            return False
        self.ser, self.port = s, port
        log(f"opened {port}, waiting for the companion")
        threading.Thread(target=self._verify, args=(s, port), daemon=True).start()
        return True

    def _verify(self, ser, port):
        """Plugged in: the board may still be booting. Ping a few times; a
        port that never answers is not a companion and gets released."""
        for _ in range(VERIFY_TRIES):
            if self.ser is not ser:
                return
            if self.ping(2.0):
                log(f"companion connected on {port} (fw {self.info.get('fw')}, mode {self.info.get('mode')})")
                try:
                    self.send({"t": "hello"})
                    if (self.info.get("proto") or 1) >= 2:
                        self.send({"t": "get"})
                except (ConnectionError, OSError, serial.SerialException):
                    pass
                return
        if self.ser is ser and not self.port_hint:
            log(f"no companion answering on {port}, ignoring it for {IGNORE_S} s")
            self.ignored[port] = time.monotonic() + IGNORE_S
            self.close()

    def close(self):
        with self.tx_lock:
            if self.ser:
                try:
                    self.ser.close()
                except OSError:
                    pass
            self.ser = None
        self._set_settings(None)
        if self.voice:
            self.voice.reset()
            if self.voice.history:
                self.voice.history.disconnect()
        if self.agent_voice:
            self.agent_voice.reset()
        self._fail_waiters("disconnected")

    def connected(self):
        return self.ser is not None

    def run(self):
        """Reader loop: reconnects, prints logs, dispatches protocol lines."""
        buf = b""
        stream = None
        while True:
            if self.paused and self.ser:
                # A reconnect that was in progress when /v1/pause arrived:
                # release the port again so esptool can use it.
                self.close()
            if self.paused or not self.ser:
                if not self.paused:
                    try:
                        if not self._open():
                            time.sleep(1.0)
                    except (OSError, serial.SerialException) as e:
                        log(f"open failed: {e}")
                        time.sleep(2.0)
                else:
                    time.sleep(0.3)
                continue
            if self.ser is not stream:
                stream, buf = self.ser, b""
            try:
                chunk = stream.read(512)
            except (OSError, serial.SerialException, TypeError, AttributeError):
                log("device disconnected")
                if self.ser is stream:
                    self.close()
                continue
            if not chunk:
                continue
            buf += chunk
            while b"\n" in buf:
                raw, buf = buf.split(b"\n", 1)
                self._handle(raw.decode("utf-8", "replace").rstrip("\r"))
            if len(buf) > 8192:
                buf = b""

    def _handle(self, line):
        idx = line.find(PREFIX)
        if idx < 0:
            if line:
                print(f"[dev] {line}", flush=True)
            return
        try:
            msg = json.loads(line[idx + len(PREFIX):])
        except json.JSONDecodeError:
            # A dropped USB chunk may leave a partial audio line directly
            # before the next complete frame. Recover the latter.
            tail = line.rfind(PREFIX)
            if tail == idx:
                log("bad protocol line dropped")
                return
            try:
                msg = json.loads(line[tail + len(PREFIX):])
            except json.JSONDecodeError:
                log("bad protocol line dropped")
                return
        t = msg.get("t")
        if t == "res":
            with self.state_lock:
                w = self.waiters.get(msg.get("id"))
            if w:
                w["result"] = msg
                w["event"].set()
        elif t == "pong":
            self.info.update(mode=msg.get("mode"), pending=msg.get("pending"), fw=msg.get("fw"),
                             proto=msg.get("proto", 1), board=msg.get("board"), battery=msg.get("battery"))
            self.pong.set()
        elif t == "settings":
            values = msg.get("v")
            if isinstance(values, dict):
                self._set_settings({"v": values, "color": msg.get("color"), "muted": bool(msg.get("muted"))})
                if "agent_auto" in values:
                    self.info["mode"] = "auto" if values["agent_auto"] >= 0.5 else "ask"
        elif t in {"voice_offer", "voice_audio", "voice_end"}:
            session = msg.get("id")
            agent_audio = isinstance(session, int) and session >= 0x40000000
            handler = self.agent_voice if agent_audio else self.voice
            if handler is None:
                return
            try:
                handler.handle(msg, self.send)
            except OSError:
                self.close()
        elif self.voice and self.voice.history and t == "voice_effect":
            self.voice.history.effect(msg.get("id"), status="applied" if msg.get("ok") else "rejected",
                                      kind=msg.get("kind"), before=msg.get("before"), after=msg.get("after"))

    def _set_settings(self, settings):
        with self.settings_cv:
            if settings == self.settings:
                return
            self.settings = settings
            self.settings_rev += 1
            self.settings_cv.notify_all()

    def wait_settings(self, since, timeout):
        """Long-poll: return as soon as the settings revision differs from `since`."""
        with self.settings_cv:
            if since is not None:
                self.settings_cv.wait_for(lambda: self.settings_rev != since, timeout)
            return {"rev": self.settings_rev, "settings": self.settings}

    def _fail_waiters(self, reason):
        with self.state_lock:
            for w in self.waiters.values():
                w["result"] = {"d": "none", "by": reason}
                w["event"].set()

    # ---- protocol -------------------------------------------------------

    def send(self, obj):
        line = (PREFIX + json.dumps(obj, separators=(",", ":"), ensure_ascii=True) + "\n").encode()
        with self.tx_lock:
            if not self.ser:
                raise ConnectionError("companion not connected")
            self.ser.write(line)
            self.ser.flush()

    def ping(self, timeout=2.0):
        self.pong.clear()
        try:
            self.send({"t": "ping"})
        except (ConnectionError, OSError, serial.SerialException):
            return False
        return self.pong.wait(timeout)

    def request(self, agent, text, ask, timeout):
        rid = next(self.ids)
        w = {"event": threading.Event(), "result": None}
        with self.state_lock:
            self.waiters[rid] = w
        try:
            self.send({"t": "req", "id": rid, "agent": agent[:15], "text": text[:119], "ask": bool(ask)})
            log(f"request #{rid} from {agent}: {text[:80]}")
            if not w["event"].wait(timeout):
                log(f"request #{rid} timed out")
                try:
                    self.send({"t": "cancel", "id": rid})
                except (ConnectionError, OSError, serial.SerialException):
                    pass
                return {"decision": "none", "by": "timeout"}
            res = w["result"] or {}
            log(f"request #{rid}: {res.get('d')} ({res.get('by')})")
            return {"decision": res.get("d", "none"), "by": res.get("by", "unknown")}
        except (ConnectionError, OSError, serial.SerialException) as e:
            return {"decision": "none", "by": f"error: {e}"}
        finally:
            with self.state_lock:
                self.waiters.pop(rid, None)


def log(msg):
    print(f"[bridge] {msg}", file=sys.stderr, flush=True)


def make_handler(dev):
    class Handler(BaseHTTPRequestHandler):
        server_version = "AICompanionBridge/1"

        def log_message(self, fmt, *args):  # keep stdout for device logs
            pass

        def _json(self, code, obj):
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _body(self):
            if not self.headers.get("Content-Type", "").startswith("application/json"):
                raise ValueError("expected application/json")
            n = int(self.headers.get("Content-Length", "0"))
            if n < 0 or n > MAX_BODY:
                raise ValueError("body too large")
            data = json.loads(self.rfile.read(n) or b"{}")
            if not isinstance(data, dict):
                raise ValueError("expected a JSON object")
            return data

        def _local_voice_request(self):
            host = self.headers.get("Host", "").partition(":")[0].lower()
            if host in {"127.0.0.1", "localhost"}:
                return True
            self._json(403, {"error": "voice history is local only"})
            return False

        def do_GET(self):
            if self.path.startswith("/v1/voice/audio/") and dev.voice and dev.voice.history:
                if not self._local_voice_request():
                    return
                try:
                    clip = dev.voice.history.audio(self.path.rsplit("/", 1)[-1])
                except OSError:
                    clip = None
                if clip is None:
                    return self._json(404, {"error": "test clip not found"})
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(clip)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(clip)
                return
            if self.path == "/voice":
                if not self._local_voice_request():
                    return
                if not dev.voice or not dev.voice.history:
                    return self._json(404, {"error": "Start the bridge with local voice recognition enabled."})
                page = Path(__file__).with_name("voice_monitor.html").read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(page)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(page)
                return
            if self.path == "/v1/voice/history" and dev.voice and dev.voice.history:
                if not self._local_voice_request():
                    return
                return self._json(200, {**dev.voice.history.snapshot(), "connected": dev.connected()})
            if self.path == "/favicon.svg":
                # next to the bridge (service copy) or in the repository (packages/brand)
                here = Path(__file__).resolve().parent
                for icon in (here / "favicon.svg", here.parents[1] / "packages" / "brand" / "favicon.svg"):
                    if icon.is_file():
                        data = icon.read_bytes()
                        self.send_response(200)
                        self.send_header("Content-Type", "image/svg+xml")
                        self.send_header("Content-Length", str(len(data)))
                        self.end_headers()
                        self.wfile.write(data)
                        return
                return self._json(404, {"error": "not found"})
            if self.path == "/v1/health":
                ok = dev.connected() and dev.ping(1.0)
                return self._json(200, {"connected": ok, "port": dev.port, **dev.info})
            if self.path.split("?", 1)[0] == "/v1/settings":
                # ?since=<rev> waits (up to 25 s) until the settings change.
                query = parse_qs(urlparse(self.path).query)
                try:
                    since = int(query["since"][0]) if "since" in query else None
                except ValueError:
                    return self._json(400, {"error": "since must be an integer"})
                return self._json(200, {**dev.wait_settings(since, 25.0), "connected": dev.connected()})
            self._json(404, {"error": "not found"})

        def do_POST(self):
            try:
                data = self._body()
            except (ValueError, json.JSONDecodeError) as e:
                return self._json(400, {"error": str(e)})

            if self.path == "/v1/voice/history" and dev.voice and dev.voice.history:
                if not self._local_voice_request():
                    return
                if isinstance(data.get("recording"), bool):
                    dev.voice.history.configure(data["recording"])
                elif isinstance(data.get("capture_audio"), bool):
                    dev.voice.history.configure_audio(data["capture_audio"])
                elif data.get("clear") is True:
                    dev.voice.history.clear()
                else:
                    return self._json(400, {"error": "expected recording or clear"})
                return self._json(200, {"ok": True})

            if self.path == "/v1/request":
                agent = str(data.get("agent", "agent"))
                text = str(data.get("text", ""))
                timeout = min(max(float(data.get("timeout", 100)), 1.0), MAX_TIMEOUT_S)
                if not dev.connected():
                    return self._json(200, {"decision": "none", "by": "disconnected"})
                return self._json(200, dev.request(agent, text, data.get("ask", False), timeout))
            if self.path == "/v1/status":
                state = data.get("state")
                if state not in ("working", "done", "idle"):
                    return self._json(400, {"error": "state must be working, done or idle"})
                try:
                    dev.send({"t": "status", "s": state})
                except (ConnectionError, OSError, serial.SerialException) as e:
                    return self._json(200, {"ok": False, "error": str(e)})
                return self._json(200, {"ok": True})
            if self.path == "/v1/command":
                command = data.get("command")
                if command not in COMMANDS:
                    return self._json(400, {"error": f"command must be one of {sorted(COMMANDS)}"})
                try:
                    dev.send({"t": "cmd", "c": command})
                except (ConnectionError, OSError, serial.SerialException) as e:
                    return self._json(200, {"ok": False, "error": str(e)})
                return self._json(200, {"ok": True})
            if self.path in ("/v1/settings", "/v1/settings/reset"):
                if self.path == "/v1/settings/reset":
                    msg = {"t": "reset"}
                else:
                    values = data.get("v", {})
                    if not isinstance(values, dict) or not all(
                            isinstance(k, str) and isinstance(x, (int, float)) and not isinstance(x, bool)
                            for k, x in values.items()):
                        return self._json(400, {"error": "v must map setting names to numbers"})
                    msg = {"t": "set", "v": values}
                    if isinstance(data.get("color"), int) and 0 <= data["color"] <= 0xFFFFFF:
                        msg["color"] = data["color"]
                    if isinstance(data.get("muted"), bool):
                        msg["muted"] = data["muted"]
                if (dev.info.get("proto") or 1) < 2:
                    return self._json(200, {"ok": False, "error": "firmware too old for settings (protocol 2)"})
                try:
                    dev.send(msg)
                except (ConnectionError, OSError, serial.SerialException) as e:
                    return self._json(200, {"ok": False, "error": str(e)})
                return self._json(200, {"ok": True})
            if self.path == "/v1/pause":
                dev.paused = True
                dev.close()
                log("paused, serial port released")
                return self._json(200, {"ok": True})
            if self.path == "/v1/resume":
                dev.paused = False
                log("resumed")
                return self._json(200, {"ok": True})
            self._json(404, {"error": "not found"})

    return Handler


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    transport = ap.add_mutually_exclusive_group()
    transport.add_argument("--port", help="use USB serial only (e.g. COM5 or /dev/cu.usbmodem123)")
    transport.add_argument("--bluetooth", metavar="ADDRESS", help="use only this Bluetooth address or macOS peripheral UUID")
    ap.add_argument("--http-port", type=int, default=8765)
    ap.add_argument("--whisper-cli", type=Path, help="enable local German voice recognition with this whisper.cpp executable")
    ap.add_argument("--whisper-model", type=Path, help="multilingual whisper.cpp model file")
    ap.add_argument("--vosk-model", type=Path, help="German Vosk model directory for device commands")
    agent = ap.add_mutually_exclusive_group()
    agent.add_argument("--codex-voice-thread", metavar="THREAD_ID",
                    help="opt in to forwarding button-held audio to this Codex thread")
    ap.add_argument("--codex-executable", default="codex", metavar="PATH",
                    help="Codex CLI name on PATH or full executable path")
    agent.add_argument("--kiro-voice-cwd", type=Path, metavar="PROJECT",
                       help="send transcribed button-held prompts to a Kiro ACP session in PROJECT")
    ap.add_argument("--kiro-executable", default="kiro-cli", metavar="PATH")
    ap.add_argument("--kiro-whisper-cli", default="whisper-cli", metavar="PATH")
    ap.add_argument("--kiro-whisper-model", type=Path, metavar="MODEL",
                    default=Path(__file__).parent / ".local" / "ggml-large-v3.bin")
    args = ap.parse_args()

    if args.kiro_voice_cwd:
        kiro_executable = shutil.which(str(Path(args.kiro_executable).expanduser()))
        kiro_whisper = shutil.which(str(Path(args.kiro_whisper_cli).expanduser()))
        if not kiro_executable or not kiro_whisper:
            ap.error("Kiro voice needs kiro-cli and whisper-cli; use --kiro-executable and --kiro-whisper-cli if needed")
        args.kiro_voice_cwd = args.kiro_voice_cwd.expanduser()
        args.kiro_whisper_model = args.kiro_whisper_model.expanduser()
        if not args.kiro_voice_cwd.is_dir():
            ap.error("--kiro-voice-cwd must be an existing project directory")
        if not args.kiro_whisper_model.is_file():
            ap.error("Whisper large-v3 model missing; specify its file with --kiro-whisper-model")

    codex_executable = None
    if args.codex_voice_thread:
        codex_executable = shutil.which(str(Path(args.codex_executable).expanduser()))
        if not codex_executable:
            ap.error("Codex CLI not executable; install it or pass --codex-executable PATH")

    voice = None
    if args.vosk_model and (args.whisper_cli or args.whisper_model):
        ap.error("choose either Vosk or Whisper")
    if args.vosk_model:
        if not args.vosk_model.is_dir():
            ap.error("--vosk-model must point to an extracted German model directory")
        try:
            from voice_vosk import VoskCommands
            recognizer = VoskCommands(args.vosk_model)
        except (ImportError, OSError) as exc:
            ap.error(str(exc))
        from voice_host import VoiceHost
        from voice_history import VoiceHistory
        history = VoiceHistory(Path(__file__).parent / ".local" / "voice-history.json", log)
        voice = VoiceHost(None, None, log, history=history, recognizer=recognizer)
    elif args.whisper_cli or args.whisper_model:
        if not all(p and p.is_file() for p in (args.whisper_cli, args.whisper_model)):
            ap.error("--whisper-cli and --whisper-model must both point to existing files")
        from voice_host import VoiceHost
        from voice_history import VoiceHistory
        history = VoiceHistory(Path(__file__).parent / ".local" / "voice-history.json", log)
        voice = VoiceHost(str(args.whisper_cli.resolve()), str(args.whisper_model.resolve()), log, history=history)
    agent_voice = None
    if args.codex_voice_thread:
        from codex_voice import CodexVoice
        agent_voice = CodexVoice(args.codex_voice_thread, log, codex_executable)
    elif args.kiro_voice_cwd:
        from kiro_voice import KiroVoice
        agent_voice = KiroVoice(kiro_executable, args.kiro_voice_cwd.resolve(),
                               kiro_whisper, args.kiro_whisper_model.resolve(), log)
    dev = Device(args.port, voice, agent_voice, None if args.port else args.bluetooth or "auto")
    # Bind first: a second instance (e.g. two hooks auto-starting at once)
    # fails here and exits before it touches the serial port.
    try:
        server = ThreadingHTTPServer(("127.0.0.1", args.http_port), make_handler(dev))
    except OSError as e:
        sys.exit(f"[bridge] port {args.http_port} busy ({e}); is a bridge already running?")
    try:
        if voice:
            voice.start()
        threading.Thread(target=dev.run, daemon=True).start()
        log(f"listening on http://127.0.0.1:{args.http_port}  (Ctrl+C to stop)")
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        dev.close()
        if agent_voice:
            agent_voice.close()
        if voice:
            voice.close()


if __name__ == "__main__":
    main()
