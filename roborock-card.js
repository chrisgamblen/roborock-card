/*
 * Roborock Card: a slim Home Assistant card for one Roborock robot, and the popup it opens.
 *
 * <roborock-card>   status, Clean / Pause / Dock, and optionally a row of rooms
 * <roborock-panel>  the popup: floorplan with the robot's path, cleaning choices, parts, dock, settings
 *
 * Everything is found from the vacuum's own device in Home Assistant, so a robot or dock
 * without a feature simply doesn't show it.
 */
const RB_VERSION = "1.3.8";
const RB_ARM = 5000;       // how long a quick clean waits for the second tap
const RB_WALL = 14;        // half the thickest wall between two rooms, in plan units
const RB_HOLD = 5000;      // how long an accepted button stays lit when nothing reports back
// browser_mod fills the screen at these sizes, but its wide style would keep the width below and leave a gap on the right
const RB_WIDE = "--popup-wide-width:min(960px,90vw);@media (max-width:450px),(max-height:500px){--popup-wide-width:calc(100vw - var(--safe-area-inset-left,0px) - var(--safe-area-inset-right,0px));}";
const RB_COVER = 0.35;     // share of a room's open floor the path must reach: a clean reaches 60% or more, a drive through under 10%
const RB_DWELL = 45000;    // time in a room before it counts as cleaned, not just crossed
const RB_WAIT = 60000;     // how long to believe a command the robot has accepted but Home Assistant has not seen yet
const RB_PLANS = new Map(), RB_MAPS = new Map(), RB_FIT = new Map(), RB_SENT = new Map(), RB_SEEN = new Map();

const RB_L = 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"';
const rbSvg = (d, b = 24) => `<svg viewBox="0 0 ${b} ${b}" aria-hidden="true">${d}</svg>`;
const RB_IC = {
  play: rbSvg('<path d="M3.5 2l8 5-8 5z" fill="currentColor"/>', 14),
  pause: rbSvg('<path d="M3 2h3v10H3zM8 2h3v10H8z" fill="currentColor"/>', 14),
  home: rbSvg(`<path d="M4 11l8-7 8 7M6.5 9.5V20h11V9.5" ${RB_L}/>`),
  check: rbSvg(`<path d="M5 12.5l4.5 4.5L19 7.5" ${RB_L}/>`),
  find: rbSvg(`<g ${RB_L}><path d="M4 10v4h4l5 4V6L8 10z"/><path d="M16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/></g>`),
  close: rbSvg(`<path d="M6 6l12 12M18 6L6 18" ${RB_L}/>`),
};
/*
 * The robot and its dock. On the card and popup the robot stands on its dock when home, seen from the front, and is
 * seen from above when out. On the floorplan both are always seen from above.
 * robot: flat (no laser tower), cams (two cameras on the front) or tower. dock: station (washes mops), bin (only empties) or plate.
 */
const RB_ART = (() => {
  const T = 'fill="currentColor" fill-opacity=".14"', B = 'fill="var(--card-background-color,#0e182e)"', D = 'fill="currentColor" stroke="none"';
  const wrap = (x) => `<svg viewBox="2.5 2.5 43 43" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${x}</g></svg>`;
  const solid = (tag) => `<${tag} ${B}/><${tag} ${T}/>`, dots = (xs, y, r) => xs.map((x) => `<circle cx="${x}" cy="${y}" r="${r}" ${D}/>`).join("");
  const above = (bot, busy) => {
    const flat = bot === "flat", cams = bot === "cams", y = flat ? 31 : 25.5, r = flat ? 4.6 : 7;
    return `<circle cx="24" cy="24" r="19.5" ${T}/><path d="${cams ? "M9.4 17.2A16 16 0 0 1 16.4 9.9M31.6 9.9A16 16 0 0 1 38.6 17.2" : "M9.4 17.2A16 16 0 0 1 38.6 17.2"}" opacity=".55"/>`
      + (flat ? dots([24], 8.6, 1.7) : dots([18.5, 24, 29.5], 13.6, 1.35)) + (cams ? dots([20.8, 27.2], 8.2, 1.7) : "") + (bot === "tower" ? '<path d="M5.2 28.5H17.4M30.6 28.5H42.8" opacity=".45"/>' : "")
      + `<circle cx="24" cy="${y}" r="${r}"${flat && !busy ? ' opacity=".6"' : ""}/>` + (busy ? `<path class="sweep" style="transform-origin:24px ${y}px" d="M24 ${y}v${1 - r}" stroke-width="2"/>` : flat ? "" : dots([24], y, 1.7));
  };
  const docks = {
    station: `<path d="M14 5.5h20a6.5 6.5 0 0 1 6.5 6.5v31h-33V12A6.5 6.5 0 0 1 14 5.5z" ${T}/><path d="M7.5 14.5h33" opacity=".5"/><path d="M12 43V34.5a4 4 0 0 1 4-4h16a4 4 0 0 1 4 4V43" opacity=".7"/><path d="M22 22.5h4" stroke-width="2.2"/>`,
    bin: `<rect x="11.5" y="6.5" width="12" height="30" rx="5" ${T}/><rect x="24.5" y="6.5" width="12" height="30" rx="5" ${T}/><path d="M11.5 14h12M24.5 14h12" opacity=".5"/><path d="M7 43l2.6-6.5h28.8L41 43z" ${T}/>`,
    plate: `<path d="M12.5 26.5V20a4.5 4.5 0 0 1 4.5-4.5h14a4.5 4.5 0 0 1 4.5 4.5v6.5" ${T}/><path d="M4 36h40" opacity=".6"/>`,
  };
  const at = { station: [27, 36.3, 6.7, 3], bin: [32, 34.8, 8.2, 3.4], plate: [38, 26.8, 9.2, 4] }; // the parked robot's width, top, height and corner
  const home = (bot, dock) => {
    const [w, y, h, r] = at[dock], m = y + h / 2 + 0.1;
    return docks[dock] + (bot === "flat" ? "" : `<path d="M19 ${y}v-1.3a1.8 1.8 0 0 1 1.8-1.8h6.4a1.8 1.8 0 0 1 1.8 1.8v1.3" ${B}/>`) + solid(`rect x="${24 - w / 2}" y="${y}" width="${w}" height="${h}" rx="${r}"`)
      + (bot === "cams" ? dots([20.8, 27.2], m, 1.5) : bot === "flat" ? `<path d="M22.6 ${m}h2.8" stroke-width="2"/>` : `<path d="M${24 - w / 2 + 4.5} ${m + 0.3}h${w - 9}" opacity=".5"/>`);
  };
  /* for the floorplan: the same drawing from above, with the robot's middle at 0,0, its radius 1 and the wall above it */
  const back = { station: 1.84, bin: 1.84, plate: 1.63 }; // from the robot's middle to the back of the dock
  const G = 'fill="var(--gr)"', on = (tag) => `<${tag} ${G}/><${tag} fill="currentColor" fill-opacity=".2"/>`;
  const over = {
    station: on('rect x="7.5" y="23.5" width="33" height="19.5" rx="4"') + '<path d="M24 23.5V43" opacity=".45"/>', // two lids, side by side
    bin: on('rect x="8.5" y="29" width="31" height="14" rx="5"') + '<circle cx="17" cy="36" r="4.1"/><circle cx="31" cy="36" r="4.1"/>',
    plate: on('rect x="14" y="31.5" width="20" height="8.5" rx="3"') + '<path d="M21 35.8h6" opacity=".6"/>',
  };
  const small = (bot) => `<g transform="translate(24 17.3) scale(.72) translate(-24 -24)" stroke-width="2.35"><circle cx="24" cy="24" r="19.5" ${G}/>${above(bot)}</g>`;
  const plan = (bot, dock, parked) => `<g transform="scale(.0714) rotate(${dock ? 180 : 0}) translate(-24 -17.3)" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${dock && !parked ? '<circle cx="24" cy="17.3" r="14" stroke-dasharray="3.4 3.9" opacity=".7"/>' : small(bot)}${dock ? over[dock] : ""}</g>`;
  return { above: (b, busy) => wrap(above(b, busy)), home: (b, d) => wrap(home(b, d)), dock: (d) => wrap(d === "plate" ? docks.plate + '<path d="M24.9 23l-3 4h4.2l-3 4" stroke-width="1.5"/>' : docks[d]), plan, back };
})();
const rbMdi = (n) => `<ha-icon icon="mdi:${n}"></ha-icon>`;
const RB_ROOM_ICONS = [[/kitchen/, "countertop-outline"], [/living|lounge|sitting|snug/, "sofa-outline"], [/play|nursery/, "toy-brick-outline"], [/dining/, "silverware-fork-knife"], [/ensuite|en suite|bath|shower/, "shower"], [/loo\b|toilet|\bwc\b|cloak/, "toilet"], [/porch|entrance|entry/, "door"], [/landing|stair/, "stairs"], [/hall|corridor/, "coat-rack"], [/utility|laundry/, "washing-machine"], [/office|study/, "desk"], [/gym/, "dumbbell"], [/garage/, "garage"], [/bed|master|guest|room/, "bed-outline"]];
const rbRoomIcon = (name) => rbMdi((RB_ROOM_ICONS.find(([re]) => re.test(name.toLowerCase())) || [0, "floor-plan"])[1]);
const rbEsc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const rbCap = (s) => (s ? s[0].toUpperCase() + s.slice(1).replace(/_/g, " ") : "");
const rbJoin = (a) => (a.length > 2 ? `${a.length} rooms` : a.join(" and "));
const rbBad = (s) => !s || s.state === "unavailable" || s.state === "unknown";
const rbSet = (el, html) => { if (el._h !== html) { el._h = html; el.innerHTML = html; return true; } return false; };
// Brings what is on screen in line with new HTML, and keeps every element that is still in it, so a button can glide to its new size
function rbMorph(a, b) {
  const key = (n) => n.dataset?.a, old = [...a.childNodes], keep = new Map();
  for (const n of b.childNodes) {
    const k = key(n), i = old.findIndex((m) => m.nodeName === n.nodeName && key(m) === k);
    if (i >= 0) keep.set(n, old.splice(i, 1)[0]);
  }
  for (const m of old) m.remove();
  let at = a.firstChild;
  for (const n of [...b.childNodes]) {
    let m = keep.get(n);
    if (!m) { a.insertBefore(n, at); continue; }
    if (m === at) at = at.nextSibling; else a.insertBefore(m, at);
    if (m.nodeType !== 1) { if (m.data !== n.data) m.data = n.data; continue; }
    if (m.localName === "svg" || m.localName === "ha-icon") { if (m.localName === "svg" ? m.outerHTML !== n.outerHTML : m.getAttribute("icon") !== n.getAttribute("icon")) m.replaceWith(n); continue; }
    if (m.classList.contains("btn")) for (const c of ["lit", "no"]) if (m.classList.contains(c)) n.classList.add(c); // a press that is still being shown
    for (const { name } of [...m.attributes]) if (!n.hasAttribute(name)) m.removeAttribute(name);
    for (const { name, value } of n.attributes) if (m.getAttribute(name) !== value) m.setAttribute(name, value);
    rbMorph(m, n);
  }
}
const RB_GLIDE = { duration: 200, easing: "cubic-bezier(.2,.7,.3,1)" }; // every change of size
const rbStill = () => matchMedia("(prefers-reduced-motion:reduce)").matches;
// the same for buttons: one whose words change glides to its new width
function rbPatch(el, html) {
  if (el._h === html) return;
  el._h = html; if (!el.firstChild) { el.innerHTML = html; return; }
  const was = [...el.querySelectorAll(".btn.w:not(.go)")].filter((b) => !b.closest(".eq")).map((b) => [b, b.offsetWidth, b.textContent]);
  const t = document.createElement("template"); t.innerHTML = html; rbMorph(el, t.content);
  for (const [b, from, text] of was) {
    if (!b.isConnected || b.textContent === text) continue;
    b._glide?.cancel(); const to = b.offsetWidth;
    if (from && to && from !== to && !rbStill()) b._glide = b.animate([{ width: `${from}px`, overflow: "hidden" }, { width: `${to}px`, overflow: "hidden" }], RB_GLIDE);
  }
}
const rbNorm = (s) => String(s).toLowerCase().replace(/['’]s\b/g, "").replace(/[^a-z0-9]+/g, " ").trim();
// other names people give a room, for matching the robot's rooms to the plan's
const RB_ALIAS = { loo: ["toilet", "wc", "cloakroom"], living: ["lounge", "sitting"], hall: ["hallway", "corridor"], master: ["main bedroom"], utility: ["laundry"], playroom: ["play room"], ensuite: ["en suite"], porch: ["entrance", "entry", "vestibule"], landing: ["hall", "hallway"], guest: ["spare"] };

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
    const pre = this.id.split(".")[1] + "_", ix = { model: `${h.devices?.[dev]?.model || ""} ${this.a.friendly_name || ""} ${this.id.replace(/_/g, " ")}` };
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
  // which drawing fits this robot and its dock
  get art() { const m = this.ix.model; return { bot: /saros|curv|slim/i.test(m) ? "flat" : /maxv/i.test(m) ? "cams" : "tower", dock: this.eid("switch.mop_washing", "switch.mop_drying") ? "station" : this.eid("switch.dust_emptying") ? "bin" : "plate" }; }
  get home() { return ["docked", "washing"].includes(this.phase); }
  // the big icon: [html, classes]
  icon() {
    const { bot, dock } = this.art, p = this.phase, bad = (!!this.fault && p !== "starting") || p === "offline", busy = p === "cleaning" || p === "starting";
    return [this.home ? RB_ART.home(bot, dock) : RB_ART.above(bot, p === "cleaning"), bad ? "bad" : this.home ? "home" + (p === "docked" && this.battery != null && this.battery < 100 ? " pulse" : "") : busy || p === "returning" ? "busy" : p === "paused" ? "bad" : ""];
  }
  get offline() { return rbBad(this.st); }
  get running() { return this.s("binary_sensor.in_cleaning", "binary_sensor.cleaning")?.state === "on"; }
  // cleaning, paused, returning, error, washing (back at the dock in the middle of a job), docked, idle, offline
  // plus "starting" between a command and Home Assistant noticing, which can take half a minute
  get phase() {
    const p = this._phase(), q = RB_SENT.get(this.id); if (!q) return p;
    const rest = p === "docked" || p === "idle", age = Date.now() - q.at;
    if (q.what === "clean") { if (rest && age < RB_WAIT) return "starting"; }
    else if ((rest && q.early && age < 20000) || (["cleaning", "paused", "error"].includes(p) && age < 20000)) return "returning";
    RB_SENT.delete(this.id); return p;
  }
  _phase() {
    if (this.offline) return "offline";
    const s = this.st.state;
    if (s === "docked") return this.running ? "washing" : "docked";
    return ["cleaning", "paused", "returning", "error"].includes(s) ? s : "idle";
  }
  get out() { return ["starting", "cleaning", "paused", "returning", "error", "washing"].includes(this.phase); }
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
    if (f && p !== "starting") return [[f, true], ...(this.out && this.room ? [[this.room]] : [])];
    if (p === "cleaning") return [...(this.room ? [[this.room]] : [["Cleaning"]]), ...n.map((x) => [x])];
    if (p === "paused") return [["Paused", true], ...(this.room ? [[this.room]] : []), ...n.map((x) => [x])];
    if (p === "starting") return [["Starting"]];
    if (p === "returning") return [["Going back to the dock"]];
    const s = this.s("sensor.status"), b = this.battery, busy = s && /empty|wash|mop|dry|updat/.test(s.state);
    const first = busy ? this.fmt(s) : this.s("binary_sensor.mop_drying_status", "binary_sensor.dock_mop_drying")?.state === "on" ? "Drying the mop" : p === "idle" ? "Stopped, off the dock" : b != null && b < 100 ? "Charging" : "Docked";
    return [[first], ...(b != null ? [[`${Math.round(b)}%`]] : []), ...(this.due.length ? [["Service due", true]] : [])];
  }
  statusHtml() { return this.status().map(([t, w]) => (w ? `<em>${rbEsc(t)}</em>` : rbEsc(t))).join(" · "); }
  call(domain, service, data, target) { return this.hass.callService(domain, service, data, { entity_id: target || this.id }); }

  // the buttons follow the command straight away, and Home Assistant is asked to look sooner than its usual 30 seconds
  sent(what) {
    const early = this.phase === "starting";
    if (what === "clean" || what === "dock") RB_SENT.set(this.id, { what, at: Date.now(), early }); else if (what !== "find") RB_SENT.delete(this.id);
    const tell = () => window.dispatchEvent(new CustomEvent("roborock-sent", { detail: this.id })); tell();
    [2000, 5000, 10000, 20000].forEach((t) => setTimeout(() => this.look(), t)); [20100, RB_WAIT + 100].forEach((t) => setTimeout(tell, t));
  }
  look() { return Promise.resolve(this.hass.callService("homeassistant", "update_entity", { entity_id: this.id })).catch(() => {}); }
  act(a) {
    const [svc, what] = { pause: ["pause", "pause"], resume: ["start", "resume"], dock: ["return_to_base", "dock"], find: ["locate", "find"] }[a];
    return this.call("vacuum", svc, {}).then(() => { if (what !== "find") this.sent(what); });
  }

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
    const rooms = cur ? Object.entries(cur.rooms || {}).map(([id, name]) => ({ id: +id, name })) : [];
    if (rooms.length) try { localStorage.setItem(this._roomKey, JSON.stringify(rooms)); } catch {}
    return rooms;
  }
  // the rooms from last time, so a card can open at its full size
  get _roomKey() { return `rb-rooms-${this.id}|${this.s("select.selected_map")?.state || ""}`; }
  get lastRooms() { try { return JSON.parse(localStorage.getItem(this._roomKey)); } catch { return null; } }
  get mapImage() {
    const im = this.ix.images || [], sel = this.s("select.selected_map")?.state, end = sel && rbNorm(sel).replace(/ /g, "_");
    return (end && im.find((e) => e.endsWith("_" + end))) || (im.length === 1 ? im[0] : null);
  }
  // The robot can list a room under a number that its own map doesn't use. A clean needs the number on the map, which is found when the
  // map is lined up with the plan, and kept with the list of rooms it was found for: { list, to: { "listed number": number on the map } }
  numbers(add) {
    const k = `rb-seg-${this.id}|${this.s("select.selected_map")?.state || ""}`;
    if (add) { try { localStorage.setItem(k, JSON.stringify(add)); } catch {} return add; }
    try { return JSON.parse(localStorage.getItem(k)); } catch { return null; }
  }
  start(ids, twice, all) {
    const to = this.numbers()?.to || {}, real = (l) => [...new Set(l.map((i) => to[i] ?? i))];
    const repeat = twice ? 2 : 1, at = Date.now();
    const go = !ids.length && !twice ? this.call("vacuum", "start", {}) : this.call("vacuum", "send_command", { command: "app_segment_clean", params: [{ segments: real(ids.length ? ids : all.map((r) => r.id)), repeat }] });
    return go.then(() => { try { localStorage.setItem(`rb-job-${this.id}`, JSON.stringify({ at, ids })); } catch {} this.sent("clean"); });
  }
  // rooms this browser asked for, if the clean under way is that one
  job() {
    const s = this.s("binary_sensor.in_cleaning", "binary_sensor.cleaning");
    if (!this.out || !s) return [];
    try { const j = JSON.parse(localStorage.getItem(`rb-job-${this.id}`)); return j && (this.phase === "starting" || Math.abs(new Date(s.last_changed) - j.at) < 180000) ? j.ids : []; } catch { return []; }
  }
}

