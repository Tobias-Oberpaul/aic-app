/*
 * dotface engine: animation state machine and dot-grid rasterizer.
 *
 * Every face feature is a signed distance field (SDF) in normalized screen
 * space (-1..1). Each dot samples the SDFs at its centre; the distance
 * relative to one dot gives a soft edge, so all parameters animate smoothly.
 */
#include "df_internal.h"

#define GRAVITY          9.81f
#define TILT_DEADZONE    0.08f     /* tilt below this does not move the eyes */
#define WAKE_ROTATION    45.0f     /* deg/s that wakes it up */
#define SHAKE_ACCEL      9.0f      /* m/s^2 beyond gravity that counts as shake */
#define GYRO_DEADBAND    4.0f      /* dps ignored (gyro noise / bias) */
#define TURN_FULL_DEG    45.0f     /* turning this far moves the eyes fully aside */
#define TURN_RETURN_S    1.2f      /* gaze drifts back to the centre after a turn */
#define ROCK_RATE        160.0f    /* dps that counts as rocking it hard */
#define ROCK_FAST        320.0f    /* dps that makes it sad immediately */
#define ROCK_SAD_S       0.8f      /* rocking "units" until sad (1/s at ROCK_RATE) */
#define ROCK_ANGRY_S     3.0f      /* ... until angry */
#define TOUCH_IMU_QUIET_MS 700u    /* touching wobbles it: no motion wake meanwhile */

/* ---- Random ------------------------------------------------------------ */

float df_frand(df_t *df)
{
    uint32_t x = df->rng;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    df->rng = x;
    return (float)(x >> 8) * (1.0f / 16777216.0f);
}

/* ---- SDF primitives ---------------------------------------------------- */

static float sd_round_box(float px, float py, float bx, float by, float r)
{
    r = df_minf(r, df_minf(bx, by));
    float qx = df_absf(px) - bx + r;
    float qy = df_absf(py) - by + r;
    return df_lenf(df_maxf(qx, 0.0f), df_maxf(qy, 0.0f)) + df_minf(df_maxf(qx, qy), 0.0f) - r;
}

static float sd_capsule(float px, float py, float ax, float ay, float bx, float by, float r)
{
    float pax = px - ax, pay = py - ay, bax = bx - ax, bay = by - ay;
    float dd = bax * bax + bay * bay;
    float h = dd > 1e-9f ? df_clampf((pax * bax + pay * bay) / dd, 0.0f, 1.0f) : 0.0f;
    return df_lenf(pax - bax * h, pay - bay * h) - r;
}

/* Four-pointed sparkle (concave star), approximate distance. */
static float sd_sparkle(float px, float py, float sx, float sy)
{
    float x = df_absf(px) / sx, y = df_absf(py) / sy;
    float f = df_sqrtf(x) + df_sqrtf(y) - 1.0f;
    return f * df_minf(sx, sy) * 0.9f;
}

/* ---- Parameter metadata ------------------------------------------------ */

#define DF_X_INFO(name, def, lo, hi, label) { #name, label, def, lo, hi },
static const df_param_info_t s_face_info[] = { DF_FACE_PARAMS(DF_X_INFO) };
static const df_param_info_t s_settings_info[] = { DF_SETTINGS_PARAMS(DF_X_INFO) };
#undef DF_X_INFO

#define FACE_COUNT     ((int)(sizeof(s_face_info) / sizeof(s_face_info[0])))
#define SETTINGS_COUNT ((int)(sizeof(s_settings_info) / sizeof(s_settings_info[0])))

_Static_assert(sizeof(df_face_t) == sizeof(s_face_info) / sizeof(s_face_info[0]) * sizeof(float),
               "df_face_t must contain only the float params");
_Static_assert(offsetof(df_settings_t, color) ==
               sizeof(s_settings_info) / sizeof(s_settings_info[0]) * sizeof(float),
               "df_settings_t float params must precede color");

int df_face_param_count(void) { return FACE_COUNT; }
int df_settings_param_count(void) { return SETTINGS_COUNT; }

const df_param_info_t *df_face_param_info(int i)
{
    return (i >= 0 && i < FACE_COUNT) ? &s_face_info[i] : NULL;
}

const df_param_info_t *df_settings_param_info(int i)
{
    return (i >= 0 && i < SETTINGS_COUNT) ? &s_settings_info[i] : NULL;
}

float *df_face_param_ptr(df_face_t *face, int i)
{
    return (i >= 0 && i < FACE_COUNT) ? &((float *)face)[i] : NULL;
}

float *df_settings_param_ptr(df_settings_t *s, int i)
{
    return (i >= 0 && i < SETTINGS_COUNT) ? &((float *)s)[i] : NULL;
}

/* ---- Color ------------------------------------------------------------- */

static float hue_to_channel(float p, float q, float t)
{
    if (t < 0.0f) t += 1.0f;
    if (t > 1.0f) t -= 1.0f;
    if (t < 1.0f / 6.0f) return p + (q - p) * 6.0f * t;
    if (t < 0.5f) return q;
    if (t < 2.0f / 3.0f) return p + (q - p) * (2.0f / 3.0f - t) * 6.0f;
    return p;
}

uint32_t df_hsl_to_rgb(float h, float s, float l)
{
    h = (h - 360.0f * __builtin_floorf(h / 360.0f)) / 360.0f;
    s = df_clampf(s / 100.0f, 0.0f, 1.0f);
    l = df_clampf(l / 100.0f, 0.0f, 1.0f);
    float r = l, g = l, b = l;
    if (s > 0.0f) {
        float q = l < 0.5f ? l * (1.0f + s) : l + s - l * s;
        float p = 2.0f * l - q;
        r = hue_to_channel(p, q, h + 1.0f / 3.0f);
        g = hue_to_channel(p, q, h);
        b = hue_to_channel(p, q, h - 1.0f / 3.0f);
    }
    return ((uint32_t)(r * 255.0f + 0.5f) << 16) | ((uint32_t)(g * 255.0f + 0.5f) << 8) |
           (uint32_t)(b * 255.0f + 0.5f);
}

void df_rgb_to_hsl(uint32_t rgb, float *h, float *s, float *l)
{
    float r = (float)((rgb >> 16) & 0xFF) / 255.0f;
    float g = (float)((rgb >> 8) & 0xFF) / 255.0f;
    float b = (float)(rgb & 0xFF) / 255.0f;
    float mx = df_maxf(r, df_maxf(g, b)), mn = df_minf(r, df_minf(g, b));
    float d = mx - mn;
    float lv = (mx + mn) * 0.5f, hv = 0.0f, sv = 0.0f;
    if (d > 1e-6f) {
        sv = lv > 0.5f ? d / (2.0f - mx - mn) : d / (mx + mn);
        if (mx == r) {
            hv = (g - b) / d + (g < b ? 6.0f : 0.0f);
        } else if (mx == g) {
            hv = (b - r) / d + 2.0f;
        } else {
            hv = (r - g) / d + 4.0f;
        }
        hv *= 60.0f;
    }
    *h = hv;
    *s = sv * 100.0f;
    *l = lv * 100.0f;
}

static const struct { uint32_t rgb; const char *name; } s_presets[] = {
    { 0x7fd8ff, "CYAN" }, { 0xe8f4ff, "ICE" }, { 0x9dff8a, "LIME" }, { 0xffb347, "AMBER" },
    { 0xff3b3b, "RED" },  { 0xff7ad9, "PINK" }, { 0xb18cff, "LILAC" },   /* names <= 5 chars */
};
#define PRESET_COUNT ((int)(sizeof(s_presets) / sizeof(s_presets[0])))

int df_color_preset_count(void) { return PRESET_COUNT; }
uint32_t df_color_preset(int i) { return s_presets[((i % PRESET_COUNT) + PRESET_COUNT) % PRESET_COUNT].rgb; }
const char *df_color_preset_name(int i) { return s_presets[((i % PRESET_COUNT) + PRESET_COUNT) % PRESET_COUNT].name; }

