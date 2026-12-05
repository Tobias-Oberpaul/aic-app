"""German command recognition using a bounded Vosk grammar."""

import json
import re

from vosk import KaldiRecognizer, Model, SetLogLevel
from voice_host import KEYWORD_ALIASES, LIMIT_PATTERN, LIMITS, NUMBER_WORDS

GRAMMAR = [
    "stopp", "stop", "hör auf zuzuhören",
    "ton an", "ton aus", "ton wieder an", "stumm", "stumm schalten",
    "musik an", "musik aus", "musik wieder an",
    "lied", "singen", "sing ein lied", "sing mir ein lied", "mehr licht", "weniger licht",
]
for target in ("den ton", "die musik"):
    for state in ("an", "aus"):
        GRAMMAR.extend((f"mach {target} {state}", f"mach bitte {target} {state}",
                        f"schalte {target} {state}"))
for direction in ("heller", "dunkler", "lauter", "leiser"):
    GRAMMAR.extend((direction, f"mach {direction}", f"mach es {direction}",
                    f"mach es bitte {direction}", f"werde {direction}"))
    objects = ("das licht", "den bildschirm", "das display") if direction in ("heller", "dunkler") else ("die musik", "den ton")
    for target in objects:
        GRAMMAR.extend((f"mach {target} {direction}", f"mach {target} bitte {direction}",
                        f"mach bitte {target} {direction}", f"{target} {direction}",
                        f"{target.split(' ', 1)[1]} {direction}"))
for level in LIMITS:
    GRAMMAR.extend((f"ganz {level}", f"mach es ganz {level}"))
for direction in ("heller", "dunkler", "lauter", "leiser"):
    GRAMMAR.extend(f"{number} prozent {direction}" for number in NUMBER_WORDS)
    GRAMMAR.append(f"{direction} um zwanzig prozent")
GRAMMAR_JSON = json.dumps([*GRAMMAR, "[unk]"], ensure_ascii=False)
ALLOWED_PHRASES = frozenset(GRAMMAR)


class VoskCommands:
    def __init__(self, model):
        SetLogLevel(-1)
        self.model = Model(str(model))

    def __call__(self, pcm):
        recognizer = KaldiRecognizer(self.model, 16000, GRAMMAR_JSON)
        recognizer.AcceptWaveform(pcm)
        return json.loads(recognizer.FinalResult()).get("text", "")

    def accepts(self, text):
        if text in ALLOWED_PHRASES:
            return True
        words = set(re.findall(r"\w+", text.casefold()))
        if "[unk]" in text or words & {"nicht", "kein", "keine", "keinen"}:
            return False
        keywords = words & {"heller", "dunkler", "lauter", "leiser", "lied", "singen", "stopp", "stop"}
        return bool(keywords or re.search(LIMIT_PATTERN, text.casefold())) or " ".join(re.findall(r"\w+", text.casefold())) in KEYWORD_ALIASES
