// Cutaway.js rooms: room definitions (data) and the scene that shows the current room.
// Drawing order: background, then props and actors sorted by baseline (the y where they touch the
// floor; lower on screen = in front), then foreground overlays, the light pass (Cutaway.light) and the
// room's effects (Cutaway.fx). Actors are tinted by the room's light where they stand, and scale with
// their depth when the room has a `scale`. Rooms wider or taller than the screen scroll with a camera
// that follows the active actor, unless a script moves it ({ camera: [x, y], ms }; leaving the room
// gives it back). Props and overlays with a `depth` move against the camera at their own rate
// (parallax: 0 stays on the screen, 1 is the room, above 1 a foreground that passes faster). Scripts
// can move props ({ move }) and play their animations from the start ({ play }); both belong to the
// scene, not the save: entering a room shows its props where its data puts them.
// While a sequence plays (Cutaway.sequence: "sequence.start" ... "sequence.end"), a goto shows a room
// as a shot: nobody is moved there, no enter script, not visited, no autosave, nothing to click.
"use strict";

/**
 * @typedef {object} PropDef
 * @property {string} [id]
 * @property {string} image          animation or image name
 * @property {Record<string, string>} [states]  object state -> image (state set with { state: id, value })
 * @property {[number, number]} at   anchor position (the sprite's anchor, bottom-centre by default)
 * @property {[number, number]} [anchor]  anchor inside the sprite; [0, 0] = `at` is the top-left corner
 *                                   (cut-outs from a room render), then give a baseline
 * @property {number} [baseline]     sorting y (default: at[1]); actors with a larger y draw in front
 * @property {number[]} [front]      the front edge of its footprint, a line of room points [x1, y1, x2, y2, ...]
 *                                   (isometric rooms): an actor draws in front of the prop when its feet are
 *                                   below the line where they stand (beyond its ends, the end's y), so it can
 *                                   walk behind a cart and in front of it along a slope. The baseline still
 *                                   orders the props among themselves.
 * @property {boolean} [flip]
 * @property {boolean} [hidden]      starts hidden (a script can { show: id })
 * @property {Cond} [if]             only there while this holds (a gate standing open from a day on): no state of
 *                                   its own, unlike hidden; a scene's { open } shows it all the same
 * @property {number} [alpha]         how much of it shows, 0 to 1 (default 1): a projection, a reflection, smoke
 * @property {boolean} [seeThrough]  where it hides an actor standing behind it, it is drawn see-through
 *                                   over that actor's figure (every other pixel, a checkerboard): an
 *                                   umbrella, a lamp post, a tall sign in front of where people walk
 * @property {number} [scroll]       px per second along x (negative: to the left); the image repeats
 *                                   across the room's width, so scenery passes by in a moving shot
 * @property {number} [depth]        parallax against the camera (default 1, the room): on the screen
 *                                   it is at `at - camera * depth`, so 0 stays put on the screen, 0.5
 *                                   is far away, 1.5 a foreground passing in front
 */
/**
 * @typedef {object} OverlayDef
 * @property {string} image
 * @property {[number, number]} [at] top-left corner (default 0, 0)
 * @property {number} [depth]        parallax against the camera, as a prop's
 */
/**
 * @typedef {object} ExitDef
 * @property {string} to             room id
 * @property {[number, number]} [at] where the actor arrives
 * @property {Facing} [face]
 * @property {string} [door]         a prop (hidden: the door standing open) shown as the actor goes through
 * @property {string} [sfx]          a sound as it opens
 */
/**
 * @typedef {object} HotspotDef
 * @property {string} [name]         hover label (text or "@key")
 * @property {number[]} [poly]       outline, flat [x0, y0, x1, y1, ...]
 * @property {[number, number, number, number]} [rect]  x, y, w, h
 * @property {string} [prop]         use this prop's sprite box (default: the prop with the same id)
 * @property {[number, number]} [walkTo]  where the actor stands to use it (default: nearest walkable point)
 * @property {Facing} [face]         which way the actor faces there
 * @property {Script} [look]         right click
 * @property {Script} [talk]         left click runs the first of talk, use, take, exit that exists
 * @property {Script} [use]
 * @property {Script} [take]
 * @property {ExitDef} [exit]
 * @property {Record<string, Script>} [with]  inventory item dropped on it
 * @property {Cond} [if]             the hotspot only exists while this holds
 * @property {boolean} [hidden]      starts hidden
 * @property {number} [z]            higher wins where hotspots overlap (default: later in the list wins)
 */