void df_settings_sanitize(df_settings_t *s)
{
    for (int i = 0; i < SETTINGS_COUNT; i++) {
        float *v = df_settings_param_ptr(s, i);
        if (!(*v == *v)) {          /* NaN */
            *v = s_settings_info[i].def;
        }
        *v = df_clampf(*v, s_settings_info[i].min, s_settings_info[i].max);
    }
    /* Pitch must divide 480 evenly: 6, 8, 10 or 12 px. */
    s->pitch = (float)(2 * (int)(s->pitch * 0.5f + 0.5f));
    /* User-facing values sit on a grid of 5 (all ranges start on it). */
    s->brightness = (float)(int)(s->brightness + 0.5f);
    s->volume = (float)(int)(s->volume + 0.5f);
    s->hue = df_snap5(s->hue);
    if (s->hue >= 360.0f) {
        s->hue = 0.0f;
    }
    s->sat = df_snap5(s->sat);
    s->lum = df_snap5(s->lum);
    s->glow = df_snap5(s->glow * 100.0f) / 100.0f;
    s->custom_color = s->custom_color >= 0.5f ? 1.0f : 0.0f;
    s->agent_auto = s->agent_auto >= 0.5f ? 1.0f : 0.0f;
    s->identity = (float)(int)(s->identity + 0.5f);
    if (s->custom_color > 0.5f) {
        s->color = df_hsl_to_rgb(s->hue, s->sat, s->lum);
    }
    s->color &= 0xFFFFFFu;
}

/* ---- Events ------------------------------------------------------------ */

void df_push_event(df_t *df, df_event_type_t type, int value, uint32_t id)
{
    if (df->ev_count >= DF_MAX_EVENTS) {
        return;
    }
    df->events[(df->ev_head + df->ev_count) % DF_MAX_EVENTS] = (df_event_t){ type, value, id };
    df->ev_count++;
}

bool df_poll_event(df_t *df, df_event_t *out)
{
    if (df->ev_count == 0) {
        return false;
    }
    *out = df->events[df->ev_head];
    df->ev_head = (df->ev_head + 1) % DF_MAX_EVENTS;
    df->ev_count--;
    return true;
}

/* ---- Setup ------------------------------------------------------------- */

void df_apply_settings(df_t *df)
{
    int pitch = (int)df->settings.pitch;
    df->gw = DF_SCREEN_W / pitch;
    df->gh = DF_SCREEN_H / pitch;
    df->cell = 2.0f / (float)df->gw;
    const float vig = df->settings.vignette;

    for (int y = 0; y < df->gh; y++) {
        for (int x = 0; x < df->gw; x++) {
            float u = ((float)x + 0.5f) * df->cell - 1.0f;
            float v = ((float)y + 0.5f) * df->cell - 1.0f;
            /* Radial vignette: centre full, edge darker (curved glass). Square panel:
             * full strength in the corners; round panel: at the circle edge. */
            float d2 = u * u + v * v;
            float r2 = df_clampf(df->round ? d2 : d2 * 0.5f, 0.0f, 1.0f);
            float vg = 1.0f - vig * r2;
            int i = y * df->gw + x;
            if (df->round && d2 > 1.0f) {
                vg = 0.0f;                 /* outside the visible circle: never lit */
            }
            df->shade[i] = (uint8_t)(vg * 255.0f + 0.5f);
            int bl = (int)(vg * (float)DF_BG_LEVELS);
            df->bglvl[i] = (uint8_t)(bl < 0 ? 0 : (bl >= DF_BG_LEVELS ? DF_BG_LEVELS - 1 : bl));
        }
    }
}

void df_init(df_t *df, const df_settings_t *settings, uint32_t seed)
{
    __builtin_memset(df, 0, sizeof(*df));
    df->rng = seed ? seed : 0x9E3779B9u;
    df->settings = settings ? *settings : df_default_settings;
    df_settings_sanitize(&df->settings);
    df_apply_settings(df);

    /* Wake-up sequence: start with closed eyes and zero brightness. */
    df->base_expr = DF_EXPR_NEUTRAL;
    df->temp_expr = DF_EXPR_SLEEP;
    df->temp_left = 650;
    df->active_expr = DF_EXPR_SLEEP;
    df->cur = df_ident(df)->expressions[DF_EXPR_SLEEP];
    df->mode = DF_MODE_IDLE;
    df->blink_t = -1;
    df->next_blink = 2500;
    df->next_look = 1500;
    df->audio_level = -1.0f;
    df->panel = 1.0f;
    df->out_brightness = df_output_brightness(df);
    df->menu.sub = -1;
    df->menu.sub_shown = DF_PAGE_HUE;
    df->menu.title_cur = df->menu.title_prev = -1;
    df->menu.title_t = 1.0f;
}

void df_set_battery(df_t *df, int percent, bool charging)
{
    df->battery_level = percent >= 0 && percent <= 100 ? (uint8_t)(percent + 1) : 0;
    df->battery_charging = df->battery_level && charging;
}

bool df_battery_low(const df_t *df)
{
    return df->battery_level && df->battery_level <= 16 && !df->battery_charging;
}

void df_set_round(df_t *df, bool round)
{
    if (df->round != round) {
        df->round = round;
        df_apply_settings(df);
    }
}

void df_set_settings(df_t *df, const df_settings_t *settings)
{
    df_settings_t old = df->settings;
    df->settings = *settings;
    df_settings_sanitize(&df->settings);
    if (df->settings.pitch != old.pitch || df->settings.vignette != old.vignette) {
        df_apply_settings(df);
    }
}

const df_settings_t *df_get_settings(const df_t *df) { return &df->settings; }
const df_voice_t *df_voice(const df_t *df) { return &df_ident(df)->voice; }
const char *df_identity_name(int id) { return (unsigned)id < DF_ID_COUNT ? df_identities[id].name : ""; }
int df_grid_w(const df_t *df) { return df->gw; }
int df_grid_h(const df_t *df) { return df->gh; }

int df_output_brightness(const df_t *df)
{
    int b = (int)(df->settings.brightness * df->panel + 0.5f);
    return b < 1 ? 1 : b;
}

/* ---- Behaviour --------------------------------------------------------- */

void df_set_expression(df_t *df, int expr, uint32_t hold_ms)
{
    if (expr < 0 || expr >= DF_EXPR_COUNT) {
        return;
    }
    if (hold_ms == 0) {
        df->base_expr = expr;
        df->temp_left = 0;
    } else {
        df->temp_expr = expr;
        df->temp_left = hold_ms;
    }
}

int df_get_expression(const df_t *df) { return df->active_expr; }

void df_set_mode(df_t *df, df_mode_t mode)
{
    if (mode == df->mode) {
        return;
    }
    bool was_sleeping = df->mode == DF_MODE_SLEEP;
    df->mode = mode;
    df->idle_ms = 0;
    df->asleep_ms = 0;
    if (mode == DF_MODE_SLEEP) {
        df->temp_left = 0;
        df->next_z = df->now + 900;
        df->drowsy = false;
        df_push_event(df, DF_EVT_SLEEP, 0, 0);
    } else if (was_sleeping) {
        df->drowsy = true;             /* until someone engages with it */
        df->wake_at = df->now;
        df_cause(df, DF_CAUSE_wake);
        df->squash_v += 6.0f;
        df->blink_t = -1;
        df->next_blink = df->now + 700;
        df_push_event(df, DF_EVT_WAKE, 0, 0);
    }
}

df_mode_t df_get_mode(const df_t *df) { return df->mode; }

static void wake(df_t *df)
{
    df->idle_ms = 0;
    if (df->mode == DF_MODE_SLEEP) {
        df_set_mode(df, DF_MODE_IDLE);
    }
}

/* A deliberate interaction (touch, button, command, menu, agent). The one
 * that woke it up does not count, so a poke alone lets it doze off again. */
void df_engage(df_t *df)
{
    df->idle_ms = 0;
    if (df->drowsy && df->now - df->wake_at > DF_ENGAGE_GRACE_MS) {
        df->drowsy = false;
    }
}

static uint32_t sleepy_after(const df_t *df) { return df->drowsy ? DF_DROWSY_SLEEPY_MS : DF_SLEEPY_MS; }
static uint32_t sleep_after(const df_t *df) { return df->drowsy ? DF_DROWSY_SLEEP_MS : DF_SLEEP_MS; }

void df_poke(df_t *df)
{
    df->idle_ms = 0;
    df_cause(df, DF_CAUSE_tap);
    df->squash_v -= 5.0f;   /* squash first, then spring back */
}

void df_set_audio_level(df_t *df, float level)
{
    df->audio_level = level < 0.0f ? -1.0f : df_clampf(level, 0.0f, 1.0f);
}

void df_notify_activity(df_t *df)
{
    df->idle_ms = 0;
    df->menu.idle_ms = 0;
}

static void show_level_side(df_t *df, float value, int side)
{
    df->level_value = df_clampf(value, 0.0f, 1.0f);
    df->level_left = 1300;
    df->level_side = side;
}

void df_show_level(df_t *df, float value)
{
    show_level_side(df, value, 1);
}

/* ---- Volume, brightness, buttons, commands ----------------------------- */

int df_output_volume(const df_t *df)
{
    return df->muted ? 0 : (int)df->settings.volume;
}

bool df_is_muted(const df_t *df) { return df->muted; }

