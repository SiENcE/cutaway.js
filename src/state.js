// Cutaway.js game state: flags, inventories, object states and visibility, visited rooms, and the
// conditions that scripts test. Everything here is plain JSON, so saves are a snapshot of it.
//
// Conditions (strings, or arrays of them meaning "all of"):
//   "flag"  "!flag"  "flag=3"  "n>=80"  "n<3"  "n>0"  "n<=2"  "n!=a"  "time>=22:00"  "has:item"  "visited:room"  "state:obj=value"  "is:actor"
//   "at:actor=room"  "hidden:obj"  "moment:id"  "seen:id"  "setting:key=value"     and objects { and: [...] }, { or: [...] }, { not: cond }
// "=" and "!=" compare as text, except "time" and "day" (numbers, a clock time as minutes) and a clock time against a flag that holds a
// number; "!=" is always "=" turned round. "hidden:obj" counts the room data's `hidden: true` until a script shows it.
// Object ids are "room/id"; a bare id means the current room.
// Inventories are per actor, or one shared bag for a group (Cutaway.state.share(["a", "b"]): the
// party's backpack); "has:item" then asks the bag of whoever is playing. A member of the group can carry
// a bag of their own for a while (`{ bag: "own", who }`, back with `{ bag: "shared", who }`): someone
// split off from the others. That is part of the state, so saves keep it.
"use strict";

/**
 * @typedef {string | any[] | {and: any[]} | {or: any[]} | {not: any}} Cond   (arrays hold more Conds)
 * @typedef {{flags: Record<string, any>, inv: Record<string, string[]>, obj: Record<string, string>,
 *   hidden: Record<string, boolean>, visited: Record<string, boolean>, once: Record<string, boolean>,
 *   own: Record<string, boolean>}} StateData
 */

