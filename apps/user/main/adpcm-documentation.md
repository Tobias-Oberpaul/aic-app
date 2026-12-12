# adpcm
Decodes the Companion's IMA ADPCM voice lines to PCM.
- `adpcm.cjs` — Decodes the Companion's IMA ADPCM voice lines to PCM.
- `adpcm.test.cjs` — Checks the round trip and rejects malformed lines.
Related documentation [bridge](bridge-documentation.md).
[Local navigation](main-documentation.md)
A line is an int16 LE predictor, a uint8 step index (0–88) and 4-bit codes, low nibble first. It mirrors `agent_link.c` in the firmware. The test encoder matches the firmware encoder byte for byte (checked against a host build).