static void set_muted(df_t *df, bool muted)
{
    if (df->muted != muted) {
        df->muted = muted;
        df->changed |= DF_CHANGED_VOLUME;
    }
    show_level_side(df, muted ? 0.0f : df->settings.volume / 100.0f, -1);
}

static void set_volume(df_t *df, float level)
{
    float v = df_clampf(level, 0.0f, 100.0f);
    v = (float)(int)(v + 0.5f);
    if (v != df->settings.volume) {
        df->settings.volume = v;
        df->changed |= DF_CHANGED_VOLUME | DF_CHANGED_STORED;
    }
    /* Changing the volume always unmutes (like a phone). */
    if (df->muted) {
        df->muted = false;
        df->changed |= DF_CHANGED_VOLUME;
    }
    show_level_side(df, v / 100.0f, -1);
    df_push_event(df, DF_EVT_MENU_TICK, -1, 0);   /* audible step at the new level */
}

static void step_volume(df_t *df, float delta)
{
    set_volume(df, df->settings.volume + delta);
}

/* Brightness changes never wake the face. A gesture can put it to sleep
 * at 5%; a command only changes the level. */
static void set_brightness(df_t *df, float b, bool sleep_at_minimum)
{
    b = sleep_at_minimum ? df_snap5(b) : (float)(int)(b + 0.5f);
    b = df_clampf(b, 5.0f, 100.0f);
    const bool reached_dark = b <= 5.0f && df->settings.brightness > 5.0f;
    if (b != df->settings.brightness) {
        df->settings.brightness = b;
        df->changed |= DF_CHANGED_STORED;   /* output brightness follows in df_update */
    }
    show_level_side(df, b / 100.0f, 1);
    if (df->mode == DF_MODE_SLEEP) {
        df->asleep_ms = 0;                  /* undo the burn-in dim while adjusting */
    } else if (sleep_at_minimum && reached_dark && !df->menu.open && df->req.count == 0) {
        df_set_mode(df, DF_MODE_SLEEP);
    }
}

static const char *const s_command_names[DF_CMD_COUNT] = {
    [DF_CMD_SING]        = "sing",
    [DF_CMD_VOLUME_UP]   = "volume_up",
    [DF_CMD_VOLUME_DOWN] = "volume_down",
    [DF_CMD_MUTE]        = "mute",
    [DF_CMD_UNMUTE]      = "unmute",
    [DF_CMD_MUTE_TOGGLE] = "mute_toggle",
    [DF_CMD_BRIGHTER]    = "brighter",
    [DF_CMD_DARKER]      = "darker",
};

const char *df_command_name(df_command_t cmd)
{
    return (unsigned)cmd < DF_CMD_COUNT ? s_command_names[cmd] : "";
}

int df_command_from_name(const char *name)
{
    for (int i = 0; name && i < DF_CMD_COUNT; i++) {
        const char *a = s_command_names[i], *b = name;
        while (*a && *a == *b) {
            a++;
            b++;
        }
        if (*a == 0 && *b == 0) {
            return i;
        }
    }
    return -1;
}

static bool apply_command(df_t *df, df_command_t cmd, float step)
{
    if (cmd == DF_CMD_SING) {
        return df_sing(df);
    }
    /* Brightness changes leave a sleeping face asleep (like the drag). */
    if (cmd != DF_CMD_BRIGHTER && cmd != DF_CMD_DARKER) {
        wake(df);
    }
    df_engage(df);
    df->menu.idle_ms = 0;
    switch (cmd) {
    case DF_CMD_VOLUME_UP:   step_volume(df, step); break;
    case DF_CMD_VOLUME_DOWN: step_volume(df, -step); break;
    case DF_CMD_MUTE:        set_muted(df, true); break;
    case DF_CMD_UNMUTE:      set_muted(df, false); break;
    case DF_CMD_MUTE_TOGGLE: set_muted(df, !df->muted); break;
    case DF_CMD_BRIGHTER:    set_brightness(df, df->settings.brightness + step, false); break;
    case DF_CMD_DARKER:      set_brightness(df, df->settings.brightness - step, false); break;
    default:                 return false;
    }
    return true;
}

bool df_command(df_t *df, df_command_t cmd)
{
    return df_command_with_amount(df, cmd, 0);
}

bool df_command_with_amount(df_t *df, df_command_t cmd, unsigned amount)
{
    return apply_command(df, cmd, amount ? df_minf((float)amount, 100.0f) : DF_COMMAND_STEP);
}

/* ---- Actions of the controls table (dotface_controls.c) ---------------- */

void df_act_poke(df_t *df, const df_input_event_t *ev)
{
    (void)ev;
    df_poke(df);
    df_push_event(df, DF_EVT_TAP, 1, 0);
}

/* Tap while asleep, or the device moved. */
void df_act_wake(df_t *df, const df_input_event_t *ev)
{
    (void)ev;
    wake(df);
    df_notify_activity(df);
}

/* Upper half: love (heart from the theme). Two close taps in the lower half: sing. */
void df_act_face_double(df_t *df, const df_input_event_t *ev)
{
    const int half = DF_SCREEN_H / 2;
    if (ev->y >= half && df->touch.tap_y >= half &&
        df_lenf((float)(ev->x - df->touch.tap_x), (float)(ev->y - df->touch.tap_y)) <= 48.0f && df_sing(df)) {
        return;                     /* no double-tap chirp: the song starts right away */
    }
    df_cause(df, DF_CAUSE_double_tap);
    df->squash_v += 7.0f;
    df_push_event(df, DF_EVT_DOUBLE_TAP, 0, 0);
}

void df_act_pet(df_t *df, const df_input_event_t *ev)
{
    (void)ev;
    df_cause(df, DF_CAUSE_stroke);
}

void df_act_menu_open(df_t *df, const df_input_event_t *ev)
{
    (void)ev;
    df->squash_v += 4.0f;
    df_menu_open(df, df->menu.page);
}

/* Vertical drag anywhere: brightness (up = brighter). Never wakes it; the
 * darkest step sends it to sleep (set_brightness). */
void df_act_brightness(df_t *df, const df_input_event_t *ev)
{
    if (ev->phase == DF_PHASE_BEGIN) {
        df->touch.v0 = df->settings.brightness;
    } else if (ev->phase == DF_PHASE_MOVE) {
        set_brightness(df, df->touch.v0 - (float)ev->dy * (100.0f / (float)DF_DRAG_RANGE_PX), true);
    }
}

void df_act_volume_down(df_t *df, const df_input_event_t *ev) { (void)ev; apply_command(df, DF_CMD_VOLUME_DOWN, DF_VOLUME_STEP); }
void df_act_volume_up(df_t *df, const df_input_event_t *ev) { (void)ev; apply_command(df, DF_CMD_VOLUME_UP, DF_VOLUME_STEP); }
void df_act_mute_toggle(df_t *df, const df_input_event_t *ev) { (void)ev; df_command(df, DF_CMD_MUTE_TOGGLE); }

void df_act_shake_wake(df_t *df, const df_input_event_t *ev)
{
    (void)ev;
    wake(df);
    df->squash_v += 9.0f;
}

void df_act_shake_react(df_t *df, const df_input_event_t *ev)
{
    df_act_shake_wake(df, ev);
    if (df->imu.mood == 0) {
        df_cause(df, DF_CAUSE_shake);           /* dizzy; rocking keeps its own mood */
    }
}

void df_act_rock_react(df_t *df, const df_input_event_t *ev)
{
    df_cause(df, ev->value >= 2 ? DF_CAUSE_rock_angry : DF_CAUSE_rock_sad);   /* "aww" / grumble */
}

void df_spawn_symbol(df_t *df, int sym, float u, float v, float vu, float vv, uint32_t life_ms)
{
    if (sym < 0 || sym >= DF_SYM_COUNT || life_ms == 0) {
        return;
    }
    df_particle_t *slot = &df->particles[0];
    for (int i = 0; i < DF_MAX_PARTICLES; i++) {
        df_particle_t *p = &df->particles[i];
        if (p->life == 0) {
            slot = p;
            break;
        }
        if (p->age > slot->age) {
            slot = p;
        }
    }
    *slot = (df_particle_t){ sym, u, v, vu, vv, 0, life_ms };
}

