// The solver: a breadth-first search over game states, driven by the engine's own interaction code
// in Node (instant speech and walking). A state is a save snapshot; a move is one player action:
//   act (default action on a hotspot or actor), look, with (item on a hotspot or actor),
//   combine (item on item), ilook (look at an item), switch (to another party member), wait (game
//   time, time.js: on to the next change).
// Only what a player can do: no item move where the room has no bag (`buttons: false`), no fixed item in the
// hand (Cutaway.inventory says both).
// Dialogue choices branch: a move that opens choices is replayed once per choice. A run ends at its first
// choice point without an answer (what the script does after it is thrown away with the run); a choice
// point already seen with the same state, node and place among the running dialogues is skipped, so
// dialogue loops end. More than 40 choices in a row is an error: nothing is cut short in silence.
// With `full`, the game's hints (Cutaway.hints) are checked in every state that can still be won: one
// must hold there, and what it is `about` must still be on a shortest way to the end.
// With `workers` (and a `setup` to load the game again), worker threads expand the states
// (solver-worker.mjs), level by level, merged in a fixed order: the same states, paths and results as
// one thread, many times faster on a big game.
// With `trace`, every move played is watched (trace.mjs): what it read of the state and what it changed;
// the search then returns that per move (`trace`), every state it found (`snaps`), the states that end it
// (`wins`, packed: what an act hands over to the next), the state it began from (`from`) and the winning
// way's moves by room (`way`), for tools/graph.mjs; and to play it again in the editor: the winning way turn by turn with
// the state each begins from (`turns`), the state it ends in (`end`) and the nearest soft-locks with their states (`lost`).
// With `starts` (the flags an act before hands over, each list one way it can end: tools/lib/handoff.mjs startsFrom), the
// act is begun once from each, those flags set before its start steps as Cutaway.acts.begin sets what it keeps, and the
// search goes from all of them at once: a state reached from two starts is one state. With `full`, each start says
// whether it can be won and how many soft-locks and states without a fitting hint it was the first to reach (`starts`).
import { Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { boot, loadGame } from "./game.mjs";
import { makeTracer } from "./trace.mjs";

/** A snapshot packed for keeping (JSON, deflated: a big game has hundreds of thousands). @param {any} snap */
export const pack = (snap) => deflateRawSync(JSON.stringify(snap));
/** @param {Uint8Array} b */
export const unpack = (b) => JSON.parse(inflateRawSync(b).toString());

/**
 * Load a game for the solver from a description a worker thread can repeat: the page, extra scripts,
 * options over the page's own (`act`: the act to begin), and steps added to that act's start (a flag
 * kept from the act before).
 * @param {{page: string, scripts?: string[], options?: Record<string, any>, start?: any[]}} setup
 */
export function loadFor(setup) {
  const g = loadGame(setup.page, { scripts: setup.scripts });
  Object.assign(g.options, setup.options ?? {});
  if (setup.start?.length) {
    const a = g.C.act.get(g.options.act ?? g.C.acts.first());
    a.start = [...(a.start ?? []), ...setup.start];
  }
  return g;
}

/**
 * What --set gives an act's start, as steps: "waved,k1a=lied,tries=3" sets waved, k1a to "lied" and tries to 3 (a number when
 * it reads as one). One reading for every tool that takes --set (solve.mjs, graph.mjs, a game's own).
 * @param {string | undefined} text @returns {{set: string, value?: string | number}[]}
 */
export function setSteps(text) {
  return (text ?? "").split(",").filter(Boolean).map((f) => {
    const i = f.indexOf("="), k = i < 0 ? f : f.slice(0, i), v = i < 0 ? undefined : f.slice(i + 1);
    return v === undefined ? { set: k } : { set: k, value: v !== "" && !Number.isNaN(Number(v)) ? Number(v) : v };
  });
}

/** @typedef {{kind: string, id?: string, item?: string, a?: string, b?: string, choices?: number[]}} Move */

/** How many soft-locks a traced search keeps with their states (the nearest). */
const KEEP = 30;

/** Does a script do more than talk? (looks that only talk can't change the state) */
function acts(script) {
  if (script === undefined || script === null || typeof script === "string") return false;
  if (Array.isArray(script)) return script.some(acts);
  const keys = Object.keys(script).filter((k) => !["say", "text", "narrate", "id"].includes(k));
  return keys.length > 0;
}

export function describe(m) {
  const c = m.choices?.length ? ` [choices ${m.choices.join(",")}]` : "";
  if (m.kind === "with") return `use ${m.item} on ${m.id}${c}`;
  if (m.kind === "combine") return `combine ${m.a} + ${m.b}${c}`;
  if (m.kind === "ilook") return `look at ${m.item}${c}`;
  if (m.kind === "switch") return `switch to ${m.id}`;
  if (m.kind === "wait") return "wait";
  return `${m.kind} ${m.id}${c}`;
}

/**
 * @param {{C: any, options: any}} g a loaded game (loadGame, or loadFor(setup))
 * @param {{workers?: number, setup?: Parameters<typeof loadFor>[0], trace?: boolean, starts?: Record<string, any>[]}} [opts]
 *   workers: threads that expand states (each loads the game from `setup`, which must describe `g`); 0 or none: this
 *   thread; trace: watch every move (see the top); starts: the flags the act before hands over, one start state each
 */
export async function makeSolver(g, opts = {}) {
  const run = await boot(g, { instant: true });
  const C = g.C;
  const start = C.save.capture();
  /** @type {{flags: Record<string, any>, snap: any}[]} the act begun again from each hand-over (see the top) */
  const starts = [];
  /** the act begun afresh with these flags set before its own start (left in C's state) @param {Record<string, any>} flags */
  async function beginWith(flags) {
    const id = g.options.act ?? C.acts.first(), a = C.act.get(id), own = a.start;
    const steps = own === undefined ? [] : Array.isArray(own) ? own : [own];
    try {
      a.start = [...Object.entries(flags).map(([k, v]) => (v === true ? { set: k } : { set: k, value: v })), ...steps];
      await C.acts.begin(id, { fresh: true });
    } finally {
      a.start = own;
    }
  }
  if (opts.starts?.length) {
    try {
      for (const flags of opts.starts) {
        await beginWith(flags);
        starts.push({ flags, snap: C.save.capture() });
      }
    } finally {
      run.reset();
    }
  }
  /** the game's view flags (Cutaway.state.view): not part of a state's key */
  const views = C.state.views?.() ?? [];
  /** a snapshot's views, as one string @param {any} snap */
  const viewSig = (snap) => JSON.stringify(views.map((v) => snap.state?.flags?.[v] ?? null));
  const tracer = opts.trace ? makeTracer(C, views) : null;

  /**
   * A state's identity: the act, rooms (not positions), who plays, the party and the game state. Canonical:
   * object keys sorted and inventories as sets, so the same state reached in a different order (flags
   * set the other way round, items picked up in another order) is one state, not many. Hashed (SHA-1):
   * every edge of the search keeps one.
   * @param {any} snap
   */
  function key(snap) {
    const actors = Object.fromEntries(Object.entries(snap.actors).map(([id, a]) => [id, a.room]));
    if (views.length && snap.state?.flags) {                // view flags are what is shown, not state (state.view)
      const flags = { ...snap.state.flags };
      for (const v of views) delete flags[v];
      snap = { ...snap, state: { ...snap.state, flags } };
    }
    const inv = Object.fromEntries(Object.entries(snap.state.inv ?? {}).filter(([, l]) => l.length).map(([who, l]) => [who, [...l].sort()]));
    const party = { ...snap.party, locked: [...(snap.party.locked ?? [])].sort(), staying: [...(snap.party.staying ?? [])].sort() };
    return createHash("sha1").update(canon([snap.act ?? null, snap.room, snap.active, actors, party, { ...snap.state, inv }])).digest("base64");
  }

  /** JSON with sorted object keys. @param {any} v @returns {string} */
  function canon(v) {
    if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
    if (v && typeof v === "object") return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
    return JSON.stringify(v) ?? "null";
  }

  /** @param {any} snap @returns {Promise<Move[]>} */
  async function moves(snap) {
    await C.save.apply(snap);
    /** @type {Move[]} */
    const out = [];
    // the bag's own rules (inventory.js): none in a room without buttons, and a fixed item is never in the hand
    const items = C.inventory.available ? C.state.items() : [];
    const hold = items.filter((/** @type {string} */ it) => C.inventory.holdable(it));
    for (const h of C.scene.hotspots()) {
      if (C.ui.verbOf(h.def) !== "look") out.push({ kind: "act", id: h.id });
      if (acts(h.def.look)) out.push({ kind: "look", id: h.id });
      for (const it of hold) {
        const mate = h.actor && C.party.has(h.actor) && !C.state.sameBag(snap.active, h.actor);
        if (h.def.with?.[it] !== undefined || h.def.with?.["*"] !== undefined || mate) out.push({ kind: "with", id: h.id, item: it });
      }
    }
    for (let i = 0; i < items.length; i++) {
      const di = C.item.get(items[i]);
      if (acts(di?.look)) out.push({ kind: "ilook", item: items[i] });
      for (let j = i + 1; j < items.length; j++) {
        const dj = C.item.get(items[j]);
        if (!hold.includes(items[i]) && !hold.includes(items[j])) continue;   // one of the two is held
        if (di?.combine?.[items[j]] !== undefined || dj?.combine?.[items[i]] !== undefined) out.push({ kind: "combine", a: items[i], b: items[j] });
      }
    }
    for (const p of C.party.playable()) if (p !== snap.active) out.push({ kind: "switch", id: p });
    // game time (time.js): waiting goes on to the next change (a routine's or a moment's start or end)
    if (C.time?.used && C.time.next() !== null) out.push({ kind: "wait" });
    return out;
  }

  /** @param {Move} m */
  function perform(m) {
    if (m.kind === "act") return C.ui.interact(m.id, "act");
    if (m.kind === "look") return C.ui.interact(m.id, "look");
    if (m.kind === "with") return C.ui.interact(m.id, "act", m.item);
    if (m.kind === "combine") return C.inventory.combine(m.a, m.b);
    if (m.kind === "ilook") return C.inventory.look(m.item);
    if (m.kind === "switch") return C.party.switchTo(m.id);
    if (m.kind === "wait") return C.script.run([{ time: "next" }], { path: "wait" });
    throw new Error("unknown move " + m.kind);
  }

  const flush = () => new Promise((r) => setImmediate(r));

  /**
   * Play a move from a state; one result per sequence of dialogue choices it can take.
   * @param {any} snap
   * @param {Move} m
   * @returns {Promise<{move: Move, snap: any, ended: boolean}[]>}
   */
  async function play(snap, m, choices = [], seen = new Set()) {
    await C.save.apply(snap);
    run.reset();
    let used = 0, need = 0, dup = false, cut = false;
    C.dialogs.setChooser((texts, at) => {
      if (used < choices.length) return choices[used++];
      // the run ends here and is discarded; the script goes on to its end, and whatever choices it still
      // opens (a dialogue after this one, the one this one was begun in) are not this run's to count
      if (cut) return -1;
      cut = true;
      // a choice point already reached with the same state, at the same place, leads nowhere new (the state as
      // it is now: in a moment's script a save is held, the game as it was before)
      const k = `${at.stack.join(" ")}/${key(C.save.capture({ live: true }))}`;
      if (seen.has(k)) dup = true; else { seen.add(k); need = texts.length; }
      return -1;
    });
    let error = null;
    const origError = console.error;
    console.error = (...a) => { error = a.map(String).join(" "); };
    tracer?.begin(snap, m);
    try {
      await Promise.race([perform(m), flush().then(flush)]);
      await flush();
    } finally {
      console.error = origError;
      C.dialogs.setChooser(null);
      tracer?.pause();
    }
    if (error) throw new Error(`${describe({ ...m, choices })}: ${error}`);
    if (dup) return [];
    if (need) {
      if (choices.length >= 40) throw new Error(`${describe({ ...m, choices })}: more than 40 choices in a row (a dialogue that changes the state with every choice?)`);
      const out = [];
      for (let i = 0; i < need; i++) out.push(...(await play(snap, m, [...choices, i], seen)));
      return out;
    }
    if (C.script.busy) throw new Error(`${describe({ ...m, choices })}: the script did not finish (waiting for something?)`);
    const after = C.save.capture();
    tracer?.end(snap, { ...m, choices }, after, run.ended);
    return [{ move: { ...m, choices }, snap: after, ended: run.ended }];
  }

  /**
   * The hand-over alone, without searching the act: each start as the act has begun from it. What it was handed and no longer holds
   * after the act's start steps (`changed`: a step of the start ran over it, or the start lost it), how many moves can be made there,
   * and the hint that holds there (-1: none; null when the game has no hints). Cheap where searching the act from every start is not.
   * @returns {Promise<{flags: Record<string, any>, changed: string[], moves: number, hint: number | null}[]>}
   */
  async function checkStarts() {
    const out = [];
    const hinted = (C.hints?.all?.() ?? []).length > 0;
    const val = (/** @type {string} */ k) => JSON.stringify(C.state.flag(k) ?? null);
    for (const s of starts) {
      const n = (await moves(s.snap)).length;          // (applies the start's state)
      const hint = hinted ? C.hints.currentIndex() : null;
      const after = Object.fromEntries(Object.keys(s.flags).map((k) => [k, val(k)]));
      // a kept flag the act's start changes is lost only if the start comes to the same with another value handed (it overwrote
      // what it was handed); one it counts on (money paid in on top) comes out otherwise. The other value: a number one more (0 and
      // unset are one to the game), a text another, a flag that is only set left unset
      const changed = [];
      for (const [k, v] of Object.entries(s.flags)) {
        if (after[k] === JSON.stringify(v ?? null)) continue;
        const other = { ...s.flags };
        if (typeof v === "number") other[k] = v + 1; else if (typeof v === "string") other[k] = `${v}~`; else delete other[k];
        await beginWith(other);
        if (val(k) === after[k]) changed.push(k);
      }
      out.push({ flags: s.flags, changed, moves: n, hint });
    }
    run.reset();
    return out;
  }

  /**
   * Search from a state, or from several at once (`from` a list; by default the `starts`, if any). Returns the
   * shortest winning path, and with `full`, the soft-locks (reachable states from which the end can't be reached any more).
   * @param {{from?: any, maxStates?: number, full?: boolean, progress?: (text: string) => void}} [o]  progress: how far it has got, after each level
   */
  async function search(o = {}) {
    const from = o.from ?? (starts.length ? starts.map((s) => s.snap) : start), maxStates = o.maxStates ?? 100000;
    const pool = opts.workers && opts.workers > 0 ? await startPool(opts.workers) : null;
    try {
      const r = await searchWith(pool, from, maxStates, o);
      // the starts' own flags, when it searched from them
      if (r.starts && !o.from) r.starts = r.starts.map((s, i) => ({ ...s, flags: starts[i].flags }));
      return r;
    } finally {
      pool?.close();
    }
  }

  /**
   * Expand states here: every move from each, the states they lead to (one per key, the first move;
   * the snapshot only of a state the search doesn't have yet).
   * @param {Uint8Array[]} snaps packed
   * @param {(k: string) => boolean} known
   * @returns {Promise<{rk: string, move: Move, ended: boolean, room: string, snap: Uint8Array | null}[][]>}
   */
  async function expandHere(snaps, known) {
    const out = [];
    for (const packed of snaps) out.push(await expandState(unpack(packed), known));
    return out;
  }

  /**
   * Every move from one state and the states they lead to (one per key; the snapshot only of a state
   * `known` doesn't have). Shared by this thread and the workers.
   * @param {any} snap @param {(k: string) => boolean} known
   */
  async function expandState(snap, known) {
    {
      const res = [], here = new Set(), k0 = key(snap);
      // with view flags: every view this state can open (by moves that change nothing else), each move
      // played once, in the first view that offers it; a move found in a view carries the clicks to it (pre)
      const open = [{ snap, pre: /** @type {Move[]} */ ([]) }], seenViews = new Set([viewSig(snap)]), played = new Set();
      for (let i = 0; i < open.length; i++) {
        const { snap: s, pre } = open[i];
        for (const m of await moves(s)) {
          const mk = describe(m);
          if (views.length && played.has(mk)) continue;
          played.add(mk);
          for (const r of await play(s, m)) {
            const rk = r.ended ? "WIN:" + key(r.snap) : key(r.snap);
            if (views.length && !r.ended && rk === k0) {     // only the view changed (or nothing): a view to look in
              const sig = viewSig(r.snap);
              if (!seenViews.has(sig)) { seenViews.add(sig); open.push({ snap: r.snap, pre: [...pre, r.move] }); }
              continue;
            }
            if (here.has(rk)) continue;
            here.add(rk);
            res.push({ rk, move: pre.length ? { ...r.move, pre } : r.move, ended: r.ended, room: r.snap.room, snap: known(rk) ? null : pack(r.snap) });
          }
        }
      }
      return res;
    }
  }

  /** @param {Uint8Array[]} snaps */
  async function hintHere(snaps) {
    const out = [];
    for (const s of snaps) { await C.save.apply(unpack(s)); out.push(C.hints.currentIndex()); }
    return out;
  }

  /** Worker threads, each with the game loaded. @param {number} n */
  async function startPool(n) {
    if (!opts.setup) throw new Error("solver: workers need a setup to load the game");
    const url = new URL("./solver-worker.mjs", import.meta.url);
    let seq = 0;
    /** @type {Map<number, {resolve: (v: any) => void, reject: (e: any) => void}>} */
    const waiting = new Map();
    /** @type {Worker[]} */
    const workers = await Promise.all(Array.from({ length: n }, () => new Promise((resolve, reject) => {
      const w = new Worker(url, { workerData: { setup: opts.setup, trace: !!opts.trace } });
      w.on("error", reject);
      w.on("message", (m) => {
        if (m.ready) { resolve(w); return; }
        const p = waiting.get(m.id);
        waiting.delete(m.id);
        if (m.trace) tracer?.merge(m.trace);
        if (m.error) p?.reject(new Error(m.error)); else p?.resolve(m.out);
      });
    })));
    const idle = [...workers];
    /** @type {(() => void)[]} */
    const queue = [];
    /** Run one job on the next idle worker (none if `halted` by then). @param {string} op @param {Uint8Array[]} states
     * @param {() => boolean} halted @returns {Promise<any[]>} */
    const job = (op, states, halted) => new Promise((resolve, reject) => {
      const go = () => {
        if (halted()) { queue.shift()?.(); resolve([]); return; }
        const w = /** @type {Worker} */ (idle.pop()), id = ++seq;
        const free = () => { idle.push(w); queue.shift()?.(); };
        waiting.set(id, { resolve: (v) => { free(); resolve(v); }, reject: (e) => { free(); reject(e); } });
        w.postMessage({ op, id, states });
      };
      if (idle.length) go(); else queue.push(go);
    });
    return { size: n, job, close: () => { for (const w of workers) w.terminate(); } };
  }

  /**
   * Run states through the pool (or here) in batches; `each` gets every batch's results in the order
   * of the batches, as soon as all before it are in.
   * @param {any} pool @param {"expand" | "hint"} op @param {Uint8Array[]} states @param {(out: any[], from: number) => void} each
   * @param {(k: string) => boolean} [known]  (here) a state the search already has
   * @param {() => boolean} [halted]  the search has stopped: the batches still to go are left out
   */
  async function batches(pool, op, states, each, known = () => false, halted = () => false) {
    const size = pool ? Math.max(8, Math.min(200, Math.ceil(states.length / (pool.size * 4)))) : 64;
    /** @type {Map<number, any[]>} */
    const done = new Map();
    let next = 0;
    const flush = () => { while (done.has(next)) { const out = /** @type {any[]} */ (done.get(next)); done.delete(next); each(out, next * size); next++; } };
    const jobs = [];
    for (let i = 0, b = 0; i < states.length; i += size, b++) {
      const part = states.slice(i, i + size), n = b;
      if (pool) jobs.push(pool.job(op, part, halted).then((out) => { done.set(n, out); flush(); }));
      else if (halted()) break;
      else { done.set(n, op === "expand" ? await expandHere(part, known) : await hintHere(part)); flush(); }   // one after another
    }
    await Promise.all(jobs);
  }

  /**
   * The search itself, level by level (breadth first).
   * @param {any} pool @param {any} from a state or a list of them @param {number} maxStates @param {{full?: boolean, progress?: (text: string) => void}} o
   */
  async function searchWith(pool, from, maxStates, o) {
    /** @type {Map<string, {snap: Uint8Array, room: string, parent: string | null, move: Move | null, next: Map<string, Move>, win: boolean, root: number}>} */
    const nodes = new Map();
    const roots = Array.isArray(from) ? from : [from], t0 = Date.now();
    const say = (/** @type {string} */ text) => o.progress?.(`${Math.round((Date.now() - t0) / 1000)}s ${text}`);
    // two starts that are the same state are one (root: the first start that reached a state)
    const rootKeys = roots.map((s, i) => {
      const k = key(s);
      if (!nodes.has(k)) nodes.set(k, { snap: pack(s), room: s.room, parent: null, move: null, next: new Map(), win: false, root: i });
      return k;
    });
    /** @type {string | null} */
    let winKey = null;
    let level = [...new Set(rootKeys)], complete = true, stop = false;
    while (level.length && !stop) {
      /** @type {string[]} */
      const nextLevel = [];
      const cur = level;
      await batches(pool, "expand", cur.map((k) => /** @type {any} */ (nodes.get(k)).snap), (out, at) => {
        out.forEach((res, j) => {
          if (stop) return;
          if (nodes.size >= maxStates) { complete = false; stop = true; return; }
          const k = cur[at + j], node = /** @type {any} */ (nodes.get(k));
          for (const r of res) {
            if (!node.next.has(r.rk)) node.next.set(r.rk, r.move);
            if (nodes.has(r.rk)) continue;
            if (r.snap === null) throw new Error("solver: a worker sent a state the search doesn't have");
            nodes.set(r.rk, { snap: r.snap, room: r.room, parent: k, move: r.move, next: new Map(), win: r.ended, root: node.root });
            if (r.ended) { winKey ??= r.rk; if (!o.full) { stop = true; return; } continue; }
            nextLevel.push(r.rk);
          }
        });
      }, (rk) => nodes.has(rk), () => stop);
      level = nextLevel;
      say(`${nodes.size} states, ${level.length} new`);
    }
    /** @param {string | null} k */
    const pathTo = (k) => {
      const p = [];
      for (let n = k ? nodes.get(k) : null; n && n.move; n = n.parent ? nodes.get(n.parent) : null) {
        const { pre, ...m } = /** @type {any} */ (n.move);
        p.unshift(...(pre ?? []), m);
      }
      return p;
    };
    /** The moves to a state, counted. @param {string} k */
    const depthOf = (k) => { let d = 0; for (let n = nodes.get(k); n && n.move; n = n.parent ? nodes.get(n.parent) : null) d++; return d; };
    /** @type {Move[][]} */
    let softlocks = [];
    let hints = null;
    /** @type {{path: Move[], snap: Uint8Array}[]} the nearest soft-locks with their states (the editor opens them) */
    let lost = [];
    /** @type {{same: number | null, solved: boolean, softlocks: number, hints: number, flags?: Record<string, any>}[] | null} each start, with `full` and more than one */
    let perStart = null;
    if (o.full && complete) {
      // moves to the end from every state: a breadth-first search backwards from the wins
      /** @type {Map<string, number>} */
      const dist = new Map();
      /** @type {Map<string, string[]>} */
      const back = new Map();
      for (const [k, n] of nodes) for (const c of n.next.keys()) { let b = back.get(c); if (!b) back.set(c, (b = [])); b.push(k); }
      const todo = [...nodes].filter(([, n]) => n.win).map(([k]) => k);
      for (const k of todo) dist.set(k, 0);
      for (let i = 0; i < todo.length; i++) for (const p of back.get(todo[i]) ?? []) if (!dist.has(p)) { dist.set(p, /** @type {number} */ (dist.get(todo[i])) + 1); todo.push(p); }
      const locked = [...nodes.keys()].filter((k) => !dist.has(k)).map((k) => ({ k, path: pathTo(k) })).sort((a, b) => a.path.length - b.path.length);
      softlocks = locked.map((l) => l.path);
      lost = locked.slice(0, KEEP).map((l) => ({ path: l.path, snap: /** @type {any} */ (nodes.get(l.k)).snap }));
      say("the way back from the end done; the hints");
      if (C.hints.any()) hints = await checkHints(pool, nodes, dist, pathTo, depthOf);
      say("the hints done");
      if (roots.length > 1) {
        perStart = roots.map((_, i) => {
          const first = rootKeys.indexOf(rootKeys[i]);
          return { same: first === i ? null : first, solved: dist.has(rootKeys[i]), softlocks: 0, hints: 0 };
        });
        for (const l of locked) perStart[/** @type {any} */ (nodes.get(l.k)).root].softlocks++;
        for (const p of hints?.problems ?? []) perStart[p.root].hints++;
      }
    }
    const out = { solved: !!winKey, path: pathTo(winKey), states: nodes.size, complete, softlocks, hints, starts: perStart };
    if (!tracer) return out;
    // the winning way turn by turn (a state to the next: the clicks into a view, then the move), each with the state it
    // begins from and its step (tracer.stepOf; null for a move that changed nothing): the editor plays it and jumps in it
    /** @type {{moves: Move[], snap: Uint8Array, step: string | null}[]} */
    const turns = [];
    for (let n = winKey ? nodes.get(winKey) : null; n && n.move; n = n.parent ? nodes.get(n.parent) : null) {
      const { pre, ...m } = /** @type {any} */ (n.move), before = /** @type {any} */ (nodes.get(/** @type {string} */ (n.parent))).snap;
      turns.unshift({ moves: [...(pre ?? []), m], snap: before, step: tracer.stepOf(unpack(before), m, unpack(n.snap), n.win) });
    }
    /** @type {string[]} the winning way's steps (moves that changed nothing left out) */
    const way = turns.map((t) => t.step).filter((s) => s !== null);
    const end = winKey ? /** @type {any} */ (nodes.get(winKey)).snap : null;
    return { ...out, trace: tracer.take(), snaps: [...nodes.values()].map((n) => n.snap), wins: [...nodes.values()].filter((n) => n.win).map((n) => n.snap), from: roots[0], way, turns, end, lost };
  }

  /**
   * Every state that can still be won needs a hint, and the hint's `about` must be on a shortest way
   * from there to the end.
   * @param {any} pool
   * @param {Map<string, {snap: Uint8Array, next: Map<string, Move>, win: boolean, root: number}>} nodes
   * @param {Map<string, number>} dist
   * @param {(k: string) => Move[]} pathTo
   * @param {(k: string) => number} depthOf
   */
  async function checkHints(pool, nodes, dist, pathTo, depthOf) {
    const list = C.hints.all(), uses = list.map(() => 0);
    /** @type {{path: Move[], depth: number, hint: number, problem: string, root: number}[]} */
    const problems = [];
    /** A problem; its path (the moves to it) is made when asked for: there may be very many. @param {string} k @param {number} hint @param {string} problem */
    const found = (k, hint, problem) => problems.push({ hint, problem, depth: depthOf(k), root: /** @type {any} */ (nodes.get(k)).root, get path() { return pathTo(k); }, get snap() { return /** @type {any} */ (nodes.get(k)).snap; } });
    const keys = [...nodes].filter(([k, n]) => !n.win && dist.has(k)).map(([k]) => k);
    /** @type {Map<string, number>} */
    const current = new Map();
    await batches(pool, "hint", keys.map((k) => /** @type {any} */ (nodes.get(k)).snap), (out, at) => out.forEach((i, j) => current.set(keys[at + j], i)));
    for (const k of keys) {
      const d = /** @type {number} */ (dist.get(k));
      const i = /** @type {number} */ (current.get(k));
      if (i < 0) { found(k, -1, "no hint holds here"); continue; }
      uses[i]++;
      const about = new Set(list[i].about === undefined ? [] : [].concat(list[i].about));
      if (!about.size) continue;
      // along one shortest way on, until a move touches what it is about (hotspots bare and as
      // room/id, actors, items)
      let on = false;
      for (let cur = k, left = d; left > 0 && !on; left--) {
        const node = /** @type {any} */ (nodes.get(cur));
        const [c, m] = /** @type {[string, Move]} */ ([...node.next].find(([c]) => dist.get(c) === left - 1));
        for (const mm of [.../** @type {any} */ (m).pre ?? [], m])
          for (const x of [mm.id, mm.item, mm.a, mm.b]) if (x) { const id = x.replace(/^@/, ""); if (about.has(id) || about.has(`${node.room}/${id}`)) on = true; }
        cur = c;
      }
      if (!on) found(k, i, `about ${[...about].join(", ")}, which the way to the end no longer needs`);
    }
    problems.sort((a, b) => a.depth - b.depth);
    return { uses, problems };
  }

  return { C, start, starts, moves, play, search, checkStarts, key, expandState, takeTrace: () => tracer?.take() ?? null };
}