const rbPlan = (url) => { if (!RB_PLANS.has(url)) RB_PLANS.set(url, fetch(url).then((r) => { if (!r.ok) throw 0; return r.json(); }).catch(() => { RB_PLANS.delete(url); return null; })); return RB_PLANS.get(url); };

const RB_CSS = `
  :host{display:block;color:var(--primary-text-color);font-size:14px;line-height:20px;-webkit-tap-highlight-color:transparent;
    --l:var(--divider-color,#ffffff22);--m:var(--secondary-text-color);--p:var(--primary-color);--w:var(--warning-color,#ffa600);--g:var(--success-color,#34d399);--e:var(--error-color,#f04c5a);--t:var(--primary-text-color)}
  *{box-sizing:border-box}[hidden]{display:none!important}svg{display:block}em{font-style:normal;color:var(--w)}
  button{font:inherit;color:inherit;margin:0;cursor:pointer;touch-action:manipulation}button:disabled{opacity:.4;cursor:default}
  button:focus-visible,.top:focus-visible{outline:2px solid var(--p);outline-offset:2px}
  .btn{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:8px;height:34px;min-width:34px;padding:0;flex:none;border-radius:10px;border:1px solid var(--l);background:color-mix(in srgb,var(--t) 5%,transparent);font-size:12px;white-space:nowrap;--c:var(--p)}
  .btn::after{content:"";position:absolute;inset:-6px -4px}
  .btn::before{content:"";position:absolute;inset:-1px;border-radius:inherit;border:1px solid color-mix(in srgb,var(--c) 55%,transparent);background:color-mix(in srgb,var(--c) 12%,transparent);opacity:0;pointer-events:none;transition:opacity .4s}.btn.lit::before,.btn.no::before{opacity:1;transition-duration:.08s}.btn.no{--c:var(--e)}
  .btn.w{padding:0 12px}.btn svg{width:15px;height:15px;flex:none}ha-icon{display:inline-flex;flex:none;width:15px;height:15px;--mdc-icon-size:15px}
  .btn.on{border-color:color-mix(in srgb,var(--p) 55%,transparent);background:color-mix(in srgb,var(--p) 12%,transparent)}
  .btn.q{border:0;background:none;color:var(--m)}.btn.q svg{width:20px;height:20px}
  .top{display:flex;align-items:center;gap:10px;cursor:pointer}
  .bot{position:relative;display:block;width:38px;height:38px;flex:none;color:var(--m)}.bot svg{position:relative;width:100%;height:100%}.bot.busy{color:var(--p)}.bot.bad{color:var(--w)}.bot.home{color:var(--g)}
  .bot.home::before{content:"";position:absolute;inset:-9px;border-radius:50%;pointer-events:none;opacity:.38;background:radial-gradient(closest-side,color-mix(in srgb,var(--g) 60%,transparent),transparent)}
  .bot.pulse::before,.halo.pulse{animation:rb-br 3.2s ease-in-out infinite}@keyframes rb-br{0%,100%{opacity:.12}50%{opacity:.75}}.sweep{animation:rb-sw 3.5s linear infinite}@keyframes rb-sw{to{transform:rotate(360deg)}}
  @media(prefers-reduced-motion:reduce){.bot.pulse::before,.halo.pulse,.sweep{animation:none}}
  .tx{flex:1;min-width:0}.tx b,.tx span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .tx b{font-weight:500;font-size:var(--card-primary-font-size,14px);line-height:var(--card-primary-line-height,20px)}
  .tx span{font-size:var(--card-secondary-font-size,12px);line-height:var(--card-secondary-line-height,18px);color:var(--m);font-variant-numeric:tabular-nums}
  .mq{display:inline-block;font-style:normal}.scroll{-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 16px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 16px),transparent)}.tx .scroll{text-overflow:clip}.scroll>.mq{animation:rb-mq var(--dt) ease-in-out infinite}
  @keyframes rb-mq{0%,20%{transform:none}50%,70%{transform:translateX(var(--d))}100%{transform:none}}
  @media(prefers-reduced-motion:reduce){.scroll>.mq{animation:none}.scroll{-webkit-mask-image:none;mask-image:none}.btn::before,.bar i{transition:none}}
  .row{display:flex;gap:8px;align-items:center}.gap{flex:1}
  .bar{height:2px;border-radius:2px;background:color-mix(in srgb,var(--t) 10%,transparent);overflow:hidden}.bar i{display:block;height:100%;background:var(--p);transform-origin:0 50%;transition:transform .4s}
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
  if (h && to && Math.abs(h - to) > 1 && !rbStill()) el._grow = el.animate([{ height: `${h}px`, overflow: "hidden" }, { height: `${to}px`, overflow: "hidden" }], RB_GLIDE);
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
    this._cfg = c; this._rooms = null; this._first = true; this._sel = []; this._disarm();
    if (!this.shadowRoot) this._build();
    this._panel?.remove(); this._panel = null;
    this._update(true);
  }
  set hass(h) { this._hass = h; if (this._panel) this._panel.hass = h; if (this._layer) this._layer.hass = h; this._update(); }
  connectedCallback() {
    this._onHide = () => { if (document.hidden && this._armed) { this._disarm(); this._buttons(); } };
    document.addEventListener("visibilitychange", this._onHide);
    this._onSent = (e) => { if (e.detail === this._cfg?.entity) this._update(true); }; window.addEventListener("roborock-sent", this._onSent);
    this._ro = new ResizeObserver(() => { rbDrift(this._el.name, this._el.sub); this._fade(); }); this._ro.observe(this._el.top);
    this._warm = setTimeout(() => { if (this._cfg?.plan) rbPlan(this._cfg.plan); }, 1500); // so the popup has it at once
    this._update(true);
  }
  disconnectedCallback() { clearTimeout(this._warm); document.removeEventListener("visibilitychange", this._onHide); window.removeEventListener("roborock-sent", this._onSent); this._ro?.disconnect(); this._disarm(); this._sel = []; this._view = false; this._tell(); }

  // A floorplan card that holds this one calls this each time it has drawn its plan. The robot then shows on that plan.
  onFloorplan(root, plan) {
    if (!this._layer) { this._layer = document.createElement("roborock-layer"); this._layer.onOpen = () => this._open(); }
    const { entity, plan: url, rooms, align, path, path_width } = this._cfg;
    this._layer.setConfig({ entity, plan: url, rooms, align, path, path_width }); this._layer.mount(root, plan); if (this._hass) this._layer.hass = this._hass;
    if (this._R) this._buttons(); this._tell();
  }
  _tell() { this._layer?.show(!!this._view, this._sel); }

  _build() {
    this.attachShadow({ mode: "open" }).innerHTML = `<style>${RB_CSS}
      ha-card{display:block;position:relative;overflow:hidden;transition:none}
      .in{padding:8px 10px;container-type:inline-size}@container(max-width:280px){.u{display:none}}
      :host([inside]){--g:color-mix(in srgb,var(--success-color,#4caf50) 70%,var(--secondary-text-color))}
      :host([inside]) ha-card{border:0;border-top:1px solid var(--l);border-radius:0;background:none;box-shadow:none;backdrop-filter:none}
      :host([inside]) .in{padding:10px 16px}:host([inside]) .rooms{padding:6px 16px 12px}:host([inside]) .edge{top:0;bottom:auto}
      .rooms{display:flex;gap:8px;width:0;min-width:100%;margin-top:-6px;padding:6px 10px 10px;overflow-x:auto;scrollbar-width:none;overscroll-behavior-x:contain}.rooms::-webkit-scrollbar{display:none}
      .rooms.more{-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 26px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 26px),transparent)}
      .edge{position:absolute;left:0;right:0;bottom:0;border-radius:0}
      .ask{--c:var(--ok)}.arm{color:var(--ok);border-color:color-mix(in srgb,var(--ok) 55%,transparent)}.arm .f{position:absolute;inset:0;overflow:hidden;border-radius:9px}.arm .f i{position:absolute;left:0;right:0;bottom:0;height:2px;background:var(--ok);transform-origin:0 50%;animation:arm ${RB_ARM}ms linear both}
      :host{--ok:var(--success-color,#34d399)}.btn.set{border-color:color-mix(in srgb,var(--ok) 45%,transparent);background:color-mix(in srgb,var(--ok) 10%,transparent)}.ask.arm{background:color-mix(in srgb,var(--ok) 20%,transparent)}.tx span em.go{color:var(--ok)}
      @keyframes arm{to{transform:scaleX(0)}}.rooms i{width:84px}.ask{min-width:86px}
      roborock-panel{border-top:1px solid var(--l)}
    </style><ha-card><div class="in"><div class="top" tabindex="0" role="button" aria-label="Open robot controls"><span class="bot"></span><div class="tx"><b></b><span></span></div><div class="row act"></div></div></div><div class="rooms" hidden></div><div class="bar edge" hidden><i></i></div></ha-card>`;
    const $ = (s) => this.shadowRoot.querySelector(s);
    this._el = { bot: $(".bot"), card: $("ha-card"), top: $(".top"), name: $("b"), sub: $(".tx span"), act: $(".act"), rooms: $(".rooms"), edge: $(".edge"), fill: $(".edge i") };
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
    if (this._sel.length && p !== "docked" && p !== "idle") { this._sel = []; this._tell(); }
    this._wasPhase = p;
    const nm = this._cfg.name || R.name; rbLine(E.name, rbEsc(nm));
    this._line();
    const [art, look] = R.icon(); rbSet(E.bot, art); E.bot.className = `bot ${look}`;
    if (this._cfg.show_rooms) this._rooms ??= R.lastRooms;
    this._buttons(); this._first = false;
    const pc = R.progress; E.edge.hidden = pc == null; if (pc != null) E.fill.style.transform = `scaleX(${Math.min(100, pc) / 100})`;
    if (this._cfg.show_rooms && !R.offline) this._loadRooms();
  }
  _buttons() {
    const R = this._R, p = R.phase, E = this._el;
    const fill = '<span class="f"><i></i></span>', asked = this._armed?.key, dock = rbBtn("dock", "", RB_IC.home, "Back to dock");
    let h = "";
    const n = this._sel.length, view = this._layer && p !== "offline" ? rbBtn("view", this._view ? "on" : "", rbMdi("map-marker-path"), this._view ? "Hide the path" : "Show the path") : "";
    if (p === "docked" || p === "idle") h = rbBtn("clean", "w ask" + (asked ? " arm" : n ? " set" : ""), asked ? `${RB_IC.check}Confirm${fill}` : `${RB_IC.play}<span>Clean${n ? ` ${n}<span class="u"> room${n > 1 ? "s" : ""}</span>` : ""}</span>`) + (p === "idle" ? dock : "");
    else if (p === "cleaning" || p === "starting") h = rbBtn("pause", "on", RB_IC.pause, "Pause") + dock;
    else if (p === "returning") h = rbBtn("pause", "", RB_IC.pause, "Pause") + rbBtn("dock", "on", RB_IC.home, "Going back to the dock");
    else if (p !== "offline") h = (p === "error" ? rbBtn("find", "", RB_IC.find, "Find it") : "") + rbBtn("resume", "", RB_IC.play, "Resume") + dock;
    this._focusKeep(() => rbPatch(E.act, h + view)); E.act.querySelector("[data-a=view]")?.setAttribute("aria-pressed", String(!!this._view));
    const list = (this._rooms || []).filter((r) => this._cfg.show_rooms === true || (this._cfg.show_rooms || []).some((n) => rbNorm(r.name).includes(rbNorm(n))));
    const wait = this._cfg.show_rooms && !this._rooms; // before the first list ever arrives, the row holds its place
    const show = !!(this._cfg.show_rooms && (wait || list.length) && (p === "docked" || p === "idle"));
    if (E.rooms.hidden === show) { if (this._first) E.rooms.hidden = !show; else rbSmooth(E.card, () => { E.rooms.hidden = !show; }); }
    this._focusKeep(() => rbPatch(E.rooms, wait ? '<i class="btn"></i>'.repeat(3) : list.map((r) => rbBtn(`room:${r.id}`, "w" + (this._sel.includes(r.id) ? " on" : ""), rbRoomIcon(r.name) + rbEsc(r.name))).join("")));
    E.rooms.querySelectorAll("[data-a]").forEach((b) => b.setAttribute("aria-pressed", String(this._sel.includes(+b.dataset.a.slice(5)))));
    this._fade();
  }
  async _loadRooms() {
    const sel = this._R.s("select.selected_map")?.state;
    if (this._rooms?.length && this._roomsFor === sel) return;
    let r = await this._R.rooms(); if (!r.length && this._rooms?.length && [undefined, sel].includes(this._roomsFor)) r = this._rooms; // no answer: the rooms from last time will do
    if (this._roomsFor !== undefined && this._roomsFor !== sel) { this._sel = []; this._tell(); } this._roomsFor = sel; this._keepPicks(this._rooms, r); this._rooms = r; this._line(); this._buttons();
  }
  _keepPicks(was, now) {
    const keep = this._sel.filter((id) => now.some((r) => r.id === id && r.name === was?.find((x) => x.id === id)?.name));
    if (keep.length !== this._sel.length) { this._sel = keep; this._disarm(); this._tell(); }
  }
  // the line under the name says what a second tap will do
  _line() {
    const list = this._sel.map((id) => this._rooms?.find((r) => r.id === id)?.name).filter(Boolean), names = rbJoin(list);
    rbLine(this._el.sub, this._armed ? `<em class="go">Tap again to clean ${rbEsc(names || "the whole floor")}</em>` : names ? rbEsc(list.join(", ")) : this._R.statusHtml());
  }
  // Clean needs a second tap before its line runs out. Without one, nothing is sent and the picked rooms stay picked.
  _disarm() { clearTimeout(this._armT); this._armed = null; }
  _arm(key) {
    this._disarm(); this._armed = { key, at: Date.now() };
    this._armT = setTimeout(() => { this._disarm(); this._line(); this._buttons(); }, RB_ARM);
    this._line(); this._buttons();
  }
  _tap(a) {
    const R = this._R;
    if (a === "view") { this._view = !this._view; this._buttons(); this._tell(); }
    else if (a.startsWith("room:")) { // picks a room, or takes it off again
      const id = +a.slice(5); this._sel = this._sel.includes(id) ? this._sel.filter((x) => x !== id) : [...this._sel, id];
      this._disarm(); this._line(); this._buttons(); this._tell();
    } else if (a === "clean") {
      if (!this._armed) return this._arm(a);
      if (Date.now() - this._armed.at < 350) return; // a double tap by accident is not a yes
      const ids = this._sel; this._sel = []; this._disarm(); this._line(); this._buttons(); this._tell();
      this._do(a, R.start(ids, false, [])).then((ok) => { if (!ok && !this._sel.length && ["docked", "idle"].includes(this._R.phase)) { this._sel = ids; this._line(); this._buttons(); this._tell(); } });
    } else this._do(a, R.act(a), a === "pause" ? 1500 : RB_HOLD);
  }
  _open() {
    const { type, show_rooms, popup, grid_options, layout_options, view_layout, visibility, ...cfg } = this._cfg, content = { ...cfg, type: "custom:roborock-panel" };
    if (customElements.get("browser-mod-popup") || window.browser_mod) {
      this.dispatchEvent(new CustomEvent("ll-custom", { bubbles: true, composed: true, detail: { browser_mod: { service: "browser_mod.popup", data: { tag: "roborock", dismissable: true, initial_style: "wide", popup_styles: [{ style: "wide", styles: RB_WIDE }], content, ...(popup || {}) } } } }));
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
// the dock is drawn half see-through, so its colour depends on what is under it: a room, the path, a wall or nothing
const RB_DOCK_RGB = new Set([...RB_ROOM_RGB, [147,194,238], [93,109,126], [100,196,254], [32,115,185], [19,87,148], [102,254,218]].flatMap((c) => { const m = [102, 254, 218].map((v, i) => Math.round((v * 127 + c[i] * 128) / 255)), o = []; for (let i = 0; i < 27; i++) o.push(((m[0] + (i % 3) - 1) << 16) | ((m[1] + (Math.floor(i / 3) % 3) - 1) << 8) | (m[2] + Math.floor(i / 9) - 1)); return o; }));
const RB_FLOOR = new Set(RB_ROOM_RGB.map((_, i) => rbRoomKey(i + 1)));
const rbNear = (d, i, r, g, b, t) => Math.abs(d[i] - r) <= t && Math.abs(d[i + 1] - g) <= t && Math.abs(d[i + 2] - b) <= t;
const rbInside = (x, y, pts) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [a, b] = pts[i], [p, q] = pts[j]; if (b > y !== q > y && x < ((p - a) * (y - b)) / (q - b) + a) c = !c; } return c; };
const rbCentre = (pts) => { let A = 0, X = 0, Y = 0; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const k = pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1]; A += k; X += (pts[j][0] + pts[i][0]) * k; Y += (pts[j][1] + pts[i][1]) * k; } return [X / (3 * A), Y / (3 * A), Math.abs(A / 2)]; };

const rbShape = (b) => { const l = (p) => `M${p.map((q) => q.join()).join("L")}Z`; return b.pts ? [b.pts, ...(b.holes || [])].map(l).join("") : l([[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]]); };
// the plan as a grid: which room each spot is in, where the walls are, and how far the nearest wall face is
const RB_GRID = new WeakMap();
// the robot's middle can't get nearer to a wall than half its width (17 cm; plan units are cm), less a little for error
const RB_HALF = 15, RB_TIGHT = 0.8;
function rbGrid(plan) {
  let G = RB_GRID.get(plan); if (G) return G;
  const n = (plan.walls.match(/-?\d+(\.\d+)?/g) || []).map(Number), xs = n.filter((_, i) => i % 2 === 0), ys = n.filter((_, i) => i % 2);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), x1 = Math.max(...xs), y1 = Math.max(...ys), c = Math.max(x1 - x0, y1 - y0) / 320, w = Math.ceil((x1 - x0) / c) + 16, h = Math.ceil((y1 - y0) / c) + 16, ox = x0 - 8 * c, oy = y0 - 8 * c;
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const cx = cv.getContext("2d", { willReadFrequently: true }); cx.setTransform(1 / c, 0, 0, 1 / c, -ox / c, -oy / c); cx.fill(new Path2D(plan.walls), "evenodd");
  const px = cx.getImageData(0, 0, w, h).data, room = new Uint8Array(w * h), wall = new Uint8Array(w * h), far = new Float32Array(w * h).fill(99), edge = new Float32Array(w * h).fill(99);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; wall[i] = px[i * 4 + 3] > 110 ? 1 : 0;
    room[i] = plan.rooms.findIndex((r) => rbInside(ox + (x + 0.5) * c, oy + (y + 0.5) * c, r.pts)) + 1;
  }
  // only faces that look into a room count: the robot never sees the outside of the house
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (wall[i] && [i - 1, i + 1, i - w, i + w].some((j) => !wall[j] && room[j])) far[i] = edge[i] = 0; }
  // so do the fronts of units and furniture, which the robot sees as walls
  const unit = new Uint8Array(w * h);
  if (plan.furniture) { cx.setTransform(1, 0, 0, 1, 0, 0); cx.clearRect(0, 0, w, h); cx.setTransform(1 / c, 0, 0, 1 / c, -ox / c, -oy / c); for (const b of plan.furniture) cx.fill(new Path2D(rbShape(b)), "evenodd");
    const q = cx.getImageData(0, 0, w, h).data, u = (i) => q[i * 4 + 3] > 110; for (let i = 0; i < unit.length; i++) unit[i] = u(i) ? 1 : 0; for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (u(i) && [i - 1, i + 1, i - w, i + w].some((j) => !u(j) && !wall[j] && room[j])) far[i] = 0; } }
  const D = Math.SQRT2;
  for (const f of [far, edge]) {
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; f[i] = Math.min(f[i], f[i - 1] + 1, f[i - w] + 1, f[i - w - 1] + D, f[i - w + 1] + D); }
    for (let y = h - 2; y > 0; y--) for (let x = w - 2; x > 0; x--) { const i = y * w + x; f[i] = Math.min(f[i], f[i + 1] + 1, f[i + w] + 1, f[i + w + 1] + D, f[i + w - 1] + D); }
  }
  G = { c, w, h, ox, oy, room, wall, far, edge, unit }; RB_GRID.set(plan, G); return G;
}

/*
 * Finds how the robot's map lies on the plan. Three things have to agree: each coloured room lies
 * in its own room, the walls the robot saw lie on wall faces, and its path never goes through a wall.
 * Rooms alone can't settle it, because furniture makes the robot's rooms smaller than the real ones.
 * t = [a, b, c, d, e, f], as in an SVG matrix, from map pixels to plan units.
 * Where the rooms lie in one line, a plan can have one room drawn longer than it is, which no single
 * stretch puts right. Then t.k = { ax, p: [[at, shift], ...] } also moves each doorway to its own place
 * along that line: x (ax 0) or y (ax 1), with everything between two doorways stretched evenly.
 */
const rbShift = (k, v) => {
  const p = k.p, n = p.length - 1; if (v <= p[0][0]) return v + p[0][1]; if (v >= p[n][0]) return v + p[n][1];
  let i = 1; while (v > p[i][0]) i++; const [a, s] = p[i - 1], [b, e] = p[i]; return v + s + ((e - s) * (v - a)) / (b - a);
};
const rbPut = (t, x, y) => { const q = [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]]; if (t.k) q[t.k.ax] = rbShift(t.k, q[t.k.ax]); return q; };
// Where the robot can be: the rooms, with the walls and doorways between them. The outside walls and all beyond them are not.
function rbIndoors(plan) {
  const G = rbGrid(plan); if (G.indoors) return G.indoors;
  const n = Math.round(RB_WALL / G.c), grow = (a) => { for (let k = 0; k < n; k++) { const b = a.slice(); for (let i = G.w; i < a.length - G.w; i++) if (!a[i] && (a[i - 1] || a[i + 1] || a[i - G.w] || a[i + G.w])) b[i] = 1; a = b; } return a; };
  const wide = grow(G.room.map((r) => (r ? 1 : 0))), out = grow(wide.map((v) => (v ? 0 : 1))); return (G.indoors = out.map((v, i) => (v && !G.room[i] ? 0 : 1)));
}
// a place on the plan, or the nearest one indoors, for a robot that has lost its place
function rbInto(plan, q) {
  const G = rbGrid(plan), A = rbIndoors(plan), X = (q[0] - G.ox) / G.c, Y = (q[1] - G.oy) / G.c; if (rbIsIn(plan, q)) return q;
  let best = null, bd = 1e9; for (let y = 0; y < G.h; y++) for (let x = 0; x < G.w; x++) if (A[y * G.w + x]) { const d = (x + 0.5 - X) ** 2 + (y + 0.5 - Y) ** 2; if (d < bd) { bd = d; best = [x, y]; } }
  return best ? [G.ox + (best[0] + 0.5) * G.c, G.oy + (best[1] + 0.5) * G.c] : q;
}
const rbIsIn = (plan, [x, y]) => { const G = rbGrid(plan), X = Math.floor((x - G.ox) / G.c), Y = Math.floor((y - G.oy) / G.c); return X >= 0 && Y >= 0 && X < G.w && Y < G.h && !!rbIndoors(plan)[Y * G.w + X]; };
// How much of each room's open floor the path has reached, by plan room id. pts holds plan x, y pairs.
function rbCover(plan, pts) {
  const G = rbGrid(plan), S = 20, cell = new Map(), all = {}, hit = {}, key = (x, y) => Math.floor(x / S) * 1e5 + Math.floor(y / S);
  for (let y = 0; y < G.h; y++) for (let x = 0; x < G.w; x++) {
    const i = y * G.w + x; if (!G.room[i] || G.wall[i] || G.unit[i]) continue;
    const k = key(G.ox + (x + 0.5) * G.c, G.oy + (y + 0.5) * G.c); if (cell.has(k)) continue;
    const id = plan.rooms[G.room[i] - 1].id; cell.set(k, id); all[id] = (all[id] || 0) + 1;
  }
  for (const [x, y] of pts) { const k = key(x, y), id = cell.get(k); if (id != null) { cell.delete(k); hit[id] = (hit[id] || 0) + 1; } }
  return Object.fromEntries(Object.keys(all).map((id) => [id, (hit[id] || 0) / all[id]]));
}
// The path as lines. Roborock paints it one square of its map wide, about 5 cm, so its thickness on screen would follow each plan's size.
// Here it is thinned to its middle, followed from end to end and smoothed. px holds the path's pixels, as y * w + x
function rbTrace(px, w, h) {
  const on = new Uint8Array(w * h); let live = px.filter((j) => { const x = j % w, y = (j - x) / w; return x > 0 && y > 0 && x < w - 1 && y < h - 1; });
  for (const j of live) on[j] = 1;
  const N = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1]; // clockwise from the top
  // how wide it was painted: the most common run of pixels
  const runs = new Map(); for (const j of live) if (!on[j - 1]) { let n = 1; while (on[j + n]) n++; runs.set(n, (runs.get(n) || 0) + 1); }
  const wide = Math.max(1, [...runs].sort((a, b) => b[1] - a[1])[0]?.[0] || 1);
  // Zhang and Suen's thinning
  for (let go = true; go;) {
    go = false;
    for (const k of [0, 1]) {
      const cut = live.filter((j) => {
        let n = 0, turns = 0; for (let i = 0; i < 8; i++) { const v = on[j + N[i]]; n += v; if (!v && on[j + N[(i + 1) % 8]]) turns++; }
        if (n < 2 || n > 6 || turns !== 1) return false;
        const T = on[j + N[0]], R = on[j + N[2]], B = on[j + N[4]], L = on[j + N[6]];
        return k ? !(T && R && L) && !(T && B && L) : !(T && R && B) && !(R && B && L);
      });
      if (cut.length) { go = true; for (const j of cut) on[j] = 0; live = live.filter((j) => on[j]); }
    }
  }
  // what each point joins on to: a corner is left out where two straight steps already make it
  const next = (j) => N.filter((d, i) => on[j + d] && !(i % 2 && (on[j + N[i - 1]] || on[j + N[(i + 1) % 8]]))).map((d) => j + d);
  const to = new Map(live.map((j) => [j, next(j)])), used = new Set(), link = (a, b) => (a < b ? a * 1e8 + b : b * 1e8 + a), lines = [];
  const walk = (a, b) => { const l = [a]; for (;;) { used.add(link(a, b)); l.push(b); const o = to.get(b); if (o.length !== 2) break; const c = o[0] === a ? o[1] : o[0]; if (used.has(link(b, c))) break; a = b; b = c; } return l; };
  for (const [j, o] of to) if (o.length !== 2) for (const q of o) if (!used.has(link(j, q))) lines.push(walk(j, q));
  for (const [j, o] of to) for (const q of o) if (!used.has(link(j, q))) lines.push(walk(j, q)); // closed loops
  const out = [];
  for (const l of lines) {
    const ends = [to.get(l[0]).length, to.get(l[l.length - 1]).length];
    if (l.length < wide * 1.5 && ends.includes(1) && Math.max(...ends) > 2) continue; // a stub left by the thinning
    let p = l.map((j) => [(j % w) + 0.5, Math.floor(j / w) + 0.5]); const n = p.length, m = wide * 1.25, sum = [[0, 0]];
    for (let k = 0; k < 2; k++) { // the steps of the map's squares, evened out. Its ends stay where they are
      sum.length = 1; for (const [x, y] of p) { const q = sum[sum.length - 1]; sum.push([q[0] + x, q[1] + y]); }
      p = p.map((_, i) => { const e = Math.min(Math.round(m), i, n - 1 - i), a = sum[i - e], b = sum[i + e + 1], c = 2 * e + 1; return [(b[0] - a[0]) / c, (b[1] - a[1]) / c]; });
    }
    // points that add nothing go
    const keep = new Uint8Array(n), todo = [[0, n - 1]]; keep[0] = keep[n - 1] = 1;
    while (todo.length) {
      const [a, b] = todo.pop(), [x, y] = p[a], dx = p[b][0] - x, dy = p[b][1] - y, len = Math.hypot(dx, dy); let far = 0.4, at = 0;
      for (let i = a + 1; i < b; i++) { const d = len < 1e-6 ? Math.hypot(p[i][0] - x, p[i][1] - y) : Math.abs(dx * (p[i][1] - y) - dy * (p[i][0] - x)) / len; if (d > far) { far = d; at = i; } }
      if (at) { keep[at] = 1; todo.push([a, at], [at, b]); }
    }
    out.push(p.filter((_, i) => keep[i]));
  }
  return out;
}
const rbTrail = (lines, t, c) => (lines?.length ? `<path class="way" d="${lines.map((l) => "M" + l.map(([x, y]) => rbPut(t, x, y).map((v) => v.toFixed(1)).join(" ")).join("L")).join("")}" fill="none" stroke="var(--p)" stroke-width="${Math.min(10, Math.max(0.25, +c.path_width || 1.25))}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>` : "");
// A robot can "see" floor behind a solid wall, from a reflection or a window, and add it to the room next to it.
// So where a wall cuts a piece off the rest of its room, and the robot has only ever driven in the rest, that piece is left out.
function rbGhost(px, w, h, step) {
  const W = Math.ceil(w / step), H = Math.ceil(h / step), N = W * H, kind = new Uint8Array(N), key = new Int32Array(N), part = new Int32Array(N), parts = [null], skip = new Uint8Array(N), floor = RB_FLOOR; // kind: 1 floor, 2 path, 3 wall
  for (let y = 0, j = 0; y < h; y += step) for (let x = 0; x < w; x += step, j++) {
    const i = (y * w + x) * 4; if (px[i + 3] < 200) continue;
    key[j] = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2];
    // the robot and its dock are drawn over the walls they stand against, so they join nothing up
    kind[j] = rbNear(px, i, 147, 194, 238, 2) ? 2 : rbNear(px, i, 93, 109, 126, 1) || rbNear(px, i, 100, 196, 254, 1) ? 3 : floor.has(key[j]) ? 1 : 0;
  }
  const next = (j) => [j % W ? j - 1 : -1, (j + 1) % W ? j + 1 : -1, j - W, j + W];
  for (let j = 0; j < N; j++) {
    if (part[j] || !kind[j] || kind[j] === 3) continue;
    const P = { path: 0, n: new Map() }, id = parts.push(P) - 1, todo = [j]; part[j] = id;
    while (todo.length) { const q = todo.pop(); if (kind[q] === 2) P.path++; else if (kind[q] === 1) P.n.set(key[q], (P.n.get(key[q]) || 0) + 1); for (const r of next(q)) if (r >= 0 && r < N && kind[r] && kind[r] !== 3 && !part[r]) { part[r] = id; todo.push(r); } }
  }
  const been = new Set(); for (const P of parts) if (P && P.path > 5) for (const [k, n] of P.n) if (n > 20) been.add(k);
  const size = (P) => [...P.n.values()].reduce((a, b) => a + b, 0), all = parts.reduce((k, P) => k + (P ? size(P) : 0), 0);
  // small pieces, such as the floor between two units, are real and stay
  const drop = parts.map((P) => !!P && !P.path && size(P) > all * 0.05 && [...P.n.keys()].every((k) => been.has(k)));
  if (!drop.includes(true)) return skip;
  for (let j = 0; j < N; j++) {
    if (kind[j] !== 3) { if (drop[part[j]]) skip[j] = 1; continue; }
    // a wall goes too when it only borders such a piece
    let good = false, bad = false; for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) { const q = j + b * W + a, p = q >= 0 && q < N ? part[q] : 0; if (p) { if (drop[p]) bad = true; else good = true; } }
    if (bad && !good) skip[j] = 1;
  }
  return skip;
}
// Such a piece can also hang on to its room: the wall in front of it is redrawn after every clean and can lose a bit, or all, of itself.
// So these are the straight cuts worth trying: across the edge of the map, beyond everywhere the robot has driven, along the clearest
// wall there and just past its path. Only a better line-up with the plan can tell which cut, if any, is right.
// A cut is { ax, s, at }: what lies past "at" along x (ax 0) or y (ax 1), on the side s, is left out
const rbPast = (c, x, y) => ((c.ax ? y : x) - c.at) * c.s > 0;
function rbCuts(px, w, h, lost) {
  const step = Math.max(1, Math.round(Math.sqrt((w * h) / 250000))), all = new Map(), been = new Set(), out = [];
  const line = [w, h].map((n) => ({ floor: new Map(), wall: new Uint32Array(n), way: new Uint32Array(n) })); let floor = 0, last = 0, path = 0;
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const i = (y * w + x) * 4; if (px[i + 3] < 200) continue; const at = [x, y];
    if (rbNear(px, i, 147, 194, 238, 2)) { path++; for (const a of [0, 1]) line[a].way[at[a]]++; if (last) been.add(last); continue; }
    if (rbNear(px, i, 93, 109, 126, 1)) { for (const a of [0, 1]) line[a].wall[at[a]]++; continue; }
    const k = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; if (!RB_FLOOR.has(k)) continue;
    last = k; floor++; all.set(k, (all.get(k) || 0) + 1); for (const a of [0, 1]) { const m = line[a].floor; if (!m.has(at[a])) m.set(at[a], new Map()); const q = m.get(at[a]); q.set(k, (q.get(k) || 0) + 1); }
  }
  if (!been.size) return out;
  for (const ax of [0, 1]) for (const s of [-1, 1]) {
    const L = line[ax], end = s < 0 ? 0 : [w, h][ax] - 1; let edge = end, n = 0, mine = 0, other = 0, best = null, bw = 0;
    while ((n += L.way[edge]) <= (lost ? path * 0.08 : 0)) edge -= s;
    // from the outside in, up to the path
    for (let at = end - (s < 0 ? 0 : end % step); s < 0 ? at < edge : at > edge; at -= s * step) {
      for (const [k, n] of L.floor.get(at) || []) if (been.has(k)) mine += n; else other += n;
      if (mine > floor * 0.03 && L.wall[at] >= bw) { bw = L.wall[at]; best = at; }
    }
    if (mine < floor * 0.03 || other > floor * 0.02) continue;
    const near = edge + s * 4 * step, cuts = bw ? [best + s * step] : []; if (!bw || Math.abs(near - best) > 3 * step) cuts.push(near);
    // a cut that takes more than half of a room is going through the room itself
    for (const c of cuts) {
      const off = new Map(); for (const [at, m] of L.floor) if (s < 0 ? at < c : at > c) for (const [k, n] of m) off.set(k, (off.get(k) || 0) + n);
      if ([...off].every(([k, n]) => n < all.get(k) / 2)) out.push({ ax, s, at: c });
    }
  }
  return out;
}
// rooms in one line along the plan: start each doorway where the map changes colour, then nudge them all.
// Here the path also has to keep half a robot's width from the walls, which is what finds the doorways.
function rbBend(near, by, inR, plan, score, nudge) {
  const L = [...by.values()].filter((g) => g.n > 8).map((g) => { const q = g.ids.flatMap((id) => plan.rooms[id - 1].pts), b = [0, 1].map((a) => [Math.min(...q.map((p) => p[a])), Math.max(...q.map((p) => p[a]))]); return { g, b }; });
  for (const ax of [1, 0]) {
    L.sort((p, q) => p.b[ax][0] - q.b[ax][0]);
    const o = 1 - ax, line = L.length > 2 && L.every((r, i) => !i || (r.b[ax][0] > L[i - 1].b[ax][1] - 10 && Math.min(r.b[o][1], L[i - 1].b[o][1]) - Math.max(r.b[o][0], L[i - 1].b[o][0]) > 0.8 * Math.max(r.b[o][1] - r.b[o][0], L[i - 1].b[o][1] - L[i - 1].b[o][0])));
    if (!line) continue;
    const sx = Math.hypot(near.t[0], near.t[2]), sy = Math.hypot(near.t[1], near.t[3]);
    let t = nudge(near.t, 0, 0, 0, ax ? 1 : sy / sx, ax ? sx / sy : 1); // a robot's map is true to scale, so begin with no stretch
    const v = L.map((r) => inR.filter((q) => q[2] === r.g).map((q) => rbPut(t, q[0], q[1])[ax]).sort((a, b) => a - b)), pc = (a, f) => a[Math.floor((a.length - 1) * f)];
    const p = []; for (let i = 1; i < L.length; i++) { const at = (pc(v[i - 1], 0.99) + pc(v[i], 0.01)) / 2; p.push([at, (L[i - 1].b[ax][1] + L[i].b[ax][0]) / 2 - at]); }
    const ok = (u) => u.k.p.every(([a, d], i, q) => !i || (a > q[i - 1][0] && Math.abs(Math.log((a + d - q[i - 1][0] - q[i - 1][1]) / (a - q[i - 1][0]))) < 0.36));
    const move = (u, i, d, o = 0) => { const c = u.slice(); c.k = { ax, p: u.k.p.map((q, j) => (i < 0 || i === j ? [q[0] + o, q[1] + d] : q)) }; return c; };
    const side = (u, d) => (ax ? nudge(u, d, 0, 0, 1, 1) : nudge(u, 0, d, 0, 1, 1));
    const climb = (t, m, end) => {
      let best = score(t, 2, RB_TIGHT);
      for (; m > end; m *= 0.6) for (let go = true, n = 0; go && n < 12; n++) {
        go = false;
        const all = [move(t, -1, m), move(t, -1, -m), ...p.flatMap((_, i) => [move(t, i, m), move(t, i, -m), move(t, i, -m, m), move(t, i, m, -m)]), side(t, m), side(t, -m)];
        for (const u of all) { if (!ok(u)) continue; const q = score(u, 2, RB_TIGHT); if (q > best) { best = q; t = u; go = true; } }
      }
      return { t, best };
    };
    // the app can split two rooms a little to one side of the door, so look on both sides of the split
    const from = [], off = [-40, -20, 0, 20, 40];
    const each = (i, q) => { if (i === p.length) { const u = t.slice(); u.k = { ax, p: q }; if (ok(u)) from.push({ t: u, v: score(u, 4, RB_TIGHT) }); return; } for (const o of p.length > 3 ? [0] : off) each(i + 1, [...q, [p[i][0] + o, p[i][1] - o]]); };
    each(0, []); if (!from.length) return null;
    t = from.sort((a, b) => b.v - a.v).slice(0, 8).map((u) => climb(u.t, 20, 4)).sort((a, b) => b.best - a.best).slice(0, 2).map((u) => climb(u.t, 6, 1)).sort((a, b) => b.best - a.best)[0].t;
    return { t, v: score(t, 1.5), tight: score(t, 1.5, RB_TIGHT) };
  }
  return null;
}
// Home Assistant leaves out a room that has no name in the Roborock app, though the map still draws it. The first line-up shows which
// room of the plan that is, and the second one uses it.
function rbFit(px, w, h, groups, plan, prev, known) {
  // a room can also be listed under a number that the map doesn't draw, after rooms were merged or named again. Then the map decides.
  const add = (more) => [...groups.filter((g) => !more.some((m) => g.key !== m.key && g.ids.includes(m.ids[0]))), ...more.filter((m) => !groups.some((g) => g.key === m.key))];
  if (prev?.more) { const f = rbLineUp(px, w, h, add(prev.more), plan, prev.cut, prev); if (f && f.v > prev.v - 0.05) return { ...f, more: prev.more, cut: prev.cut }; }
  const fit = (cut) => {
    const f = rbLineUp(px, w, h, groups, plan, cut); if (!f) return null;
    const more = f.found, g = more.length ? rbLineUp(px, w, h, add(more), plan, cut) : null;
    return g ? { ...g, more, cut } : { ...f, more: [], cut };
  };
  // the cut that was right last time saves the search, for as long as it fits as well as it did
  const old = known && known.w === w && known.h === h ? fit(known.cut) : null; if (old && old.v > known.v - 0.05) return old;
  let best = fit(); if (old && (!best || old.v > best.v + 0.05)) best = old;
  // a robot that loses its place can also draw some of its path out there. So if the rooms still don't fit, the edges are tried without their last bit of path
  for (const lost of [false, true]) {
    if (lost && best && (best.cut || best.score > 0.93)) break;
    for (const cut of rbCuts(px, w, h, lost)) { const f = fit(cut); if (f && (!best || f.v > best.v + (best.cut ? 0 : 0.08))) best = f; }
  }
  return best;
}
function rbLineUp(px, w, h, groups, plan, cut, prev) {
  const G = rbGrid(plan), by = new Map(groups.map((g) => [g.key, { ids: g.ids.map((id) => plan.rooms.findIndex((r) => r.id === id) + 1), n: 0, x: 0, y: 0 }]));
  const step = Math.max(1, Math.round(Math.sqrt((w * h) / 250000))), inR = [], onW = [], onP = [];
  const skip = rbGhost(px, w, h, step), un = new Map();
  for (let y = 0, j = 0; y < h; y += step) for (let x = 0; x < w; x += step, j++) {
    const i = (y * w + x) * 4; if (px[i + 3] < 200 || skip[j] || (cut && rbPast(cut, x, y))) continue;
    if (rbNear(px, i, 147, 194, 238, 2)) { onP.push([x, y]); continue; }
    if (rbNear(px, i, 93, 109, 126, 1) || rbNear(px, i, 100, 196, 254, 1)) { onW.push([x, y]); continue; }
    const g = by.get((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]); if (g) { g.n++; g.x += x; g.y += y; inR.push([x, y, g]); }
    else { const k = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; if (RB_FLOOR.has(k)) { if (!un.has(k)) un.set(k, []); un.get(k).push([x, y]); } }
  }
  const used = [...by.values()].filter((g) => g.n > 8);
  if (used.length < 2 || used.length * 2 < by.size) return null;
  const thin = (a, n) => { const k = Math.max(1, a.length / n), o = []; for (let i = 0; i < a.length; i += k) o.push(a[Math.floor(i)]); return o; };
  const A = thin(inR, 1000), B = thin(onW, 1000), C = thin(onP, 700), at = (t, x, y) => { const q = rbPut(t, x, y), X = Math.floor((q[0] - G.ox) / G.c), Y = Math.floor((q[1] - G.oy) / G.c); return X < 1 || Y < 1 || X >= G.w - 1 || Y >= G.h - 1 ? 0 : Y * G.w + X; };
  const rooms = (t) => { let k = 0; for (const [x, y, g] of A) { const i = at(t, x, y); if (g.ids.includes(G.room[i])) k += G.wall[i] ? 0.5 : 1; } return k / A.length; };
  const score = (t, s, tight = 0) => {
    let k = 0, b = 0; for (const [x, y] of B) { const f = G.far[at(t, x, y)]; k += Math.exp((-f * f) / (2 * s * s)); }
    for (const [x, y] of C) { const i = at(t, x, y); b += G.wall[i] || !G.room[i] ? 1 : tight * Math.max(0, 1 - (G.edge[i] * G.c) / RB_HALF); }
    return rooms(t) + (B.length ? k / B.length : 0) - (C.length ? (1.5 * b) / C.length : 0) - 0.8 * Math.abs(Math.log(Math.hypot(t[0], t[2]) / Math.hypot(t[1], t[3])));
  };
  // first guess from the middles of the rooms both have
  let W = 0, mx = 0, my = 0, Mx = 0, My = 0, d = 0, a = 0, b = 0;
  const pairs = used.map((g) => { let q = 0, X = 0, Y = 0; g.ids.forEach((id) => { const c = rbCentre(plan.rooms[id - 1].pts); q += c[2]; X += c[0] * c[2]; Y += c[1] * c[2]; }); return { x: g.x / g.n, y: g.y / g.n, X: X / q, Y: Y / q, w: g.n }; });
  for (const p of pairs) { W += p.w; mx += p.w * p.x; my += p.w * p.y; Mx += p.w * p.X; My += p.w * p.Y; }
  mx /= W; my /= W; Mx /= W; My /= W;
  for (const p of pairs) { const x = p.x - mx, y = p.y - my, X = p.X - Mx, Y = p.Y - My; d += p.w * (x * x + y * y); a += p.w * (x * X + y * Y); b += p.w * (x * Y - y * X); }
  a /= d; b /= d;
  // every nudge works about the middle of the rooms: sideways, up, turn, and stretch along or across
  const nudge = (t, dx, dy, r, sx, sy) => { const c = Math.cos(r), s = Math.sin(r), X = t[0] * mx + t[2] * my + t[4], Y = t[1] * mx + t[3] * my + t[5], m = [c * sx, s * sx, -s * sy, c * sy], u = [t[0] * m[0] + t[1] * m[2], t[0] * m[1] + t[1] * m[3], t[2] * m[0] + t[3] * m[2], t[2] * m[1] + t[3] * m[3]]; const v = [...u, X + dx - u[0] * mx - u[2] * my, Y + dy - u[1] * mx - u[3] * my]; v.k = t.k; return v; };
  const climb = (t, m, end, s0, free) => {
    let best = -9; const size = Math.hypot(t[0], t[1]);
    for (let r = m / 400; m > end; m *= 0.6, r *= 0.6) {
      const s = Math.max(s0, m / G.c / 2); best = score(t, s);
      for (let go = true, n = 0; go && n < 10; n++) {
        go = false;
        for (const q of [[m, 0, 0, 1, 1], [-m, 0, 0, 1, 1], [0, m, 0, 1, 1], [0, -m, 0, 1, 1], [0, 0, r, 1, 1], [0, 0, -r, 1, 1], [0, 0, 0, 1 + r, 1 + r], [0, 0, 0, 1 / (1 + r), 1 / (1 + r)], ...(free ? [[0, 0, 0, 1 + r, 1], [0, 0, 0, 1 / (1 + r), 1], [0, 0, 0, 1, 1 + r], [0, 0, 0, 1, 1 / (1 + r)]] : [])]) {
          const u = nudge(t, ...q); if (free) { const k = Math.hypot(u[0], u[2]) / Math.hypot(u[1], u[3]); if (k > 1.05 || k < 0.95) continue; }
          const v = score(u, s); if (v > best) { best = v; t = u; go = true; }
        }
      }
    }
    return { t, v: score(t, s0) };
  };
  const t0 = [a, b, -b, a, Mx - a * mx + b * my, My - b * mx - a * my], from = [];
  for (const s of [0.88, 0.96, 1.04, 1.12, 1.22]) for (const r of [-0.09, 0, 0.09]) from.push(nudge(t0, 0, 0, r, s, s));
  const last = prev && score(prev.t, 1.5);
  // the same map a little later: keep the line-up, so the path doesn't twitch and nothing is worked out twice
  if (prev && last > prev.v - 0.08) return { ...prev, w, h, score: rooms(prev.t), at: (x, y) => G.room[at(prev.t, x, y)] };
  const near = from.map((t) => climb(t, 30, 9, 2)).sort((p, q) => q.v - p.v).slice(0, 5).map((x) => climb(x.t, 14, 1, 1.5, true)).sort((p, q) => q.v - p.v)[0];
  const bent = rbBend(near, by, inR, plan, score, nudge), best = bent && bent.tight > score(near.t, 1.5, RB_TIGHT) + 0.03 ? bent : near;
  // a different floor can be squeezed to fit, but its rooms come out the wrong size or its walls don't meet the plan's
  const size = ((used.reduce((k, g) => k + g.n, 0) + onP.length) * step * step * Math.abs(best.t[0] * best.t[3] - best.t[1] * best.t[2])) / used.reduce((k, g) => k + g.ids.reduce((q, id) => q + rbCentre(plan.rooms[id - 1].pts)[2], 0), 0);
  if (rooms(best.t) < 0.75 || best.v < 0.8 || size < 0.3 || size > 1.3) return null;
  const taken = new Set(used.flatMap((g) => g.ids)), found = [];
  for (const [key, a] of [...un].sort((p, q) => q[1].length - p[1].length)) {
    if (a.length * 20 < inR.length) continue; // a scrap says too little
    const n = {}; for (const [x, y] of a) { const q = G.room[at(best.t, x, y)]; n[q] = (n[q] || 0) + 1; }
    const [q, c] = Object.entries(n).sort((x, y) => y[1] - x[1])[0]; if (+q && c / a.length > 0.5 && !taken.has(+q)) { taken.add(+q); found.push({ key, ids: [plan.rooms[q - 1].id] }); }
  }
  return { t: best.t, w, h, score: rooms(best.t), v: best.v, found, at: (x, y) => G.room[at(best.t, x, y)] };
}