void df_imu(df_t *df, float ax, float ay, float az, float gx, float gy, float gz)
{
    float g = df_sqrtf(ax * ax + ay * ay + az * az);
    if (g < 2.0f) {
        return;   /* free fall or bad sample */
    }
    float rot = df_sqrtf(gx * gx + gy * gy + gz * gz);
    float dt = 0.0f;
    if (!df->imu.valid) {
        df->imu.valid = true;
        df->imu.tx = ax / GRAVITY;
        df->imu.ty = ay / GRAVITY;
    } else {
        dt = df_clampf((float)(df->now - df->imu.last_ms) * 0.001f, 0.0f, 0.1f);
    }
    df->imu.last_ms = df->now;

    /* Low-pass the screen-plane gravity, so the eyes "roll" with a lag. */
    df->imu.tx += (ax / GRAVITY - df->imu.tx) * 0.25f;
    df->imu.ty += (ay / GRAVITY - df->imu.ty) * 0.25f;
    df->imu.motion += (rot - df->imu.motion) * 0.5f;

    /*
     * Turning: gravity cannot see a turn around the vertical axis, the gyro
     * can (as a rate; there is no compass, so no absolute heading). Like a
     * real eye reflex the gaze counter-rotates to keep looking at you, then
     * drifts back to the centre. Turning about the screen's y axis moves the
     * eyes sideways, about its x axis up / down.
     */
    float wy = df_absf(gy) > GYRO_DEADBAND ? gy : 0.0f;
    float wx = df_absf(gx) > GYRO_DEADBAND ? gx : 0.0f;
    float back = df_minf(1.0f, dt / TURN_RETURN_S);
    df->imu.yaw = df_clampf(df->imu.yaw - wy * dt / TURN_FULL_DEG - df->imu.yaw * back, -1.0f, 1.0f);
    df->imu.pitch = df_clampf(df->imu.pitch + wx * dt / TURN_FULL_DEG - df->imu.pitch * back, -1.0f, 1.0f);

    /* Rocking it hard: sad first, angry if it keeps going. The faster, the
     * quicker (quadratic); beyond ROCK_FAST it is sad at once. */
    if (df->imu.motion > ROCK_RATE) {
        float r = df->imu.motion / ROCK_RATE;
        df->imu.rock += dt * df_minf(r * r, 6.0f);
        if (df->imu.motion > ROCK_FAST && df->imu.rock < ROCK_SAD_S + 0.01f) {
            df->imu.rock = ROCK_SAD_S + 0.01f;
        }
    } else {
        df->imu.rock -= dt * 1.5f;
    }
    df->imu.rock = df_clampf(df->imu.rock, 0.0f, ROCK_ANGRY_S + 0.5f);
    int mood = df->imu.rock > ROCK_ANGRY_S ? 2 : df->imu.rock > ROCK_SAD_S ? 1 : 0;
    if (mood > df->imu.mood) {
        df->imu.mood = mood;
        df->squash_v += 6.0f;
        df_push_event(df, DF_EVT_MOOD, mood, 0);
        df_input_event_t ev = { DF_IN_rock, DF_PHASE_ONCE, 0, 0, 0, 0, mood };
        df_control_input(df, &ev);
    }
    if (mood > 0) {
        df->imu.mood_until = df->now + 2500;   /* sulks a little after it stops */
    } else if (df->imu.mood > 0 && df->now >= df->imu.mood_until) {
        df->imu.mood = 0;
    }
    if (df->imu.mood > 0 && df->req.count == 0) {
        df_emotion_sustain(df, df->imu.mood == 2 ? DF_EMO_angry : DF_EMO_sad, 400);
    }

    /* Movement wakes it up, but not the wobble from touching the screen. */
    bool touching = df->touch.down || df->now - df->touch.up_at < TOUCH_IMU_QUIET_MS;
    if (df->imu.motion > WAKE_ROTATION && !touching) {
        df_input_event_t ev = { DF_IN_move, DF_PHASE_ONCE, 0, 0, 0, 0, 0 };
        df_control_input(df, &ev);
    }
    if (df_absf(g - GRAVITY) > SHAKE_ACCEL && df->now >= df->imu.shake_cooldown) {
        df->imu.shake_cooldown = df->now + 1500;
        df_push_event(df, DF_EVT_SHAKE, 0, 0);
        df_input_event_t ev = { DF_IN_shake, DF_PHASE_ONCE, 0, 0, 0, 0, 0 };
        df_control_input(df, &ev);
    }
}

/* ---- Per-frame geometry ------------------------------------------------ */

typedef struct {
    int x0, y0, x1, y1;            /* cell range, inclusive */
} cell_box_t;

typedef struct {
    float side, cx, cy, w, h, r, bend;
    float ring_t, ring_r;
    bool  lid;
    float lid_y0, lid_slope;
    bool  crescent;
    float cr_cy, cr_r;
    bool  pupil;
    float pax, pay, pbx, pby, pr;
    bool  glint;
    float gx, gy, gr;
    float star;
    bool organic;
    bool pill;
    float iris_x, iris_y, iris_detail, iris_rim;
    float closed_mix, closed_w, closed_h, closed_bend;
} eye_geo_t;

typedef struct {
    bool  on;
    float cx, cy, w, h, bend, ring_t;
    float eq_w;
    float bar_x[DF_EQ_BARS], bar_h[DF_EQ_BARS], bar_w;
} mouth_geo_t;

/* Scale face geometry in its own space so overlays keep their screen positions. */
static cell_box_t face_to_cells(const df_t *df, float u0, float v0, float u1, float v1)
{
    cell_box_t b = {
        (int)((u0 * DF_FACE_SCALE + 1.0f) / df->cell) - 1, (int)((v0 * DF_FACE_SCALE + 1.0f) / df->cell) - 1,
        (int)((u1 * DF_FACE_SCALE + 1.0f) / df->cell) + 1, (int)((v1 * DF_FACE_SCALE + 1.0f) / df->cell) + 1,
    };
    if (b.x0 < 0) b.x0 = 0;
    if (b.y0 < 0) b.y0 = 0;
    if (b.x1 > df->gw - 1) b.x1 = df->gw - 1;
    if (b.y1 > df->gh - 1) b.y1 = df->gh - 1;
    return b;
}

static float eye_sd(const eye_geo_t *g, float u, float v)
{
    float px = u - g->cx, py = v - g->cy;
    float nx = px / g->w;
    float qy = py + g->bend * nx * nx;
    float d = sd_round_box(px, qy, g->w, g->h, g->r);
    if (g->organic) {
        /* The mirrored inner corners sit lower and taper towards the nose. */
        float inward = -g->side * nx;
        float ey = (qy - g->h * inward * 0.24f) /
                   (g->h * (1.0f - 0.24f * df_clampf(inward, -1.0f, 1.0f)));
        d = (df_lenf(nx, ey) - 1.0f) * df_minf(g->w, g->h);
    } else if (g->pill) {
        /* Pill: straight sides, half circles top and bottom (or left / right). */
        d = sd_round_box(px, qy, g->w, g->h, df_minf(g->w, g->h));
    } else {
        float oval = (df_lenf(nx, qy / g->h) - 1.0f) * df_minf(g->w, g->h);
        d = df_lerpf(d, oval, g->r / df_minf(g->w, g->h));
    }
    if (!g->organic && !g->pill && g->star > 0.01f) {
        /* Excited: the eye morphs into a sparkle. */
        d = df_lerpf(d, sd_sparkle(px, py, g->w * 1.25f, g->h * 1.25f), g->star);
    }
    if (g->lid) {
        float xi = -g->side * px;              /* > 0 towards the nose */
        d = df_maxf(d, g->lid_y0 + g->lid_slope * xi - py);
    }
    if (g->crescent) {
        d = df_maxf(d, g->cr_r - df_lenf(px, py - g->cr_cy));
    }
    if (!g->organic && g->ring_t > 0.0f) {
        /* Hollow eye: the outline of the final shape, so lids and crescents
         * stay closed (a flat top edge instead of an open "U"). */
        d = df_absf(d + g->ring_t * 0.5f) - g->ring_t * 0.5f;
    }
    if (g->pupil && !g->organic) {
        d = df_maxf(d, -sd_capsule(px, py, g->pax, g->pay, g->pbx, g->pby, g->pr));
        if (g->glint) {
            /* Lit catch-light inside the dark pupil. */
            d = df_minf(d, df_lenf(px - g->gx, py - g->gy) - g->gr);
        }
    }
    if (g->closed_mix > 0.0f) {
        float x = px / g->closed_w;
        float arc = sd_round_box(px, py + g->closed_bend * x * x,
                                 g->closed_w, g->closed_h, g->closed_h);
        d = df_lerpf(d, arc, g->closed_mix);
    }
    return d;
}

static float mouth_sd(const mouth_geo_t *m, float u, float v)
{
    float px = u - m->cx, py = v - m->cy;
    float nx = px / m->w;
    float qy = py + m->bend * nx * nx;
    float d = sd_round_box(px, qy, m->w, m->h, df_minf(m->w, m->h));
    if (m->ring_t > 0.0f) {
        float iw = m->w - m->ring_t, ih = m->h - m->ring_t;
        d = df_maxf(d, -sd_round_box(px, qy, iw, ih, df_minf(iw, ih)));
    }
    return d;
}

