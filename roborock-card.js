/*
 * Roborock Card: a slim Home Assistant card for one Roborock robot, and the popup it opens.
 *
 * <roborock-card>   status, Clean / Pause / Dock, and optionally a row of rooms
 * <roborock-panel>  the popup: floorplan with the robot's path, cleaning choices, parts, dock, settings
 *
 * Everything is found from the vacuum's own device in Home Assistant, so a robot or dock
 * without a feature simply doesn't show it.
 */
const RB_VERSION = "0.1.0";
const RB_ARM = 2500;       // how long a quick clean can still be cancelled
const RB_HOLD = 5000;      // how long an accepted button stays lit when nothing reports back
const RB_DWELL = 45000;    // time in a room before it counts as cleaned, not just crossed
const RB_PLANS = new Map(), RB_MAPS = new Map(), RB_FIT = new Map();

const RB_L = 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"';
const rbSvg = (d, b = 24) => `<svg viewBox="0 0 ${b} ${b}" aria-hidden="true">${d}</svg>`;
const RB_IC = {
  play: rbSvg('<path d="M3.5 2l8 5-8 5z" fill="currentColor"/>', 14),
  pause: rbSvg('<path d="M3 2h3v10H3zM8 2h3v10H8z" fill="currentColor"/>', 14),
  home: rbSvg(`<path d="M4 11l8-7 8 7M6.5 9.5V20h11V9.5" ${RB_L}/>`),
  find: rbSvg(`<g ${RB_L}><path d="M4 10v4h4l5 4V6L8 10z"/><path d="M16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/></g>`),
  close: rbSvg(`<path d="M6 6l12 12M18 6L6 18" ${RB_L}/>`),
  bot: '<svg class="bot" viewBox="0 0 34 34" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="17" cy="17" r="14"/><circle cx="17" cy="14" r="5"/><path d="M5.5 25h23" opacity=".5"/></g><circle cx="17" cy="14" r="1.8" fill="currentColor"/></svg>',
};
const rbEsc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const rbCap = (s) => (s ? s[0].toUpperCase() + s.slice(1).replace(/_/g, " ") : "");
const rbJoin = (a) => (a.length > 2 ? `${a.length} rooms` : a.join(" and "));
const rbBad = (s) => !s || s.state === "unavailable" || s.state === "unknown";
const rbSet = (el, html) => { if (el._h !== html) { el._h = html; el.innerHTML = html; return true; } return false; };
const rbNorm = (s) => String(s).toLowerCase().replace(/['’]s\b/g, "").replace(/[^a-z0-9]+/g, " ").trim();
// other names people give a room, for matching the robot's rooms to the plan's
const RB_ALIAS = { loo: ["toilet", "wc", "cloakroom"], living: ["lounge", "sitting"], hall: ["hallway", "corridor"], master: ["main bedroom"], utility: ["laundry"], playroom: ["play room"], ensuite: ["en suite"] };

/* ---------- what Home Assistant knows about the robot ---------- */

class RbRobot {
  constructor(hass, id) {
    this.hass = hass; this.id = id; this.st = hass.states[id];
    this.a = this.st?.attributes || {};
    if (!RbRobot._map || RbRobot._reg !== hass.entities) { RbRobot._reg = hass.entities; RbRobot._map = new Map(); }
    if (!RbRobot._map.has(id)) RbRobot._map.set(id, this._index());
    this.ix = RbRobot._map.get(id);
  }
  // the robot's own entities and its dock's, by "domain.translation_key", with the entity id's ending as a fallback
  _index() {
    const h = this.hass, ents = h.entities || {}, dev = ents[this.id]?.device_id, own = (h.devices?.[dev]?.identifiers || []).find((x) => x[0] === "roborock")?.[1];
    const dock = own && Object.values(h.devices || {}).find((d) => (d.identifiers || []).some((x) => x[0] === "roborock" && x[1] === `${own}_dock`))?.id;
    const pre = this.id.split(".")[1] + "_", ix = {};
    const put = (k, id) => { if (!(k in ix)) ix[k] = id; };
    const ids = dev ? Object.keys(ents).filter((e) => ents[e].device_id && (ents[e].device_id === dev || ents[e].device_id === dock)) : [];
    for (const e of ids) if (ents[e].translation_key) put(`${e.split(".")[0]}.${ents[e].translation_key}`, e);
    for (const e of new Set([...ids, ...Object.keys(h.states).filter((x) => x.split(".")[1].startsWith(pre))])) {
      const [d, n] = e.split("."); if (n.startsWith(pre)) put(`${d}.${n.slice(pre.length).replace(/^dock_/, "")}`, e);
      if (d === "image") (ix.images = ix.images || []).push(e);
    }
    return ix;
  }
  eid(...keys) { for (const k of keys) if (this.ix[k] && this.hass.states[this.ix[k]]) return this.ix[k]; return null; }
  s(...keys) { const e = this.eid(...keys); return e ? this.hass.states[e] : null; }
  num(...keys) { const s = this.s(...keys), n = s && parseFloat(s.state); return Number.isFinite(n) ? n : null; }
  fmt(s) { return this.hass.formatEntityState ? this.hass.formatEntityState(s) : rbCap(s.state); }
  mins(...keys) { const s = this.s(...keys), n = this.num(...keys); if (n == null) return null; const u = s.attributes.unit_of_measurement; return u === "h" ? n * 60 : u === "s" ? n / 60 : n; }
  hours(...keys) { const m = this.mins(...keys); return m == null ? null : m / 60; }

  get name() { return (this.a.friendly_name || this.id.split(".")[1]).replace(/^Roborock\s+/i, ""); }
  get offline() { return rbBad(this.st); }
  get running() { return this.s("binary_sensor.in_cleaning", "binary_sensor.cleaning")?.state === "on"; }
  // cleaning, paused, returning, error, washing (back at the dock in the middle of a job), docked, idle, offline
  get phase() {
    if (this.offline) return "offline";
    const s = this.st.state;
    if (s === "docked") return this.running ? "washing" : "docked";
    return ["cleaning", "paused", "returning", "error"].includes(s) ? s : "idle";
  }
  get out() { return ["cleaning", "paused", "returning", "error", "washing"].includes(this.phase); }
  get battery() { return this.num("sensor.battery") ?? this.a.battery_level ?? null; }
  get room() { const s = this.s("sensor.current_room"); return rbBad(s) ? null : s.state; }
  get area() { return this.num("sensor.cleaning_area"); }
  get time() { return this.mins("sensor.cleaning_time"); }
  get progress() { return this.out ? this.num("sensor.clean_percent", "sensor.cleaning_progress") : null; }
  get fault() {
    const v = this.s("sensor.vacuum_error"), d = this.s("sensor.dock_error");
    if (!rbBad(v) && v.state !== "none") return this.fmt(v);
    if (!rbBad(d) && d.state !== "ok") return `Dock: ${this.fmt(d)}`;
    return this.phase === "error" ? "Needs a look" : null;
  }
  get parts() {
    return [["Main brush", "main_brush_time_left", 300], ["Side brush", "side_brush_time_left", 200], ["Filter", "filter_time_left", 150], ["Sensors", "sensor_time_left", 30], ["Dock strainer", "strainer_time_left", 150], ["Dock brush", "cleaning_brush_time_left", 300]]
      .map(([n, k, full]) => ({ n, full, h: this.hours(`sensor.${k}`), wipe: /Sensors|Dock/.test(n) })).filter((p) => p.h != null);
  }
  get due() { return this.parts.filter((p) => p.h < 1); }
  get mop() { return this.s("binary_sensor.mop_attached")?.state === "on"; }
  // status line: [text, amber?]
  status() {
    const p = this.phase, f = this.fault, n = [this.area != null ? `${Math.round(this.area)} m²` : "", this.time != null ? `${Math.round(this.time)} min` : ""].filter(Boolean);
    if (p === "offline") return [["Offline", true]];
    if (f) return [[f, true], ...(this.out && this.room ? [[this.room]] : [])];
    if (p === "cleaning") return [...(this.room ? [[this.room]] : [["Cleaning"]]), ...n.map((x) => [x])];
    if (p === "paused") return [["Paused", true], ...(this.room ? [[this.room]] : []), ...n.map((x) => [x])];
    if (p === "returning") return [["Going back to the dock"]];
    const s = this.s("sensor.status"), b = this.battery, busy = s && /empty|wash|mop|dry|updat/.test(s.state);
    const first = busy ? this.fmt(s) : this.s("binary_sensor.mop_drying_status", "binary_sensor.dock_mop_drying")?.state === "on" ? "Drying the mop" : p === "idle" ? "Stopped, off the dock" : b != null && b < 100 ? "Charging" : "Docked";
    return [[first], ...(b != null ? [[`${Math.round(b)}%`]] : []), ...(this.due.length ? [["Parts due", true]] : [])];
  }
  statusHtml() { return this.status().map(([t, w]) => (w ? `<em>${rbEsc(t)}</em>` : rbEsc(t))).join(" · "); }
  call(domain, service, data, target) { return this.hass.callService(domain, service, data, { entity_id: target || this.id }); }

  /* the robot's rooms, on the map it is using now: [{ id, name }] */
  async rooms() {
    let m = RB_MAPS.get(this.id);
    if (!m || (m.bad && Date.now() - m.at > 60000) || Date.now() - m.at > 3600000) {
      m = { at: Date.now() };
      m.p = this.hass.callWS({ type: "call_service", domain: "roborock", service: "get_maps", service_data: {}, target: { entity_id: this.id }, return_response: true })
        .then((r) => r.response?.[this.id]?.maps || []).catch(() => { m.bad = true; return []; });
      RB_MAPS.set(this.id, m);
    }
    const maps = await m.p, sel = this.s("select.selected_map")?.state;
    if (!maps.length) m.bad = true;
    const cur = maps.find((x) => (x.name || `Map ${x.flag}`) === sel) || (maps.length === 1 ? maps[0] : null);
    return cur ? Object.entries(cur.rooms || {}).map(([id, name]) => ({ id: +id, name })) : [];
  }
  get mapImage() {
    const im = this.ix.images || [], sel = this.s("select.selected_map")?.state, end = sel && rbNorm(sel).replace(/ /g, "_");
    return (end && im.find((e) => e.endsWith("_" + end))) || (im.length === 1 ? im[0] : null);
  }
  start(ids, twice, all) {
    const repeat = twice ? 2 : 1, at = Date.now();
    const go = !ids.length && !twice ? this.call("vacuum", "start", {}) : this.call("vacuum", "send_command", { command: "app_segment_clean", params: [{ segments: ids.length ? ids : all.map((r) => r.id), repeat }] });
    return go.then(() => { try { localStorage.setItem(`rb-job-${this.id}`, JSON.stringify({ at, ids })); } catch {} });
  }
  // rooms this browser asked for, if the clean under way is that one
  job() {
    const s = this.s("binary_sensor.in_cleaning", "binary_sensor.cleaning");
    if (!this.out || !s) return [];
    try { const j = JSON.parse(localStorage.getItem(`rb-job-${this.id}`)); return j && Math.abs(new Date(s.last_changed) - j.at) < 180000 ? j.ids : []; } catch { return []; }
  }
}

const RB_CSS = `
  :host{display:block;color:var(--primary-text-color);font-size:14px;line-height:20px;-webkit-tap-highlight-color:transparent;
    --l:var(--divider-color,#ffffff22);--m:var(--secondary-text-color);--p:var(--primary-color);--w:var(--warning-color,#ffa600);--g:var(--success-color,#34d399);--e:var(--error-color,#f04c5a);--t:var(--primary-text-color)}
  *{box-sizing:border-box}[hidden]{display:none!important}svg{display:block}em{font-style:normal;color:var(--w)}
  button{font:inherit;color:inherit;margin:0;cursor:pointer;touch-action:manipulation}button:disabled{opacity:.4;cursor:default}
  button:focus-visible,.top:focus-visible{outline:2px solid var(--p);outline-offset:2px}
  .btn{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:8px;height:34px;min-width:34px;padding:0;flex:none;border-radius:10px;border:1px solid var(--l);background:color-mix(in srgb,var(--t) 5%,transparent);font-size:12px;white-space:nowrap;transition:background .4s,border-color .4s,color .4s}
  .btn::after{content:"";position:absolute;inset:-6px -4px}.btn.w{padding:0 12px}.btn svg{width:15px;height:15px;flex:none}
  .btn.on,.btn.lit{color:var(--p);border-color:color-mix(in srgb,var(--p) 55%,transparent);background:color-mix(in srgb,var(--p) 12%,transparent);transition-duration:.08s}
  .btn.no{color:var(--e);border-color:color-mix(in srgb,var(--e) 55%,transparent);background:color-mix(in srgb,var(--e) 12%,transparent);transition-duration:.08s}
  .btn.q{border:0;background:none;color:var(--m)}.btn.q svg{width:18px;height:18px}
  .top{display:flex;align-items:center;gap:10px;cursor:pointer}
  .bot{width:34px;height:34px;flex:none;color:var(--m)}.busy .bot{color:var(--p)}.bad .bot{color:var(--w)}
  .tx{flex:1;min-width:0}.tx b,.tx span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .tx b{font-weight:500;font-size:var(--card-primary-font-size,14px);line-height:var(--card-primary-line-height,20px)}
  .tx span{font-size:var(--card-secondary-font-size,12px);line-height:var(--card-secondary-line-height,18px);color:var(--m);font-variant-numeric:tabular-nums}
  .mq{display:inline-block;font-style:normal}.scroll{-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 16px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 16px),transparent)}.tx .scroll{text-overflow:clip}.scroll>.mq{animation:rb-mq var(--dt) ease-in-out infinite}
  @keyframes rb-mq{0%,20%{transform:none}50%,70%{transform:translateX(var(--d))}100%{transform:none}}
  @media(prefers-reduced-motion:reduce){.scroll>.mq{animation:none}.scroll{-webkit-mask-image:none;mask-image:none}.btn,.bar i{transition:none}}
  .row{display:flex;gap:8px;align-items:center}.gap{flex:1}
  .bar{height:3px;border-radius:2px;background:color-mix(in srgb,var(--t) 10%,transparent);overflow:hidden}.bar i{display:block;height:100%;background:var(--p);transform-origin:0 50%;transition:transform .4s}
`;

// tap feedback shared by both elements: lit once Home Assistant accepts, red if it refuses
const RbButtons = (Base) => class extends Base {
  _paint() {
    const now = Date.now();
    this.shadowRoot.querySelectorAll("[data-a]").forEach((b) => { const f = this._fb?.[b.dataset.a]; b.classList.toggle("lit", !!f && !f.no && f.till > now); b.classList.toggle("no", !!f && f.no && f.till > now); });
  }
  _do(key, promise, hold = RB_HOLD) {
    const done = (no, ms) => { (this._fb = this._fb || {})[key] = { no, till: Date.now() + ms }; this._paint(); setTimeout(() => this._paint(), ms + 20); };
    return promise.then(() => { done(false, hold); return true; }, () => { done(true, 1600); return false; });
  }
  _focusKeep(fn) {
    const k = this.shadowRoot.activeElement?.dataset?.a; fn(); this._paint();
    if (k && !this.shadowRoot.activeElement) this.shadowRoot.querySelector(`[data-a="${CSS.escape(k)}"]`)?.focus({ preventScroll: true });
  }
};
const rbBtn = (a, cls, html, label = "", dis = false) => `<button class="btn ${cls}" data-a="${rbEsc(a)}"${label ? ` aria-label="${rbEsc(label)}" title="${rbEsc(label)}"` : ""}${dis ? " disabled" : ""}>${html}</button>`;

// long lines drift to their end and back
function rbDrift(...els) {
  for (const el of els) {
    const s = el.firstElementChild, d = s ? s.offsetWidth - el.clientWidth : 0, on = el.clientWidth > 0 && d > 2;
    if (on) { el.style.setProperty("--d", `-${d}px`); el.style.setProperty("--dt", `${Math.max(8, 6 + d / 18)}s`); }
    el.classList.toggle("scroll", on);
  }
}
const rbLine = (el, html) => { if (rbSet(el, `<i class="mq">${html}</i>`)) requestAnimationFrame(() => rbDrift(el)); };
// grow or shrink in 0.2 seconds, never jump
function rbSmooth(el, change) {
  const h = el.offsetHeight; el._grow?.cancel(); change(); const to = el.offsetHeight;
  if (h && to && Math.abs(h - to) > 1 && !matchMedia("(prefers-reduced-motion:reduce)").matches) el._grow = el.animate([{ height: `${h}px`, overflow: "hidden" }, { height: `${to}px`, overflow: "hidden" }], { duration: 200, easing: "ease-out" });
}

/* ---------- the slim card ---------- */

class RoborockCard extends RbButtons(HTMLElement) {
  static getStubConfig(hass) { return { entity: Object.keys(hass.states).find((e) => e.startsWith("vacuum.") && hass.entities?.[e]?.platform === "roborock") || "vacuum.roborock" }; }
  static getConfigForm() {
    return { schema: [{ name: "entity", required: true, selector: { entity: { domain: "vacuum" } } }, { name: "name", selector: { text: {} } }, { name: "plan", selector: { text: {} } }, { name: "camera", selector: { entity: { domain: "camera" } } }] };
  }
  getCardSize() { return this._cfg?.show_rooms ? 2 : 1; }
  getGridOptions() { return { columns: 12, min_columns: 6, rows: "auto" }; }
  setConfig(c) {
    if (!/^vacuum\./.test(c?.entity || "")) throw new Error("Set `entity` to your Roborock's vacuum entity");
    if (c.show_rooms != null && typeof c.show_rooms !== "boolean" && !Array.isArray(c.show_rooms)) throw new Error("`show_rooms` must be true, false or a list of rooms");
    this._cfg = c; this._rooms = null; this._disarm();
    if (!this.shadowRoot) this._build();
    this._panel?.remove(); this._panel = null;
    this._update(true);
  }
  set hass(h) { this._hass = h; if (this._panel) this._panel.hass = h; this._update(); }
  connectedCallback() {
    this._onHide = () => { if (document.hidden && this._armed) { this._disarm(); this._buttons(); } };
    document.addEventListener("visibilitychange", this._onHide);
    this._ro = new ResizeObserver(() => { rbDrift(this._el.name, this._el.sub); this._fade(); }); this._ro.observe(this._el.top);
    this._update(true);
  }
  disconnectedCallback() { document.removeEventListener("visibilitychange", this._onHide); this._ro?.disconnect(); this._disarm(); }

  _build() {
    this.attachShadow({ mode: "open" }).innerHTML = `<style>${RB_CSS}
      ha-card{display:block;position:relative;overflow:hidden}
      .in{padding:8px 10px}
      .rooms{display:flex;gap:8px;width:0;min-width:100%;padding:0 10px 10px;overflow-x:auto;scrollbar-width:none;overscroll-behavior-x:contain}.rooms::-webkit-scrollbar{display:none}
      .rooms.more{-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 26px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 26px),transparent)}
      .edge{position:absolute;left:0;right:0;bottom:0;border-radius:0}
      .arm,.arm.lit{min-width:78px;color:var(--w);border-color:color-mix(in srgb,var(--w) 55%,transparent);background:color-mix(in srgb,var(--w) 12%,transparent)}.arm .f{position:absolute;inset:0;overflow:hidden;border-radius:9px}.arm .f i{position:absolute;left:0;right:0;bottom:0;height:2px;background:var(--w);transform-origin:0 50%;animation:arm ${RB_ARM}ms linear both}
      @keyframes arm{from{transform:scaleX(0)}}
      roborock-panel{border-top:1px solid var(--l)}
    </style><ha-card><div class="in"><div class="top" tabindex="0" role="button" aria-label="Open robot controls">${RB_IC.bot}<div class="tx"><b></b><span></span></div><div class="row act"></div></div></div><div class="rooms" hidden></div><div class="bar edge" hidden><i></i></div></ha-card>`;
    const $ = (s) => this.shadowRoot.querySelector(s);
    this._el = { card: $("ha-card"), top: $(".top"), name: $("b"), sub: $(".tx span"), act: $(".act"), rooms: $(".rooms"), edge: $(".edge"), fill: $(".edge i") };
    this.shadowRoot.addEventListener("click", (e) => {
      const b = e.target.closest?.("[data-a]");
      if (b) { this._tap(b.dataset.a); return; }
      if (e.target.closest?.(".top")) this._open();
    });
    this._el.top.addEventListener("keydown", (e) => { if (e.target === this._el.top && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); this._open(); } });
    this._el.rooms.addEventListener("scroll", () => this._fade(), { passive: true });
  }
  _fade() { const r = this._el.rooms; r.classList.toggle("more", r.scrollWidth - r.clientWidth - r.scrollLeft > 4); }

  _update(force) {
    if (!this._hass || !this._cfg || !this.isConnected) return;
    const R = new RbRobot(this._hass, this._cfg.entity);
    // hass changes many times a second: only this robot's entities matter
    const sig = [R.st, ...["sensor.status", "sensor.current_room", "sensor.cleaning_area", "sensor.cleaning_time", "sensor.battery", "sensor.vacuum_error", "sensor.dock_error", "binary_sensor.in_cleaning", "binary_sensor.cleaning", "binary_sensor.mop_drying_status", "select.selected_map", "sensor.clean_percent", "sensor.cleaning_progress"].map((k) => R.s(k)), ...["main_brush", "side_brush", "filter", "sensor"].map((k) => R.s(`sensor.${k}_time_left`))];
    if (!force && this._sig && sig.every((x, i) => x === this._sig[i])) return;
    this._sig = sig; this._R = R;
    const E = this._el, p = R.phase;
    if (this._armed && this._wasPhase !== p) this._disarm();
    this._wasPhase = p;
    const nm = this._cfg.name || R.name; rbLine(E.name, rbEsc(nm));
    rbLine(E.sub, R.statusHtml());
    E.card.classList.toggle("busy", p === "cleaning"); E.card.classList.toggle("bad", !!R.fault || p === "offline");
    this._buttons();
    const pc = R.progress; E.edge.hidden = pc == null; if (pc != null) E.fill.style.transform = `scaleX(${Math.min(100, pc) / 100})`;
    if (this._cfg.show_rooms && !R.offline) this._loadRooms();
  }
  _buttons() {
    const R = this._R, p = R.phase, E = this._el;
    const wait = this._armed ? rbBtn("cancel", "w arm", 'Cancel<span class="f"><i></i></span>') : "", dock = wait && this._armed.key === "dock" ? wait : rbBtn("dock", "", RB_IC.home, "Back to dock");
    let h = "";
    if (p === "docked" || p === "idle") h = wait && this._armed.key !== "dock" ? wait : rbBtn("clean", "w", RB_IC.play + "Clean") + (p === "idle" ? dock : "");
    else if (p === "cleaning") h = rbBtn("pause", "on", RB_IC.pause, "Pause") + dock;
    else if (p === "returning") h = rbBtn("pause", "", RB_IC.pause, "Stop here");
    else if (p !== "offline") h = (p === "error" ? rbBtn("find", "", RB_IC.find, "Find it") : "") + rbBtn("resume", "", RB_IC.play, "Carry on") + dock;
    this._focusKeep(() => rbSet(E.act, h));
    const list = (this._rooms || []).filter((r) => this._cfg.show_rooms === true || (this._cfg.show_rooms || []).some((n) => rbNorm(r.name).includes(rbNorm(n))));
    const show = !!(this._cfg.show_rooms && list.length && (p === "docked" || p === "idle"));
    if (E.rooms.hidden === show) rbSmooth(E.card, () => { E.rooms.hidden = !show; });
    this._focusKeep(() => rbSet(E.rooms, list.map((r) => rbBtn(`room:${r.id}`, "w" + (this._armed?.key === `room:${r.id}` ? " on" : ""), rbEsc(r.name))).join("")));
    this._fade();
  }
  async _loadRooms() {
    const sel = this._R.s("select.selected_map")?.state;
    if (this._rooms?.length && this._roomsFor === sel) return;
    const r = await this._R.rooms(); this._roomsFor = sel; this._rooms = r; this._buttons();
  }
  // As on the Yoto sleep timer: a choice counts when its line has filled, and a tap before that takes it back
  _disarm() { clearTimeout(this._armT); this._armed = null; }
  _arm(key) {
    this._disarm(); this._armed = { key };
    this._armT = setTimeout(() => {
      this._armed = null;
      this._do(key, key === "dock" ? this._R.call("vacuum", "return_to_base", {}) : this._R.start(key === "clean" ? [] : [+key.slice(5)], false, []));
      this._buttons();
    }, RB_ARM);
    // a fresh line each time, also when another room is tapped
    this._el.act._h = null; this._buttons();
  }
  _tap(a) {
    const R = this._R;
    if (a === "cancel" || this._armed?.key === a) { this._disarm(); this._buttons(); }
    else if (a === "clean" || a === "dock" || a.startsWith("room:")) this._arm(a);
    else this._do(a, R.call("vacuum", { pause: "pause", resume: "start", find: "locate" }[a], {}), a === "pause" ? 1500 : RB_HOLD);
  }
  _open() {
    const { type, show_rooms, popup, grid_options, layout_options, view_layout, visibility, ...cfg } = this._cfg, content = { ...cfg, type: "custom:roborock-panel" };
    if (customElements.get("browser-mod-popup") || window.browser_mod) {
      this.dispatchEvent(new CustomEvent("ll-custom", { bubbles: true, composed: true, detail: { browser_mod: { service: "browser_mod.popup", data: { tag: "roborock", dismissable: true, initial_style: "wide", popup_styles: [{ style: "wide", styles: "--popup-wide-width:min(960px,90vw);" }], content, ...(popup || {}) } } } }));
      return;
    }
    // without browser_mod it opens under the row
    const shut = () => rbSmooth(this._el.card, () => { this._panel?.remove(); this._panel = null; });
    if (this._panel) return shut();
    this._panel = document.createElement("roborock-panel");
    this._panel.setConfig({ ...content, inline: true }); this._panel.hass = this._hass;
    this._panel.addEventListener("roborock-close", shut);
    rbSmooth(this._el.card, () => this._el.card.append(this._panel));
  }
}

/* ---------- lining the robot's map up with the plan ---------- */

// the integration's fixed colour for each room number, and for the path
const RB_ROOM_RGB = [[240,178,122],[133,193,233],[217,136,128],[52,152,219],[205,97,85],[243,156,18],[88,214,141],[245,176,65],[252,212,81],[72,201,176],[84,153,199],[133,193,233],[245,176,65],[82,190,128],[72,201,176],[165,105,189]];
const rbRoomKey = (id) => { const c = RB_ROOM_RGB[(((id - 1) % 16) + 16) % 16]; return (c[0] << 16) | (c[1] << 8) | c[2]; };
const rbNear = (d, i, r, g, b, t) => Math.abs(d[i] - r) <= t && Math.abs(d[i + 1] - g) <= t && Math.abs(d[i + 2] - b) <= t;
const rbInside = (x, y, pts) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [a, b] = pts[i], [p, q] = pts[j]; if (b > y !== q > y && x < ((p - a) * (y - b)) / (q - b) + a) c = !c; } return c; };
const rbCentre = (pts) => { let A = 0, X = 0, Y = 0; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const k = pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1]; A += k; X += (pts[j][0] + pts[i][0]) * k; Y += (pts[j][1] + pts[i][1]) * k; } return [X / (3 * A), Y / (3 * A), Math.abs(A / 2)]; };