/* ---------- the robot on a plan: its rooms, map, path and dock. The popup and the floorplan layer both use this ---------- */

// a finished room looks the same on both plans: tinted, with a tick above its name and a dimmer path
const rbDim = (rooms) => rooms.map((r) => `<polygon points="${r.pts.map((q) => q.join()).join(" ")}" fill="#a0a0a0"/>`).join("");
const rbTicks = (rooms, fs) => { const k = fs / 24; return rooms.map((r) => { const [x, y] = r.label || rbCentre(r.pts); return `<path class="tick" stroke-width="${(3 * k).toFixed(2)}" d="M${(x - 9 * k).toFixed(1)} ${(y - 34 * k).toFixed(1)}l${6 * k} ${6 * k} ${12 * k} ${-13 * k}"/>`; }).join(""); };

const RbTrack = (Base) => class extends Base {
  _wantLook() { return true; }
  async _load() {
    if (!this._hass || !this._cfg || !this.isConnected) return;
    const run = (this._run = (this._run || 0) + 1), R = new RbRobot(this._hass, this._cfg.entity), url = this._cfg.plan;
    this._mapSel = R.s("select.selected_map")?.state;
    if (!this._loaded) this._all = R.lastRooms || [];
    const slow = setTimeout(() => { if (run === this._run && !this._loaded) this._loading(true); }, 500);
    const [plan, rooms] = await Promise.all([url ? rbPlan(url) : null, R.rooms()]);
    clearTimeout(slow); if (run !== this._run) return;
    this._loading(false);
    const was = this._all; this._sel = (this._sel || []).filter((id) => { const o = was?.find((x) => x.id === id); return !o || rooms.some((x) => x.id === id && x.name === o.name); });
    this._all = rooms; this._plan = plan; this._loaded = true;
    this._match(); this._mapAt = null; if (!this._looked && this._wantLook(R)) { this._looked = true; R.look(); } this._sig = null; this._update(true);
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
      const id = ids.find((i) => want(i).includes(n)) || ids.find((i) => !(i in ov) && words.includes(` ${rbNorm(i)} `)) || ids.find((i) => !(i in ov) && (RB_ALIAS[i] || []).some((k) => words.includes(` ${rbNorm(k)} `))) || ids.find((i) => !(i in ov) && n.startsWith(rbNorm(i)));
      if (id) (this._on[id] = this._on[id] || []).push(r); else this._extra.push(r);
    }
    // rooms found by where they lie, last time
    const place = this._places(); for (const r of [...this._extra]) { const id = place[`${r.id}|${r.name}`]; if (id && ids.includes(id) && !this._on[id] && !(id in ov)) { this._on[id] = [r]; this._extra = this._extra.filter((x) => x !== r); } }
  }
  _places(add) {
    const k = `rb-place-${this._cfg.entity}|${this._cfg.plan}|${this._mapSel || ""}`; let m = {}; try { m = JSON.parse(localStorage.getItem(k)) || {}; } catch {}
    if (add) { Object.assign(m, add); try { localStorage.setItem(k, JSON.stringify(m)); } catch {} }
    return m;
  }
  _number(R, f) {
    const to = {}, big = this._all.every((r) => r.id > 15), listed = new Set(this._all.map((r) => r.id));
    for (const m of f.more) {
      const rs = this._on[m.ids[0]] || []; if (rs.length !== 1 || rbRoomKey(rs[0].id) === m.key) continue;
      // each colour stands for two numbers, 16 apart, and the robot's rooms keep to one half. Two colours are used twice: then it stays unknown
      const n = []; for (let i = 1; i < 32; i++) if (rbRoomKey(i) === m.key && i > 15 === big && !listed.has(i)) n.push(i);
      if (n.length === 1) to[rs[0].id] = n[0];
    }
    R.numbers({ list: JSON.stringify(this._all), to });
  }
  _nameOf(id) { const p = Object.entries(this._on || {}).find(([, v]) => v.some((r) => r.id === id)); return p ? rbCap(p[0]) : this._all.find((r) => r.id === id)?.name || ""; }
  _planRoom(name) { return Object.keys(this._on || {}).find((k) => this._on[k].some((r) => r.name === name)); }
  _names(ids) { return rbJoin([...new Set(ids.map((i) => this._nameOf(i)).filter(Boolean))]); }

  // where to draw the robot, and where its dock is
  _where(here, fs) {
    const R = this._R;
    // where the dock is and which way it faces is learned while the robot is on it, and kept for when it is away or its map is still loading
    const mem = `rb-dock-${R.id}|${this._cfg.plan}|${R.s("select.selected_map")?.state || ""}`; let known = null; try { known = JSON.parse(localStorage.getItem(mem)); } catch {}
    // on its dock, a robot is always about 33 units from the dock's own mark. Further off, it has lost its place, and where it was before says more
    const lost = R.home && this._bot && this._dock && Math.hypot(this._bot[0] - this._dock[0], this._bot[1] - this._dock[1]) > 50, bot = lost ? null : this._bot;
    if (R.home && bot) {
      const b = bot, far = !known || Math.hypot(b[0] - known.at[0], b[1] - known.at[1]) > 60, D = this._dock, dx = D && D[0] - b[0], dy = D && D[1] - b[1];
      if (D || far) { known = { at: b, tilt: !D ? undefined : Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 90 : 270) : dy > 0 ? 180 : 0 }; try { localStorage.setItem(mem, JSON.stringify(known)); } catch {} }
    }
    // the robot: where its map shows it, else on its dock, else, while it is out, under the name of the room it says it is in
    const P = this._plan, pr = here && P.rooms.find((r) => r.id === here), q = pr && (pr.label || rbCentre(pr.pts)), out = R.out && !["washing", "starting"].includes(R.phase), at = bot || (R.home ? known?.at || this._dock : out && q ? [q[0], q[1] + fs * 1.5] : null);
    return { at, known, out };
  }
  _put(g, [x, y], html, cls, r, tilt = 0) {
    const fresh = !g.firstChild; rbSet(g, `<g transform="rotate(${tilt}) scale(${r.toFixed(2)})">${html}</g>`); g.setAttribute("class", `dot ${cls}`); if (fresh) g.style.transition = "none"; g.style.transform = `translate(${x}px,${y}px)`; if (fresh) { g.getBoundingClientRect(); g.style.transition = ""; }
  }

  // put a dock's back against what is behind it, a wall or a unit. Without a known direction, that is the nearest wall.
  _stand([x, y], back, tilt) {
    const G = rbGrid(this._plan), look = ([dx, dy, a], units) => {
      let d = 0, free = !units; for (; d < 160; d += G.c) { const X = Math.floor((x + dx * d - G.ox) / G.c), Y = Math.floor((y + dy * d - G.oy) / G.c), i = Y * G.w + X; if (X < 0 || Y < 0 || X >= G.w || Y >= G.h || G.wall[i] || !G.room[i]) break; if (units) { if (!G.unit[i]) free = true; else if (free) break; } }
      return { dx, dy, tilt: a, d };
    }, ways = [[0, -1, 0], [1, 0, 90], [0, 1, 180], [-1, 0, 270]];
    const hit = tilt == null ? ways.map((q) => look(q)).sort((a, b) => a.d - b.d)[0] : look(ways[tilt / 90], true), shift = Math.abs(back - hit.d) < 1.5 * back ? back - hit.d : 0;
    return { at: [x - hit.dx * shift, y - hit.dy * shift], tilt: hit.tilt };
  }

  // the path, lifted off the robot's own map picture and laid on the plan
  async _map(R) {
    const eid = R.mapImage, st = eid && this._hass.states[eid];
    if (!this._plan || !st || rbBad(st) || this._cfg.path === false || !st.attributes.entity_picture) return;
    const key = `${eid}|${st.state}`; if (this._mapAt === key || this._mapBusy) return;
    const ck = `${eid}|${this._key}`, seen = RB_SEEN.get(ck);
    if (seen && !this._mapAt && seen.all === JSON.stringify(this._all)) { this._show(seen); if (seen.key === key) { this._mapAt = key; return; } } // opened before: start from what it showed then
    this._mapBusy = true; this._mapAt = key;
    try {
      const src = st.attributes.entity_picture, res = await fetch(src + (src.includes("?") ? "&" : "?") + "t=" + encodeURIComponent(st.state)); if (!res.ok) throw 0;
      const bmp = await createImageBitmap(await res.blob()), w = bmp.width, h = bmp.height, cv = document.createElement("canvas"); cv.width = w; cv.height = h;
      const cx = cv.getContext("2d", { willReadFrequently: true }); cx.drawImage(bmp, 0, 0);
      const im = cx.getImageData(0, 0, w, h), d = im.data;
      const groups = new Map();
      for (const [id, rs] of Object.entries(this._on)) for (const r of rs) { const k = rbRoomKey(r.id); if (!groups.has(k)) groups.set(k, { key: k, ids: [] }); groups.get(k).ids.push(id); }
      // a colour that an unmatched room also uses says nothing about where it is
      for (const r of this._extra) groups.delete(rbRoomKey(r.id));
      const al = this._cfg.align, fk = `${eid}|${this._cfg.plan}|${JSON.stringify([...groups.values()])}`;
      let t = null, f = null;
      if (al) { const s = al.scale ?? 1, r = ((al.rotate || 0) * Math.PI) / 180, a = s * Math.cos(r), b = s * Math.sin(r); t = [a, b, -b, a, al.x || 0, al.y || 0]; }
      else {
        const kk = `rb-cut-${eid}|${this._cfg.plan}`, had = RB_FIT.get(fk); let known = null; try { known = JSON.parse(localStorage.getItem(kk)); } catch {}
        f = rbFit(d, w, h, [...groups.values()], this._plan, had, known);
        if (f && f.cut !== had?.cut) try { if (f.cut) localStorage.setItem(kk, JSON.stringify({ cut: f.cut, v: f.v, w, h })); else localStorage.removeItem(kk); } catch {}
        this._fitScore = f?.score ?? null;
        if (f) { t = f.t; RB_FIT.set(fk, f); this._byPlace(d, f, eid); this._number(R, f); }
      }
      if (!t || !this.isConnected) { this._noMap(); this._bot = null; this._cover = null; this._ticks(); return; }
      const way = [], px = []; let n = 0, bx = 0, by = 0, m = 0, cx0 = 0, cy0 = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (rbNear(d, i, 255, 255, 255, 2) && d[i + 3] > 200) { n++; bx += (i / 4) % w; by += Math.floor(i / 4 / w); }
        else if (d[i + 3] > 100 && RB_DOCK_RGB.has((d[i] << 16) | (d[i + 1] << 8) | d[i + 2])) { m++; cx0 += (i / 4) % w; cy0 += Math.floor(i / 4 / w); } // the dock
        const on = d[i + 3] > 200 && rbNear(d, i, 147, 194, 238, 2); if (on) { const q = rbPut(t, (i / 4) % w, Math.floor(i / 4 / w)); if (rbIsIn(this._plan, q)) { px.push(i / 4); way.push(q); } } // path outside the walls is a robot that lost its place
      }
      const now = { key, lines: rbTrace(px, w, h), t, bot: n > 30 ? rbInto(this._plan, rbPut(t, bx / n, by / n)) : null, dock: m > 30 ? rbPut(t, cx0 / m, cy0 / m) : null, cover: rbCover(this._plan, way), on: this._on, extra: this._extra, all: JSON.stringify(this._all) };
      RB_SEEN.set(ck, now); this._show(now);
    } catch { this._mapAt = null; setTimeout(() => { if (this.isConnected) this._update(true); }, 30000); } finally {
      this._mapBusy = false;
      const now = this._hass.states[eid]; if (this._mapAt && this.isConnected && `${eid}|${now?.state}` !== key) this._map(this._R);
    }
  }

  // a room whose name says nothing, such as an office drawn as the guest room, is known by where it lies
  _byPlace(d, f, eid) {
    if (!this._extra.length) return;
    let hit = false;
    for (const r of [...this._extra]) {
      const k = rbRoomKey(r.id); if (this._all.some((x) => x !== r && rbRoomKey(x.id) === k)) continue;
      const n = {}; let all = 0;
      for (let y = 0; y < f.h; y += 4) for (let x = 0; x < f.w; x += 4) { const i = (y * f.w + x) * 4; if (d[i + 3] > 200 && ((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]) === k) { const q = f.at(x, y); all++; n[q] = (n[q] || 0) + 1; } }
      const [q, c] = Object.entries(n).sort((a, b) => b[1] - a[1])[0] || [0, 0], p = this._plan.rooms[q - 1];
      if (all > 20 && c / all > 0.6 && p && !this._on[p.id] && !(p.id in (this._cfg.rooms || {}))) { this._on[p.id] = [r]; this._extra = this._extra.filter((x) => x !== r); this._places({ [`${r.id}|${r.name}`]: p.id }); hit = true; }
    }
    if (hit) this._update(true);
  }

  // rooms it has spent time in since this clean began
  async _history(R) {
    const c = R.s("binary_sensor.in_cleaning", "binary_sensor.cleaning"), room = R.eid("sensor.current_room");
    if (!R.running || !c || !room) { if (this._done.size) this._done = new Set(); this._spent = {}; this._histAt = null; return; }
    const at = `${c.last_changed}|${this._hass.states[room].state}`; if (this._histAt === at || !this._all.length) return;
    this._histAt = at;
    let rows; try { rows = (await this._hass.callWS({ type: "history/history_during_period", start_time: c.last_changed, entity_ids: [room], minimal_response: true, no_attributes: true }))[room] || []; } catch { return; }
    const spent = {}, now = Date.now() / 1000, from = new Date(c.last_changed) / 1000;
    rows.forEach((x, i) => { const a = Math.max(from, x.lu ?? x.lc), b = rows[i + 1] ? rows[i + 1].lu ?? rows[i + 1].lc : now; spent[x.s] = (spent[x.s] || 0) + Math.max(0, b - a) * 1000; });
    this._spent = spent; this._ticks();
    if (this.isConnected) this._drawPlan();
  }

  // A room is done once the robot has spent time there, covered it, and left. Time alone would tick a room it only drove through.
  _ticks() {
    const seen = this._cover, wait = seen === undefined && this._R.mapImage && this._plan && this._cfg.path !== false;
    const covered = (id) => {
      if (!seen) return !wait; // no readable map: time is all there is
      const on = Object.entries(this._on).filter(([, rs]) => rs.some((r) => r.id === id));
      return !on.length || on.some(([k, rs]) => (seen[k] ?? 1) >= RB_COVER / rs.length);
    };
    this._done = new Set(this._all.filter((r) => this._spent[r.name] >= RB_DWELL && r.name !== this._R.room && covered(r.id)).map((r) => r.id));
  }
};

