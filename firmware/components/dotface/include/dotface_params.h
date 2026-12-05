/*
 * Single source of truth for all tunable dotface parameters.
 *
 * These X-macro lists generate the C structs, the defaults, the preview
 * editor's sliders (via WebAssembly) and are parsed by
 * tools/firmware/gen-assets.mjs to validate assets/faces.json.
 *
 * Keep one X(...) entry per line: the asset generator parses this file.
 *
 *   X(name, default, min, max, label)
 *
 * Coordinates are normalized: the screen spans -1..1 in x and y, y points down.
 */
#pragma once

/* Per-expression face geometry and personality. */
#define DF_FACE_PARAMS(X) \
    X(eye_x,        0.34f,  0.10f, 0.70f, "Augen: Abstand") \
    X(eye_y,       -0.06f, -0.40f, 0.40f, "Augen: Position Y") \
    X(eye_w,        0.16f,  0.02f, 0.40f, "Augen: Breite") \
    X(eye_h,        0.18f,  0.01f, 0.45f, "Augen: Höhe") \
    X(eye_round,    0.75f,  0.00f, 1.00f, "Augen: Rundung") \
    X(eye_bend,     0.00f, -0.20f, 0.20f, "Augen: Biegung") \
    X(eye_ring,     0.00f,  0.00f, 1.00f, "Augen: Hohl (Ring)") \
    X(lid_top,      0.00f,  0.00f, 1.00f, "Lid oben") \
    X(lid_tilt,     0.00f, -0.60f, 0.60f, "Lid Neigung") \
    X(lid_bot,      0.00f,  0.00f, 1.00f, "Lid unten (Lächeln)") \
    X(pupil,        0.55f,  0.00f, 1.00f, "Pupille: Größe") \
    X(pupil_slit,   0.00f,  0.00f, 1.00f, "Pupille: Schlitz") \
    X(pupil_angle,  0.00f, -1.60f, 1.60f, "Pupille: Winkel") \
    X(pupil_dot,    1.00f,  0.00f, 1.00f, "Pupille: Glanzlicht") \
    X(star,         0.00f,  0.00f, 1.00f, "Stern-Form") \
    X(mouth_y,      0.24f, -0.30f, 0.60f, "Mund: Position Y") \
    X(mouth_w,      0.05f,  0.00f, 0.30f, "Mund: Breite") \
    X(mouth_h,      0.014f, 0.005f, 0.20f, "Mund: Höhe") \
    X(mouth_bend,   0.02f, -0.15f, 0.15f, "Mund: Biegung") \
    X(mouth_ring,   0.00f,  0.00f, 1.00f, "Mund: Hohl") \
    X(blink_rate,   1.00f,  0.00f, 3.00f, "Blinzeln: Häufigkeit") \
    X(energy,       0.50f,  0.00f, 1.00f, "Energie (Blicke)") \
    X(bob,          0.00f,  0.00f, 1.00f, "Hüpfen")

/*
 * Display look and device settings (shared by preview and firmware).
 * Toggles are 0/1. When custom_color is 1, the color is computed from
 * hue/sat/lum (HSL); otherwise `color` holds a preset.
 */
#define DF_SETTINGS_PARAMS(X) \
    X(glow,          0.50f,   0.00f,   1.00f, "Glow") \
    X(streak,        0.60f,   0.00f,   1.00f, "Zeilen-Verschmelzung") \
    X(dot_size,      0.80f,   0.30f,   1.00f, "Punktgröße") \
    X(bg_dots,       0.10f,   0.00f,   0.30f, "Unbeleuchtete Punkte") \
    X(hot_core,      0.55f,   0.00f,   1.00f, "Heller Kern") \
    X(vignette,      0.35f,   0.00f,   1.00f, "Rand-Abdunklung") \
    X(pitch,         6.00f,   6.00f,  12.00f, "Punktabstand (px)") \
    X(custom_color,  0.00f,   0.00f,   1.00f, "Eigene Farbe (HSL)") \
    X(hue,         195.00f,   0.00f, 360.00f, "Farbton H (°)") \
    X(sat,         100.00f,   0.00f, 100.00f, "Sättigung S (%)") \
    X(lum,          75.00f,  25.00f,  90.00f, "Helligkeit L (%)") \
    X(brightness,   80.00f,   5.00f, 100.00f, "Display-Helligkeit") \
    X(volume,       60.00f,   0.00f, 100.00f, "Lautstärke") \
    X(agent_auto,    0.00f,   0.00f,   1.00f, "Agent: automatisch bestätigen") \
    X(identity,      1.00f,   0.00f,   2.00f, "Identität (faces.json identities)")
