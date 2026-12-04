// The validator: every reference in a game's data must resolve. Works on a game loaded with
// loadGame() + boot(): rooms, hotspots, props, actors, items, dialogs, scripts, conditions, assets,
// walk polygons (valid, reachable points) and strings in every language; sequences (their steps, the
// rooms they show, the props they move) and the intro and gate start options.
// Acts that keep flags (`fresh` with `keep`): a kept flag must be set somewhere (an error) and tested
// somewhere (a warning); a flag it leaves behind on purpose (`leave`) is not kept too (an error) and is set
// somewhere (a warning); each flag's values as the data sets them, and where it is set and tested, are
// returned with the acts' hand-over variants (tools/lib/handoff.mjs checks the hand-over from traced runs).
/** @typedef {{level: "error" | "warning", where: string, msg: string}} Issue */
/** @typedef {{flag: string, values: string[] | null, setAt: string[], testedAt: string[]}} KeptFlag
 *   values: what the data sets it to (true, a value), null when it counts (inc) or a game's action sets it */
/** @typedef {{id: string, fresh: boolean, keep: KeptFlag[], leave: KeptFlag[], variants: number | null}} ActHandoff
 *   leave: what the act leaves behind on purpose (the act's `leave`), told as the kept flags are
 *   variants: how many ways the act can begin (each kept flag's values and unset); 1 for the first act, null when a
 *   kept flag counts, or when the act isn't fresh after another (all the act before leaves comes along) */

const FACINGS = new Set(["left", "right", "up", "down", "se", "ne", "sw", "nw"]);
const EASES = new Set(["linear", "in", "out", "inOut"]);
const PLACES = new Set(["bl", "br", "tl", "tr", "c"]);

/**
 * @param {any} C the Cutaway namespace of a booted game
 * @param {{languages?: string[], demo?: any, title?: any, intro?: string, gate?: any}} [o]  (o: the game's start options)
 * @returns {{issues: Issue[], texts: Set<string>, acts: ActHandoff[], flags: {set: Set<string>, tested: Set<string>, testedInPlay: Set<string>,
 *   values: Record<string, string[] | null>, setAt: Record<string, string[]>, testedAt: Record<string, string[]>}}}
 */