/* ---------- the popup ---------- */

class RoborockPanel extends RbTrack(RbButtons(HTMLElement)) {
  setConfig(c) {
    if (!/^vacuum\./.test(c?.entity || "")) throw new Error("Set `entity` to your Roborock's vacuum entity");
    // the popup can hand over the same settings again: keep what was picked
    const key = JSON.stringify(c); if (key === this._key) return; this._key = key;
    this._cfg = c; this._sel = []; this._twice = false; this._fold = ""; this._plan = null; this._all = []; this._done = new Set(); this._spent = {}; this._cover = undefined;
    if (!this.shadowRoot) this._build();
    this._load(); this._update(true);
  }
  getCardSize() { return 8; }
  set hass(h) { const first = !this._hass; this._hass = h; if (this._camCard) this._camCard.hass = h; if (first) this._load(); this._update(); }
  connectedCallback() {
    this._onSent = (e) => { if (e.detail === this._cfg?.entity) this._update(true); }; window.addEventListener("roborock-sent", this._onSent);
    this._ro = new ResizeObserver(() => { if (this._R && this._plan && this._fs !== this._size()) this._drawPlan(); }); this._ro.observe(this._el.pic);
    this._load(); this._update(true);
  }
  disconnectedCallback() { window.removeEventListener("roborock-sent", this._onSent); this._ro?.disconnect(); }

