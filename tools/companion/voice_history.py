"""Bounded, opt-in local transcript history for the Companion voice monitor."""

import json
import threading
import time
import uuid
import wave


class VoiceHistory:
    LIMIT = 200

    def __init__(self, path, log):
        self.path = path
        self.log = log
        self.lock = threading.Lock()
        self.enabled = False
        self.audio_until = 0.0
        self.pending = {}
        try:
            self.rows = json.loads(path.read_text(encoding="utf-8"))[-self.LIMIT:]
        except (OSError, ValueError, TypeError):
            self.rows = []

    def _save(self):
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.rows, ensure_ascii=False), encoding="utf-8")
            tmp.replace(self.path)
        except OSError as exc:
            self.log(f"voice history could not be saved: {exc}")

    def snapshot(self):
        with self.lock:
            return {"recording": self.enabled, "capture_audio": time.monotonic() < self.audio_until,
                    "entries": [dict(row) for row in reversed(self.rows)]}

    def configure(self, recording):
        with self.lock:
            self.enabled = recording
            if not recording:
                self.audio_until = 0.0

    def configure_audio(self, enabled):
        with self.lock:
            self.audio_until = time.monotonic() + 90 if enabled else 0.0
            if enabled:
                self.enabled = True

    def audio(self, row_id):
        with self.lock:
            if any(row["id"] == row_id and row.get("audio") for row in self.rows):
                return self.path.with_name(f"voice-{row_id}.wav").read_bytes()
        return None

    def clear(self):
        with self.lock:
            for row in self.rows:
                if row.get("audio"):
                    self.path.with_name(f'voice-{row["id"]}.wav').unlink(missing_ok=True)
            self.rows.clear()
            self.pending.clear()
            self._save()

    def record(self, session, sending, pcm=None, **fields):
        with self.lock:
            if not self.enabled:
                return
            row_id = uuid.uuid4().hex
            if time.monotonic() < self.audio_until and pcm:
                try:
                    self.path.parent.mkdir(parents=True, exist_ok=True)
                    with wave.open(str(self.path.with_name(f"voice-{row_id}.wav")), "wb") as clip:
                        clip.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                        clip.writeframes(pcm)
                    fields["audio"] = True
                except OSError as exc:
                    self.log(f"voice test clip could not be saved: {exc}")
            self.rows.append({"id": row_id, "time": time.time(), **fields})
            for row in self.rows[:-self.LIMIT]:
                if row.get("audio"):
                    self.path.with_name(f'voice-{row["id"]}.wav').unlink(missing_ok=True)
            self.rows = self.rows[-self.LIMIT:]
            if sending:
                self.pending[session] = row_id
                retained = {row["id"] for row in self.rows}
                self.pending = {key: value for key, value in self.pending.items() if value in retained}
            self._save()

    def effect(self, session, **effect):
        with self.lock:
            row_id = self.pending.pop(session, None)
            for row in reversed(self.rows):
                if row["id"] == row_id:
                    row.update(effect)
                    self._save()
                    break

    def disconnect(self):
        with self.lock:
            self.pending.clear()