static float bars_sd(const mouth_geo_t *m, float u, float v)
{
    float d = 1e9f;
    for (int k = 0; k < DF_EQ_BARS; k++) {
        d = df_minf(d, sd_round_box(u - m->bar_x[k], v - m->cy, m->bar_w, m->bar_h[k], 0.0f));
    }
    return d;
}

static inline uint8_t sd_to_level(float d, float cell)
{
    return (uint8_t)(df_aa(d, cell) * 255.0f + 0.5f);
}

static uint8_t organic_eye_level(const eye_geo_t *g, float u, float v, float cell)
{
    float px = u - g->cx, py = v - g->cy;
    float coverage = df_aa(eye_sd(g, u, v), cell);
    if (coverage <= 0.0f) return 0;

    float iw = g->w * 0.81f, ih = g->h * 0.94f;
    float ix = (px - g->iris_x) / iw, iy = (py - g->iris_y) / ih;
    float scale = df_minf(iw, ih);
    float radius = df_lenf(ix, iy);
    float iris = df_aa((radius - 1.0f) * scale, cell);
    float pupil_sd = df_lenf(ix / g->pr, iy / 0.74f) - 1.0f;
    if (g->star > 0.0f) {
        float star_sd = sd_sparkle(ix, iy, 0.78f, 0.86f);
        pupil_sd = df_lerpf(pupil_sd, star_sd, g->star);
    }
    float pupil = df_aa(pupil_sd * scale, cell);
    float shade = df_lerpf(0.42f, 0.94f, df_clampf(0.58f + iy * 0.43f, 0.0f, 1.0f));
    float rim = df_aa((0.83f - radius) * scale, cell) * g->iris_rim;
    float light = df_lerpf(0.25f, shade * (1.0f - pupil) + rim * 0.25f, iris);
    float reflection = df_aa((df_lenf(ix + 0.25f, iy + 0.33f) - g->gr) * scale, cell);
    if (g->glint) light = df_maxf(light, reflection * iris);
    /* Narrow lids and blinks gradually lose iris detail as they close. */
    light = df_lerpf(0.85f, light, g->iris_detail);
    return (uint8_t)(coverage * light * 255.0f + 0.5f);
}

static void build_eye(const df_t *df, float side, float blink, float ox, float oy,
                      eye_geo_t *g, cell_box_t *box)
{
    const df_face_t *c = &df->cur;
    float sq = df->squash;
    float sc = 1.0f + 0.10f * DF_GAZE_EYE_SCALE * df->lx * side;                   /* near eye looks bigger */

    g->side = side;
    g->cx = side * c->eye_x + df->lx * 0.07f + ox;
    g->cy = c->eye_y + df->ly * 0.05f + oy;
    g->w = df_maxf(c->eye_w * sc * (1.0f - sq * 0.6f), 0.01f);
    float h0 = df_maxf(c->eye_h * sc * (1.0f + sq), 0.01f);
    g->h = df_maxf(h0 * blink, 0.012f);
    float open = g->h / h0;
    g->r = c->eye_round * df_minf(g->w, g->h);
    g->bend = c->eye_bend;
    g->star = c->star;
    g->organic = df_ident(df)->organic;
    g->pill = df_ident(df)->pill;
    if (g->pill) {
        g->bend = 0.0f;
        g->star = 0.0f;
    }
    float classic_open = g->organic ? 0.0f : c->pupil * (1.0f - c->star);
    g->h *= 1.0f + 0.55f * classic_open;

    g->ring_t = 0.0f;
    if (c->eye_ring > 0.01f) {
        float t = df_lerpf(df_minf(g->w, g->h), 0.022f, c->eye_ring);
        if (g->w - t > 0.004f && g->h - t > 0.004f) {
            g->ring_t = t;
            g->ring_r = c->eye_round * df_minf(g->w - t, g->h - t);
        }
    }

    g->lid = c->lid_top > 0.001f || df_absf(c->lid_tilt) > 0.001f;
    g->lid_y0 = -g->h + 2.0f * g->h * c->lid_top;
    g->lid_slope = c->lid_tilt * open;

    g->crescent = c->lid_bot > 0.01f;
    g->cr_r = g->w * 1.4f;
    g->cr_cy = g->h + g->cr_r - c->lid_bot * 1.8f * g->h;

    /* Round pupil that wanders with the gaze; pupil_slit stretches it. */
    float pupil = c->pupil * (1.0f - c->star);
    float base = df_minf(g->w, h0) * (g->organic ? 0.62f : 0.94f) * pupil;
    g->pr = base * df_lerpf(1.0f, 0.45f, c->pupil_slit) * df_minf(1.0f, open * 1.4f);
    float L = base * (0.9f * c->pupil_slit + 0.38f * classic_open) * open;
    float pcx = df->lx * (g->w - g->pr) * 0.55f;
    float pcy = df->ly * (g->h - g->pr) * 0.45f;
    float sa = df_sinf(c->pupil_angle), ca = df_sinf(c->pupil_angle + DF_PI * 0.5f);
    g->pupil = pupil > 0.01f && g->pr > 0.004f;
    g->pax = pcx + sa * L;
    g->pay = pcy - ca * L;
    g->pbx = pcx - sa * L;
    g->pby = pcy + ca * L;

    g->gr = g->pr * 0.34f * c->pupil_dot;
    g->glint = g->gr > 0.004f;
    g->gx = pcx + g->pr * 0.38f;
    g->gy = pcy - g->pr * 0.38f;

    /* Happy and Sleep share the same stroke, with opposite curvature. */
    const df_face_t *sleep = &df_ident(df)->expressions[DF_EXPR_SLEEP];
    float smile = df_clampf((c->lid_bot - 0.40f) / 0.40f, 0.0f, 1.0f);
    float closed = df_clampf((0.055f - g->h) / 0.04f, 0.0f, 1.0f);
    g->closed_mix = df_maxf(smile, closed);
    g->closed_w = sleep->eye_w;
    g->closed_h = df_minf(sleep->eye_h, g->closed_w);
    g->closed_bend = g->pill ? 0.0f : df_lerpf(sleep->eye_bend, -sleep->eye_bend, smile);

    /* Expression parameters animate within the selected theme. */
    if (g->organic) {
        g->iris_x = pcx * 0.65f - side * g->w * 0.10f;
        g->iris_y = pcy * 0.65f - g->h * 0.05f;
        g->pr = df_lerpf(0.32f, 0.65f, df_lerpf(c->pupil, 0.85f, c->star)) *
                (1.0f - 0.5f * c->pupil_slit);
        g->gr = 0.23f * df_lerpf(c->pupil_dot, 1.0f, c->star);
        g->glint = g->gr > 0.01f;
        float aperture = g->h * (1.0f - df_maxf(c->lid_top, c->lid_bot));
        g->iris_detail = df_clampf((aperture - 0.025f) / 0.085f, 0.0f, 1.0f);
        g->iris_rim = c->eye_ring;
        g->iris_detail *= 1.0f - g->closed_mix;
    }

    float m = 2.0f * df->cell;
    float ext = g->organic ? 1.08f : 1.0f + 0.25f * c->star;
    float bend = df_absf(g->bend);
    float half_w = g->w * ext;
    float half_h = g->h * ext + bend;
    if (g->closed_mix > 0.0f) {
        half_w = df_maxf(half_w, g->closed_w);
        half_h = df_maxf(half_h, g->closed_h + df_absf(g->closed_bend));
    }
    *box = face_to_cells(df, g->cx - half_w - m, g->cy - half_h - m,
                        g->cx + half_w + m, g->cy + half_h + m);
}

