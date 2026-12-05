"""Local German device commands from short 16 kHz mono PCM captures."""

import array
import base64
import binascii
import difflib
import http.client
import io
import json
import math
import re
import socket
import subprocess
import tempfile
import threading
import time
import uuid
import wave
from pathlib import Path

RATE = 16000
MAX_BYTES = 5 * RATE * 2
# Whisper's 20 ms audio tokens: slightly over seven seconds of context for
# a capture capped at five seconds.
AUDIO_CONTEXT = 384
MIN_VOICED = RATE * 80 // 1000
LEAD_IN_BYTES = RATE * 250 // 1000 * 2
END_SILENCE = RATE * 360 // 1000
COMMAND_WORDS = {
    "stop": r"\b(?:stopp?|hör auf zuzuhören)\b",
    "brighter": r"\b(?:heller(?:er)?|mehr licht)\b",
    "darker": r"\b(?:dunkler|weniger licht)\b",
    "volume_up": r"\blauter\b",
    "volume_down": r"\b(?:leiser|musik\s*(?:leiser?|lizer))\b",
    "unmute": r"\b(?:(?:ton|musik) (?:wieder )?an|nicht mehr stumm)\b",
    "mute": r"\b(?:(?:ton|musik) aus|stumm schalten|stumm)\b",
    "sing": r"\b(?:lied|singen)\b",
}

LIMITS = {"hell": "brighter", "dunkel": "darker",
          "laut": "volume_up", "leise": "volume_down"}
ADJUSTMENTS = frozenset(LIMITS.values())
UNITS = ("null", "eins", "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun")
TEENS = ("zehn", "elf", "zwölf", "dreizehn", "vierzehn", "fünfzehn",
         "sechzehn", "siebzehn", "achtzehn", "neunzehn")
TENS = ("zwanzig", "dreißig", "vierzig", "fünfzig", "sechzig", "siebzig", "achtzig", "neunzig")
NUMBER_WORDS = {word: n for n, word in enumerate((*UNITS, *TEENS))}
for n, tens in enumerate(TENS, start=2):
    NUMBER_WORDS[tens] = n * 10
    for unit, word in enumerate(("ein", *UNITS[2:]), start=1):
        NUMBER_WORDS[f"{word}und{tens}"] = n * 10 + unit
NUMBER_WORDS.update(ein=1, hundert=100, einhundert=100)
NUMBER_VALUES = {word.casefold(): value for word, value in NUMBER_WORDS.items()}
LIMIT_PATTERN = r"\bganz (" + "|".join(LIMITS) + r")\b"
PERCENT_PATTERN = r"\b(\w+)\s*(?:prozent\b|%)"


def command_amount(text, action):
    """Return the step in percentage points, or zero for the default step."""
    text = text.casefold()
    if any(LIMITS[word] == action for word in re.findall(LIMIT_PATTERN, text)):
        return 100
    quantities = re.findall(PERCENT_PATTERN, text)
    if not quantities:
        return 0
    if len(quantities) != 1:
        return None
    quantity = quantities[0]
    value = int(quantity) if re.fullmatch(r"[0-9]{1,3}", quantity) else NUMBER_VALUES.get(quantity, 0)
    return value if 1 <= value <= 100 else None


KEYWORD_ALIASES = {
    "hella": "brighter", "hellar": "brighter", "hellara": "brighter",
    "hellera": "brighter", "hellerer": "brighter", "hellow": "brighter",
    "ella": "brighter", "helden": "brighter",
    "dunkla": "darker", "dunklerer": "darker", "dunkelherr": "darker",
    "tonkler": "darker", "tunke": "darker",
    "lautherr": "volume_up", "musiklizer": "volume_down",
}


def command_from_text(text):
    text = " ".join(text.casefold().split())
    if "[unk]" in text:
        return "end"
    matches = {action for action, pattern in COMMAND_WORDS.items() if re.search(pattern, text)}
    matches.update(LIMITS[word] for word in re.findall(LIMIT_PATTERN, text))
    # Observed Whisper spellings. Treat “hello” as a greeting unless the
    # utterance explicitly mentions a lighting or display target.
    light_context = re.search(r"\b(?:licht|bildschirm|display|helligkeit)\b", text)
    if (re.fullmatch(r"(?:hella|hellar|hellara|hellera)[.!?]*", text) or
            (light_context and re.search(r"\b(?:hella|hellar|hellara|hellera|hello)\b", text))):
        matches.add("brighter")
    if "stop" in matches:
        return "stop"
    if "unmute" in matches:
        matches.discard("mute")
    if matches:
        return matches.pop() if len(matches) == 1 else "end"
    short = " ".join(re.findall(r"\w+", text))
    observed = {**KEYWORD_ALIASES, "tun aus": "mute", "tun an": "unmute"}
    if short in observed:
        return observed[short]
    if not short or " " in short or short == "hello":
        return "end"
    ranked = sorted(
        (difflib.SequenceMatcher(None, short, word).ratio(), action)
        for word, action in (("heller", "brighter"), ("dunkler", "darker"),
                             ("lauter", "volume_up"), ("leiser", "volume_down"))
    )
    best, action = ranked[-1]
    return action if best >= 0.78 and best - ranked[-2][0] >= 0.15 else "end"