/**
 * @typedef {object} RoomDef
 * @property {string} [name]
 * @property {[number, number]} [size]  room size in pixels (default: the screen size)
 * @property {string} [background]      image drawn at 0, 0
 * @property {string} [color]           fill colour under the background
 * @property {PropDef[]} [props]
 * @property {OverlayDef[]} [foreground]  drawn over everything (pillars, leaves in front)
 * @property {number[][]} [walk]        walkable polygons, flat [x0, y0, x1, y1, ...]
 * @property {number[][]} [holes]       obstacles cut out of the walkable polygons
 * @property {Record<string, HotspotDef>} [hotspots]
 * @property {Script} [enter]           runs every time the room is entered
 * @property {any} [music]              music state for the room (see the music director)
 * @property {LightDef} [light]         runtime light: ambient for actors, flickering and added lamps
 * @property {ExtraDef[]} [extras]     people who only make it lively (extras.js): not actors, not saved, never in the way
 * @property {FxDef[]} [fx]             effects: haze, dust, rain, drips, sparkles, steam
 * @property {(string | {sfx: string, gain?: number})[]} [ambience]  sound loops while the room shows
 * @property {{far: [number, number], near: [number, number]}} [scale]  actor scale by depth: [y, scale]
 * @property {Record<string, any>[]} [post]  post-effects over the room's picture, in order (post.js):
 *                                   { noise }, { palette, dither }, { scanlines, amount }, { roll }, { vignette }, { tint, amount }
 * @property {{at: [number, number], clear?: number, lost?: number, noise?: number}} [mic]  lines heard through a
 *                                   microphone: an actor further than `clear` from it loses words, all at `lost`
 * @property {"over" | "top" | "bottom"} [lines]  where lines show: over the speaker (default) or in a bar
 * @property {boolean} [label]       put the speaker's name before each line
 * @property {boolean} [buttons]     false: no satchel and no buttons beside it in this room (a full-screen computer, a map)
 * @property {boolean} [observe]     a watched room (a camera's view): the one played isn't in it, going
 *                                   there leaves them where they are, clicks never walk; hotspots and the
 *                                   actors in it are clicked as usual (their lines come from off-screen)
 *                                      at the back and at the front (pixel art: keep it between ~0.7 and 1)
 */
/** @typedef {RoomDef & {id: string}} Room */
/**
 * A room's shapes, kept apart from its logic (the room editor writes these files):
 *   Cutaway.room.geometry("attic", { walk, holes, hotspots: { id: { poly | rect, walkTo, face } },
 *     props: { id: { at, baseline } }, lamps: { id: { at, r } }, fx: { idOrIndex: { poly | rect | at | points | to } } })
 * Whatever it names replaces the same fields of the room's own data.
 * @typedef {object} RoomGeometry
 * @property {number[][]} [walk]
 * @property {number[][]} [holes]
 * @property {Record<string, {poly?: number[], rect?: [number, number, number, number], walkTo?: [number, number], face?: Facing}>} [hotspots]
 * @property {Record<string, {at?: [number, number], baseline?: number}>} [props]
 * @property {Record<string, {at?: [number, number], r?: number}>} [lamps]
 * @property {Record<string, {poly?: number[], rect?: [number, number, number, number], at?: [number, number], points?: [number, number][], to?: number}>} [fx]
 */

/**
 * Define a room: `Cutaway.room("attic", { background: "attic_bg", walk: [[...]], props: [...] })`.
 * Look one up with `Cutaway.room.get(id)`.
 */
Cutaway.room = (function () {
  /** @type {Map<string, Room>} */
  const defs = new Map();
  /** @type {Map<string, RoomGeometry>} */
  const geos = new Map();
  /** @type {string[]} geometry that names things the room doesn't have (the validator reports these) */
  const issues = [];

  /** @template T @param {T} v @returns {T} */
  function copy(v) { return JSON.parse(JSON.stringify(v)); }

  /** @param {Room} d @param {RoomGeometry} g */
  function applyGeometry(d, g) {
    if (g.walk) d.walk = copy(g.walk);
    if (g.holes) d.holes = copy(g.holes);
    for (const [k, v] of Object.entries(g.hotspots ?? {})) {
      const h = d.hotspots?.[k];
      if (!h) { issues.push(`room ${d.id}: geometry for unknown hotspot "${k}"`); continue; }
      if (v.poly) { h.poly = copy(v.poly); delete h.rect; }
      else if (v.rect) { h.rect = copy(v.rect); delete h.poly; }
      if (v.walkTo) h.walkTo = copy(v.walkTo);
      if (v.face) h.face = v.face;
    }
    for (const [k, v] of Object.entries(g.props ?? {})) {
      const p = (d.props ?? []).find((q) => q.id === k);
      if (!p) { issues.push(`room ${d.id}: geometry for unknown prop "${k}"`); continue; }
      if (v.at) p.at = copy(v.at);
      if (v.baseline !== undefined) p.baseline = v.baseline;
    }
    for (const [k, v] of Object.entries(g.lamps ?? {})) {
      const lamps = d.light?.lamps ?? [], l = lamps.find((q) => q.id === k) ?? (/^\d+$/.test(k) ? lamps[Number(k)] : undefined);
      if (!l) { issues.push(`room ${d.id}: geometry for unknown lamp "${k}"`); continue; }
      if (v.at) l.at = copy(v.at);
      if (v.r !== undefined) l.r = v.r;
    }
    for (const [k, v] of Object.entries(g.fx ?? {})) {
      const list = d.fx ?? [], f = list.find((q) => q.id === k) ?? (/^\d+$/.test(k) ? list[Number(k)] : undefined);
      if (!f) { issues.push(`room ${d.id}: geometry for unknown effect "${k}"`); continue; }
      Object.assign(f, copy(v));
    }
  }

  /**
   * @param {string} id
   * @param {RoomDef} def
   */
  function room(id, def) {
    const d = { ...def, id };
    defs.set(id, d);
    const g = geos.get(id);
    if (g) applyGeometry(d, g);
    return id;
  }
  /**
   * Give a room its shapes from a geometry file (before or after the room is defined).
   * @param {string} id
   * @param {RoomGeometry} g
   */
  room.geometry = (id, g) => {
    geos.set(id, g);
    const d = defs.get(id);
    if (d) applyGeometry(d, g);
  };
  /** Problems found while applying geometry files. */
  room.geometryIssues = () => issues.slice();
  /** What a room's geometry file gave (the editor keeps it when it saves again), or null. @param {string} id */
  room.geometryOf = (id) => geos.get(id) ?? null;
  /** @param {string} id */
  room.get = (id) => {
    const d = defs.get(id);
    if (!d) throw new Error(`Cutaway: no room "${id}"`);
    return d;
  };
  /** @param {string} id */
  room.has = (id) => defs.has(id);
  room.ids = () => [...defs.keys()];
  return room;
})();