static void build_mouth(const df_t *df, float ox, float oy, mouth_geo_t *m, cell_box_t *box)
{
    const df_face_t *c = &df->cur;
    m->cx = df->lx * 0.04f + ox;
    m->cy = c->mouth_y + df->ly * 0.03f + oy;
    m->w = df_maxf(c->mouth_w * (1.0f - df->talk * 0.25f) * (1.0f - df->squash * 0.6f), 0.0f);
    m->h = c->mouth_h + df->talk * 0.05f;
    m->bend = c->mouth_bend * (1.0f - df->talk);
    /* Give small mouths more presence without oversizing open expressions. */
    float emphasis = 1.0f - df_clampf((c->mouth_w - 0.05f) / 0.15f, 0.0f, 1.0f);
    m->w *= 1.0f + 0.55f * emphasis;
    m->bend *= 1.0f + 0.25f * emphasis;
    m->on = m->w > 0.004f;
    m->ring_t = 0.0f;
    if (c->mouth_ring > 0.01f && m->on) {
        float t = df_lerpf(df_minf(c->mouth_w, c->mouth_h), 0.016f, c->mouth_ring);
        if (m->w - t > 0.004f && m->h - t > 0.004f) {
            m->ring_t = t;
        }
    }

    /* Equalizer bars: exactly 2 dots wide with a 2-dot gap. Each bar is
     * centred on a boundary between two dot columns, so its half width of
     * one dot covers exactly two dot centres. */
    m->eq_w = df->eq_w;
    float face_cell = df->cell / DF_FACE_SCALE;
    float sp = 4.0f * face_cell;
    m->bar_w = face_cell;
    float origin = 1.0f / DF_FACE_SCALE;
    float first = (float)(int)((m->cx + origin) / face_cell + 0.5f) - 2.0f * (DF_EQ_BARS - 1);
    for (int k = 0; k < DF_EQ_BARS; k++) {
        m->bar_x[k] = (first + 4.0f * (float)k) * face_cell - origin;
        m->bar_h[k] = 0.015f + df->eq[k] * 0.12f;
    }

    float mg = 2.0f * df->cell;
    float hw = df_maxf(m->w, (DF_EQ_BARS / 2) * sp + m->bar_w);
    float hh = df_maxf(m->h + df_absf(m->bend), m->eq_w > 0.01f ? 0.14f : 0.0f);
    *box = face_to_cells(df, m->cx - hw - mg, m->cy - hh - mg, m->cx + hw + mg, m->cy + hh + mg);
}

/* Symbols are designed for the 60-dot grid; scale up on finer grids. */
static inline int symbol_scale(const df_t *df) { return df->gw >= 80 ? 2 : 1; }

static void draw_particle(df_t *df, const df_particle_t *p, float alpha)
{
    float a = 1.0f;
    if (p->age < 250) {
        a = (float)p->age / 250.0f;
    }
    if (p->life - p->age < 600) {
        a = df_minf(a, (float)(p->life - p->age) / 600.0f);
    }
    uint8_t lvl = (uint8_t)(df_clampf(a * alpha, 0.0f, 1.0f) * 255.0f);
    /* Symbols are designed for the 60-dot grid; scale up on finer grids. */
    int scale = symbol_scale(df);
    df_draw_symbol_at(df, p->sym, (int)((p->u + 1.0f) / df->cell), (int)((p->v + 1.0f) / df->cell), scale, lvl);
}

/* Vertical 2-dot bar: right edge = brightness, left edge (mirrored) = volume. */
static void draw_level_bar(df_t *df, float alpha)
{
    float a = df_clampf((float)df->level_left / 300.0f, 0.0f, 1.0f) * alpha;
    int gx = (int)((0.76f + 1.0f) / df->cell);
    if (df->level_side < 0) {
        gx = df->gw - 2 - gx;      /* mirror the 2-dot column exactly */
    }
    int gy0 = (int)((-0.42f + 1.0f) / df->cell);
    int gy1 = (int)((0.42f + 1.0f) / df->cell);
    /* Count lit rows from the bottom: 0 % = none, 100 % = every row. */
    int rows = gy1 - gy0 + 1;
    int lit_rows = (int)((float)rows * df->level_value + 0.5f);
    const int width = 2;    /* all bars are 2 dots thick (ui-design steering) */
    for (int y = gy0; y <= gy1; y++) {
        float lit = (gy1 - y < lit_rows) ? 1.0f : 0.18f;
        for (int x = gx; x < gx + width; x++) {
            df_plot(df, x, y, (uint8_t)(lit * a * 255.0f));
        }
    }
}

/* Anisotropic bloom: wide horizontally (rows melt into lines), tight vertically. */
static void blur_glow(df_t *df)
{
    static const uint8_t kh[9] = { 1, 8, 28, 56, 70, 56, 28, 8, 1 };   /* sum 256 */
    static const uint8_t kv[5] = { 1, 4, 6, 4, 1 };                    /* sum 16 */
    const int w = df->gw, h = df->gh;
    for (int y = 0; y < h; y++) {
        const uint8_t *row = &df->intensity[y * w];
        for (int x = 0; x < w; x++) {
            uint32_t acc = 0;
            for (int i = -4; i <= 4; i++) {
                int xx = x + i;
                if (xx >= 0 && xx < w) {
                    acc += (uint32_t)kh[i + 4] * row[xx];
                }
            }
            df->tmp[y * w + x] = (uint16_t)(acc >> 8);
        }
    }
    for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
            uint32_t acc = 0;
            for (int i = -2; i <= 2; i++) {
                int yy = y + i;
                if (yy >= 0 && yy < h) {
                    acc += (uint32_t)kv[i + 2] * df->tmp[yy * w + x];
                }
            }
            uint32_t g = (acc >> 4) * 3 / 2;
            df->glow[y * w + x] = (uint8_t)(g > 255 ? 255 : g);
        }
    }
}

/* A face feature's cell box (it already has a 2-dot margin) becomes a keep-out zone. */
static void keep_out(df_t *df, const cell_box_t *b)
{
    if (df->keep_out_n < 3) {
        df->keep_out[df->keep_out_n].x0 = (int16_t)b->x0;
        df->keep_out[df->keep_out_n].y0 = (int16_t)b->y0;
        df->keep_out[df->keep_out_n].x1 = (int16_t)b->x1;
        df->keep_out[df->keep_out_n].y1 = (int16_t)b->y1;
        df->keep_out_n++;
    }
}

/*
 * Symbols never overlap eyes or mouth: a particle that would touch a keep-out
 * zone moves out of it by the shortest way, preferring its own direction
 * (a falling tear goes further down, a rising heart further up).
 */
static void keep_symbol_clear(df_t *df, df_particle_t *p)
{
    const df_symbol_t *s = &df_symbols[p->sym];
    const int sc = symbol_scale(df);
    const int hw = (s->w * sc) / 2, hh = (s->h * sc) / 2;
    for (int pass = 0; pass < 3; pass++) {
        bool moved = false;
        for (int k = 0; k < df->keep_out_n; k++) {
            const int cx = (int)((p->u + 1.0f) / df->cell), cy = (int)((p->v + 1.0f) / df->cell);
            const int x0 = cx - hw, y0 = cy - hh, x1 = x0 + s->w * sc - 1, y1 = y0 + s->h * sc - 1;
            const int bx0 = df->keep_out[k].x0, by0 = df->keep_out[k].y0;
            const int bx1 = df->keep_out[k].x1, by1 = df->keep_out[k].y1;
            if (x1 < bx0 || x0 > bx1 || y1 < by0 || y0 > by1) {
                continue;
            }
            int up = y1 - by0 + 1, down = by1 - y0 + 1, left = x1 - bx0 + 1, right = bx1 - x0 + 1;
            if (p->vv > 0.0f) up += 1000;                 /* falling: never back up */
            if (p->vv < 0.0f) down += 1000;               /* rising: never back down */
            int best = up, dx = 0, dy = -up;
            if (down < best) { best = down; dx = 0; dy = down; }
            if (left < best) { best = left; dx = -left; dy = 0; }
            if (right < best) { best = right; dx = right; dy = 0; }
            p->u += (float)dx * df->cell;
            p->v += (float)dy * df->cell;
            moved = true;
        }
        if (!moved) {
            break;
        }
    }
}