class VoiceHost:
    def __init__(self, executable, model, log, rms_threshold=120, history=None, recognizer=None,
                 audio_context=AUDIO_CONTEXT, whisper_timeout=9):
        self.executable = executable
        self.model = model
        self.audio_context = audio_context
        self.whisper_timeout = whisper_timeout
        self.log = log
        self.rms_threshold = rms_threshold
        self.history = history
        self.recognizer = recognizer
        self.session = None
        self.capture_token = None
        self.lock = threading.Lock()
        self.buffer = bytearray()
        self.voiced = self.quiet = 0
        self.peak_rms = self.peak_sample = 0
        self.received_bytes = self.window_peak_rms = 0
        self.had_attempt = False
        self.processing = False
        self.server = None
        self.server_port = None

    def start(self):
        if self.recognizer:
            self.log("local German Vosk command model ready")
            return
        executable = Path(self.executable)
        server = executable.with_name("whisper-server" + executable.suffix)
        if not server.is_file():
            return
        with socket.socket() as reserve:
            reserve.bind(("127.0.0.1", 0))
            port = reserve.getsockname()[1]
        try:
            self.server = subprocess.Popen(
                [str(server), "-m", self.model, "-l", "de", "-nt",
                 *self._context_args(),
                 "--host", "127.0.0.1", "--port", str(port)],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            deadline = time.monotonic() + 10
            while self.server.poll() is None and time.monotonic() < deadline:
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                        self.server_port = port
                        self.log("local Whisper model ready (persistent)")
                        return
                except OSError:
                    time.sleep(0.1)
        except OSError as exc:
            self.log(f"local Whisper server failed to start: {exc}")
        self.close()
        self.log("local Whisper model will be loaded per command")

    def close(self):
        if self.server and self.server.poll() is None:
            self.server.terminate()
            try:
                self.server.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.server.kill()
                self.server.wait()
        self.server = None
        self.server_port = None

    def reset(self, session=None):
        with self.lock:
            if session is None or session == self.session:
                self.session = None
                self.capture_token = None
                self.processing = False
                self.buffer.clear()

    def _record_skipped(self, session, status, pcm=b"", clip_bytes=None, rms=0):
        if self.history:
            self.history.record(session, False, pcm=pcm, text="", command="end", status=status,
                                clip_ms=(len(pcm) if clip_bytes is None else clip_bytes) * 1000 // (RATE * 2),
                                inference_ms=0, peak_rms=round(rms))

    def handle(self, message, send):
        session = message.get("id")
        if not isinstance(session, int):
            return
        if message["t"] == "voice_offer":
            self.reset()
            with self.lock:
                self.session = session
                self.capture_token = object()
                self.voiced = self.quiet = 0
                self.peak_rms = self.peak_sample = 0
                self.received_bytes = self.window_peak_rms = 0
                self.had_attempt = False
            send({"t": "voice_reply", "id": session, "action": "accept"})
        elif message["t"] == "voice_end":
            with self.lock:
                if session == self.session:
                    if self.voiced and self.buffer and not self.processing:
                        self._record_skipped(session, "incomplete", bytes(self.buffer), rms=self.peak_rms)
                    elif not self.had_attempt:
                        self._record_skipped(session, "quiet" if self.received_bytes else "no_audio",
                                             clip_bytes=self.received_bytes,
                                             rms=self.window_peak_rms)
            self.reset(session)
        elif message["t"] == "voice_audio":
            try:
                pcm = base64.b64decode(message.get("pcm", ""), validate=True)
            except (ValueError, TypeError, binascii.Error):
                return
            if not 0 < len(pcm) <= 512 or len(pcm) % 2:
                return
            samples = array.array("h", pcm)
            rms = math.sqrt(sum(s * s for s in samples) / len(samples))
            loud = rms >= self.rms_threshold
            with self.lock:
                if self.session != session or self.processing:
                    return
                self.received_bytes += len(pcm)
                self.window_peak_rms = max(self.window_peak_rms, rms)
                if not self.voiced and not loud:
                    self.buffer.extend(pcm)
                    if len(self.buffer) > LEAD_IN_BYTES:
                        del self.buffer[:-LEAD_IN_BYTES]
                    return
                self.peak_rms = max(self.peak_rms, rms)
                self.peak_sample = max(self.peak_sample, max(map(abs, samples)))
                self.buffer.extend(pcm)
                if loud:
                    if self.voiced < MIN_VOICED <= self.voiced + len(samples):
                        send({"t": "voice_reply", "id": session, "action": "speaking"})
                    self.voiced += len(samples)
                    self.quiet = 0
                else:
                    self.quiet += len(samples)
                if self.voiced < MIN_VOICED and self.quiet >= END_SILENCE:
                    self._record_skipped(session, "too_short", bytes(self.buffer), rms=self.peak_rms)
                    self.had_attempt = True
                    self.buffer.clear()
                    self.voiced = self.quiet = 0
                    self.peak_rms = self.peak_sample = 0
                    return
                if self.quiet < END_SILENCE and len(self.buffer) < MAX_BYTES:
                    return
                self.processing = True
                self.had_attempt = True
                token = self.capture_token
                audio = bytes(self.buffer)
                peak_rms, peak_sample = self.peak_rms, self.peak_sample
                self.buffer.clear()
            threading.Thread(target=self._reply,
                             args=(session, token, audio, peak_rms, peak_sample, send),
                             daemon=True).start()

    def _reply(self, session, token, audio, peak_rms, peak_sample, send):
        action = "end"
        retry = False
        text = ""
        error = None
        started = time.monotonic()
        try:
            text = self.transcribe(audio)
            if not self.recognizer or self.recognizer.accepts(text):
                action = command_from_text(text)
            amount = command_amount(text, action) if action in ADJUSTMENTS else 0
            if amount is None:
                action = "end"
            retry = action == "end"
            self.log(f"local German voice: {action} ({time.monotonic() - started:.2f} s transcription, "
                     f"peak RMS {peak_rms:.0f}, sample peak {peak_sample}/32768)")
        except (OSError, ValueError, http.client.HTTPException, subprocess.SubprocessError) as exc:
            error = str(exc)
            self.log(f"local transcription failed: {exc}")
        with self.lock:
            if token is not self.capture_token:
                if self.history:
                    self.history.record(session, False, pcm=audio, text=text[:2000], command=action,
                                        status="expired", error=error, clip_ms=len(audio) * 1000 // (RATE * 2),
                                        inference_ms=round((time.monotonic() - started) * 1000),
                                        peak_rms=round(peak_rms))
                return
            sending = retry or action != "end"
            if self.history:
                self.history.record(session, sending, pcm=audio, text=text[:2000], command=action,
                                    status="sent" if sending else "error" if error else "unmatched",
                                    error=error, clip_ms=len(audio) * 1000 // (RATE * 2),
                                    inference_ms=round((time.monotonic() - started) * 1000),
                                    peak_rms=round(peak_rms))
            if retry:
                # An unrecognized utterance does not close or extend the
                # device's follow-up window. Capture the next utterance.
                self.voiced = self.quiet = 0
                self.peak_rms = self.peak_sample = 0
                self.processing = False
                try:
                    send({"t": "voice_reply", "id": session, "action": "unclear"})
                except OSError:
                    if self.history:
                        self.history.effect(session, status="failed")
                return
            try:
                reply = {"t": "voice_reply", "id": session, "action": action}
                if amount:
                    reply["amount"] = amount
                send(reply)
            except OSError:
                if self.history and sending:
                    self.history.effect(session, status="failed")

    def _context_args(self):
        return ["-ac", str(self.audio_context)] if self.audio_context is not None else []

    def transcribe(self, audio):
        if self.recognizer:
            return self.recognizer(audio)
        data = io.BytesIO()
        with wave.open(data, "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(RATE)
            wav.writeframes(audio)
        clip_data = data.getvalue()
        if self.server_port is not None:
            boundary = uuid.uuid4().hex
            body = (
                f"--{boundary}\r\n"
                "Content-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n"
                "Content-Type: audio/wav\r\n\r\n"
            ).encode() + clip_data + f"\r\n--{boundary}--\r\n".encode()
            connection = http.client.HTTPConnection("127.0.0.1", self.server_port, timeout=self.whisper_timeout)
            try:
                connection.request("POST", "/inference", body, {
                    "Content-Type": f"multipart/form-data; boundary={boundary}",
                })
                response = connection.getresponse()
                if response.status != 200:
                    raise OSError(f"Whisper HTTP {response.status}")
                result = json.loads(response.read())
                if not isinstance(result, dict) or not isinstance(result.get("text"), str):
                    raise ValueError("Whisper returned no text")
                return result["text"].strip()
            finally:
                connection.close()
        with tempfile.TemporaryDirectory(prefix="aic-voice-") as work:
            clip = Path(work) / "speech.wav"
            output = Path(work) / "result"
            clip.write_bytes(clip_data)
            subprocess.run(
                [self.executable, "-m", self.model, "-l", "de", "-f", str(clip),
                 "-otxt", "-of", str(output), "-nt", *self._context_args()],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=self.whisper_timeout,
            )
            return output.with_suffix(".txt").read_text(encoding="utf-8").strip()