export function validate(C, o = {}) {
  /** @type {Issue[]} */
  const issues = [];
  const err = (where, msg) => issues.push({ level: "error", where, msg });
  const warn = (where, msg) => issues.push({ level: "warning", where, msg });
  const texts = new Set(), keys = new Set();
  const flagsSet = new Set(), flagsTested = new Set();
  /** @type {Map<string, Set<string> | null>} each flag's values as set (null: counted, or set by a game's action) */
  const flagValues = new Map();
  /** @type {Map<string, string[]>} */
  const setAt = new Map(), testedAt = new Map();
  const AT = 5;   // places kept per flag
  /** flags tested by more than the hints (what the game does, not only what it hints at) */
  const testedInPlay = new Set();
  /** @param {Map<string, string[]>} m @param {string} f @param {string} where */
  const note = (m, f, where) => { let l = m.get(f); if (!l) m.set(f, (l = [])); if (l.length < AT && !l.includes(where)) l.push(where); };
  /** A flag set somewhere, to a value (undefined: unknown, many). @param {string} f @param {string} where @param {any} [v] */
  const setFlag = (f, where, v) => {
    flagsSet.add(f); note(setAt, f, where);
    if (v === undefined) flagValues.set(f, null);
    else { const vs = flagValues.get(f); if (vs !== null) { if (vs) vs.add(String(v)); else flagValues.set(f, new Set([String(v)])); } }
  };
  /** @param {string} f @param {string} where */
  const testFlag = (f, where) => { flagsTested.add(f); note(testedAt, f, where); if (!where.startsWith("hints.")) testedInPlay.add(f); };
  const actions = new Set(C.script.names());
  /** game time (time.js): its flags `day` and `time` read as set from the start */
  const timeUsed = !!C.time?.used;
  const roomIds = new Set(C.room.ids()), itemIds = new Set(C.item.ids()), dialogIds = new Set(C.dialog.ids());
  const actorIds = new Set(C.actors.all().map((a) => a.id));
  const actIds = new Set(C.act.ids());
  const sequenceIds = new Set(C.sequence?.ids() ?? []);
  /** rooms shown as shots (by sequences) or stills (the title, the gate): they need no walk area */
  const stills = new Set([o.title?.room, o.title?.splash?.room, o.gate?.room].filter(Boolean));
  let filming = false;                                   // checking a sequence: a goto shows a room, nobody goes there
  /** @param {any} s */
  const shots = (s) => {
    if (Array.isArray(s)) s.forEach(shots);
    else if (s && typeof s === "object") { if (typeof s.goto === "string") stills.add(s.goto); for (const k of ["then", "else", "once"]) shots(s[k]); }
  };
  for (const id of sequenceIds) shots(C.sequence.get(id).steps);
  const party = new Set(C.party.members());
  /** @type {Map<string, Set<string>>} object ids per room (props and hotspots) */
  const objects = new Map();
  for (const id of roomIds) {
    const r = C.room.get(id);
    objects.set(id, new Set([...(r.props ?? []).map((p) => p.id).filter(Boolean), ...Object.keys(r.hotspots ?? {})]));
  }
  /** points that must be reachable, per room: [x, y, where] */
  const mustReach = new Map([...roomIds].map((id) => [id, []]));

  const text = (t, where) => {
    if (typeof t !== "string") { err(where, "text must be a string, got " + JSON.stringify(t)); return; }
    if (t.startsWith("@")) keys.add(t.slice(1)); else texts.add(t);
  };
  const asset = (name, where) => { if (!C.assets.has(name)) err(where, `unknown image or animation "${name}"`); };
  const item = (id, where) => { if (!itemIds.has(id)) err(where, `unknown item "${id}"`); };
  const room = (id, where) => { if (!roomIds.has(id)) err(where, `unknown room "${id}"`); };
  const actor = (id, where) => { if (!actorIds.has(id)) err(where, `unknown actor "${id}"`); };
  const xy = (v, where) => { if (!Array.isArray(v) || v.length !== 2 || !v.every(Number.isFinite)) err(where, "expected [x, y], got " + JSON.stringify(v)); return Array.isArray(v); };
  /** a prop of the script's room (moved or played: the scene's own props, by bare id) */
  const prop = (id, roomId, where) => {
    if (!roomId) { warn(where, `prop "${id}" outside a room (a script with no room of its own)`); return; }
    if (!(C.room.has(roomId) && (C.room.get(roomId).props ?? []).some((p) => p.id === id))) err(where, `unknown prop "${id}" in room "${roomId}"`);
  };
  const ms = (v, where) => { if (v !== undefined && !(Number(v) >= 0)) err(where, "ms must be a number >= 0"); };
  const ease = (v, where) => { if (v !== undefined && !EASES.has(v)) err(where, `unknown ease "${v}" (linear, in, out, inOut)`); };
  /** "room/id" or a bare id in the script's room */
  const object = (ref, roomId, where) => {
    const [r, id] = String(ref).includes("/") ? String(ref).split("/") : [roomId, String(ref)];
    if (!r) { warn(where, `object "${ref}" outside a room: write "room/${ref}"`); return; }
    if (!objects.get(r)?.has(id)) err(where, `unknown object "${ref}" in room "${r}"`);
  };

  /** @param {any} c @param {string} roomId @param {string} where */
  function cond(c, roomId, where) {
    if (c === undefined || c === null) return;
    if (Array.isArray(c)) { c.forEach((x) => cond(x, roomId, where)); return; }
    if (typeof c === "object") {
      if ("and" in c) return cond(c.and, roomId, where);
      if ("or" in c) return cond(c.or, roomId, where);
      if ("not" in c) return cond(c.not, roomId, where);
      return err(where, "unknown condition " + JSON.stringify(c));
    }
    const s = String(c).trim().replace(/^!/, "");
    // a flag compared with a number or a clock time ("chits>=80", "time>=22:00", "day=2"): names never hold a colon
    const cmp = /^([^<>!=\s:]+)\s*(>=|<=|!=|>|<|=)\s*(.*)$/.exec(s);
    const clockTime = (v) => /^\d{1,2}:\d{2}$/.test(v);
    if (cmp && (cmp[2] !== "=" || clockTime(cmp[3].trim()) || cmp[1] === "day" || cmp[1] === "time")) {
      const v = cmp[3].trim();
      if (cmp[2] !== "!=" && (v === "" || (!Number.isFinite(Number(v)) && !clockTime(v)))) err(where, `condition "${c}" compares with "${v}", not a number`);
      // the game's clock counts minutes: "time>=22" holds from 00:22 on
      else if (timeUsed && cmp[1] === "time" && v !== "" && Number.isFinite(Number(v))) warn(where, `condition "${c}" compares the minutes of the day with ${v}: write a clock time ("time${cmp[2]}${v}:00")`);
      if (!(timeUsed && (cmp[1] === "day" || cmp[1] === "time"))) testFlag(cmp[1], where);
      return;
    }
    const colon = s.indexOf(":");
    if (colon < 0) { testFlag(s.split("=")[0], where); return; }
    const kind = s.slice(0, colon), arg = s.slice(colon + 1);
    if (kind === "has") item(arg, where);
    else if (kind === "visited") room(arg, where);
    else if (kind === "is") actor(arg, where);
    else if (kind === "hidden") object(arg, roomId, where);
    else if (kind === "state") object(arg.split("=")[0], roomId, where);
    else if (kind === "at") { const [a, r] = arg.split("="); actor(a, where); room(r, where); }
    else if (kind === "setting") {
      const [k, v] = arg.split("="), d = C.settings?.defined.find((x) => x.key === k);
      if (!d && !(k in (C.settings?.values ?? {}))) err(where, `unknown setting "${k}"`);
      else if (d && !d.options.some(([o]) => String(o) === v)) err(where, `setting "${k}" has no option "${v}"`);
    }
    else if (kind === "moment" || kind === "seen") { if (!C.time?.moments.has(arg)) err(where, `unknown moment "${arg}"`); }
    else err(where, `unknown condition "${c}"`);
  }

  /** where each once's mark is: the engine's path of the step (an if's then and else, a once's own and its else, add nothing to it) */
  const onceMarks = new Map();
  /** A branch as the engine runs it: one step is a list of one (its path gets ".0"). @param {any} x */
  const branch = (x) => (x === undefined || x === null || Array.isArray(x) ? x : [x]);
  /** Keys a step with if or once has that the engine doesn't read. @param {any} s @param {string[]} keys @param {string} where */
  const only = (s, keys, where) => {
    const extra = Object.keys(s).filter((k) => !keys.includes(k));
    if (extra.length) err(where, `a step with "${keys[0]}" reads only ${keys.join(", ")}: ${extra.map((k) => `"${k}"`).join(", ")} would do nothing (a step of its own?)`);
  };
  /** @param {any} s @param {string} roomId @param {string} where */
  function script(s, roomId, where) {
    if (s === undefined || s === null) return;
    if (Array.isArray(s)) {
      s.forEach((x, i) => {
        if (x === null || x === undefined) err(`${where}.${i}`, `a step that is ${x}: the engine stops there and the rest of the script is lost`);
        else script(x, roomId, `${where}.${i}`);
      });
      return;
    }
    if (typeof s === "string") { text(s, where); return; }
    if (typeof s !== "object") { err(where, "a script step must be a string or an object"); return; }
    if ("if" in s) { only(s, ["if", "then", "else"], where); cond(s.if, roomId, where); script(branch(s.then), roomId, where + ".then"); script(branch(s.else), roomId, where + ".else"); return; }
    if ("once" in s) {
      only(s, ["once", "else"], where);
      const mark = where.replace(/\.(then|else|once)(?=\.|$)/g, ""), other = onceMarks.get(mark);
      if (other !== undefined && other !== where) err(where, `this once shares its mark with the once at ${other} (the same place in an if's then and else, or in a once and its else): whichever runs first uses up both; put one a step further`);
      else onceMarks.set(mark, where);
      script(branch(s.once), roomId, where + ".once"); script(branch(s.else), roomId, where + ".else");
      return;
    }
    const name = Object.keys(s).find((k) => actions.has(k));
    if (!name) { err(where, "unknown action " + JSON.stringify(s)); return; }
    const v = s[name];
    // a game's action that says which flags it sets or reads (Cutaway.script.action(name, fn, { sets, tests }))
    const meta = C.script.meta?.(name);
    if (meta) {
      try { for (const f of meta.sets?.(s) ?? []) setFlag(String(f), where); for (const f of meta.tests?.(s) ?? []) testFlag(String(f), where); }
      catch (e) { err(where, `${name}: ${e.message}`); }
    }
    switch (name) {
      case "say": if ("text" in s) { actor(v, where); text(s.text, where); } else text(v, where); break;
      case "narrate": case "end": text(v, where); break;
      case "card": text(v, where); if (s.title !== undefined) text(s.title, where + ".title"); break;
      case "act": if (v !== "next" && !actIds.has(v)) err(where, `unknown act "${v}"`); break;
      case "walk": if (Array.isArray(v)) xy(v, where); else { actor(v, where); xy(s.to, where); } break;
      case "face": { const f = "to" in s ? s.to : v; if ("to" in s) actor(v, where); if (!FACINGS.has(f)) err(where, `unknown facing "${f}"`); break; }
      case "anim": {
        const [a, k] = String(v).includes(":") ? String(v).split(":") : [null, String(v)];
        if (a) { actor(a, where); const def = C.actors.get(a)?.def; if (def && !def.costume[k]) err(where, `actor "${a}" has no costume animation "${k}"`); }
        break;
      }
      case "wait": if (!Number.isFinite(Number(v))) err(where, "wait needs milliseconds"); break;
      case "time": {
        const t = String(v).trim();
        if (!(t === "next" || /^\+\d+$/.test(t) || /^\d{1,2}:\d{2}$/.test(t))) err(where, `time "${t}": "next", "+minutes" or a clock time "22:00"`);
        if (s.day !== undefined && !/^\+?\d+$/.test(String(s.day).trim())) err(where, `day "${s.day}": a number, or "+1"`);
        if (s.day !== undefined && !/^\d{1,2}:\d{2}$/.test(t)) err(where, "a new day needs its clock time: { time: \"18:00\", day: \"+1\" }");
        break;
      }
      case "give": item(v, where); if (s.to) actor(s.to, where); break;
      case "take": item(v, where); if (s.hide) object(s.hide, roomId, where); break;
      case "remove": item(v, where); if (s.from) actor(s.from, where); break;
      case "set": setFlag(String(v), where, "value" in s ? s.value : true); break;
      case "unset": flagsSet.add(String(v)); note(setAt, String(v), where); break;
      case "inc": setFlag(String(v), where); break;
      case "state": object(v, roomId, where); break;
      case "show": case "hide": {
        object(v, roomId, where);
        const [r, id] = String(v).includes("/") ? String(v).split("/") : [roomId, String(v)];
        const p = r ? (C.room.get(r)?.props ?? []).find((/** @type {any} */ q) => q.id === id) : null;
        if (p && p.if !== undefined) warn(where, `{ ${name} } on the prop "${id}", a prop with if: its condition decides when it is there, and the state { ${name} } sets is one more`);
        break;
      }
      case "goto":
        room(v, where);
        if (filming) stills.add(v);
        else if (s.at && xy(s.at, where) && roomIds.has(v)) mustReach.get(v).push([s.at[0], s.at[1], where, true]);
        if (s.transition !== undefined && typeof s.transition !== "boolean" && s.transition !== "dissolve") err(where, `unknown transition "${s.transition}" (false or "dissolve")`);
        if (s.dissolve !== undefined && !(Number(s.dissolve) > 0)) err(where, "dissolve is a length in ms");
        break;
      case "camera": if (v !== "follow") xy(v, where); ms(s.ms, where); ease(s.ease, where); break;
      case "move":
        prop(String(v), roomId, where);
        if (s.to !== undefined) xy(s.to, where); else if (s.by !== undefined) xy(s.by, where); else err(where, "move needs to: [x, y] or by: [dx, dy]");
        ms(s.ms, where); ease(s.ease, where);
        break;
      case "play": prop(String(v), roomId, where); if (s.anim !== undefined) asset(s.anim, where); break;
      case "open": case "close": {
        // "room/id" names a door of a room the scene may have gone to (after a goto, in a dialog)
        const [r, id] = String(v).includes("/") ? String(v).split("/") : [roomId, String(v)];
        prop(id, r, where);
        if (s.sfx !== undefined && C.sfx && !C.sfx.has(s.sfx)) err(where, `unknown sound "${s.sfx}"`);
        break;
      }
      case "letterbox": if (typeof v !== "boolean" && !(Number(v) >= 0)) err(where, "letterbox is true, false or the bars' height in px"); ms(s.ms, where); ease(s.ease, where); break;
      case "caption":
        if (v !== false && v !== null) text(v, where);
        if (s.at !== undefined && !PLACES.has(s.at)) err(where, `unknown caption place "${s.at}" (bl, br, tl, tr, c)`);
        for (const b of [s.blip, typeof s.type === "string" ? s.type : undefined]) if (b !== undefined && C.sfx && !C.sfx.has(b)) err(where, `unknown sound "${b}"`);
        ms(s.ms, where);
        break;
      case "dissolve": if (!(Number(v) > 0)) err(where, "dissolve is a length in ms"); break;
      case "sequence": if (!sequenceIds.has(v)) err(where, `unknown sequence "${v}"`); break;
      case "shot": if (typeof v !== "string") err(where, "shot is a name"); break;
      case "place": actor(v, where); if (s.room) room(s.room, where); if (s.at) xy(s.at, where); break;
      case "switch": case "lock": case "unlock": case "stay": case "follow": actor(v, where); if (!party.has(v)) err(where, `"${v}" is not in the party`); break;
      case "music": music(v, where); break;
      case "stinger": if (C.score && !C.score.getStinger(v)) err(where, `unknown stinger "${v}"`); break;
      case "sfx": if (C.sfx && !C.sfx.has(v)) err(where, `unknown sound "${v}"`); if (s.at) xy(s.at, where); break;
      case "fade": if (!["in", "out"].includes(v) && !(Number(v) >= 0 && Number(v) <= 1)) err(where, 'fade is "in", "out" or a level 0..1'); break;
      case "dialog": {
        if (!dialogIds.has(v)) err(where, `unknown dialog "${v}"`);
        else if (s.node && !C.dialog.get(v)[s.node]) err(where, `dialog "${v}" has no node "${s.node}"`);
        break;
      }
    }
  }

  /** A music state: a theme id or { theme, section, intensity }. @param {any} m @param {string} where */
  function music(m, where) {
    if (!C.score || m === undefined) return;
    const st = typeof m === "string" ? { theme: m } : m;
    if (typeof st !== "object" || st === null) { err(where, "music is a theme id or { theme, section, intensity }"); return; }
    if (st.theme && !C.score.has(st.theme)) { err(where, `unknown music theme "${st.theme}"`); return; }
    if (st.section && st.theme && !C.score.get(st.theme).sections[st.section]) err(where, `theme "${st.theme}" has no section "${st.section}"`);
    if (st.intensity !== undefined && !(st.intensity >= 0 && st.intensity <= 1)) err(where, "intensity goes from 0 to 1");
  }

  /** @param {number[]} flat @param {string} where */
  function polygon(flat, where) {
    if (!Array.isArray(flat) || flat.length < 6 || flat.length % 2 || !flat.every(Number.isFinite)) {
      err(where, "a polygon needs at least 3 points as x,y pairs"); return null;
    }
    const p = []; for (let i = 0; i < flat.length; i += 2) p.push([flat[i], flat[i + 1]]);
    let area = 0;
    for (let i = 0; i < p.length; i++) { const [a, b] = [p[i], p[(i + 1) % p.length]]; area += a[0] * b[1] - b[0] * a[1]; }
    if (Math.abs(area) < 1) err(where, "polygon has no area");
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    for (let i = 0; i < p.length; i++) for (let j = i + 2; j < p.length; j++) {
      if (i === 0 && j === p.length - 1) continue;
      const [a, b, c, d] = [p[i], p[(i + 1) % p.length], p[j], p[(j + 1) % p.length]];
      if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) { err(where, "polygon edges cross each other"); return p; }
    }
    return p;
  }

  for (const id of roomIds) {
    const r = C.room.get(id), w = `room ${id}`;
    if (r.name) text(r.name, w + ".name");
    if (r.background) asset(r.background, w + ".background");
    (r.walk ?? []).forEach((poly, i) => polygon(poly, `${w}.walk.${i}`));
    (r.holes ?? []).forEach((poly, i) => polygon(poly, `${w}.holes.${i}`));
    if (!(r.walk ?? []).length && !stills.has(id) && !r.observe) warn(w, "no walkable area");
    // a walk area beyond the room's size: the camera won't scroll there (a wide room without its `size`?)
    const rw = r.size?.[0] ?? C.display?.width ?? 0, rh = r.size?.[1] ?? C.display?.height ?? 0;
    const far = (r.walk ?? []).flat().filter((v, i) => (i % 2 ? v > rh + 1 : v > rw + 1));
    if (rw && rh && far.length) warn(w, `the walk area reaches beyond the room's size ${rw}x${rh}: give the room its size`);
    for (const [i, p] of (r.props ?? []).entries()) {
      const pw = `${w}.props.${p.id ?? i}`;
      asset(p.image, pw);
      for (const img of Object.values(p.states ?? {})) asset(img, pw + ".states");
      xy(p.at, pw + ".at");
      cond(p.if, id, pw + ".if");
      if (p.front !== undefined && (!Array.isArray(p.front) || p.front.length < 4 || p.front.length % 2 || p.front.some((v) => !Number.isFinite(v))))
        err(pw + ".front", "a front line is a list of room points [x1, y1, x2, y2, ...], at least two");
    }
    for (const f of r.foreground ?? []) asset(f.image, w + ".foreground");
    for (const [hid, h] of Object.entries(r.hotspots ?? {})) {
      const hw = `${w}.hotspots.${hid}`;
      if (h.name !== undefined) text(h.name, hw + ".name"); else warn(hw, "no name (the hover label shows the id)");
      if (h.poly) polygon(h.poly, hw + ".poly");
      else if (h.rect) { if (h.rect.length !== 4 || h.rect[2] <= 0 || h.rect[3] <= 0) err(hw, "rect is [x, y, w, h] with w, h > 0"); }
      else if (!(r.props ?? []).some((p) => p.id === (h.prop ?? hid))) err(hw, `no poly, rect or prop "${h.prop ?? hid}" to click on`);
      if (h.walkTo && xy(h.walkTo, hw + ".walkTo")) mustReach.get(id).push([h.walkTo[0], h.walkTo[1], hw + ".walkTo"]);
      if (h.face && !FACINGS.has(h.face)) err(hw, `unknown facing "${h.face}"`);
      cond(h.if, id, hw + ".if");
      for (const v of ["look", "talk", "use", "take"]) script(h[v], id, `${hw}.${v}`);
      for (const [it, s] of Object.entries(h.with ?? {})) { if (it !== "*") item(it, `${hw}.with`); script(s, id, `${hw}.with.${it}`); }
      if (h.exit) {
        room(h.exit.to, hw + ".exit");
        if (h.exit.at && xy(h.exit.at, hw + ".exit.at") && roomIds.has(h.exit.to)) mustReach.get(h.exit.to).push([h.exit.at[0], h.exit.at[1], hw + ".exit.at", true]);
        if (h.exit.door !== undefined && !(r.props ?? []).some((p) => p.id === h.exit.door)) err(hw + ".exit.door", `no prop "${h.exit.door}" in the room (the door standing open)`);
        if (h.exit.door !== undefined && !h.walkTo) warn(hw, "a door without a walkTo: give it one at the door, so everyone walks up to it");
        if (h.exit.sfx !== undefined && C.sfx && !C.sfx.has(h.exit.sfx)) err(hw + ".exit.sfx", `unknown sound "${h.exit.sfx}"`);
      }
    }
    script(r.enter, id, w + ".enter");
    music(r.music, w + ".music");
    room_extras(r, id, w);
  }

  /** A sound place: at a room point, a reach beyond its near. @param {any} p @param {string} where */
  function place(p, where) {
    if (!(Array.isArray(p.at) && p.at.length === 2 && p.at.every(Number.isFinite))) err(where + ".at", "at is a room point [x, y]");
    if (p.reach !== undefined && !(p.reach > 0)) err(where + ".reach", "reach is a distance in px, over 0");
    if (p.near !== undefined && !(p.near >= 0 && p.near < (p.reach ?? 240))) err(where + ".near", "near is a distance in px under the reach");
  }

  /** light, effects, ambience and depth scale of a room */
  function room_extras(r, id, w) {
    const color = (c, where) => { if (c !== undefined && !/^#([0-9a-f]{6}|[0-9a-f]{3})$/i.test(c)) err(where, `colour "${c}" is not #rrggbb`); };
    if (r.mic !== undefined) {
      if (!xy(r.mic.at, w + ".mic.at")) { /* reported */ }
      if (r.mic.clear !== undefined && !(r.mic.clear >= 0)) err(w + ".mic.clear", "clear is a distance in px");
      if (r.mic.lost !== undefined && !(r.mic.lost > (r.mic.clear ?? 40))) err(w + ".mic.lost", "lost is further than clear");
      if (r.mic.noise !== undefined && !(r.mic.noise >= 0 && r.mic.noise <= 1)) err(w + ".mic.noise", "noise goes from 0 to 1");
    }
    if (r.lines !== undefined && !["over", "top", "bottom"].includes(r.lines)) err(w + ".lines", `lines "${r.lines}": "over", "top" or "bottom"`);
    if (r.post !== undefined) {
      if (!Array.isArray(r.post)) err(w + ".post", "post is a list of passes: [{ palette: [...] }, { scanlines: 2 }]");
      else if (!C.post) err(w + ".post", "post-effects need post.js in the page (after fx.js)");
      else r.post.forEach((p, i) => {
        const pw = `${w}.post.${i}`, names = new Set(C.post.names()), name = Object.keys(p ?? {}).find((k) => names.has(k));
        if (!name) { err(pw, `unknown post-effect ${JSON.stringify(p)} (${[...names].join(", ")})`); return; }
        if (name === "palette") { if (!Array.isArray(p.palette) || p.palette.length < 2) err(pw, "a palette is a list of at least two #rrggbb"); else p.palette.forEach((c, j) => color(c, `${pw}.palette.${j}`)); }
        if (name === "tint") color(p.tint, pw + ".tint");
      });
    }
    if (r.light) {
      const L = r.light;
      if (L.ambient !== undefined && !(L.ambient >= 0 && L.ambient <= 2)) err(w + ".light", "ambient goes from 0 to 2");
      color(L.color, w + ".light.color");
      const ids = new Set();
      (L.lamps ?? []).forEach((l, i) => {
        const lw = `${w}.light.lamps.${l.id ?? i}`;
        xy(l.at, lw + ".at");
        if (!(l.r > 0)) err(lw, "a lamp needs a reach r > 0");
        if (l.flicker !== undefined && !(l.flicker >= 0 && l.flicker <= 1)) err(lw, "flicker goes from 0 to 1");
        color(l.color, lw + ".color");
        cond(l.if, id, lw + ".if");
        if (l.id) ids.add(l.id);
      });
      r.__lampIds = ids;
    }
    const KINDS = new Set(C.fx ? Object.keys(C.fx.kinds) : []);
    (r.fx ?? []).forEach((f, i) => {
      const fw = `${w}.fx.${i}`;
      if (!KINDS.has(f.kind)) { err(fw, `unknown effect "${f.kind}"`); return; }
      if (f.poly) polygon(f.poly, fw + ".poly");
      if (f.rect && (f.rect.length !== 4 || f.rect[2] <= 0 || f.rect[3] <= 0)) err(fw, "rect is [x, y, w, h] with w, h > 0");
      if (["haze", "dust", "rain", "mist"].includes(f.kind) && !f.poly && !f.rect) err(fw, `"${f.kind}" needs a poly or rect`);
      if (f.kind === "mist") asset(f.image, fw + ".image");
      if (["drip", "steam"].includes(f.kind) && !xy(f.at, fw + ".at")) return;
      if (f.kind === "sparkle" && !(Array.isArray(f.points) && f.points.every((p) => Array.isArray(p) && p.length === 2))) err(fw, "sparkle needs points: [[x, y], ...]");
      color(f.color, fw + ".color");
      cond(f.if, id, fw + ".if");
      if (f.lamp && !r.__lampIds?.has(f.lamp)) err(fw, `unknown lamp "${f.lamp}"`);
    });
    delete r.__lampIds;
    for (const a of r.ambience ?? []) {
      const n = typeof a === "string" ? a : a?.sfx;
      if (C.sfx && !C.sfx.get(n)?.loop) err(w + ".ambience", `"${n}" is not a sound loop`);
      const tune = C.sfx?.get(n)?.loop?.theme;
      if (tune && C.score && !C.score.has(tune)) err(w + ".ambience", `"${n}" plays an unknown music theme "${tune}"`);
      if (typeof a === "object" && a?.at !== undefined) place(a, `${w}.ambience.${n}`);
    }
    if (r.music && typeof r.music === "object" && r.music.at !== undefined) place(r.music, w + ".music");
    // extras (extras.js): their costumes exist; where they stand and walk is walkable
    const xmap = r.extras?.length ? C.walk.create({ walk: r.walk ?? [], holes: r.holes ?? [] }) : null;
    (r.extras ?? []).forEach((x, i) => {
      const xw = `${w}.extras.${i}`;
      if (!C.extras) { err(xw, "a room's extras need extras.js loaded (after time.js)"); return; }
      if (!x?.costume?.idle) { err(xw, "an extra needs a costume with an idle animation"); return; }
      for (const [k, e] of Object.entries(x.costume)) for (const n of typeof e === "string" ? [e] : Object.values(e ?? {})) asset(n, `${xw}.costume.${k}`);
      if (x.path?.length && !x.costume.walk) err(xw, "an extra with a path needs a walk animation");
      const pts = [x.at, ...(x.path ?? [])];
      if (!pts.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) { err(xw, "at and path are [x, y] points"); return; }
      if (x.loop !== undefined && x.loop !== "around" && x.loop !== "back") err(xw + ".loop", 'loop is "around" or "back"');
      if (x.block && x.path?.length) warn(xw, "block only holds an extra that stands (one with a path walks out of its hole)");
      if (x.if !== undefined) cond(x.if, id, xw + ".if");
      if (x.apart && x.path?.length) warn(xw, "apart is for an extra that stands (behind a counter, on a crate): one with a path walks");
      if (xmap && (r.walk ?? []).length) for (const p of pts) if (!(x.apart && !x.path?.length) && !xmap.inside({ x: p[0], y: p[1] })) warn(xw, `[${p}] is outside the walk map: it would stand or walk where nobody can (one that stands there on purpose: apart: true)`);
    });
    if (r.scale) {
      const ok = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && p[1] > 0;
      if (!ok(r.scale.far) || !ok(r.scale.near)) err(w + ".scale", "scale is { far: [y, scale], near: [y, scale] }");
    }
  }

  for (const p of C.room.geometryIssues?.() ?? []) err("geometry", p);
  for (const h of C.edits?.orphans?.() ?? []) warn("edits layer", `a hotspot "${h}" its room doesn't have: left out (take it out of the layer)`);

  for (const a of C.actors.all()) {
    const d = a.def, w = `actor ${a.id}`;
    text(a.name, w + ".name");
    for (const [k, e] of Object.entries(d.costume ?? {})) {
      for (const n of typeof e === "string" ? [e] : Object.values(e ?? {})) asset(n, `${w}.costume.${k}`);
    }
    if (!d.costume) { if (d.room) err(w, "an actor without a costume is a voice only: it can't start in a room"); }
    else if (!d.costume.idle) err(w, "costume needs an idle animation");
    (d.poses ?? []).forEach((p, i) => {
      cond(p.if, d.room ?? "", `${w}.poses.${i}.if`);
      if ("speed" in p && !(Array.isArray(p.speed) && p.speed.length === 2 && p.speed.every((v) => typeof v === "number" && v > 0))) err(`${w}.poses.${i}.speed`, "a pose's speed is [x, y] in px per second");
      for (const [k, e] of Object.entries(p)) if (k !== "if" && k !== "speed") for (const n of typeof e === "string" ? [e] : Object.values(e ?? {})) asset(n, `${w}.poses.${i}.${k}`);
    });
    if (d.portrait) asset(d.portrait, w + ".portrait");
    if (d.room) { room(d.room, w + ".room"); if (d.at && roomIds.has(d.room)) mustReach.get(d.room).push([d.at[0], d.at[1], w + ".at", true]); }
    script(d.look, d.room ?? "", w + ".look");
    script(d.talk, d.room ?? "", w + ".talk");
    for (const [it, s] of Object.entries(d.with ?? {})) { if (it !== "*") item(it, w + ".with"); script(s, d.room ?? "", `${w}.with.${it}`); }
  }

  for (const id of itemIds) {
    const it = C.item.get(id), w = `item ${id}`;
    if (it.name !== undefined) text(it.name, w + ".name");
    if (it.icon) asset(it.icon, w + ".icon"); else warn(w, "no icon");
    script(it.look, "", w + ".look");
    for (const [o2, s] of Object.entries(it.combine ?? {})) { item(o2, w + ".combine"); script(s, "", `${w}.combine.${o2}`); }
  }

  for (const id of dialogIds) {
    const d = C.dialog.get(id);
    for (const [node, n] of Object.entries(d)) {
      const w = `dialog ${id}.${node}`, choices = Array.isArray(n) ? n : n.choices;
      if (!Array.isArray(choices)) { err(w, "a node is a list of choices or { enter, choices }"); continue; }
      if (!Array.isArray(n)) script(n.enter, "", w + ".enter");
      choices.forEach((c, i) => {
        text(c.text, `${w}.${i}.text`);
        cond(c.if, "", `${w}.${i}.if`);
        script(c.then, "", `${w}.${i}.then`);
        if (c.goto && c.goto !== "end" && !d[c.goto]) err(`${w}.${i}`, `goto unknown node "${c.goto}"`);
      });
    }
  }

  // acts: their rooms, actors and start steps; a demo lists acts that exist
  for (const id of actIds) {
    const a = C.act.get(id), w = `act ${id}`;
    room(a.room, w + ".room");
    if (a.actor) { actor(a.actor, w + ".actor"); if (!party.has(a.actor)) err(w + ".actor", `"${a.actor}" is not in the party`); }
    if (a.title !== undefined) text(a.title, w + ".title");
    if (a.name !== undefined) text(a.name, w + ".name");
    script(a.start, a.room, w + ".start");
    if (a.prologue !== undefined && !sequenceIds.has(a.prologue)) err(w + ".prologue", `unknown sequence "${a.prologue}"`);
  }
  // sequences: their steps in the room each goto shows (the props they move must be there)
  for (const id of sequenceIds) {
    const d = C.sequence.get(id), w = `sequence ${id}`;
    filming = true;
    if (d.steps === undefined) err(w, "a sequence needs steps");
    let at = "";
    (Array.isArray(d.steps) ? d.steps : [d.steps]).forEach((s, i) => {
      script(s, at, `${w}.steps.${i}`);
      if (s && typeof s === "object" && typeof s.goto === "string" && roomIds.has(s.goto)) at = s.goto;
    });
    script(d.after, at, w + ".after");
    filming = false;
  }
  if (o.intro !== undefined && !sequenceIds.has(o.intro)) err("intro", `unknown sequence "${o.intro}"`);
  if (o.gate) {
    if (o.gate.room !== undefined) room(o.gate.room, "gate.room");
    if (o.gate.view !== undefined) xy(o.gate.view, "gate.view");
    if (o.gate.prompt !== undefined) text(o.gate.prompt, "gate.prompt");
  }
  for (const id of o.demo?.acts ?? []) if (!actIds.has(id)) err("demo", `unknown act "${id}"`);
  if (o.demo?.text !== undefined) text(o.demo.text, "demo.text");
  if (o.title) {
    if (o.title.room) room(o.title.room, "title.room");
    if (o.title.splash) room(o.title.splash.room, "title.splash.room");
    if (o.title.splash?.prompt !== undefined) text(o.title.splash.prompt, "title.splash.prompt");
    if (o.title.logo) asset(o.title.logo, "title.logo");
    if (o.title.tagline !== undefined) text(o.title.tagline, "title.tagline");
    for (const k of ["name", "footer"]) if (o.title[k] !== undefined && typeof o.title[k] !== "string") err("title." + k, "must be a string");
    if (!actIds.size) warn("title", "a title screen needs acts (Cutaway.act) to start");
  }

  // hints: conditions, lines, and what they are about (hotspots, actors, items)
  const known = new Set([...itemIds, ...actorIds, ...[...objects].flatMap(([r, ids]) => [...ids].flatMap((h) => [h, `${r}/${h}`]))]);
  (C.hints?.all() ?? []).forEach((h, i) => {
    const w = `hints.${i}`;
    cond(h.if, "", w + ".if");
    const lines = Array.isArray(h.text) ? h.text : [h.text];
    if (!lines.length) err(w, "a hint needs text");
    lines.forEach((l, j) => text(l, `${w}.text.${j}`));
    for (const a of h.about === undefined ? [] : [].concat(h.about)) if (!known.has(a)) err(w + ".about", `"${a}" is no hotspot, actor or item`);
    if (h.act !== undefined && !actIds.has(h.act)) err(w + ".act", `unknown act "${h.act}"`);
  });

  // game time: routines and moments (time.js)
  if (C.time) {
    const clockTime = (v) => /^\d{1,2}:\d{2}$/.test(String(v ?? "").trim());
    const span = (e, w) => {
      if (!clockTime(e.from) || !clockTime(e.to)) { err(w, "from and to are clock times, \"22:00\""); return; }
      if (!(C.time.parse(e.from) < C.time.parse(e.to))) err(w, `${e.from} to ${e.to}: the end is before the start (on a game day from its start)`);
    };
    for (const [id, list] of C.time.routines) {
      const w = `routine ${id}`;
      if (!actorIds.has(id)) err(w, `unknown actor "${id}"`);
      list.forEach((e, i) => {
        const ew = `${w}.${i}`;
        span(e, ew);
        cond(e.if, e.room ?? "", ew + ".if");
        if (e.face !== undefined && !FACINGS.has(e.face)) err(ew, `unknown facing "${e.face}"`);
        if (e.room === null || e.room === undefined) return;
        room(e.room, ew + ".room");
        const watched = roomIds.has(e.room) && !!C.room.get(e.room).observe;
        for (const [k, pt] of [["at", e.at], ...(e.path ?? []).map((q, j) => [`path.${j}`, q])]) {
          if (pt === undefined) continue;
          if (xy(pt, `${ew}.${k}`) && roomIds.has(e.room) && !watched) mustReach.get(e.room).push([pt[0], pt[1], `${ew}.${k}`]);
        }
      });
    }
    for (const [id, m] of C.time.moments) {
      const w = `moment ${id}`;
      room(m.room, w + ".room");
      span(m, w);
      cond(m.if, m.room, w + ".if");
      script(m.play, m.room, w + ".play");
      script(m.unseen, m.room, w + ".unseen");
    }
  }

  if (C.score) {
    for (const id of C.score.ids()) for (const p of C.score.check(id)) err(`music theme ${id}`, p);
    for (const id of C.score.stingerIds()) for (const p of C.score.checkStinger(id)) err(`stinger ${id}`, p);
  }

  // reachability: every point the actors must stand on is walkable and connected to a way into the room
  // (an exit's arrival, a goto, an actor's start: a walk area of its own, like a boat, is fine if one leads there)
  for (const [id, pts] of mustReach) {
    if (!pts.length || C.room.get(id).observe) continue;   // a watched room: nobody walks there
    const map = C.walk.create({ walk: C.room.get(id).walk ?? [], holes: C.room.get(id).holes ?? [] });
    const ins = pts.filter((p) => p[3] && map.inside({ x: p[0], y: p[1] }));
    const from = ins.length ? ins : [pts[0]];
    /** @param {number} x0 @param {number} y0 @param {number} x @param {number} y */
    const reaches = (x0, y0, x, y) => { const p = map.path({ x: x0, y: y0 }, { x, y }), end = p[p.length - 1] ?? { x: x0, y: y0 }; return Math.hypot(end.x - x, end.y - y) <= 1; };
    for (const [x, y, where] of pts) {
      if (!map.inside({ x, y })) { err(where, `[${x}, ${y}] is outside the walkable area of "${id}"`); continue; }
      if (!from.some(([x0, y0]) => reaches(x0, y0, x, y))) err(where, `[${x}, ${y}] can't be reached from [${from[0][0]}, ${from[0][1]}] (or any other way in) in "${id}"`);
    }
  }

  // what the game's own code reads (Cutaway.state.readBy: a screen it draws) counts as tested, in play
  for (const r of C.state.readers?.() ?? []) for (const f of r.names) testFlag(f, `code ${r.where}`);

  for (const f of flagsTested) if (!f.startsWith("~") && !flagsSet.has(f)) err("flags", `flag "${f}" is tested but never set`);
  for (const f of flagsSet) if (!flagsTested.has(f)) warn("flags", `flag "${f}" is set but never tested`);

  // the hand-over between acts: what a fresh act keeps must be set somewhere, and asked about
  /** @param {string} f */
  const valuesOf = (f) => { const v = flagValues.get(f); return v === null ? null : v ? [...v].sort() : []; };
  /** @type {ActHandoff[]} */
  const acts = [...actIds].map((id, i) => {
    const a = C.act.get(id), w = `act ${id}.keep`, keep = Array.isArray(a.keep) ? a.keep.map(String) : [];
    if (a.keep !== undefined && !Array.isArray(a.keep)) err(w, "keep is a list of flags");
    if (keep.length && !a.fresh) warn(w, "keep does nothing without fresh: true (everything the act before leaves comes along)");
    for (const f of keep) {
      if (!flagsSet.has(f)) err(w, `keeps "${f}", which nothing sets`);
      else if (!flagsTested.has(f)) warn(w, `keeps "${f}", which nothing tests`);
    }
    // what it leaves behind on purpose (an earlier act sets it, this one reads it as unset): not kept, and set somewhere
    const lw = `act ${id}.leave`, leave = Array.isArray(a.leave) ? a.leave.map(String) : [];
    if (a.leave !== undefined && !Array.isArray(a.leave)) err(lw, "leave is a list of flags");
    if (leave.length && !a.fresh) warn(lw, "leave says nothing without fresh: true (everything the act before leaves comes along)");
    for (const f of leave) {
      if (keep.includes(f)) err(lw, `"${f}" is both kept and left behind`);
      else if (!flagsSet.has(f)) warn(lw, `leaves "${f}" behind, which nothing sets`);
    }
    const info = (/** @type {string} */ f) => ({ flag: f, values: valuesOf(f), setAt: setAt.get(f) ?? [], testedAt: testedAt.get(f) ?? [] });
    const kept = keep.map(info);
    const variants = i === 0 ? 1 : !a.fresh || kept.some((k) => k.values === null) ? null : kept.reduce((n, k) => n * (/** @type {string[]} */ (k.values).length + 1), 1);
    return { id, fresh: !!a.fresh, keep: kept, leave: leave.map(info), variants };
  });

  // texts the game shows through its own code (Cutaway.i18n.declare)
  for (const d of C.i18n.declared?.() ?? []) text(d.text, `declared: ${d.where}`);

  // strings: "@keys" must exist in every language; literal texts need a translation in every other one
  const langs = o.languages ?? [C.i18n.language];
  for (const k of keys) for (const l of langs) if (!(k in C.i18n.strings(l))) err("strings", `"@${k}" missing in "${l}"`);
  for (const l of langs.slice(1)) {
    const table = C.i18n.strings(l), missing = [...texts].filter((t) => !(t in table));
    if (missing.length) warn("strings", `${missing.length} of ${texts.size} texts not translated to "${l}", e.g. ${missing.slice(0, 3).map((t) => JSON.stringify(t)).join(", ")}`);
  }
  const all = [...new Set([...flagsSet, ...flagsTested])].sort();
  return { issues, texts, acts, flags: { set: flagsSet, tested: flagsTested, testedInPlay,
    values: Object.fromEntries([...flagsSet].sort().map((f) => [f, valuesOf(f)])),
    setAt: Object.fromEntries(all.filter((f) => setAt.has(f)).map((f) => [f, /** @type {string[]} */ (setAt.get(f))])),
    testedAt: Object.fromEntries(all.filter((f) => testedAt.has(f)).map((f) => [f, /** @type {string[]} */ (testedAt.get(f))])) } };
}