Cutaway.state = (function () {
  /** @returns {StateData} */
  function fresh() { return { flags: {}, inv: {}, obj: {}, hidden: {}, visited: {}, once: {}, own: {} }; }
  let s = fresh();
  /** @type {Set<string>} actors who share one bag */
  let sharing = new Set();
  /** Whose inventory an actor uses. @param {string} who */
  function bag(who) { return sharing.has(who) && !s.own[who] ? "@shared" : who; }

  /** Full object key: "room/id" (a bare id belongs to the current room). @param {string} id */
  function key(id) { return id.includes("/") ? id : `${Cutaway.scene.room?.id ?? ""}/${id}`; }
  function activeId() { return Cutaway.scene.active?.id ?? ""; }

  /** Told of every read of the state (tools: which facts a move depends on); null: nobody. @type {((kind: string, name: string, value: any) => void) | null} */
  let watcher = null;
  /** @param {string} kind @param {string} name @param {any} value */
  function seen(kind, name, value) { watcher?.(kind, name, value); return value; }

  /** @param {string} name */
  function flag(name) { return watcher ? seen("flag", name, s.flags[name]) : s.flags[name]; }
  /** Is a flag set at all? (heard as true or false: the condition asks no more of its value) @param {string} name */
  function isSet(name) { const v = !!s.flags[name]; return watcher ? seen("flag", name, v) : v; }

  /** @param {string} who @param {string} item */
  function has(item, who = activeId()) { const v = (s.inv[bag(who)] ?? []).includes(item); return watcher ? seen("item", item, v) : v; }

  /**
   * @param {Cond | undefined} c
   * @returns {boolean}
   */
  function test(c) {
    if (c === undefined || c === null) return true;
    if (Array.isArray(c)) return c.every(test);
    if (typeof c === "object") {
      if ("and" in c) return c.and.every(test);
      if ("or" in c) return c.or.some(test);
      if ("not" in c) return !test(c.not);
      throw new Error("Cutaway: unknown condition " + JSON.stringify(c));
    }
    const str = c.trim();
    if (str.startsWith("!")) return !test(str.slice(1));
    // a flag compared with a value (names never hold a colon, so "state:door=open" isn't one); "!=" is "=" turned round
    const cmp = compare(str);
    if (cmp) {
      if (watcher) seen("flag", cmp.name, s.flags[cmp.name]);
      if (cmp.op === "=" || cmp.op === "!=") return equals(cmp.name, cmp.value) === (cmp.op === "=");
      const n = numeric(cmp.name), v = number(cmp.value);
      switch (cmp.op) {
        case ">=": return n >= v;
        case "<=": return n <= v;
        case ">": return n > v;
        case "<": return n < v;
      }
    }
    const colon = str.indexOf(":");
    if (colon < 0) {
      const eq = str.indexOf("=");
      if (eq < 0) return isSet(str);
      return String(flag(str.slice(0, eq).trim()) ?? "") === str.slice(eq + 1).trim();
    }
    const kind = str.slice(0, colon), arg = str.slice(colon + 1);
    switch (kind) {
      case "has": return has(arg);
      case "visited": return !!seen("visited", arg, !!s.visited[arg]);
      case "is": return activeId() === arg;
      case "hidden": return isHidden(arg, dataHidden(arg));
      case "state": { const [id, v] = arg.split("="); return objState(id) === v; }
      case "at": { const [who, room] = arg.split("="); return seen("at", who, Cutaway.actors.get(who)?.room) === room; }
      case "setting": { const [k, v] = arg.split("="); return String(Cutaway.settings?.get(k) ?? "") === v; }
      case "moment": return isSet(`~moment.${arg}`);
      case "seen": return flag(`~moment.${arg}`) === "seen";
    }
    throw new Error(`Cutaway: unknown condition "${str}"`);
  }

  /**
   * A flag compared with a value: "chits>=80", "day<3", "tries>2", "n<=0", "x=a", "x!=a". Spaces round the
   * operator are allowed ("count = 3").
   * @param {string} str @returns {{name: string, op: string, value: string} | null}
   */
  function compare(str) {
    const m = /^([^<>!=\s:]+)\s*(>=|<=|!=|>|<|=)\s*(.*)$/.exec(str);
    return m ? { name: m[1], op: m[2], value: m[3].trim() } : null;
  }
  const CLOCK = /^\d{1,2}:\d{2}$/;
  /** A comparison's value as a number: a clock time ("22:00") as minutes on the game day. @param {string} v */
  function number(v) {
    return CLOCK.test(v) ? (Cutaway.time ? Cutaway.time.parse(v) : Number(v.slice(0, v.indexOf(":"))) * 60 + Number(v.slice(v.indexOf(":") + 1))) : Number(v);
  }
  /** A flag as a number: the game time's own flags as the time module has them (day 1 and the day's start before they are set). @param {string} name */
  function numeric(name) {
    return name === "time" && Cutaway.time ? Cutaway.time.now.minutes : name === "day" && Cutaway.time ? Cutaway.time.now.day : Number(s.flags[name]) || 0;
  }
  /**
   * "name=value": "time" and "day" as numbers (a clock time as minutes); a clock time against a flag that holds a number, as numbers;
   * everything else as text ("station=ninth:live", a flag "07:30" against "07:30").
   * @param {string} name @param {string} value
   */
  function equals(name, value) {
    if (name === "time" || name === "day") return numeric(name) === number(value);
    const held = s.flags[name], num = typeof held === "number" ? held : typeof held === "string" && /^-?\d+(\.\d+)?$/.test(held) ? Number(held) : NaN;
    if (CLOCK.test(value) && !Number.isNaN(num)) return num === number(value);
    return String(held ?? "") === value;
  }
  /** Is a prop or hotspot hidden in its room's data (`hidden: true`), before any script shows it? @param {string} id */
  function dataHidden(id) {
    const k = key(id), at = k.indexOf("/"), own = k.slice(at + 1);
    /** @type {any} */ let room = null;
    try { room = Cutaway.room.get(k.slice(0, at)); } catch { return false; }   // (no such room: nothing hides it)
    return !!(room.props?.find((/** @type {any} */ p) => p.id === own)?.hidden ?? room.hotspots?.[own]?.hidden);
  }

  /** @param {string} id */
  function objState(id) { const k = key(id), v = s.obj[k] ?? ""; return watcher ? seen("obj", k, v) : v; }
  /** Hidden by a script, or else by the room data (`fallback`). @param {string} id @param {boolean} [fallback] */
  function isHidden(id, fallback = false) { const k = key(id), v = s.hidden[k] ?? fallback; return watcher ? seen("hidden", k, v) : v; }

  /** flags that only say what is shown (a window open, a page): saved, but no part of the game's state for the solver */
  const viewFlags = new Set();
  /** @type {Map<string, string[]>} flags a game's own code reads (a screen it draws), by where: the validator counts them as tested */
  const readers = new Map();
  return {
    test, flag, has, key,
    /**
     * Declare view flags: what a screen of the game's own shows (which window is open, which page). They
     * are saved like any flag, but the solver doesn't count them as state: it opens whatever view a move
     * needs on the way (the clicks go into its path) and plays every other move once. So a view may change
     * what can be clicked, never what a click does.
     * @param {...string} names
     */
    view(...names) { for (const n of names) viewFlags.add(n); },
    /**
     * Be told of every read of the state while playing (a tool's question: what does this move depend on?):
     * `fn(kind, name, value)` with kind "flag" (a condition that only asks whether it is set hears true or
     * false, not its value), "item" (carried by whoever plays), "obj" (an object's state,
     * "room/id"), "hidden" ("room/id"), "visited" (a room) or "at" (an actor's room); null stops it.
     * @param {((kind: string, name: string, value: any) => void) | null} fn
     */
    watch(fn) { watcher = fn; },
    /** A flag read that the watcher doesn't hear: the engine's own bookkeeping (the clock asking which moments have happened). @param {string} name */
    peek(name) { return s.flags[name]; },
    /** The view flags. */
    views() { return [...viewFlags]; },
    /**
     * Say that the game's own code reads these flags (a screen it draws, as a ledger page): no condition in the data asks
     * them, so the validator and the hand-over check would think them unread. Only for the tools; nothing changes in play.
     * @param {string} where  what reads them (shown where the validator lists where a flag is tested) @param {string[]} names
     */
    readBy(where, names) { readers.set(where, [...(readers.get(where) ?? []), ...names]); },
    /** What readBy was told: where -> flags. */
    readers() { return [...readers].map(([where, names]) => ({ where, names: [...names] })); },
    /** @param {string} name @param {any} [value] */
    set(name, value = true) { s.flags[name] = value; Cutaway.events.emit("state.changed", { flag: name }); },
    /** @param {string} name */
    unset(name) { delete s.flags[name]; Cutaway.events.emit("state.changed", { flag: name }); },
    /** @param {string} name @param {number} [by] */
    inc(name, by = 1) { s.flags[name] = (Number(s.flags[name]) || 0) + by; Cutaway.events.emit("state.changed", { flag: name }); },
    /** Items carried by an actor (the active one by default). @param {string} [who] */
    items(who = activeId()) { return (s.inv[bag(who)] ?? []).slice(); },
    /** @param {string} item @param {string} [who] */
    give(item, who = activeId()) {
      const list = (s.inv[bag(who)] ??= []);
      if (!list.includes(item)) list.push(item);
      Cutaway.events.emit("inventory.changed", { who, item, added: true });
    },
    /** @param {string} item @param {string} [who] */
    remove(item, who = activeId()) {
      s.inv[bag(who)] = (s.inv[bag(who)] ?? []).filter((i) => i !== item);
      Cutaway.events.emit("inventory.changed", { who, item, added: false });
    },
    objState,
    /** @param {string} id @param {string} value */
    setObjState(id, value) { s.obj[key(id)] = value; },
    isHidden,
    /** @param {string} id @param {boolean} hidden */
    setHidden(id, hidden) { s.hidden[key(id)] = hidden; },
    /** @param {string} room */
    visited(room) { return !!seen("visited", room, !!s.visited[room]); },
    /** @param {string} room */
    visit(room) { s.visited[room] = true; },
    /** Has this once-only step run before? Marks it as run. @param {string} k */
    once(k) { if (s.once[k]) return false; s.once[k] = true; return true; },
    reset() { s = fresh(); },
    /** These actors share one bag from now on (the party's backpack). @param {string[]} ids */
    share(ids) { sharing = new Set(ids); },
    /**
     * Give a member of the shared group a bag of their own ("own", empty at first), or put them back into the
     * shared one ("shared": what they carried goes in with the rest). @param {string} who @param {"own" | "shared"} kind
     */
    setBag(who, kind) {
      if (kind === "own") { if (!s.own[who]) { s.own[who] = true; s.inv[who] = []; } }
      else if (s.own[who]) {
        const mine = s.inv[who] ?? [];
        delete s.own[who]; delete s.inv[who];
        const list = (s.inv[bag(who)] ??= []);
        for (const i of mine) if (!list.includes(i)) list.push(i);
      } else return;
      Cutaway.events.emit("inventory.changed", { who, item: "", added: kind === "own" });
    },
    /** Do these two actors use the same bag? @param {string} a @param {string} b */
    sameBag(a, b) { return bag(a) === bag(b); },
    /** @returns {StateData} a deep copy, safe to store */
    snapshot() { return JSON.parse(JSON.stringify(s)); },
    /** @param {StateData} data */
    restore(data) { s = { ...fresh(), ...JSON.parse(JSON.stringify(data)) }; },
  };
})();