/*
 * Finds scale, turn and shift from map pixels to plan units: first from the centres of the
 * rooms both have, then by nudging until the most coloured pixels fall inside their own room.
 * t = [a, b, x, y] means X = a·x − b·y + x0, Y = b·x + a·y + y0
 */
function rbFit(px, w, h, groups, prev) {
  const by = new Map(groups.map((g) => [g.key, { ...g, n: 0, x: 0, y: 0 }])), pts = [], step = Math.max(2, Math.round(Math.sqrt((w * h) / 60000)));
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const i = (y * w + x) * 4; if (px[i + 3] < 200) continue;
    const g = by.get((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]); if (!g) continue;
    g.n++; g.x += x; g.y += y; pts.push([x, y, g]);
  }
  const used = [...by.values()].filter((g) => g.n > 8);
  if (used.length < 2 || used.length * 2 < groups.length) return null;
  const every = Math.max(1, Math.floor(pts.length / 1500)), smp = pts.filter((_, i) => i % every === 0);
  const score = (t) => { let k = 0; for (const [x, y, g] of smp) { const X = t[0] * x - t[1] * y + t[2], Y = t[1] * x + t[0] * y + t[3]; if (g.polys.some((p) => rbInside(X, Y, p))) k++; } return k / smp.length; };
  let W = 0, mx = 0, my = 0, Mx = 0, My = 0;
  const pairs = used.map((g) => { let A = 0, X = 0, Y = 0; g.polys.forEach((p) => { const c = rbCentre(p); A += c[2]; X += c[0] * c[2]; Y += c[1] * c[2]; }); return { x: g.x / g.n, y: g.y / g.n, X: X / A, Y: Y / A, w: g.n }; });
  for (const p of pairs) { W += p.w; mx += p.w * p.x; my += p.w * p.y; Mx += p.w * p.X; My += p.w * p.Y; }
  mx /= W; my /= W; Mx /= W; My /= W;
  let d = 0, a = 0, b = 0;
  for (const p of pairs) { const x = p.x - mx, y = p.y - my, X = p.X - Mx, Y = p.Y - My; d += p.w * (x * x + y * y); a += p.w * (x * X + y * Y); b += p.w * (x * Y - y * X); }
  a /= d; b /= d;
  let t = [a, b, Mx - a * mx + b * my, My - b * mx - a * my], best = score(t);
  if (prev) { const s = score(prev); if (s >= best) { t = prev; best = s; } }
  // turn and scale about the middle of the rooms, so each nudge does one thing
  const nudge = (t, dx, dy, r, s) => { const c = Math.cos(r) * s, q = Math.sin(r) * s, A = t[0] * c - t[1] * q, B = t[1] * c + t[0] * q, X = t[0] * mx - t[1] * my + t[2], Y = t[1] * mx + t[0] * my + t[3]; return [A, B, X + dx - (A * mx - B * my), Y + dy - (B * mx + A * my)]; };
  for (let m = 24, r = 0.06; m > 1; m *= 0.6, r *= 0.6) for (let go = true, n = 0; go && n < 12; n++) {
    go = false;
    for (const q of [[m, 0, 0, 1], [-m, 0, 0, 1], [0, m, 0, 1], [0, -m, 0, 1], [0, 0, r, 1], [0, 0, -r, 1], [0, 0, 0, 1 + r], [0, 0, 0, 1 / (1 + r)]]) { const u = nudge(t, ...q), s = score(u); if (s > best) { best = s; t = u; go = true; } }
  }
  // a different floor can be squeezed to fit, but then its rooms come out the wrong size
  const size = (used.reduce((k, g) => k + g.n, 0) * step * step * (t[0] * t[0] + t[1] * t[1])) / used.reduce((k, g) => k + g.polys.reduce((q, p) => q + rbCentre(p)[2], 0), 0);
  return size > 0.35 && size < 1.3 ? { t, score: best, size } : null;
}