static void rasterize_face(df_t *df, float blink, float alpha)
{
    const float cell = df->cell / DF_FACE_SCALE;
    const float origin = 1.0f / DF_FACE_SCALE;
    const float t = (float)df->now * 0.001f;
    const uint32_t amax = (uint32_t)(alpha * 255.0f);

    bool asleep = df->mode == DF_MODE_SLEEP;
    float oy = (asleep ? 0.012f : 0.006f) * df_sinf(DF_TAU * (asleep ? 0.16f : 0.25f) * t)
             - df->cur.bob * 0.025f * df_absf(df_sinf(DF_TAU * 1.6f * t));
    float ox = 0.0f;
    if (asleep) {
        /* Slow drift while asleep so no dot stays lit in one place (burn-in). */
        ox = 0.035f * df_sinf(DF_TAU * t / 41.0f);
        oy += 0.025f * df_sinf(DF_TAU * t / 57.0f);
    }

    for (int s = 0; s < 2; s++) {
        eye_geo_t g;
        cell_box_t b;
        build_eye(df, s == 0 ? -1.0f : 1.0f, blink, ox, oy, &g, &b);
        keep_out(df, &b);
        for (int y = b.y0; y <= b.y1; y++) {
            float v = ((float)y + 0.5f) * cell - origin;
            for (int x = b.x0; x <= b.x1; x++) {
                float u = ((float)x + 0.5f) * cell - origin;
                uint32_t lvl = g.organic ? organic_eye_level(&g, u, v, cell)
                                         : (uint32_t)(sd_to_level(eye_sd(&g, u, v), cell) *
                                                      (1.0f - 0.15f * g.closed_mix) + 0.5f);
                df_plot(df, x, y, (uint8_t)((lvl * amax) >> 8));
            }
        }
    }

    mouth_geo_t m;
    cell_box_t mb;
    build_mouth(df, ox, oy, &m, &mb);
    if (m.on || m.eq_w > 0.01f) {
        keep_out(df, &mb);
    }
    for (int y = mb.y0; y <= mb.y1; y++) {
        float v = ((float)y + 0.5f) * cell - origin;
        for (int x = mb.x0; x <= mb.x1; x++) {
            float u = ((float)x + 0.5f) * cell - origin;
            float lm = m.on ? (float)sd_to_level(mouth_sd(&m, u, v), cell) : 0.0f;
            float lb = m.eq_w > 0.01f ? (float)sd_to_level(bars_sd(&m, u, v), cell) : 0.0f;
            uint32_t lvl = (uint32_t)df_lerpf(lm, lb, m.eq_w);
            df_plot(df, x, y, (uint8_t)((lvl * amax) >> 8));
        }
    }

    for (int i = 0; i < DF_MAX_PARTICLES; i++) {
        if (df->particles[i].life) {
            draw_particle(df, &df->particles[i], alpha);
        }
    }
}

static void rasterize(df_t *df, float blink)
{
    const int n = df->gw * df->gh;
    __builtin_memset(df->intensity, 0, (size_t)n);

    /* Layers cross-fade: face -> menu -> agent request on top. */
    float rt = df->req.t, mt = df->menu.t * (1.0f - rt);
    float ft = (1.0f - df->menu.t) * (1.0f - rt);
    df->keep_out_n = 0;                 /* rebuilt by the face; no face = no zones */
    if (ft > 0.01f) {
        rasterize_face(df, blink, ft);
        if (df->mode == DF_MODE_IDLE && !df->req.count && !df->sing.active &&
            !df->pairing_mode && !df->pairing_code && !df->update_progress && !df->level_left) {
            const char *agent_label = df->agent_done_ms ? "DONE" :
                                      df->agent_activity_ms ? "WORKING" : NULL;
            if (agent_label) {
                df_draw_text(df, agent_label, df->gw / 2, df_row(df, 0.61f), 1,
                             (uint8_t)(ft * 255.0f));
            }
        }
        if (df_battery_low(df) && df->mode == DF_MODE_IDLE && !df->req.count &&
            !df->pairing_mode && !df->pairing_code && !df->update_progress) {
            df_draw_text(df, "LOW BAT", df->gw / 2, df_row(df, -0.65f), 1,
                         (uint8_t)(ft * 255.0f));
        }
    }
    if (mt > 0.01f) {
        df_menu_draw(df, mt);
    }
    /* Level bar (brightness / volume feedback) above face and menu. */
    if (df->level_left > 0 && rt < 0.99f) {
        draw_level_bar(df, 1.0f - rt);
    }
    if (rt > 0.01f) {
        df_request_draw(df, rt);
    }

    if (df->pairing_mode || df->pairing_code) {
        char pin[7] = {0};
        unsigned code = df->pairing_code - 1;
        for (int i = 5; i >= 0; --i) {
            pin[i] = (char)('0' + code % 10);
            code /= 10;
        }
        /* Round panel: one row lower, so the 9 letters fit inside the circle. */
        df_draw_text(df, "BLUETOOTH", df->gw / 2, df_row(df, df->round ? -0.62f : -0.75f), 1, 255);
        df_draw_text(df, df->pairing_code ? pin : "PAIR", df->gw / 2, df_row(df, df->round ? -0.40f : -0.47f), 1, 255);
    }

    if (df->update_progress > 0) {
        /* Firmware update: on top of everything, like the pairing code. */
        char pct[6];
        int p = df->update_progress - 1, n = 0;
        if (p >= 100) pct[n++] = '1';
        if (p >= 10) pct[n++] = (char)('0' + (p / 10) % 10);
        pct[n++] = (char)('0' + p % 10);
        pct[n++] = '%';
        pct[n] = 0;
        df_draw_text(df, "UPDATE", df->gw / 2, df_row(df, df->round ? -0.62f : -0.75f), 1, 255);
        df_draw_text(df, pct, df->gw / 2, df_row(df, df->round ? -0.40f : -0.47f), 1, 255);
    }

    /* Global dimming and vignette. */
    uint32_t dim = (uint32_t)(df_clampf(df->dim, 0.0f, 1.0f) * 256.0f);
    for (int i = 0; i < n; i++) {
        df->intensity[i] = (uint8_t)(((uint32_t)df->intensity[i] * dim >> 8) * df->shade[i] / 255);
    }
    blur_glow(df);
}

/* ---- Update ------------------------------------------------------------ */

static float blink_factor(int t)
{
    float b;
    if (t < 0) {
        return 1.0f;
    } else if (t < 70) {
        b = 1.0f - (float)t / 70.0f;
    } else if (t < 110) {
        b = 0.0f;
    } else if (t < 230) {
        b = (float)(t - 110) / 120.0f;
    } else {
        b = 1.0f;
    }
    return b * b * (3.0f - 2.0f * b);
}

static int pick_expression(const df_t *df)
{
    if (df->temp_left > 0) {
        return df->temp_expr;
    }
    if (df->req.count > 0) {
        return DF_EXPR_LISTEN;
    }
    switch (df->mode) {
    case DF_MODE_SLEEP:  return DF_EXPR_SLEEP;
    case DF_MODE_LISTEN: return DF_EXPR_LISTEN;
    case DF_MODE_TALK:   return df->base_expr;
    case DF_MODE_IDLE:
    default:
        if (df->agent_activity_ms) return DF_EXPR_THINKING;
        /* Just woken and not engaged yet: still sleepy, like in real life. */
        return (df->drowsy || df->idle_ms > sleepy_after(df)) ? DF_EXPR_SLEEPY : df->base_expr;
    }
}

static void update_gaze(df_t *df, float s)
{
    float tilt = df_lenf(df->imu.tx, df->imu.ty);
    if (df->touch.down && df->touch.face && !df->touch.drag && !df->touch.long_fired &&
        !df->menu.open && df->req.count == 0 && df->mode != DF_MODE_SLEEP) {
        df->tlx = df_clampf(((float)df->touch.x / (DF_SCREEN_W * 0.5f) - 1.0f) * 1.3f, -1.0f, 1.0f);
        df->tly = df_clampf(((float)df->touch.y / (DF_SCREEN_H * 0.5f) - 1.0f) * 1.3f, -1.0f, 1.0f);
    } else if (df->mode == DF_MODE_LISTEN && !df->sing.active) {
        df->tlx = 0.0f;
        df->tly = -0.25f;
    } else if (df->mode == DF_MODE_SLEEP) {
        df->tlx = 0.0f;
        df->tly = 0.2f;
    } else if (df->imu.valid && tilt > TILT_DEADZONE) {
        /* Eyes roll towards gravity when the device is tilted. */
        float k = (tilt - TILT_DEADZONE) / tilt * 2.2f;
        df->tlx = df_clampf(df->imu.tx * k, -1.0f, 1.0f);
        df->tly = df_clampf(df->imu.ty * k, -1.0f, 1.0f);
        df->next_look = df->now + 1200;
    } else if (df_emotion_gaze(df, &df->tlx, &df->tly)) {
        df->next_look = df->now + 600;        /* the emotion leads the eyes */
    } else if (df->now >= df->next_look) {
        float e = df->cur.energy;
        df->next_look = df->now + (uint32_t)((700.0f + df_frand(df) * 2800.0f) * (1.6f - e));
        float range = 0.4f + 0.6f * e;
        if (df_frand(df) < 0.35f) {
            df->tlx = 0.0f;
            df->tly = 0.0f;
        } else {
            df->tlx = (df_frand(df) * 2.0f - 1.0f) * range;
            df->tly = (df_frand(df) * 2.0f - 1.0f) * 0.5f * range;
        }
    }
    /* Turning it (gyro) adds a counter-look on top, except while the eyes
     * follow a finger or are closed. */
    bool turn = df->mode != DF_MODE_SLEEP && df->mode != DF_MODE_LISTEN &&
                !(df->touch.down && df->touch.face);
    float tx = df_clampf(df->tlx + (turn ? df->imu.yaw : 0.0f), -1.0f, 1.0f);
    float ty = df_clampf(df->tly + (turn ? df->imu.pitch : 0.0f), -1.0f, 1.0f);
    /* Bound the integration step even when a device frame arrives late. */
    const int steps = 1 + (int)(s / 0.016f);
    const float w = 30.0f, hs = s / (float)steps;
    for (int i = 0; i < steps; i++) {
        df->lvx += (w * w * (tx - df->lx) - 2.0f * w * df->lvx) * hs;
        df->lvy += (w * w * (ty - df->ly) - 2.0f * w * df->lvy) * hs;
        df->lx += df->lvx * hs;
        df->ly += df->lvy * hs;
    }
}