/** The current room at runtime: its walk map, props, hotspots, actors and camera. */
Cutaway.scene = (function () {
  /**
   * @typedef {object} Drawable
   * @property {number} baseline
   * @property {(ctx: CanvasRenderingContext2D) => void} draw
   * @property {number[]} [front]   a prop's front line (PropDef.front)
   * @property {number} [x]         an actor's x (for the front lines)
   * @property {() => ([number, number, number, number] | null)} [box]  its box in the room (see-through props, actors)
   * @property {boolean} [seeThrough]  a prop drawn see-through over the actors it hides
   * @property {(ctx: CanvasRenderingContext2D) => void} [silhouette]  an actor's figure, untinted (for the see-through)
   */

  /** The y of a front line [x1, y1, x2, y2, ...] at x (its points in any order; the end's y beyond it). @param {number[]} line @param {number} x */
  function frontY(line, x) {
    const pts = [];
    for (let i = 0; i + 1 < line.length; i += 2) pts.push([line[i], line[i + 1]]);
    pts.sort((a, b) => a[0] - b[0]);
    if (!pts.length) return Infinity;
    if (x <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      if (x <= x1) return x1 === x0 ? Math.max(y0, y1) : y0 + (y1 - y0) * (x - x0) / (x1 - x0);
    }
    return pts[pts.length - 1][1];
  }

  /**
   * A prop can cover an actor or be covered by it: their boxes [x, y, w, h] overlap and, with a front line, the line comes down
   * below the actor's top somewhere across its width (a prop has nothing below its front line: a long wall's box may cover an
   * actor standing well in front of it, while the wall itself stays far above).
   * @param {number[]} a the actor's box @param {number[]} b the prop's box @param {number[]} [line] the prop's front line
   */
  function overlaps(a, b, line) {
    if (!(a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3])) return false;
    if (!line) return true;
    const xs = [a[0], a[0] + a[2]];
    for (let i = 0; i + 1 < line.length; i += 2) if (line[i] > a[0] && line[i] < a[0] + a[2]) xs.push(line[i]);
    return xs.some((x) => frontY(line, x) > a[1]);
  }

  /**
   * Drawing order with front lines: the props by their baselines; each actor right after the last prop
   * it stands in front of (below its front line, or at or below its baseline), actors at the same place
   * by their y. Without front lines this is the order of a plain sort by baseline. A front line goes on
   * flat past its ends, so a prop far off to one side can count an actor as in front of it and put it after
   * a prop it stands behind (a row of benches: behind one, beside the next row's): the props that can overlap
   * the actor (overlaps) bound its place (after those it is in front of, before those it is behind), and the
   * rest only choose within that bound.
   * @param {Drawable[]} props @param {Drawable[]} actors @returns {Drawable[]}
   */
  function orderWithFronts(props, actors) {
    const ps = props.slice().sort((p, q) => p.baseline - q.baseline);
    /** @type {Drawable[][]} actors drawn after prop i (index i + 1; 0: before all) */
    const after = ps.map(() => []);
    after.push([]);
    for (const a of actors) {
      const ab = a.box?.() ?? null;
      let at = 0, lo = 0, hi = ps.length;
      for (let i = 0; i < ps.length; i++) {
        const p = ps[i], line = p.front, pb = ab && p.box ? p.box() : null;
        const before = line ? a.baseline >= frontY(line, a.x ?? 0) : a.baseline >= p.baseline;
        if (before) at = i + 1;
        if (ab && pb && overlaps(ab, pb, line)) { if (before) lo = Math.max(lo, i + 1); else hi = Math.min(hi, i); }
      }
      // (lo above hi: the props it covers disagree, and the order is as it was)
      after[lo <= hi ? Math.min(Math.max(at, lo), hi) : at].push(a);
    }
    /** @type {Drawable[]} */
    const out = [];
    for (let i = 0; i <= ps.length; i++) {
      out.push(...after[i].sort((p, q) => p.baseline - q.baseline));
      if (i < ps.length) out.push(ps[i]);
    }
    return out;
  }

  /** @type {Room | null} */
  let current = null;
  /** @type {InstanceType<typeof Cutaway.walk.WalkMap> | null} */
  let walkMap = null;
  /** @type {WeakMap<Room, InstanceType<typeof Cutaway.walk.WalkMap>>} */
  const walkMaps = new WeakMap();
  const camera = { x: 0, y: 0 };
  /** @type {string | null} the actor the camera follows and clicks move */
  let activeId = null;
  let time = 0;
  /** @type {[number, number] | null} where the camera stays in a backdrop */
  let view = null;
  /** @type {{x: number, y: number} | null} the camera's place while a script moves it (unrounded) */
  let scripted = null;
  /** a sequence is playing: gotos show rooms as shots */
  let filming = false;
  /** @typedef {{pos?: {x: number, y: number}, play?: {image?: string, start: number, loop: boolean}, shown?: boolean}} LiveProp */
  /** @type {Map<PropDef, LiveProp>} what scripts did to the props since the room was entered */
  let live = new Map();

  /**
   * Show a room and run its `enter` script (unless `enter: false`, as when loading a save).
   * Actors whose `room` is this id appear in it. A backdrop (`backdrop: [x, y]`, the camera's top left;
   * the title screen) is only shown: no enter script, not visited, no autosave. So is a shot (`shot:
   * true`, a goto while a sequence plays), but its camera is the sequence's to move. `keep: true` keeps
   * the scene as it is when the room is the one shown already (its clock, its props: a film that ends
   * on the title screen's room goes on into it without a jump). `peek: true` (the editor opening a room)
   * only shows it: not visited, and "room.entered" carries `peek`, so no autosave is written.
   * @param {string} id
   * @param {{enter?: boolean, backdrop?: [number, number], shot?: boolean, keep?: boolean, peek?: boolean}} [o]
   */
  async function load(id, o = {}) {
    const def = Cutaway.room.get(id), same = !!o.keep && current === def;
    current = def;
    walkMap = mapOf(def);
    view = o.backdrop ?? null;
    Cutaway.tween.stop("camera");
    scripted = null;
    if (!same) {
      for (const p of live.keys()) if (p.id) Cutaway.tween.stop("prop:" + p.id);
      live = new Map();
      time = 0;                                            // the scene's clock starts with the room: its scrolling layers stand where they are drawn
    }
    follow(true);
    Cutaway.events.emit("room.enter", { id, music: def.music });
    if (view || o.shot) return;
    if (def.enter && o.enter !== false && !o.peek) await Cutaway.script.run(def.enter, { path: `${id}.enter` });
    if (!o.peek) Cutaway.state.visit(id);
    // game time (time.js, if the game loads it): moments waiting for someone to watch this room play now
    if (o.enter !== false && !o.peek && Cutaway.time?.used) await Cutaway.time.entered(id);
    Cutaway.events.emit("room.entered", o.peek ? { id, peek: true } : { id });
  }

  /** A room's holes: its own and the extras that block (extras.js). @param {Room} def */
  function holesOf(def) { return (def.holes ?? []).concat(Cutaway.extras ? Cutaway.extras.holes(def) : []); }

  /** The walk map of a room, built once (the visibility graph is costly). @param {Room} def */
  function mapOf(def) {
    let m = walkMaps.get(def);
    if (!m) { m = Cutaway.walk.create({ walk: def.walk ?? [], holes: holesOf(def) }); walkMaps.set(def, m); }
    return m;
  }

  /**
   * Move the active actor to another room (a `goto` or an exit), fading out and in. Party members
   * who follow come along and stand beside the arrival point. `transition: "dissolve"` (or a
   * `dissolve` length in ms) changes the picture pixel by pixel instead; the steps after go on
   * meanwhile. While a sequence plays, the room is only shown, as a shot.
   * @param {string} id
   * @param {[number, number]} [at]
   * @param {Facing} [face]
   * @param {{transition?: boolean | string, follow?: boolean, dissolve?: number}} [o]  transition: false = cut; follow: false = alone
   */
  async function go(id, at, face, o = {}) {
    // a watched room (`observe: true`, a camera's view): the one played stays where they are
    const watch = !!Cutaway.room.get(id)?.observe;
    const a = filming || watch ? null : active(), from = current?.id, fast = Cutaway.script.fast;
    const dissolve = o.transition === "dissolve" || o.dissolve !== undefined;
    const fade = o.transition !== false && !dissolve && id !== from && !fast;
    // a script that faded the screen out before a goto within the same room gets the picture back with it
    const reveal = fade || (o.transition !== false && !dissolve && !fast && Cutaway.fx.level() > 0);
    Cutaway.events.emit("room.leave", { id: from, to: id });
    if (dissolve && !fast) Cutaway.fx.dissolve(o.dissolve ?? 800);
    if (fade) await Cutaway.fx.transition("out", { from, to: id });
    if (a) {
      a.place(id, at ? at[0] : a.x, at ? at[1] : a.y, face);
      if (o.follow !== false && id !== from) {
        const map = mapOf(Cutaway.room.get(id));
        Cutaway.party.followers(from, a.id).forEach((m, i) => {
          const f = Cutaway.actors.get(m), side = i % 2 ? -1 : 1, dx = side * 16 * (Math.floor(i / 2) + 1);
          const p = map.nearest({ x: a.x + dx, y: a.y + (i % 2 ? 3 : -3) });
          f?.place(id, Math.round(p ? p.x : a.x), Math.round(p ? p.y : a.y), a.facing);
        });
      }
    }
    const loaded = load(id, { shot: filming });
    if (reveal) Cutaway.fx.transition("in", { from, to: id });
    await loaded;
  }

  /** Actor scale at a depth (y) in the current room: 1 without a `scale`. @param {number} y */
  function scaleAt(y) {
    const s = current?.scale;
    if (!s) return 1;
    const [y0, s0] = s.far, [y1, s1] = s.near;
    if (y1 === y0) return s1;
    return s0 + (s1 - s0) * Cutaway.util.clamp((y - y0) / (y1 - y0), 0, 1);
  }

  function size() {
    const s = current?.size;
    return { w: s ? s[0] : Cutaway.display.width, h: s ? s[1] : Cutaway.display.height };
  }

  /** A camera position kept inside the room, in whole pixels. @param {number} x @param {number} y */
  function clampCamera(x, y) {
    const { w, h } = size();
    return { x: Cutaway.util.clamp(Math.round(x), 0, Math.max(0, w - Cutaway.display.width)),
      y: Cutaway.util.clamp(Math.round(y), 0, Math.max(0, h - Cutaway.display.height)) };
  }

  /**
   * Move the camera to keep the active actor in view; a script's camera wins, then a backdrop's view;
   * without the actor in this room it stays at the top left. @param {boolean} [snap]
   */
  function follow(snap) {
    const a = active(), { w, h } = size();
    const sw = Cutaway.display.width, sh = Cutaway.display.height;
    if (scripted) { const c = clampCamera(scripted.x, scripted.y); camera.x = c.x; camera.y = c.y; return; }
    if (!a || view || a.room !== current?.id) { camera.x = view?.[0] ?? 0; camera.y = view?.[1] ?? 0; return; }
    const tx = Cutaway.util.clamp(Math.round(a.x - sw / 2), 0, Math.max(0, w - sw));
    const ty = Cutaway.util.clamp(Math.round(a.y - 20 - sh / 2), 0, Math.max(0, h - sh));
    if (snap) { camera.x = tx; camera.y = ty; return; }
    camera.x += Math.sign(tx - camera.x) * Math.min(Math.abs(tx - camera.x), 2);
    camera.y += Math.sign(ty - camera.y) * Math.min(Math.abs(ty - camera.y), 2);
  }

  function active() { return activeId ? Cutaway.actors.get(activeId) : null; }

  /** Actors in the current room. */
  function actorsHere() { return current ? Cutaway.actors.all().filter((a) => a.room === current?.id) : []; }

  /**
   * Is a prop of the room shown there now? The one rule, for the picture, the hotspots that take their box from
   * a prop, and the editor: shown for the scene (showProp: a door standing open) it is; else not while hidden
   * (its state, or `hidden` in its data), and only while its `if` holds.
   * @param {PropDef} p
   */
  function propThere(p) {
    if (live.get(p)?.shown) return true;
    if (p.id ? Cutaway.state.isHidden(p.id, !!p.hidden) : p.hidden) return false;
    return Cutaway.state.test(p.if);
  }

  /** Visible props with their current image (an animation played by a script, its state's, its own). */
  function props() {
    /** @type {{def: PropDef, image: string}[]} */
    const out = [];
    for (const p of current?.props ?? []) {
      if (!propThere(p)) continue;
      const st = p.id && p.states ? Cutaway.state.objState(p.id) : "";
      out.push({ def: p, image: live.get(p)?.play?.image ?? ((st && p.states?.[st]) || p.image) });
    }
    return out;
  }

  /**
   * How far a prop or overlay with a `depth` is shifted in the room, so that on the screen it is at
   * `at - camera * depth` (whole pixels).
   * @param {{depth?: number}} d
   */
  function parallax(d) {
    const k = 1 - (d.depth ?? 1);
    return k ? { x: Math.round(camera.x * k), y: Math.round(camera.y * k) } : { x: 0, y: 0 };
  }

  /** Where a prop stands now (moved by a script), without its depth. @param {PropDef} p */
  function placeOf(p) {
    const pos = live.get(p)?.pos;
    return pos ? { x: pos.x, y: pos.y } : { x: p.at[0], y: p.at[1] };
  }

  /**
   * The room box of a prop's current frame, where it shows now (moved, shifted by its depth); a
   * hotspot that uses a prop's box follows it.
   * @param {PropDef} p
   * @returns {[number, number, number, number] | null}
   */
  function propBox(p) {
    const a = Cutaway.assets.get(live.get(p)?.play?.image ?? p.image);
    if (!a || !a.frames.length) return null;
    const f = a.frames[0], [ax, ay] = p.anchor ?? a.anchor ?? [Math.floor(f.w / 2), f.h], at = placeOf(p), d = parallax(p);
    return [Math.round(at.x) + d.x - (p.flip ? f.w - 1 - ax : ax), Math.round(at.y) + d.y - ay, f.w, f.h];
  }

  /** A prop of the current room by id. @param {string} id */
  function propDef(id) {
    const p = (current?.props ?? []).find((q) => q.id === id);
    if (!p) throw new Error(`Cutaway: no prop "${id}" in room "${current?.id ?? "-"}"`);
    return p;
  }

  /**
   * Move a prop to a room point over `ms` (whole pixels when drawn). The scene's, not the save's:
   * entering the room again shows it where its data puts it.
   * @param {string} id
   * @param {[number, number]} to
   * @param {{ms?: number, ease?: string}} [o]
   */
  function moveProp(id, to, o = {}) {
    const p = propDef(id), from = placeOf(p), l = live.get(p) ?? {};
    const pos = (l.pos = { ...from });
    live.set(p, l);
    return Cutaway.tween.to({ key: "prop:" + id, ms: o.ms, ease: o.ease, step: (k) => {
      pos.x = from.x + (to[0] - from.x) * k; pos.y = from.y + (to[1] - from.y) * k;
    } });
  }

  /**
   * Show a hidden prop for as long as the room is shown (a door standing open as someone goes
   * through it): the scene's, not the save's. `on: false` takes that back.
   * @param {string} id
   * @param {boolean} [on]
   */
  function showProp(id, on = true) {
    const p = propDef(id), l = live.get(p) ?? {};
    l.shown = on;
    live.set(p, l);
  }

  /**
   * Play a prop's animation (or another one, `image`) from its first frame, at the atlas's frame
   * durations: once by default, then it holds the last frame. Returns how long it plays (ms; 0 for
   * a loop).
   * @param {string} id
   * @param {{image?: string, loop?: boolean}} [o]
   */
  function playProp(id, o = {}) {
    const p = propDef(id), l = live.get(p) ?? {}, a = Cutaway.assets.get(o.image ?? p.image);
    l.play = { image: o.image, start: time, loop: !!o.loop };
    live.set(p, l);
    return o.loop || !a ? 0 : a.total;
  }

  /** Hotspots that exist right now, in data order, then the other actors in the room. */
  function hotspots() {
    /** @type {Hotspot[]} */
    const out = [];
    if (view || filming) return out;                     // a backdrop or a shot is only looked at
    for (const [id, h] of Object.entries(current?.hotspots ?? {})) {
      if (Cutaway.state.isHidden(id, !!h.hidden) || !Cutaway.state.test(h.if)) continue;
      let poly = h.poly ? Cutaway.util.points(h.poly) : null;
      if (!poly && h.rect) { const [x, y, w, hh] = h.rect; poly = rectPoly(x, y, w, hh); }
      if (!poly) {
        const p = (current?.props ?? []).find((q) => q.id === (h.prop ?? id));
        const box = p && propThere(p) ? propBox(p) : null;
        if (box) poly = rectPoly(...box);
      }
      if (poly) out.push({ id, def: h, poly });
    }
    for (const a of actorsHere()) {
      if (a.id === activeId || a.def.hidden) continue;
      const [x, y, w, h] = a.box();
      out.push({ id: "@" + a.id, actor: a.id, poly: rectPoly(x, y, w, h),
        def: { name: a.name, look: a.def.look, talk: a.def.talk, with: a.def.with, walkTo: a.def.walkTo, face: a.def.face, z: 1 } });
    }
    return out;
  }

  /**
   * What can be clicked, as boxes on the screen (camera and depth applied): hotspots and the actors in the room,
   * with their names. For a game's own overlay drawn over the room (brackets round people and things).
   * @returns {{id: string, actor?: string, name: string, box: [number, number, number, number]}[]}
   */
  function boxes() {
    return hotspots().map((h) => {
      const xs = h.poly.map((p) => p.x), ys = h.poly.map((p) => p.y);
      const x0 = Math.min(...xs) - camera.x, y0 = Math.min(...ys) - camera.y;
      return { id: h.actor ?? h.id, ...(h.actor ? { actor: h.actor } : {}), name: Cutaway.i18n.t(h.def.name ?? h.id),
        box: /** @type {[number, number, number, number]} */ ([Math.round(x0), Math.round(y0), Math.round(Math.max(...xs) - camera.x - x0), Math.round(Math.max(...ys) - camera.y - y0)]) };
    });
  }

  /** @param {number} x @param {number} y @param {number} w @param {number} h */
  function rectPoly(x, y, w, h) { return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]; }

  /**
   * The topmost hotspot under a room point.
   * @param {number} x
   * @param {number} y
   */
  function hotspotAt(x, y) {
    const list = hotspots();
    let best = null, bestZ = -Infinity;
    for (let i = 0; i < list.length; i++) {
      const h = list[i], z = (h.def.z ?? 0) * 1e4 + i;
      if (z >= bestZ && Cutaway.walk.inPoly({ x: x + 0.5, y: y + 0.5 }, h.poly)) { best = h; bestZ = z; }
    }
    return best;
  }

  /** Rebuild the current room's walk map after its polygons changed (the room editor). */
  function refresh() {
    if (!current) return;
    walkMap = Cutaway.walk.create({ walk: current.walk ?? [], holes: holesOf(current) });
    walkMaps.set(current, walkMap);
  }

  /** @param {number} dt */
  function update(dt) {
    time += dt;
    // those in the room shown, and whoever a script has walking or playing an animation elsewhere (the script
    // waits for them to arrive: nobody would step them there)
    for (const a of Cutaway.actors.all()) if ((current && a.room === current.id) || a.path.length || a.onceDone) a.update(dt);
    follow(false);
  }

  /**
   * Where the copies of a scrolling prop stand now: one image width apart, covering the room (from
   * `from` to `roomW`). A pure function of the scene time, in whole pixels, so screenshots of the
   * same moment match.
   * @param {PropDef} d @param {string} image @param {number} roomW @param {number} [from] @param {number} [x0]  where it stands
   */
  function scrollXs(d, image, roomW, from = 0, x0 = d.at[0]) {
    const a = Cutaway.assets.get(image), fw = a?.frames[0]?.w ?? 0;
    if (!fw) return [];
    const ax = d.anchor ? d.anchor[0] : (a?.anchor?.[0] ?? Math.floor(fw / 2));
    const off = ((Math.floor(x0 + time * (d.scroll ?? 0) / 1000) % fw) + fw) % fw;
    const xs = [];
    for (let x = off - fw + Math.min(0, Math.floor(from / fw) * fw); x - ax < roomW; x += fw) if (x - ax + fw > from) xs.push(x);
    return xs;
  }

  /** @param {CanvasRenderingContext2D} ctx */
  function render(ctx) {
    if (!current) return;
    const { w, h } = size();
    ctx.save();
    ctx.translate(-camera.x, -camera.y);
    if (current.color) { ctx.fillStyle = current.color; ctx.fillRect(0, 0, w, h); }
    if (current.background) Cutaway.assets.draw(ctx, current.background, 0, 0, { t: time, anchor: [0, 0] });
    /** @type {Drawable[]} */
    const list = [];
    for (const p of props()) {
      const d = p.def, pl = live.get(d)?.play, at = placeOf(d), sh = parallax(d), x = Math.round(at.x) + sh.x, y = Math.round(at.y) + sh.y;
      // a played animation runs from its own start (once: then its last frame); others with the scene
      const o = { t: pl ? time - pl.start : time, loop: pl?.loop, flip: d.flip, anchor: d.anchor, alpha: d.alpha };
      list.push({ baseline: d.baseline ?? at.y, front: d.front, seeThrough: d.seeThrough, box: () => propBox(d), draw: d.scroll
        ? (c) => { for (const sx of scrollXs(d, p.image, w - sh.x, -sh.x, at.x)) Cutaway.assets.draw(c, p.image, sx + sh.x, y, o); }
        : (c) => Cutaway.assets.draw(c, p.image, x, y, o) });
    }
    const lit = !!current.light, fronts = list.some((d) => d.front);
    /** @type {Drawable[]} */
    const people = [];
    for (const a of actorsHere()) people.push({ baseline: a.y, x: a.x, box: () => a.box(), silhouette: (c) => a.draw(c),
      draw: (c) => a.draw(c, lit ? Cutaway.light.sample(a.x, a.y - a.height() / 2, { base: true }) : undefined) });
    // the extras (extras.js) are drawn as the actors are, sorted with them
    for (const a of Cutaway.extras ? Cutaway.extras.here() : []) people.push({ baseline: a.y, x: a.x, box: () => a.box(), silhouette: (c) => a.draw(c),
      draw: (c) => a.draw(c, lit ? Cutaway.light.sample(a.x, a.y - a.height() / 2, { base: true }) : undefined) });
    let order;
    if (fronts) order = orderWithFronts(list, people);
    else {
      order = list.concat(people);
      order.sort((p, q) => p.baseline - q.baseline);    // Array.sort is stable: ties keep data order
    }
    /** @type {Drawable[]} the actors drawn so far: a see-through prop shows those it covers */
    const drawn = [];
    for (const d of order) {
      if (d.seeThrough) drawSeeThrough(ctx, d, drawn); else d.draw(ctx);
      if (d.silhouette) drawn.push(d);
    }
    for (const f of current.foreground ?? []) {
      const sh = parallax(f);
      Cutaway.assets.draw(ctx, f.image, (f.at?.[0] ?? 0) + sh.x, (f.at?.[1] ?? 0) + sh.y, { t: time, anchor: [0, 0] });
    }
    ctx.restore();
    // the light pass works on the screen: flicker over the baked light, added lamps, glows
    if (lit) Cutaway.light.render(ctx);
    ctx.save();
    ctx.translate(-camera.x, -camera.y);
    Cutaway.fx.render(ctx);
    Cutaway.events.emit("scene.drawn", ctx);           // world-space overlays (debug)
    ctx.restore();
  }

  /** @type {{prop: HTMLCanvasElement, mask: HTMLCanvasElement, dots: CanvasPattern | null} | null} scratch canvases for see-through props */
  let seeScratch = null;
  /**
   * A see-through prop: drawn as usual, but where it covers an actor drawn before it (one standing behind
   * it) every other pixel over that actor's figure is left out, so the figure shows through in a
   * checkerboard fixed to the room (it doesn't crawl when the prop moves). Only when their boxes meet.
   * @param {CanvasRenderingContext2D} ctx @param {Drawable} d @param {Drawable[]} actors
   */
  function drawSeeThrough(ctx, d, actors) {
    const b = d.box?.(), meets = (/** @type {number[] | null | undefined} */ q) => !!b && !!q && q[0] < b[0] + b[2] && q[0] + q[2] > b[0] && q[1] < b[1] + b[3] && q[1] + q[3] > b[1];
    const hidden = actors.filter((a) => meets(a.box?.()));
    if (!b || !hidden.length || typeof document === "undefined") { d.draw(ctx); return; }
    if (!seeScratch) {
      const dots = document.createElement("canvas"); dots.width = 2; dots.height = 2;
      const g = /** @type {CanvasRenderingContext2D} */ (dots.getContext("2d")); g.fillStyle = "#000"; g.fillRect(0, 0, 1, 1); g.fillRect(1, 1, 1, 1);
      seeScratch = { prop: document.createElement("canvas"), mask: document.createElement("canvas"), dots: null };
      seeScratch.dots = /** @type {CanvasRenderingContext2D} */ (seeScratch.mask.getContext("2d")).createPattern(dots, "repeat");
    }
    const [bx, by, bw, bh] = b, S = seeScratch;
    for (const c of [S.prop, S.mask]) { if (c.width < bw) c.width = bw; if (c.height < bh) c.height = bh; }
    const p = /** @type {CanvasRenderingContext2D} */ (S.prop.getContext("2d")), m = /** @type {CanvasRenderingContext2D} */ (S.mask.getContext("2d"));
    for (const g of [p, m]) { g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = "source-over"; g.imageSmoothingEnabled = false; g.clearRect(0, 0, bw, bh); }
    p.translate(-bx, -by); d.draw(p); p.setTransform(1, 0, 0, 1, 0, 0);
    // the mask: the hidden figures, kept on every other pixel (the pattern's phase by the room's pixel)
    m.translate(-bx, -by); for (const a of hidden) a.silhouette?.(m); m.setTransform(1, 0, 0, 1, 0, 0);
    m.globalCompositeOperation = "destination-in"; m.fillStyle = /** @type {CanvasPattern} */ (S.dots);
    m.translate(((bx + by) & 1) ? 1 : 0, 0); m.fillRect(-1, 0, bw + 2, bh); m.setTransform(1, 0, 0, 1, 0, 0);
    p.globalCompositeOperation = "destination-out"; p.drawImage(S.mask, 0, 0); p.globalCompositeOperation = "source-over";
    ctx.drawImage(S.prop, 0, 0, bw, bh, bx, by, bw, bh);
  }

  /**
   * Move the camera (its top left) to a room point over `ms`, kept inside the room and drawn in whole
   * pixels. It stays there (the actor isn't followed) until `cameraFollow()` or the room is left.
   * @param {number} x @param {number} y
   * @param {{ms?: number, ease?: string}} [o]
   */
  function cameraTo(x, y, o = {}) {
    const from = scripted ? clampCamera(scripted.x, scripted.y) : { x: camera.x, y: camera.y };
    const to = clampCamera(x, y), cam = (scripted = { ...from });
    return Cutaway.tween.to({ key: "camera", ms: o.ms, ease: o.ease, step: (k) => {
      cam.x = from.x + (to.x - from.x) * k; cam.y = from.y + (to.y - from.y) * k;
      if (scripted === cam) follow(true);
    } });
  }

  /** Show no room: a black stage (before an intro's first shot). The next load brings one. */
  function unload() {
    for (const p of live.keys()) if (p.id) Cutaway.tween.stop("prop:" + p.id);
    Cutaway.tween.stop("camera");
    current = null; walkMap = null; view = null; scripted = null;
    live = new Map();
    camera.x = 0; camera.y = 0;
  }

  /** Give the camera back to the active actor (or the backdrop's view). */
  function cameraFollow() {
    Cutaway.tween.stop("camera");
    scripted = null;
    follow(true);
  }

  Cutaway.events.on("sequence.start", () => { filming = true; });
  Cutaway.events.on("sequence.end", () => { filming = false; });

  return {
    load, go, update, render, follow, actorsHere, hotspots, hotspotAt, props, propThere, propBox, scaleAt, refresh, scrollXs,
    cameraTo, cameraFollow, moveProp, playProp, showProp, parallax, unload, frontY, orderWithFronts, boxes,
    /** Where a prop of the current room stands now (moved or not; without its depth). @param {string} id */
    propAt(id) { return placeOf(propDef(id)); },
    get room() { return current; },
    /** Is the room only a backdrop (the title screen)? */
    get backdrop() { return !!view; },
    /** Where the camera stays in a backdrop (null: it isn't one). @returns {[number, number] | null} */
    get view() { return view ? [view[0], view[1]] : null; },
    /** Is a script moving the camera (it doesn't follow the actor)? */
    get cameraScripted() { return !!scripted; },
    /** Is a sequence playing (rooms are shots)? */
    get filming() { return filming; },
    get walkMap() { return walkMap; },
    get camera() { return camera; },
    get time() { return time; },
    /** The actor the player controls in this room. */
    get active() { return active(); },
    /** @param {string | null} id */
    setActive(id) { activeId = id; follow(true); },
    /**
     * Screen (logical) pixel to room pixel.
     * @param {number} x
     * @param {number} y
     */
    toWorld(x, y) { return { x: x + camera.x, y: y + camera.y }; },
    /** Room pixel to screen pixel. @param {number} x @param {number} y */
    toScreen(x, y) { return { x: x - camera.x, y: y - camera.y }; },
  };
})();