  _build() {
    this.attachShadow({ mode: "open" }).innerHTML = `<style>${RB_CSS}
      :host{container-type:inline-size;font-size:var(--card-primary-font-size,14px)}
      .hd{display:flex;align-items:center;gap:12px;padding:12px 14px;border-bottom:1px solid var(--l)}.hd .tx b{font-size:17px;line-height:22px}
      .left{padding:14px;display:grid;gap:12px;align-content:start}.two{display:grid;grid-template-columns:minmax(0,1fr)}
      .right{border-top:1px solid var(--l)}.sec{border-top:1px solid var(--l);padding:12px 14px;display:grid;gap:12px}.right>div:first-child .sec:first-child{border-top:0}
      .pic{position:relative;height:300px;border-radius:12px;background:color-mix(in srgb,var(--t) 3%,transparent);overflow:hidden}.pic>svg{width:100%;height:100%;padding:6px}
      @container(min-width:660px){.two{grid-template-columns:minmax(0,1.05fr) minmax(0,1fr)}.right{border-top:0;border-left:1px solid var(--l)}.pic{height:440px}}
      .walls{fill:color-mix(in srgb,var(--m) 75%,var(--card-background-color,#000));pointer-events:none}
      .furn{pointer-events:none;fill:color-mix(in srgb,var(--t) 9%,transparent);stroke:var(--m);stroke-opacity:.45;stroke-width:1.5;stroke-linejoin:round}.furn .line{fill:none}
      .rm{fill:transparent}.can .rm.has{cursor:pointer}.can .rm.has:hover{fill:color-mix(in srgb,var(--t) 6%,transparent)}
      .rm.sel,.can .rm.sel:hover{fill:color-mix(in srgb,var(--p) 20%,transparent)}.rm.done{fill:color-mix(in srgb,var(--g) 13%,transparent)}.rm,.rm:focus,.rm:focus-visible{outline:none}.keys .rm:focus{stroke:var(--p);stroke-width:5}
      text{fill:var(--m);text-anchor:middle;dominant-baseline:middle;pointer-events:none;paint-order:stroke;stroke:var(--card-background-color,#0e182e);stroke-width:.25em;stroke-linejoin:round}text.sel{fill:var(--t)}.tick{fill:none;stroke:var(--g);stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
      .load{position:absolute;inset:0;display:grid;place-items:center;font-size:var(--card-secondary-font-size,12px);color:var(--m)}.trail{pointer-events:none;transition:opacity .4s}.dot{color:var(--p);pointer-events:none;transition:transform .8s}.dot.warn{color:var(--w)}.dot.rest{color:var(--m)}.dot.home{color:var(--g)}.dot.off{opacity:.6;color:var(--m)}
      .k,.d,.dot{--gr:color-mix(in srgb,var(--t) 3%,var(--card-background-color,#0e182e))}.halo{fill:url(#rb-glow);opacity:.45}.gs{stop-color:var(--g)}
      .st3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.st3 div{border:1px solid var(--l);border-radius:12px;padding:8px 10px;font-size:var(--card-secondary-font-size,12px);color:var(--m);font-variant-numeric:tabular-nums}.st3 b{display:block;font-size:17px;line-height:24px;font-weight:500;color:var(--t);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .lab{font-size:var(--card-secondary-font-size,12px);color:var(--m);display:flex;justify-content:space-between;gap:12px}.lab span:first-child{display:flex;align-items:center;gap:8px}.lab span:last-child{text-align:right}.lab .warn{color:var(--w)}
      .eq{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(min-content,1fr);gap:8px}.eq.wrap{grid-auto-flow:row;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 8px}.eq .btn{width:100%;min-width:0;padding:0 4px}.chips{display:flex;flex-wrap:wrap;gap:10px 8px}.go{flex:1;min-width:0}.btn.go{border-color:color-mix(in srgb,var(--g) 55%,transparent);background:color-mix(in srgb,var(--g) 12%,transparent)}.btn.go:not(.no){--c:var(--g)}.go span{overflow:hidden;text-overflow:ellipsis}
      .fold{display:flex;align-items:center;gap:12px;width:100%;min-height:44px;padding:0 14px;border:0;border-top:1px solid var(--l);background:none;text-align:left}.fold ha-icon{width:18px;height:18px;--mdc-icon-size:18px;color:var(--m)}.fold ha-icon:last-child{margin-left:-4px;transition:transform .2s}.fold.open ha-icon:last-child{transform:rotate(180deg)}.fold span{margin-left:auto;font-size:var(--card-secondary-font-size,12px);color:var(--m)}.fold span.warn{color:var(--w)}.fold .di{width:22px;height:22px;margin:0 -2px;flex:none}.fold+.sec{border-top:0;padding-top:4px}
      .part{font-variant-numeric:tabular-nums;display:grid;grid-template-columns:92px 1fr 62px;gap:10px;align-items:center;font-size:var(--card-secondary-font-size,12px);color:var(--m)}.part span:last-child{text-align:right}.part i{background:var(--g)}.part.low i{background:var(--w)}.part.low span:last-child{color:var(--w)}
      .set{display:flex;align-items:center;gap:12px}.set>div{flex:1}.set ha-icon{width:18px;height:18px;--mdc-icon-size:18px;color:var(--m)}.set small{display:block;font-size:var(--card-secondary-font-size,12px);line-height:18px;color:var(--m)}
      @container(max-width:599px){.hd,.left,.sec,.fold{padding-left:6px;padding-right:6px}}
      @media(prefers-reduced-motion:reduce){.dot,.trail,.bar i,.fold ha-icon:last-child{transition:none}}
    </style><div class="hd"><span class="bot"></span><div class="tx"><b></b><span></span></div>${rbBtn("close", "q", RB_IC.close, "Close")}</div>
    <div class="two"><div class="left"><div class="row tabs" hidden></div><div class="pic"><svg preserveAspectRatio="xMidYMid meet" role="group" aria-label="Floorplan"><defs><radialGradient id="rb-glow"><stop class="gs" offset="0" stop-opacity=".9"/><stop class="gs" offset="1" stop-opacity="0"/></radialGradient><mask id="rb-m" maskUnits="userSpaceOnUse" x="-9999" y="-9999" width="19998" height="19998"><rect x="-9999" y="-9999" width="19998" height="19998" fill="#fff"/><g class="dim"></g></mask></defs><g class="r"></g><g class="furn"></g><g mask="url(#rb-m)"><g class="trail"></g></g><path class="walls" fill-rule="evenodd"/><g class="k"></g><g class="d"></g><g class="t"></g><g class="ticks"></g></svg><div class="load" hidden>Loading…</div></div><div class="pic cam" hidden></div><div class="st3"></div></div>
    <div class="right"><div class="ctl"></div><div class="folds"></div></div></div>`;
    const $ = (s) => this.shadowRoot.querySelector(s);
    this._el = { bot: $(".hd .bot"), hd: $(".hd"), two: $(".two"), load: $(".load"), name: $(".hd b"), sub: $(".hd .tx span"), tabs: $(".tabs"), pic: $(".pic"), svg: $(".pic>svg"), cam: $(".cam"), rooms: $(".r"), furn: $(".furn"), trail: $(".trail"), walls: $(".walls"), dot: $(".d"), dock: $(".k"), text: $(".t"), dim: $(".dim"), ticks: $(".ticks"), stats: $(".st3"), ctl: $(".ctl"), folds: $(".folds") };
    this.shadowRoot.addEventListener("click", (e) => { const b = e.target.closest?.("[data-a]"); if (b && !b.disabled) this._tap(b.dataset.a); });
    // only the keyboard needs to see which room it is on. Browsers also frame a room that was clicked, once it is redrawn.
    this.shadowRoot.addEventListener("pointerdown", () => this._el.svg.classList.remove("keys"), true);
    for (const t of ["keydown", "keyup"]) this.shadowRoot.addEventListener(t, () => this._el.svg.classList.add("keys"), true);
    this.shadowRoot.addEventListener("keydown", (e) => { const b = e.target.closest?.(".rm[data-a]"); if (b && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); this._tap(b.dataset.a); } });
  }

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
    const [art, look] = R.icon(); rbSet(E.bot, art); E.bot.className = `bot ${look}`;
    if (!free) this._sel = [];
    this._history(R); this._drawPlan(); E.trail.style.opacity = R.out ? 0.9 : this._sel.length ? 0 : 0.35; this._map(R);
    const draw = () => this._focusKeep(() => { E.pic.hidden = !(this._plan || (this._cfg.plan && !this._loaded)) || !!this._cam; this._drawStats(); this._drawControls(); this._drawFolds(); this._drawTabs(); });
    if (this._shown) rbSmooth(E.two, draw); else { this._shown = true; draw(); }
  }

  // 12 px in plan units. The laid out size, as the popup still grows on screen while it opens.
  _size() { const p = this._el.pic; return 12 * Math.max(this._vb[2] / ((p.clientWidth || 340) - 12), this._vb[3] / ((p.clientHeight || 300) - 12)); }

  _drawPlan() {
    const P = this._plan, R = this._R, E = this._el;
    if (!P) return;
    if (this._drawn !== P) {
      this._drawn = P;
      const n = (P.walls.match(/-?\d+(\.\d+)?/g) || []).map(Number), xs = n.filter((_, i) => i % 2 === 0), ys = n.filter((_, i) => i % 2);
      const x0 = Math.min(...xs), y0 = Math.min(...ys); this._vb = [x0 - 6, y0 - 6, Math.max(...xs) - x0 + 12, Math.max(...ys) - y0 + 12];
      E.svg.setAttribute("viewBox", this._vb.join(" ")); E.walls.setAttribute("d", P.walls);
      // units and furniture, so the gaps in the path explain themselves
      rbSet(E.furn, (P.furniture || []).map((b) => (b.pts ? `<path fill-rule="evenodd" d="${rbShape(b)}"` : `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${b.rx ?? 3}"`) + (b.color ? ` style="fill:${rbEsc(b.color)};opacity:.55"` : b.outline ? ' class="line"' : "") + "/>").join("") + (P.treads || []).map(([a, b, c, d]) => `<line x1="${a}" y1="${b}" x2="${c}" y2="${d}"/>`).join(""));
    }
    const free = ["docked", "idle"].includes(R.phase), job = R.job(), here = R.out && !["washing", "starting"].includes(R.phase) ? this._planRoom(R.room) : null;
    const fs = (this._fs = this._size());
    const cls = (id) => { const s = (this._on[id] || []).map((r) => r.id); if (!s.length) return ""; if (free) return s.some((i) => this._sel.includes(i)) ? "sel" : ""; if (id !== here && s.some((i) => this._done.has(i))) return "done"; return id === here || s.some((i) => job.includes(i)) ? "sel" : ""; };
    E.svg.classList.toggle("can", free);
    this._focusKeep(() => rbSet(E.rooms, P.rooms.map((r) => { const has = !!this._on[r.id], c = cls(r.id); return `<polygon class="rm ${has ? "has" : ""} ${c}" points="${r.pts.map((q) => q.join()).join(" ")}"${has && free ? ` data-a="plan:${rbEsc(r.id)}" tabindex="0" role="button" aria-pressed="${c === "sel"}" aria-label="${rbEsc(rbCap(r.id))}"` : ""}/>`; }).join("")));
    rbSet(E.text, P.rooms.filter((r) => this._on[r.id]).map((r) => { const c = cls(r.id), q = r.label || rbCentre(r.pts); return `<text class="${c}" x="${q[0]}" y="${q[1]}" font-size="${fs.toFixed(1)}">${rbEsc(rbCap(r.id))}</text>`; }).join(""));
    const done = P.rooms.filter((r) => cls(r.id) === "done"); rbSet(E.dim, rbDim(done)); rbSet(E.ticks, rbTicks(done, fs));
    const { at, known, out } = this._where(here, fs);
    const { bot, dock } = R.art, r = Math.max(17.5, fs * 0.55), parked = R.home && !!at, back = r * RB_ART.back[dock]; // true to scale unless that is too small to see
    const spot = known || (!parked && this._dock && { at: this._dock });
    if (spot && !parked) { const q = this._stand(spot.at, back, spot.tilt); this._put(E.dock, q.at, RB_ART.plan(bot, dock, false), "off", r, q.tilt); } else { rbSet(E.dock, ""); E.dock.removeAttribute("class"); }
    if (!at || R.phase === "offline") { rbSet(E.dot, ""); E.dot.removeAttribute("class"); return; }
    const s = parked ? this._stand(at, back, known?.tilt) : { at, tilt: 0 };
    this._put(E.dot, s.at, parked ? `<circle class="halo${R.battery != null && R.battery < 100 ? " pulse" : ""}" cy="-.4" r="2.6"/>${RB_ART.plan(bot, dock, true)}` : RB_ART.plan(bot, null), parked ? "home" : out && !["cleaning", "returning"].includes(R.phase) ? "warn" : out ? "" : "rest", r, s.tilt);
    if (out) E.trail.style.opacity = 1;
  }

  _loading(on) { this._el.load.hidden = !on; }
  _noMap() { rbSet(this._el.trail, ""); }
  _show(m) {
    const E = this._el, fade = !E.trail.firstChild;
    if (fade) { E.trail.style.transition = "none"; E.trail.style.opacity = 0; E.trail.getBoundingClientRect(); E.trail.style.transition = ""; } // the path fades in
    rbSet(E.trail, rbTrail(m.lines, m.t, this._cfg));
    this._bot = m.bot; this._dock = m.dock; this._cover = m.cover; this._on = m.on; this._extra = m.extra; this._ticks();
    this._drawPlan(); E.trail.style.opacity = this._R.out ? 0.9 : this._sel.length ? 0 : 0.35;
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
    return `<div class="lab"><span>${rbMdi("fan")}Suction</span><span>${now && !L[now] ? rbEsc({ smart_mode: "Smart, set in the app", custom: "Custom, set in the app" }[now] || rbCap(now)) : ""}</span></div><div class="eq">${l.map((x) => rbBtn(`fan:${x}`, x === now ? "on" : "", L[x])).join("")}</div>`;
  }
  // the mop's route (closer lines are slower and cleaner) and how wet it runs, when the mop is on and the job uses it
  _mopping() {
    const R = this._R; if (!R.mop || R.s("select.cleaning_mode")?.state === "vacuum") return "";
    const L = { deep_plus: "Deep+", custom_water_flow: "Custom" }, set = { custom: "Custom, set in the app", smart_mode: "Smart, set in the app" };
    return [["route", "select.mop_mode", "map-marker-path", "Mop route", ["fast", "standard", "deep", "deep_plus"]], ["water", "select.mop_intensity", "water-outline", "Water", null]].map(([k, id, ic, t, order]) => {
      const e = R.s(id), all = (e?.attributes.options || []).filter((o) => !["off", "custom", "smart_mode", "vac_followed_by_mop"].includes(o)), l = order ? order.filter((o) => all.includes(o)) : all;
      if (!e || e.state === "unavailable" || l.length < 2) return "";
      return `<div class="lab"><span>${rbMdi(ic)}${t}</span><span>${rbEsc(set[e.state] || "")}</span></div><div class="eq${l.length > 5 ? " wrap" : ""}">${l.map((o) => rbBtn(`${k}:${o}`, o === e.state ? "on" : "", L[o] || rbCap(o))).join("")}</div>`;
    }).join("");
  }
  _drawControls() {
    const R = this._R, p = R.phase, E = this._el; let h = "";
    if (p === "offline") h = `<div class="sec"><div class="lab"><span>Home Assistant can't reach the robot.</span></div></div>`;
    else if (p === "docked" || p === "idle") {
      const mi = { vacuum: rbMdi("vacuum-outline"), vac_and_mop: rbMdi("vacuum-outline") + rbMdi("water-outline"), mop: rbMdi("water-outline") };
      const mode = R.s("select.cleaning_mode"), ML = { vacuum: "Vacuum", vac_and_mop: "Both", mop: "Mop" }, mo = (mode?.attributes.options || []).filter((o) => ML[o]);
      const list = this._all, what = this._sel.length ? this._names(this._sel) : "whole floor";
      h = `<div class="sec"><div class="lab"><span>${rbMdi("floor-plan")}Rooms</span><span>${this._sel.length ? rbEsc(what) : this._all.length ? this._plan ? "Pick here or on the plan" : "None picked, so the whole floor" : this._loaded ? "The robot didn't list any rooms" : ""}</span></div>`;
      if (list.length) h += `<div class="chips">${list.map((r) => rbBtn(`seg:${r.id}`, "w" + (this._sel.includes(r.id) ? " on" : ""), rbRoomIcon(r.name) + rbEsc(r.name))).join("")}</div>`;
      if (R.mop && mo.includes("mop")) h += `<div class="eq">${mo.map((o) => rbBtn(`mode:${o}`, o === mode.state ? "on" : "", mi[o] + ML[o])).join("")}</div>`;
      if (!(R.mop && mode?.state === "mop")) h += this._suction();
      h += this._mopping();
      if (this._all.length) h += `<div class="eq">${rbBtn("pass:1", this._twice ? "" : "on", rbMdi("numeric-1-circle-outline") + "Once")}${rbBtn("pass:2", this._twice ? "on" : "", rbMdi("numeric-2-circle-outline") + "Twice")}</div>`;
      h += `<div class="row">${rbBtn("start", "w go", `${RB_IC.play}<span>Clean ${rbEsc(what)}</span>`)}${p === "idle" ? rbBtn("dock", "", RB_IC.home, "Back to dock") : ""}${rbBtn("find", "", RB_IC.find, "Find it")}</div></div>`;
    } else {
      const job = this._names(R.job()), pc = R.progress;
      h = `<div class="sec">${pc != null ? `<div class="bar"><i style="transform:scaleX(${Math.min(100, pc) / 100})"></i></div>` : ""}<div class="row">${p === "cleaning" || p === "starting" ? rbBtn("pause", "w on", RB_IC.pause + "Pause") : p === "returning" ? rbBtn("pause", "w", RB_IC.pause + "Pause") : rbBtn("resume", "w", RB_IC.play + "Resume")}${rbBtn("dock", p === "returning" ? "w on" : "w", RB_IC.home + "Dock")}<span class="gap"></span>${rbBtn("find", "w", RB_IC.find + "Find it")}</div>${job ? `<div class="lab"><span>Cleaning</span><span>${rbEsc(job)}</span></div>` : ""}</div><div class="sec">${this._suction()}${this._mopping()}</div>`;
    }
    rbPatch(E.ctl, h);
  }
  _drawFolds() {
    const R = this._R, due = R.due, f = this._fold, head = (k, t, r, w, ic) => `<button class="fold${f === k ? " open" : ""}" data-a="fold:${k}" aria-expanded="${f === k}">${ic.startsWith("<") ? `<span class="di">${ic}</span>` : rbMdi(ic)}${t}<span class="${w ? "warn" : ""}">${rbEsc(r)}</span>${rbMdi("chevron-down")}</button>`;
    let h = "";
    if (R.parts.length) {
      h += head("parts", "Service", due.length ? `${due.length} due` : "All fine", due.length, "wrench-outline");
      if (f === "parts") h += `<div class="sec">${R.parts.map((p) => `<div class="part ${p.h < 1 ? "low" : ""}"><span>${p.n}</span><div class="bar"><i style="transform:scaleX(${p.h < 1 ? 1 : Math.min(1, p.h / p.full)})"></i></div><span>${p.h < 1 ? (p.wipe ? "Clean now" : "Replace") : `${Math.round(p.h)} h left`}</span></div>`).join("")}</div>`;
    }
    const jobs = [["dust_emptying", "Empty bin", "Emptying", "delete-empty-outline"], ["mop_washing", "Wash mop", "Washing", "water-sync"], ["mop_drying", "Dry mop", "Drying", "weather-windy"]].map(([k, l, on, ic]) => ({ k, l, on, ic, s: R.s(`switch.${k}`) })).filter((j) => j.s);
    if (jobs.length) {
      const tanks = [["clean_box_empty", "clean_water_box", "Clean water", "Empty"], ["dirty_box_full", "dirty_water_box", "Dirty water", "Full"], ["clean_fluid_empty", "cleaning_fluid", "Cleaning fluid", "Empty"]].map(([k, alt, l, bad]) => ({ l, bad, s: R.s(`binary_sensor.${k}`, `binary_sensor.${alt}`) })).filter((x) => !rbBad(x.s));
      const low = tanks.filter((x) => x.s.state === "on"), err = R.s("sensor.dock_error"), e = !rbBad(err) && err.state !== "ok", act = jobs.find((j) => j.s.state === "on");
      h += head("dock", "Dock", e ? R.fmt(err) : low.length ? `${low[0].l} ${low[0].bad.toLowerCase()}` : act ? act.on : "Ready", e || low.length, RB_ART.dock(R.art.dock));
      if (f === "dock") h += `<div class="sec">${tanks.map((x) => `<div class="lab"><span>${x.l}</span><span class="${x.s.state === "on" ? "warn" : ""}">${x.s.state === "on" ? x.bad : "Fine"}</span></div>`).join("")}<div class="chips">${jobs.map((j) => rbBtn(`dockjob:${j.k}`, "w" + (j.s.state === "on" ? " on" : ""), rbMdi(j.ic) + (j.s.state === "on" ? `Stop ${j.on.toLowerCase()}` : j.l), "", rbBad(j.s) || R.out)).join("")}</div></div>`;
    }
    const dnd = R.s("switch.dnd_switch", "switch.do_not_disturb"), lock = R.s("switch.child_lock"), a = R.s("time.dnd_start_time", "time.do_not_disturb_begin"), b = R.s("time.dnd_end_time", "time.do_not_disturb_end"), hrs = a && b && !rbBad(a) && !rbBad(b) ? `${a.state.slice(0, 5)} to ${b.state.slice(0, 5)}` : "";
    if (dnd || lock) {
      h += head("set", "Settings", dnd?.state === "on" && hrs ? `Quiet ${hrs}` : "", false, "cog-outline");
      const sw = (k, ic, t, s, sub) => (s ? `<div class="set">${rbMdi(ic)}<div>${t}${sub ? `<small>${rbEsc(sub)}</small>` : ""}</div>${rbBtn(k, "w" + (s.state === "on" ? " on" : ""), s.state === "on" ? "On" : "Off", t, rbBad(s))}</div>` : "");
      if (f === "set") h += `<div class="sec">${sw("sw:dnd", "weather-night", "Do not disturb", dnd, hrs)}${sw("sw:lock", "lock-outline", "Child lock", lock, "")}</div>`;
    }
    rbPatch(this._el.folds, h);
  }
  _drawTabs() {
    const E = this._el, cam = this._cfg.camera; E.tabs.hidden = !cam; E.cam.hidden = !this._cam;
    if (cam) rbPatch(E.tabs, rbBtn("cam:0", "w" + (this._cam ? "" : " on"), "Floorplan") + rbBtn("cam:1", "w" + (this._cam ? " on" : ""), "Camera"));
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
    else if (a === "route" || a === "water") return void this._do(key, R.call("select", "select_option", { option: v }, R.eid(a === "route" ? "select.mop_mode" : "select.mop_intensity")));
    else if (a === "dockjob") return void this._do(key, R.call("switch", "toggle", {}, R.eid(`switch.${v}`)));
    else if (a === "sw") return void this._do(key, R.call("switch", "toggle", {}, v === "dnd" ? R.eid("switch.dnd_switch", "switch.do_not_disturb") : R.eid("switch.child_lock")), 1500);
    else return void this._do(key, R.act(a), a === "pause" ? 1500 : RB_HOLD);
    this._update(true);
  }
}