void df_update(df_t *df, uint32_t dt_ms)
{
    if (dt_ms > 100) {
        dt_ms = 100;   /* avoid jumps after stalls */
    }
    const float s = (float)dt_ms * 0.001f;
    df->now += dt_ms;
    df->agent_activity_ms = df->agent_activity_ms > dt_ms ? df->agent_activity_ms - dt_ms : 0;
    if (df->agent_activity_ms) {
        df->idle_ms = 0;
    } else if (!df->touch.down && !df->menu.open && df->req.count == 0) {
        df->idle_ms += dt_ms;
    }
    if (df->mode == DF_MODE_IDLE && df->idle_ms > sleep_after(df)) {
        df_set_mode(df, DF_MODE_SLEEP);
    }
    if (df->mode == DF_MODE_SLEEP) {
        df->asleep_ms += dt_ms;
    }
    df->temp_left = df->temp_left > dt_ms ? df->temp_left - dt_ms : 0;

    /* Long press and held taps (controls table: what they do per context). */
    df_controls_update(df);
    df_menu_update(df, dt_ms);
    df_request_update(df, dt_ms);
    df_sing_update(df, dt_ms);
    df_emotion_update(df, dt_ms);

    if (!df->menu.open && df->req.count == 0 && !df->sing.active && df->mode != DF_MODE_LISTEN &&
        !df->pairing_mode && !df->pairing_code && !df->update_progress) {
        df->agent_done_ms = df->agent_done_ms > dt_ms ? df->agent_done_ms - dt_ms : 0;
        if (df->agent_done_pending) {
            df->agent_done_pending = false;
            df->agent_done_ms = 4000;
            df_engage(df);
            if (df->mode == DF_MODE_SLEEP) df_set_mode(df, DF_MODE_IDLE);
            df_push_event(df, DF_EVT_AGENT_DONE, 0, 0);    /* fanfare: the function's sound */
            df_cause(df, DF_CAUSE_agent_done);              /* joy (sometimes pride) */
            df->squash_v += 5.0f;
        }
    }

    /* Expression blending. */
    int active = pick_expression(df);
    if (active != df->active_expr) {
        bool listening_transition = active == DF_EXPR_LISTEN || df->active_expr == DF_EXPR_LISTEN;
        df->active_expr = active;
        if (!listening_transition) {
            df->squash_v += 2.5f;
            if (df->blink_t < 0 && active != DF_EXPR_SLEEP && df_frand(df) < 0.35f) {
                df->blink_t = 0;
            }
        }
    }
    const df_face_t *target = &df_ident(df)->expressions[active];
    float rate = df->mode == DF_MODE_SLEEP ? 5.0f : 12.0f;
    float k = s * rate / (1.0f + s * rate);
    float *cur = (float *)&df->cur;
    const float *tgt = (const float *)target;
    for (int i = 0; i < FACE_COUNT; i++) {
        cur[i] += (tgt[i] - cur[i]) * k;
    }

    /* Squash & stretch spring (under-damped for a little wobble). */
    {
        const float w = 22.0f, z = 0.32f;
        const int steps = 1 + (int)(s / 0.016f);
        const float step = s / (float)steps;
        for (int i = 0; i < steps; ++i) {
            df->squash_v += (-w * w * df->squash - 2.0f * z * w * df->squash_v) * step;
            df->squash = df_clampf(df->squash + df->squash_v * step, -0.35f, 0.35f);
        }
    }

    /* Blinking. */
    if (df->blink_t >= 0) {
        df->blink_t += (int)dt_ms;
        if (df->blink_t > 230) {
            df->blink_t = -1;
            if (df->double_blink) {
                df->double_blink = false;
                df->next_blink = df->now + 70;
            } else {
                float rate_b = df_maxf(df->cur.blink_rate, 0.05f);
                df->next_blink = df->now + (uint32_t)((2200.0f + df_frand(df) * 3800.0f) / rate_b);
            }
        }
    } else if (df->mode != DF_MODE_SLEEP && df->cur.blink_rate > 0.01f && df->now >= df->next_blink) {
        df->blink_t = 0;
        if (!df->double_blink) {
            df->double_blink = df_frand(df) < 0.15f;
        }
    }
    float blink = df->mode == DF_MODE_SLEEP ? 1.0f : blink_factor(df->blink_t);

    update_gaze(df, s);

    /* Talking / singing mouth. */
    if (df->sing.active) {
        df->talk_t = df->sing.open;
    } else if (df->mode == DF_MODE_TALK) {
        if (df->audio_level >= 0.0f) {
            df->talk_t = df->audio_level;
        } else if (df->now >= df->next_talk) {
            df->next_talk = df->now + 80 + (uint32_t)(df_frand(df) * 120.0f);
            df->talk_t = df_frand(df) < 0.25f ? 0.0f : 0.3f + df_frand(df) * 0.7f;
        }
    } else {
        df->talk_t = 0.0f;
    }
    df->talk += (df->talk_t - df->talk) * df_minf(1.0f, s * 25.0f);

    /* Listening equalizer. */
    bool listening = df->mode == DF_MODE_LISTEN && !df->sing.active;
    if (df->sing.active) df->eq_w = 0.0f;
    df->eq_w += ((listening ? 1.0f : 0.0f) - df->eq_w) * df_minf(1.0f, s * 8.0f);
    if (listening && (df->audio_level >= 0.0f || df->now >= df->next_eq)) {
        if (df->audio_level < 0.0f) df->next_eq = df->now + 90;
        for (int i = 0; i < DF_EQ_BARS; i++) {
            float base = df->audio_level >= 0.0f
                       ? df->audio_level
                       : 0.5f + 0.4f * df_sinf((float)df->now * 0.004f + (float)i);
            float centre = 1.0f - df_absf((float)(i - DF_EQ_BARS / 2)) * 0.12f;
            float variation = df->audio_level >= 0.0f ? 1.0f : 0.2f + df_frand(df) * 1.3f;
            df->eq_t[i] = df_clampf(base * variation * centre, 0.0f, 1.0f);
        }
    }
    for (int i = 0; i < DF_EQ_BARS; i++) {
        float tgt_eq = listening ? df->eq_t[i] : 0.0f;
        df->eq[i] += (tgt_eq - df->eq[i]) * df_minf(1.0f, s * 18.0f);
    }

    /* Content dimming (fade in after boot, softer while asleep) and panel
     * dimming after a while asleep, to reduce AMOLED burn-in. */
    bool asleep = df->mode == DF_MODE_SLEEP && !df->menu.open && df->req.count == 0;
    df->dim += ((asleep ? 0.7f : 1.0f) - df->dim) * df_minf(1.0f, s * 3.0f);
    float panel_t = (asleep && df->asleep_ms > DF_SLEEP_DIM_MS) ? DF_SLEEP_DIM : 1.0f;
    df->panel += (panel_t - df->panel) * df_minf(1.0f, s * (panel_t < df->panel ? 0.4f : 4.0f));
    int out = df_output_brightness(df);
    if (out != df->out_brightness) {
        df->out_brightness = out;
        df->changed |= DF_CHANGED_BRIGHTNESS;
    }

    /* Particles. */
    for (int i = 0; i < DF_MAX_PARTICLES; i++) {
        df_particle_t *p = &df->particles[i];
        if (!p->life) {
            continue;
        }
        p->age += dt_ms;
        if (p->age >= p->life) {
            p->life = 0;
            continue;
        }
        p->u += p->vu * s;
        p->v += p->vv * s;
        keep_symbol_clear(df, p);
    }
    if (df->mode == DF_MODE_SLEEP && df->now >= df->next_z) {
        df->next_z = df->now + 1700;
        df_spawn_symbol(df, DF_SYM_Z, 0.30f + df_frand(df) * 0.1f, -0.32f, 0.05f, -0.10f, 2600);
    }
    if (df->level_left > 0) {
        df->level_left -= (int)dt_ms;
    }

    rasterize(df, blink);

    /* Report settings changes once per frame. */
    if (df->changed) {
        df_push_event(df, DF_EVT_SETTINGS, (int)df->changed, 0);
        df->changed = 0;
    }
}