/* ---------- the popup ---------- */

class RoborockPanel extends RbButtons(HTMLElement) {
  setConfig(c) {
    if (!/^vacuum\./.test(c?.entity || "")) throw new Error("Set `entity` to your Roborock's vacuum entity");
    // the popup can hand over the same settings again: keep what was picked
    const key = JSON.stringify(c); if (key === this._key) return; this._key = key;
    this._cfg = c; this._sel = []; this._twice = false; this._fold = ""; this._plan = null; this._all = []; this._done = new Set();
    if (!this.shadowRoot) this._build();
    this._load(); this._update(true);
  }
  getCardSize() { return 8; }
  set hass(h) { const first = !this._hass; this._hass = h; if (this._camCard) this._camCard.hass = h; if (first) this._load(); this._update(); }
  connectedCallback() { this._load(); this._update(true); }
  disconnectedCallback() { if (this._href) { URL.revokeObjectURL(this._href); this._href = null; this._mapAt = null; } }

  _build() {
    this.attachShadow({ mode: "open" }).innerHTML = `<style>${RB_CSS}
      :host{container-type:inline-size}
      .hd{display:flex;align-items:center;gap:12px;padding:12px 14px;border-bottom:1px solid var(--l)}.hd .tx b{font-size:17px;line-height:22px}
      .left{padding:14px;display:grid;gap:14px;align-content:start}.two{display:grid;grid-template-columns:minmax(0,1fr)}
      .right{border-top:1px solid var(--l)}.sec{border-top:1px solid var(--l);padding:12px 14px;display:grid;gap:12px}.right>div:first-child .sec:first-child{border-top:0}
      .pic{position:relative;height:300px;border-radius:12px;background:color-mix(in srgb,var(--t) 3%,transparent);overflow:hidden}.pic>svg{width:100%;height:100%;padding:6px}
      @container(min-width:660px){.two{grid-template-columns:minmax(0,1.05fr) minmax(0,1fr)}.right{border-top:0;border-left:1px solid var(--l)}.pic{height:440px}}
      .walls{fill:color-mix(in srgb,var(--m) 75%,var(--card-background-color,#000));pointer-events:none}
      .rm{fill:transparent}.can .rm.has{cursor:pointer}.can .rm.has:hover{fill:color-mix(in srgb,var(--t) 6%,transparent)}
      .rm.sel,.can .rm.sel:hover{fill:color-mix(in srgb,var(--p) 20%,transparent)}.rm.done{fill:color-mix(in srgb,var(--g) 13%,transparent)}.rm:focus-visible{outline:none;stroke:var(--p);stroke-width:5}
      text{fill:var(--m);text-anchor:middle;dominant-baseline:middle;pointer-events:none;paint-order:stroke;stroke:var(--card-background-color,#0e182e);stroke-width:.25em;stroke-linejoin:round}text.sel{fill:var(--p)}text.done{fill:var(--g)}
      .load{position:absolute;inset:0;display:grid;place-items:center;font-size:12px;color:var(--m)}.trail{pointer-events:none;transition:opacity .4s}.dot{fill:var(--p);stroke:var(--card-background-color,#0e182e);pointer-events:none;transition:transform .8s}.dot.warn{fill:var(--w)}
      .st3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.st3 div{border:1px solid var(--l);border-radius:12px;padding:8px 10px;font-size:12px;color:var(--m);font-variant-numeric:tabular-nums}.st3 b{display:block;font-size:17px;line-height:24px;font-weight:500;color:var(--t);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .lab{font-size:12px;color:var(--m);display:flex;justify-content:space-between;gap:12px}.lab span:last-child{text-align:right}.lab .warn{color:var(--w)}
      .eq{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:8px}.eq .btn{width:100%;min-width:0}.chips{display:flex;flex-wrap:wrap;gap:10px 8px}.go{flex:1;min-width:0}.go span{overflow:hidden;text-overflow:ellipsis}
      .fold{display:flex;align-items:center;gap:12px;width:100%;min-height:44px;padding:0 14px;border:0;border-top:1px solid var(--l);background:none;text-align:left}.fold span{margin-left:auto;font-size:12px;color:var(--m)}.fold span.warn{color:var(--w)}.fold+.sec{border-top:0;padding-top:4px}
      .part{display:grid;grid-template-columns:92px 1fr 62px;gap:10px;align-items:center;font-size:12px;color:var(--m)}.part span:last-child{text-align:right}.part i{background:var(--g)}.part.low i{background:var(--w)}.part.low span:last-child{color:var(--w)}
      .set{display:flex;align-items:center;justify-content:space-between;gap:12px}.set small{display:block;font-size:12px;line-height:18px;color:var(--m)}
      @container(max-width:599px){.hd,.left,.sec,.fold{padding-left:6px;padding-right:6px}}
      @media(prefers-reduced-motion:reduce){.dot,.trail,.bar i{transition:none}}
    </style><div class="hd">${RB_IC.bot}<div class="tx"><b></b><span></span></div>${rbBtn("close", "q", RB_IC.close, "Close")}</div>
    <div class="two"><div class="left"><div class="row tabs" hidden></div><div class="pic"><svg preserveAspectRatio="xMidYMid meet" role="group" aria-label="Floorplan"><g class="r"></g><g class="trail"></g><path class="walls" fill-rule="evenodd"/><g class="d"></g><g class="t"></g></svg><div class="load" hidden>Loading…</div></div><div class="pic cam" hidden></div><div class="st3"></div></div>
    <div class="right"><div class="ctl"></div><div class="folds"></div></div></div>`;
    const $ = (s) => this.shadowRoot.querySelector(s);
    this._el = { hd: $(".hd"), two: $(".two"), load: $(".load"), name: $(".hd b"), sub: $(".hd .tx span"), tabs: $(".tabs"), pic: $(".pic"), svg: $(".pic>svg"), cam: $(".cam"), rooms: $(".r"), trail: $(".trail"), walls: $(".walls"), dot: $(".d"), text: $(".t"), stats: $(".st3"), ctl: $(".ctl"), folds: $(".folds") };
    this.shadowRoot.addEventListener("click", (e) => { const b = e.target.closest?.("[data-a]"); if (b && !b.disabled) this._tap(b.dataset.a); });
    this.shadowRoot.addEventListener("keydown", (e) => { const b = e.target.closest?.(".rm[data-a]"); if (b && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); this._tap(b.dataset.a); } });
  }

  async _load() {
    if (!this._hass || !this._cfg || !this.isConnected) return;
    const run = (this._run = (this._run || 0) + 1), R = new RbRobot(this._hass, this._cfg.entity), url = this._cfg.plan;
    this._mapSel = R.s("select.selected_map")?.state;
    if (url && !RB_PLANS.has(url)) RB_PLANS.set(url, fetch(url).then((r) => { if (!r.ok) throw 0; return r.json(); }).catch(() => { RB_PLANS.delete(url); return null; }));
    const slow = setTimeout(() => { if (run === this._run && !this._loaded) this._el.load.hidden = false; }, 500);
    const [plan, rooms] = await Promise.all([url ? RB_PLANS.get(url) : null, R.rooms()]);
    clearTimeout(slow); if (run !== this._run) return;
    this._el.load.hidden = true; this._all = rooms; this._plan = plan; this._loaded = true;
    this._match(); this._mapAt = null; this._sig = null; this._update(true);
  }
  // which of the robot's rooms each room on the plan stands for
  _match() {
    this._on = {}; this._extra = this._all;
    if (!this._plan) return;
    const ov = this._cfg.rooms || {}, ids = this._plan.rooms.map((r) => r.id).sort((a, b) => b.length - a.length);
    const want = (id) => [].concat(ov[id] ?? []).map(rbNorm);
    this._extra = [];
    for (const r of this._all) {
      const n = rbNorm(r.name), words = ` ${n} `;
      const id = ids.find((i) => want(i).includes(n)) || ids.find((i) => !(i in ov) && [i, ...(RB_ALIAS[i] || [])].some((k) => words.includes(` ${rbNorm(k)} `))) || ids.find((i) => !(i in ov) && n.startsWith(rbNorm(i)));
      if (id) (this._on[id] = this._on[id] || []).push(r); else this._extra.push(r);
    }
  }
  _nameOf(id) { const p = Object.entries(this._on || {}).find(([, v]) => v.some((r) => r.id === id)); return p ? rbCap(p[0]) : this._all.find((r) => r.id === id)?.name || ""; }
  _planRoom(name) { return Object.keys(this._on || {}).find((k) => this._on[k].some((r) => r.name === name)); }
  _names(ids) { return rbJoin([...new Set(ids.map((i) => this._nameOf(i)).filter(Boolean))]); }

  _update(force) {
    if (!this._hass || !this._cfg || !this.isConnected) return;
    const R = new RbRobot(this._hass, this._cfg.entity), ids = Object.values(R.ix).flat();
    const sig = [R.st, ...ids.map((e) => this._hass.states[e])];
    if (!force && this._sig && sig.length === this._sig.length && sig.every((x, i) => x === this._sig[i])) return;
    this._sig = sig; this._R = R;
    if (this._loaded && this._mapSel !== R.s("select.selected_map")?.state) { this._sel = []; this._load(); }
    const E = this._el, p = R.phase, free = p === "docked" || p === "idle";
    const nm = this._cfg.name || R.name; rbLine(E.name, rbEsc(nm));
    rbLine(E.sub, R.statusHtml());
    E.hd.classList.toggle("busy", p === "cleaning"); E.hd.classList.toggle("bad", !!R.fault || p === "offline");
    if (!free) this._sel = [];
    this._history(R); this._drawPlan(); this._map(R);
    rbSmooth(E.two, () => this._focusKeep(() => { this._drawStats(); this._drawControls(); this._drawFolds(); this._drawTabs(); }));
  }

  _drawPlan() {
    const P = this._plan, R = this._R, E = this._el;
    E.pic.hidden = !(P || (this._cfg.plan && !this._loaded)) || !!this._cam;
    if (!P) return;
    if (this._drawn !== P) {
      this._drawn = P;
      const n = (P.walls.match(/-?\d+(\.\d+)?/g) || []).map(Number), xs = n.filter((_, i) => i % 2 === 0), ys = n.filter((_, i) => i % 2);
      const x0 = Math.min(...xs), y0 = Math.min(...ys); this._vb = [x0 - 6, y0 - 6, Math.max(...xs) - x0 + 12, Math.max(...ys) - y0 + 12];
      E.svg.setAttribute("viewBox", this._vb.join(" ")); E.walls.setAttribute("d", P.walls);
    }
    const free = ["docked", "idle"].includes(R.phase), job = R.job(), here = R.out && R.phase !== "washing" ? this._planRoom(R.room) : null;
    const box = E.pic.getBoundingClientRect(), fs = 12 * Math.max(this._vb[2] / ((box.width || 340) - 12), this._vb[3] / ((box.height || 300) - 12));
    this._fs = fs;
    const cls = (id) => { const s = (this._on[id] || []).map((r) => r.id); if (!s.length) return ""; if (free) return s.some((i) => this._sel.includes(i)) ? "sel" : ""; if (id !== here && s.some((i) => this._done.has(i))) return "done"; return id === here || s.some((i) => job.includes(i)) ? "sel" : ""; };
    E.svg.classList.toggle("can", free);
    this._focusKeep(() => rbSet(E.rooms, P.rooms.map((r) => { const has = !!this._on[r.id], c = cls(r.id); return `<polygon class="rm ${has ? "has" : ""} ${c}" points="${r.pts.map((q) => q.join()).join(" ")}"${has && free ? ` data-a="plan:${rbEsc(r.id)}" tabindex="0" role="button" aria-pressed="${c === "sel"}" aria-label="${rbEsc(rbCap(r.id))}"` : ""}/>`; }).join("")));
    rbSet(E.text, P.rooms.filter((r) => this._on[r.id]).map((r) => { const c = cls(r.id), q = r.label || rbCentre(r.pts); return `<text class="${c}" x="${q[0]}" y="${q[1]}" font-size="${fs.toFixed(1)}">${rbEsc(rbCap(r.id))}${c === "done" ? " ✓" : ""}</text>`; }).join(""));
    // the robot: where its map shows it, else under the name of the room it says it is in
    const pr = here && P.rooms.find((r) => r.id === here), q = pr && (pr.label || rbCentre(pr.pts)), at = R.out && R.phase !== "washing" ? this._bot || (q && [q[0], q[1] + fs * 1.5]) : null;
    if (!at) { rbSet(E.dot, ""); return; }
    if (!E.dot.firstChild) rbSet(E.dot, '<circle class="dot" r="1"/>');
    const c = E.dot.firstChild; c.setAttribute("r", fs * 0.62); c.setAttribute("stroke-width", fs * 0.2); c.style.transform = `translate(${at[0]}px,${at[1]}px)`; c.classList.toggle("warn", R.phase !== "cleaning" && R.phase !== "returning");
    E.trail.style.opacity = 1;
  }

  // the path, lifted off the robot's own map picture and laid on the plan
  async _map(R) {
    const E = this._el, eid = R.mapImage, st = eid && this._hass.states[eid], free = !R.out;
    E.trail.style.opacity = free ? (this._sel.length ? 0 : 0.35) : 0.9;
    if (!this._plan || !st || rbBad(st) || this._cfg.path === false || !st.attributes.entity_picture) return;
    const key = `${eid}|${st.state}`; if (this._mapAt === key || this._mapBusy) return;
    this._mapBusy = true; this._mapAt = key;
    try {
      const src = st.attributes.entity_picture, res = await fetch(src + (src.includes("?") ? "&" : "?") + "t=" + encodeURIComponent(st.state)); if (!res.ok) throw 0;
      const bmp = await createImageBitmap(await res.blob()), w = bmp.width, h = bmp.height, cv = document.createElement("canvas"); cv.width = w; cv.height = h;
      const cx = cv.getContext("2d", { willReadFrequently: true }); cx.drawImage(bmp, 0, 0);
      const im = cx.getImageData(0, 0, w, h), d = im.data;
      const groups = new Map();
      for (const [id, rs] of Object.entries(this._on)) for (const r of rs) { const k = rbRoomKey(r.id); if (!groups.has(k)) groups.set(k, { key: k, polys: [] }); groups.get(k).polys.push(this._plan.rooms.find((x) => x.id === id).pts); }
      // a colour that an unmatched room also uses says nothing about where it is
      for (const r of this._extra) groups.delete(rbRoomKey(r.id));
      const al = this._cfg.align, fk = `${eid}|${this._cfg.plan}`;
      let t = null;
      if (al) { const s = al.scale ?? 1, r = ((al.rotate || 0) * Math.PI) / 180; t = [s * Math.cos(r), s * Math.sin(r), al.x || 0, al.y || 0]; }
      else { const f = rbFit(d, w, h, [...groups.values()], RB_FIT.get(fk)); if (f && f.score >= 0.6) { t = f.t; RB_FIT.set(fk, t); } this._fitScore = f?.score ?? null; }
      if (!t || !this.isConnected) { rbSet(E.trail, ""); this._bot = null; return; }
      const col = getComputedStyle(this).getPropertyValue("--primary-color").trim() || "#22d3ee";
      cx.fillStyle = "#000"; cx.fillStyle = col; cx.fillRect(0, 0, 1, 1); const [r, g, b] = cx.getImageData(0, 0, 1, 1).data;
      let n = 0, bx = 0, by = 0, any = false;
      for (let i = 0; i < d.length; i += 4) {
        if (rbNear(d, i, 255, 255, 255, 2) && d[i + 3] > 200) { n++; bx += (i / 4) % w; by += Math.floor(i / 4 / w); }
        const on = d[i + 3] > 200 && rbNear(d, i, 147, 194, 238, 2); any = any || on;
        d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = on ? 255 : 0;
      }
      cx.putImageData(im, 0, 0);
      const blob = await new Promise((ok) => cv.toBlob(ok)); if (!this.isConnected) return;
      const old = this._href; this._href = URL.createObjectURL(blob);
      rbSet(E.trail, any ? `<image href="${this._href}" width="${w}" height="${h}" transform="matrix(${t[0]} ${t[1]} ${-t[1]} ${t[0]} ${t[2]} ${t[3]})"/>` : "");
      if (old) setTimeout(() => URL.revokeObjectURL(old), 1000);
      if (n > 30) { bx /= n; by /= n; this._bot = [t[0] * bx - t[1] * by + t[2], t[1] * bx + t[0] * by + t[3]]; } else this._bot = null;
      this._drawPlan(); this._el.trail.style.opacity = R.out ? 0.9 : this._sel.length ? 0 : 0.35;
    } catch { this._mapAt = null; setTimeout(() => { if (this.isConnected) this._update(true); }, 30000); } finally {
      this._mapBusy = false;
      const now = this._hass.states[eid]; if (this._mapAt && this.isConnected && `${eid}|${now?.state}` !== key) this._map(this._R);
    }
  }

  // rooms it has spent time in since this clean began
  async _history(R) {
    const c = R.s("binary_sensor.in_cleaning", "binary_sensor.cleaning"), room = R.eid("sensor.current_room");
    if (!R.running || !c || !room) { if (this._done.size) this._done = new Set(); this._histAt = null; return; }
    const at = `${c.last_changed}|${this._hass.states[room].state}`; if (this._histAt === at || !this._all.length) return;
    this._histAt = at;
    let rows; try { rows = (await this._hass.callWS({ type: "history/history_during_period", start_time: c.last_changed, entity_ids: [room], minimal_response: true, no_attributes: true }))[room] || []; } catch { return; }
    const spent = {}, now = Date.now() / 1000, from = new Date(c.last_changed) / 1000;
    rows.forEach((x, i) => { const a = Math.max(from, x.lu ?? x.lc), b = rows[i + 1] ? rows[i + 1].lu ?? rows[i + 1].lc : now; spent[x.s] = (spent[x.s] || 0) + Math.max(0, b - a) * 1000; });
    this._done = new Set(this._all.filter((r) => spent[r.name] >= RB_DWELL && r.name !== this._R.room).map((r) => r.id));
    if (this.isConnected) this._drawPlan();
  }

  _drawStats() {
    const R = this._R, d = (v, u) => (v == null ? "–" : `${Math.round(v)} ${u}`), end = R.s("sensor.last_clean_end");
    let c;
    if (R.out) c = [[d(R.area, "m²"), "Cleaned"], [d(R.time, "min"), "Time"], [R.battery == null ? "–" : `${Math.round(R.battery)}%`, "Battery"]];
    else { const t = rbBad(end) ? null : new Date(end.state), day = t && (t.toDateString() === new Date().toDateString() ? "Today" : t.toLocaleDateString(this._hass.locale?.language, { day: "numeric", month: "short" })); c = [[day || "–", "Last clean"], [d(R.area, "m²"), "Cleaned"], [d(R.time, "min"), "Time"]]; }
    rbSet(this._el.stats, c.map(([v, l]) => `<div><b>${rbEsc(v)}</b>${l}</div>`).join(""));
  }

  _suction() {
    const R = this._R, L = { quiet: "Quiet", balanced: "Balanced", turbo: "Turbo", max: "Max", max_plus: "Max+" }, l = (R.a.fan_speed_list || []).filter((x) => L[x]), now = R.a.fan_speed;
    if (!l.length) return "";
    return `<div class="lab"><span>Suction</span><span>${now && !L[now] ? rbEsc({ smart_mode: "Smart, set in the app", custom: "Custom, set in the app" }[now] || rbCap(now)) : ""}</span></div><div class="eq">${l.map((x) => rbBtn(`fan:${x}`, x === now ? "on" : "", L[x])).join("")}</div>`;
  }
  _drawControls() {
    const R = this._R, p = R.phase, E = this._el; let h = "";
    if (p === "offline") h = `<div class="sec"><div class="lab"><span>Home Assistant can't reach the robot.</span></div></div>`;
    else if (p === "docked" || p === "idle") {
      const mode = R.s("select.cleaning_mode"), ML = { vacuum: "Vacuum", vac_and_mop: "Both", mop: "Mop" }, mo = (mode?.attributes.options || []).filter((o) => ML[o]);
      const list = this._plan ? this._extra : this._all, what = this._sel.length ? this._names(this._sel) : "whole floor";
      h = `<div class="sec"><div class="lab"><span>Rooms</span><span>${this._sel.length ? rbEsc(what) : this._all.length ? this._plan ? "Pick on the plan, or clean it all" : "None picked, so the whole floor" : this._loaded ? "The robot didn't list any rooms" : ""}</span></div>`;
      if (list.length) h += `<div class="chips">${list.map((r) => rbBtn(`seg:${r.id}`, "w" + (this._sel.includes(r.id) ? " on" : ""), rbEsc(r.name))).join("")}</div>`;
      if (R.mop && mo.includes("mop")) h += `<div class="eq">${mo.map((o) => rbBtn(`mode:${o}`, o === mode.state ? "on" : "", ML[o])).join("")}</div>`;
      if (!(R.mop && mode?.state === "mop")) h += this._suction();
      if (this._all.length) h += `<div class="eq">${rbBtn("pass:1", this._twice ? "" : "on", "Once")}${rbBtn("pass:2", this._twice ? "on" : "", "Twice")}</div>`;
      h += `<div class="row">${rbBtn("start", "w on go", `${RB_IC.play}<span>Clean ${rbEsc(what)}</span>`)}${p === "idle" ? rbBtn("dock", "", RB_IC.home, "Back to dock") : ""}${rbBtn("find", "", RB_IC.find, "Find it")}</div></div>`;
    } else {
      const job = this._names(R.job()), pc = R.progress;
      h = `<div class="sec">${pc != null ? `<div class="bar"><i style="transform:scaleX(${Math.min(100, pc) / 100})"></i></div>` : ""}<div class="row">${p === "cleaning" ? rbBtn("pause", "w on", RB_IC.pause + "Pause") : p === "returning" ? rbBtn("pause", "w", RB_IC.pause + "Stop here") : rbBtn("resume", "w", RB_IC.play + "Carry on")}${p === "returning" ? "" : rbBtn("dock", "w", RB_IC.home + "Dock")}<span class="gap"></span>${rbBtn("find", "w", RB_IC.find + "Find it")}</div>${job ? `<div class="lab"><span>Cleaning</span><span>${rbEsc(job)}</span></div>` : ""}</div><div class="sec">${this._suction()}</div>`;
    }
    rbSet(E.ctl, h);
  }
  _drawFolds() {
    const R = this._R, due = R.due, f = this._fold, head = (k, t, r, w) => `<button class="fold" data-a="fold:${k}" aria-expanded="${f === k}">${t}<span class="${w ? "warn" : ""}">${rbEsc(r)}</span></button>`;
    let h = "";
    if (R.parts.length) {
      h += head("parts", "Parts", due.length ? `${due.length} due` : "All fine", due.length);
      if (f === "parts") h += `<div class="sec">${R.parts.map((p) => `<div class="part ${p.h < 1 ? "low" : ""}"><span>${p.n}</span><div class="bar"><i style="transform:scaleX(${p.h < 1 ? 1 : Math.min(1, p.h / p.full)})"></i></div><span>${p.h < 1 ? (p.wipe ? "Clean now" : "Replace") : `${Math.round(p.h)} h left`}</span></div>`).join("")}</div>`;
    }
    const jobs = [["dust_emptying", "Empty bin", "Emptying"], ["mop_washing", "Wash mop", "Washing"], ["mop_drying", "Dry mop", "Drying"]].map(([k, l, on]) => ({ k, l, on, s: R.s(`switch.${k}`) })).filter((j) => j.s);
    if (jobs.length) {
      const tanks = [["clean_box_empty", "clean_water_box", "Clean water", "Empty"], ["dirty_box_full", "dirty_water_box", "Dirty water", "Full"], ["clean_fluid_empty", "cleaning_fluid", "Cleaning fluid", "Empty"]].map(([k, alt, l, bad]) => ({ l, bad, s: R.s(`binary_sensor.${k}`, `binary_sensor.${alt}`) })).filter((x) => !rbBad(x.s));
      const low = tanks.filter((x) => x.s.state === "on"), err = R.s("sensor.dock_error"), e = !rbBad(err) && err.state !== "ok", act = jobs.find((j) => j.s.state === "on");
      h += head("dock", "Dock", e ? R.fmt(err) : low.length ? `${low[0].l} ${low[0].bad.toLowerCase()}` : act ? act.on : "Ready", e || low.length);
      if (f === "dock") h += `<div class="sec">${tanks.map((x) => `<div class="lab"><span>${x.l}</span><span class="${x.s.state === "on" ? "warn" : ""}">${x.s.state === "on" ? x.bad : "Fine"}</span></div>`).join("")}<div class="chips">${jobs.map((j) => rbBtn(`dockjob:${j.k}`, "w" + (j.s.state === "on" ? " on" : ""), j.s.state === "on" ? `Stop ${j.on.toLowerCase()}` : j.l, "", rbBad(j.s) || R.out)).join("")}</div></div>`;
    }
    const dnd = R.s("switch.dnd_switch", "switch.do_not_disturb"), lock = R.s("switch.child_lock"), a = R.s("time.dnd_start_time", "time.do_not_disturb_begin"), b = R.s("time.dnd_end_time", "time.do_not_disturb_end"), hrs = a && b && !rbBad(a) && !rbBad(b) ? `${a.state.slice(0, 5)} to ${b.state.slice(0, 5)}` : "";
    if (dnd || lock) {
      h += head("set", "Settings", dnd?.state === "on" && hrs ? `Quiet ${hrs}` : "");
      const sw = (k, t, s, sub) => (s ? `<div class="set"><div>${t}${sub ? `<small>${rbEsc(sub)}</small>` : ""}</div>${rbBtn(k, "w" + (s.state === "on" ? " on" : ""), s.state === "on" ? "On" : "Off", t, rbBad(s))}</div>` : "");
      if (f === "set") h += `<div class="sec">${sw("sw:dnd", "Do not disturb", dnd, hrs)}${sw("sw:lock", "Child lock", lock, "")}</div>`;
    }
    rbSet(this._el.folds, h);
  }
  _drawTabs() {
    const E = this._el, cam = this._cfg.camera; E.tabs.hidden = !cam; E.cam.hidden = !this._cam;
    if (cam) rbSet(E.tabs, rbBtn("cam:0", "w" + (this._cam ? "" : " on"), "Floorplan") + rbBtn("cam:1", "w" + (this._cam ? " on" : ""), "Camera"));
  }
  async _camera(on) {
    this._cam = on;
    // made when opened and dropped when closed, so the video only runs while it is watched
    if (!on) { this._camCard?.remove(); this._camCard = null; }
    else {
      const h = await window.loadCardHelpers?.(), adv = customElements.get("advanced-camera-card");
      if (h && this._cam && !this._camCard) { this._camCard = h.createCardElement(adv ? { type: "custom:advanced-camera-card", cameras: [{ camera_entity: this._cfg.camera }], menu: { alignment: "right" } } : { type: "picture-entity", entity: this._cfg.camera, camera_view: "live", show_name: false, show_state: false }); this._camCard.hass = this._hass; this._el.cam.append(this._camCard); }
    }
    this._update(true);
  }

  _tap(key) {
    const R = this._R, i = key.indexOf(":"), a = i < 0 ? key : key.slice(0, i), v = i < 0 ? "" : key.slice(i + 1), flip = (ids) => { const has = ids.some((x) => this._sel.includes(x)); this._sel = has ? this._sel.filter((x) => !ids.includes(x)) : [...this._sel, ...ids]; };
    if (a === "close") {
      if (this._cfg.inline) this.dispatchEvent(new CustomEvent("roborock-close"));
      else this.dispatchEvent(new CustomEvent("ll-custom", { bubbles: true, composed: true, detail: { browser_mod: { service: "browser_mod.close_popup", data: { tag: "roborock" } } } }));
      return;
    }
    if (a === "plan" || a === "seg") flip(a === "seg" ? [+v] : this._on[v].map((r) => r.id));
    else if (a === "pass") this._twice = v === "2";
    else if (a === "fold") this._fold = this._fold === v ? "" : v;
    else if (a === "cam") return void this._camera(v === "1");
    else if (a === "start") return void this._do(key, R.start([...this._sel], this._twice, this._all));
    else if (a === "fan") return void this._do(key, R.call("vacuum", "set_fan_speed", { fan_speed: v }));
    else if (a === "mode") return void this._do(key, R.call("select", "select_option", { option: v }, R.eid("select.cleaning_mode")));
    else if (a === "dockjob") return void this._do(key, R.call("switch", "toggle", {}, R.eid(`switch.${v}`)));
    else if (a === "sw") return void this._do(key, R.call("switch", "toggle", {}, v === "dnd" ? R.eid("switch.dnd_switch", "switch.do_not_disturb") : R.eid("switch.child_lock")), 1500);
    else return void this._do(key, R.call("vacuum", { pause: "pause", resume: "start", dock: "return_to_base", find: "locate" }[a], {}), a === "pause" ? 1500 : RB_HOLD);
    this._update(true);
  }
}

if (!customElements.get("roborock-panel")) customElements.define("roborock-panel", RoborockPanel);
if (!customElements.get("roborock-card")) {
  customElements.define("roborock-card", RoborockCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: "roborock-card", name: "Roborock Card", description: "A slim robot card with quick actions, and a popup with your floorplan and every control", preview: true });
  console.info(`%c ROBOROCK-CARD %c ${RB_VERSION} `, "background:#5ec8e5;color:#0b1122;font-weight:600", "");
}