/* ---------- the robot on someone else's floorplan ---------- */

// <roborock-layer> draws into a floorplan-card: room colours and the dock's glow under its walls, the path under its labels, the
// robot and ticks on top. The robot and its dock always show. The rest shows with the path button on, while the lights dim.
const RB_LAYER = `
  ha-card{padding-bottom:0!important}.wrap{margin-bottom:14px!important}
  #lights,.tvl,#ov{transition:opacity .8s}.wrap.rb-on #lights,.wrap.rb-on .tvl{opacity:.08}.wrap.rb-on #ov{opacity:.3}
  .rbv{--p:var(--primary-color);--m:var(--secondary-text-color);--w:var(--warning-color,#ffa600);--ok:var(--success-color,#4caf50);--g:color-mix(in srgb,var(--ok) 70%,var(--m));--gr:color-mix(in srgb,var(--primary-text-color) 3%,var(--ha-card-background,var(--card-background-color,#1c1c1c)))}
  svg.rbv{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
  .rbv polygon.f{fill:transparent;transition:fill .6s}.rbv polygon.want{fill:color-mix(in srgb,var(--p) 6%,transparent)}.rbv polygon.now{fill:color-mix(in srgb,var(--p) 13%,transparent)}.rbv polygon.pick{fill:color-mix(in srgb,var(--p) 16%,transparent)}.rbv polygon.did{fill:color-mix(in srgb,var(--ok) 9%,transparent)}
  .rbv .trail{opacity:0;transition:opacity .8s}.rbv .tick{fill:none;stroke:var(--ok);stroke-linecap:round;stroke-linejoin:round}
  .rbv .dot{color:var(--p);transition:transform 2s ease-in-out,color .4s}.rbv .dot.off{color:var(--m);opacity:.45}.rbv .dot.home{color:var(--g)}.rbv .dot.warn{color:var(--w)}.rbv .dot.rest{color:var(--m)}
  .rbv .tap{fill:transparent;pointer-events:all;cursor:pointer}.rbv .bot:focus{outline:none}.rbv .bot:focus-visible .tap{stroke:var(--p);stroke-width:.15}
  .rbv .gs{stop-color:var(--g)}.rbv .halo{fill:url(#rbv-glow);opacity:.3}.rbv .halo.pulse{animation:rbv-br 3.2s ease-in-out infinite}@keyframes rbv-br{0%,100%{opacity:.15}50%{opacity:.75}}
  .rbv .hot{fill:var(--w);animation:rbv-hot 1.8s ease-in-out infinite}@keyframes rbv-hot{0%,100%{opacity:.12}50%{opacity:.4}}
  :host([fp-paused]) .rbv *{animation-play-state:paused}
  @media(prefers-reduced-motion:reduce){.rbv .halo.pulse{animation:none;opacity:.55}.rbv .hot{animation:none;opacity:.3}.rbv .dot,.rbv .trail,.rbv polygon.f{transition:none}}
`;

class RoborockLayer extends RbTrack(HTMLElement) {
  setConfig(c) {
    const key = JSON.stringify(c); if (key === this._key) return; this._key = key;
    this._cfg = c; this._plan = null; this._all = []; this._on = {}; this._done = new Set(); this._spent = {}; this._cover = undefined; this._bot = this._dock = null; this._mapAt = null; this._sel = this._sel || [];
  }
  set hass(h) { const first = !this._hass; this._hass = h; if (first) this._load(); this._update(); }
  connectedCallback() {
    this.style.display = "none";
    this._onSent = (e) => { if (e.detail === this._cfg?.entity) this._update(true); }; window.addEventListener("roborock-sent", this._onSent);
    if (this._svg) this._ro.observe(this._svg);
    this._load(); this._update(true);
  }
  disconnectedCallback() {
    window.removeEventListener("roborock-sent", this._onSent); this._ro?.disconnect();
  }
  // root: the floorplan's shadow root, plan: what it has drawn
  mount(root, plan) {
    const $ = (id) => root.getElementById(id), svg = $("svg"), wrap = $("wrap"), lights = $("lights"), ov = $("ov"); if (!svg || !wrap || !lights || !ov) return;
    this._ro?.disconnect(); this._parts?.forEach((x) => x.remove());
    const NS = "http://www.w3.org/2000/svg", make = (tag, cls, html) => { const e = document.createElementNS(NS, tag); e.setAttribute("class", cls); e.innerHTML = html; return e; }, st = document.createElement("style"); st.textContent = RB_LAYER;
    const under = make("g", "rbv", '<defs><radialGradient id="rbv-glow"><stop class="gs" offset="0" stop-opacity=".9"/><stop class="gs" offset="1" stop-opacity="0"/></radialGradient></defs><g class="fl"></g><g class="gl"></g>');
    const mid = make("svg", "rbv", '<defs><mask id="rbv-m" maskUnits="userSpaceOnUse" x="-9999" y="-9999" width="19998" height="19998"><rect x="-9999" y="-9999" width="19998" height="19998" fill="#fff"/><g class="dim"></g></mask></defs><g mask="url(#rbv-m)"><g class="trail"></g></g>');
    const top = make("svg", "rbv", '<g class="ticks"></g><g class="dk"></g><g class="bt"></g>');
    root.append(st); lights.before(under); ov.before(mid); ov.after(top);
    this._parts = [st, under, mid, top]; this._wrap = wrap; this._svg = svg; this._at = plan;
    const q = (e, c) => e.querySelector(c); this._el = { floor: q(under, ".fl"), glow: q(under, ".gl"), dim: q(mid, ".dim"), trail: q(mid, ".trail"), ticks: q(top, ".ticks"), dock: q(top, ".dk"), dot: q(top, ".bt") };
    this._mapAt = null;
    const fit = () => { for (const s of [mid, top]) for (const a of ["width", "height", "viewBox"]) if (s.getAttribute(a) !== svg.getAttribute(a)) s.setAttribute(a, svg.getAttribute(a) || ""); this._drawPlan(); };
    top.addEventListener("click", (e) => { if (e.target.closest(".tap")) this.onOpen?.(); });
    top.addEventListener("keydown", (e) => { if (e.target.closest(".bot") && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); this.onOpen?.(); } });
    this._ro = new ResizeObserver(fit); this._ro.observe(svg);
    if (this.parentNode !== wrap) wrap.append(this);
    fit(); if (this._loaded) this._update(true);
  }
  show(on, picked) { this._view = on; this._sel = picked; this._wrap?.classList.toggle("rb-on", on); this._update(true); }

  _wantLook(R) { return R.out; } // no need to wake a parked robot each time a dashboard opens
  _loading() {}
  _noMap() { if (this._el) rbSet(this._el.trail, ""); }
  _update(force) {
    if (!this._hass || !this._cfg || !this.isConnected || !this._parts) return;
    const R = new RbRobot(this._hass, this._cfg.entity), sig = [R.st, ...Object.values(R.ix).flat().map((e) => this._hass.states[e])];
    if (!force && this._sig && sig.length === this._sig.length && sig.every((x, i) => x === this._sig[i])) return;
    this._sig = sig; this._R = R;
    if (this._loaded && this._mapSel !== R.s("select.selected_map")?.state) { this._bot = this._dock = null; this._load(); }
    this._history(R); this._drawPlan();
    // a parked robot whose dock and rooms are known needs no map until its path is asked for
    const n = R.numbers(); if (this._plan && (R.out || this._view || !this._known || n?.list !== JSON.stringify(this._all) || Object.keys(n.to).length)) this._map(R);
  }
  _show(m) {
    rbSet(this._el.trail, rbTrail(m.lines, m.t, this._cfg));
    this._bot = m.bot; this._dock = m.dock; this._cover = m.cover; this._on = m.on; this._extra = m.extra; this._ticks(); this._drawPlan();
  }
  _drawPlan() {
    const P = this._plan, R = this._R, E = this._el; if (!P || !R || !E || !this._parts) return;
    const free = ["docked", "idle"].includes(R.phase), out = R.out && !["washing", "starting"].includes(R.phase), here = out ? this._planRoom(R.room) : null, job = R.job(), view = this._view, any = (id, f) => (this._on[id] || []).some((r) => f(r.id));
    const vb = (this._svg.getAttribute("viewBox") || "").split(" ").map(Number), fs = 12 * ((vb[2] || 1000) / (this._svg.clientWidth || +this._svg.getAttribute("width") || 340));
    // once it is home, what its path covered is what it did
    const did = (id) => (free ? !this._sel.length && (this._cover?.[id] ?? 0) >= RB_COVER : id !== here && any(id, (x) => this._done.has(x)));
    const cls = (id) => (!this._on[id]?.length ? (view && free && did(id) ? "did" : "") : free && any(id, (x) => this._sel.includes(x)) ? "pick" : !view ? "" : did(id) ? "did" : free ? "" : id === here && R.phase === "cleaning" && (!job.length || any(id, (x) => job.includes(x))) ? "now" : any(id, (x) => job.includes(x)) ? "want" : "");
    if (this._drawn !== P || !E.floor.firstChild) { this._drawn = P; E.floor.innerHTML = P.rooms.map((r) => `<polygon class="f" points="${r.pts.map((q) => q.join()).join(" ")}"/>`).join(""); }
    P.rooms.forEach((r, i) => E.floor.children[i].setAttribute("class", `f ${cls(r.id)}`));
    const done = view ? P.rooms.filter((r) => (free || this._on[r.id]?.length) && did(r.id)) : [];
    rbSet(E.dim, rbDim(done)); rbSet(E.ticks, rbTicks(done, fs));
    E.trail.style.opacity = view && R.phase !== "starting" && !(free && this._sel.length) ? 0.85 : 0; // starting: the picture is still the last clean's

    // true to scale, but no larger than 1.8% of the card on each side, so it looks the same size on a small floor that is drawn larger
    const { at, known } = this._where(here, fs), { bot, dock } = R.art, r = Math.max(Math.min(17.5, (this._wrap.parentNode?.clientWidth || this.getRootNode().host?.clientWidth || 1e4) * 0.0015 * fs), fs * 0.55), parked = R.home && !!at, back = r * RB_ART.back[dock]; this._known = known;
    const spot = known || (!parked && this._dock && { at: this._dock });
    if (spot && !parked) { const q = this._stand(spot.at, back, spot.tilt); this._put(E.dock, q.at, RB_ART.plan(bot, dock, false), "off", r, q.tilt); } else { rbSet(E.dock, ""); E.dock.removeAttribute("class"); }
    if (!at || R.phase === "offline") { rbSet(E.dot, ""); E.dot.removeAttribute("class"); rbSet(E.glow, ""); return; }
    const s = parked ? this._stand(at, back, known?.tilt) : { at, tilt: 0 }, warn = out && ["error", "stopped"].includes(R.phase);
    this._put(E.dot, s.at, `<g class="bot" tabindex="0" role="button" aria-label="Open robot controls">${warn ? '<circle class="hot" r="2.1"/>' : ""}${RB_ART.plan(bot, parked ? dock : null, parked)}<circle class="tap" r="2.1"/></g>`, parked ? "home" : warn ? "warn" : out ? "" : "rest", r, s.tilt);
    // the glow stays inside the walls of its room, as light does
    const room = parked && P.rooms.find((q) => rbInside(...s.at, q.pts));
    rbSet(E.glow, parked ? `${room ? `<clipPath id="rbv-in"><polygon points="${room.pts.map((q) => q.join()).join(" ")}"/></clipPath>` : ""}<g${room ? ' clip-path="url(#rbv-in)"' : ""}><circle class="halo${R.battery != null && R.battery < 100 ? " pulse" : ""}" cx="${s.at[0].toFixed(1)}" cy="${s.at[1].toFixed(1)}" r="${(r * 2.9).toFixed(1)}"/></g>` : "");
  }
}

if (!customElements.get("roborock-layer")) customElements.define("roborock-layer", RoborockLayer);
if (!customElements.get("roborock-panel")) customElements.define("roborock-panel", RoborockPanel);
if (!customElements.get("roborock-card")) {
  customElements.define("roborock-card", RoborockCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: "roborock-card", name: "Roborock Card", description: "A slim robot card with quick actions, and a popup with your floorplan and every control", preview: true });
  console.info(`%c ROBOROCK-CARD %c ${RB_VERSION} `, "background:#5ec8e5;color:#0b1122;font-weight:600", "");
}
