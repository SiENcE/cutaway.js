// Cutaway.js saves: versioned JSON in localStorage, one autosave (written on every room change, once the script
// that changed the room has ended) and numbered manual slots. A script can't be saved half-way: while one runs,
// a save is of the game as it was just before it (`hold`; script.js holds it for every script). A save holds the game state, every actor's room and position, the party
// and the current room. A game that isn't the player's own writes no autosave (`foreign`: the editor putting the game in a
// state of the solver's, to watch its ways), so theirs stays. Games set an id and version, and a migrate hook for older saves:
//   Cutaway.save.configure({ id: "demo", version: 2, migrate: (data, from) => data })
"use strict";

/**
 * @typedef {object} SaveData
 * @property {number} format         save format of the engine
 * @property {number} version        the game's data version when saved
 * @property {number} time           Date.now() when saved
 * @property {string} room
 * @property {string | null} [act]  the act being played (games with acts)
 * @property {string | null} active
 * @property {Record<string, {room: string | null, x: number, y: number, facing: Facing}>} actors
 * @property {{members: string[], locked: string[]}} party
 * @property {StateData} state
 * @property {string} [playing]       a save written while something played (a moment's script): the game as it was just
 *   before it, which plays again once loaded (a script can't be saved half-way)
 */

Cutaway.save = (function () {
  const FORMAT = 1;
  let gameId = "game", version = 1;
  /** @type {(data: SaveData, from: number) => SaveData} */
  let migrate = (d) => d;
  let loading = false, filming = false;
  /** a room was entered inside a script: the autosave is written when the script has ended (never half-way) */
  let pending = false;
  /** @type {SaveData | null} what a save writes while something plays that can't be saved half-way (game time's moments) */
  let held = null;
  /** the game in play isn't the player's own (apply's `foreign`): no autosave is written of it, until a save is loaded or a new game begins */
  let foreign = false;

  /** @param {string | number} slot */
  function key(slot) { return `cutaway.${gameId}.save.${slot}`; }

  /**
   * The game as a save holds it. While a save is held (a moment plays) that is the held one, as a save must be;
   * `live` gives the game as it is right now all the same (the solver tells states apart by it).
   * @param {{live?: boolean}} [o]
   * @returns {SaveData | null}
   */
  function capture(o = {}) {
    if (held && !o.live) return JSON.parse(JSON.stringify(held));
    const room = Cutaway.scene.room?.id;
    if (!room || Cutaway.scene.backdrop) return null;
    /** @type {SaveData["actors"]} */
    const actors = {};
    for (const a of Cutaway.actors.all()) actors[a.id] = { room: a.room, x: Math.round(a.x), y: Math.round(a.y), facing: a.facing };
    return { format: FORMAT, version, time: Date.now(), room, act: Cutaway.acts.current, active: Cutaway.scene.active?.id ?? null,
      actors, party: Cutaway.party.snapshot(), state: Cutaway.state.snapshot() };
  }

  /**
   * Store the current game in a slot ("auto" or a number). No autosave of a game that isn't the player's own (`foreign`);
   * a slot is written all the same: that is asked for.
   * @param {string | number} slot
   */
  function write(slot) {
    if (slot === "auto" && foreign) return false;
    const d = capture();
    if (!d) return false;
    try { localStorage.setItem(key(slot), JSON.stringify(d)); } catch (e) { console.warn("Cutaway: save failed", e); return false; }
    Cutaway.events.emit("saved", { slot });
    return true;
  }

  /** @param {string | number} slot @returns {SaveData | null} */
  function read(slot) {
    try {
      const raw = localStorage.getItem(key(slot));
      if (!raw) return null;
      let d = /** @type {SaveData} */ (JSON.parse(raw));
      if (d.format !== FORMAT) return null;
      if (d.version !== version) d = migrate(d, d.version);
      return d;
    } catch (e) {
      console.warn("Cutaway: unreadable save in slot " + slot, e);
      return null;
    }
  }

  /**
   * Restore a saved game. `foreign`: it isn't the player's own game (the editor's replay puts the game in a state of the
   * solver's and plays its moves): no autosave is written from here on, so the player's own stays as it is, until a save
   * is loaded without it or a new game begins.
   * @param {SaveData} d @param {{foreign?: boolean}} [o]
   */
  async function apply(d, o = {}) {
    await Cutaway.script.abort();                          // what was under way must not go on in the game that comes
    foreign = !!o.foreign;
    loading = true;
    try {
      Cutaway.ui.hold(null);
      Cutaway.ui.cancelClick();                          // a click's walk under way does nothing in the loaded game
      Cutaway.state.restore(d.state);
      Cutaway.acts.restore(d.act);
      Cutaway.party.restore(d.party);
      for (const [id, p] of Object.entries(d.actors)) Cutaway.actors.get(id)?.place(p.room, p.x, p.y, p.facing);
      Cutaway.scene.setActive(d.active);
      await Cutaway.scene.load(d.room, { enter: false });
      Cutaway.events.emit("loaded", { playing: d.playing ?? null });
    } finally {
      loading = false;
    }
  }

  return {
    write, read, capture, apply,
    /**
     * While a script plays that a save can't hold half-way (a moment's), a save writes this instead: the game as it
     * was just before it, with `playing` naming it, so that it plays again once loaded (Cutaway.time does it for its
     * moments). null: saves are of the game as it is again.
     * @param {SaveData | null} d
     */
    hold(d) { held = d; },
    /** Is a save held (something plays that can't be saved half-way)? */
    get held() { return !!held; },
    /** Is the game in play not the player's own (no autosave is written of it)? A new game makes it theirs again. */
    get foreign() { return foreign; },
    /** @param {boolean} v */
    set foreign(v) { foreign = v; },
    /** @param {string | number} slot */
    async load(slot) { const d = read(slot); if (!d) return false; await apply(d); return true; },
    /** @param {string | number} slot */
    remove(slot) { localStorage.removeItem(key(slot)); },
    /** Slots with a save, newest first. @param {(string | number)[]} slots */
    list(slots) {
      return slots.map((slot) => ({ slot, data: read(slot) })).filter((s) => s.data)
        .sort((a, b) => (b.data?.time ?? 0) - (a.data?.time ?? 0));
    },
    /** The newest save of the autosave and the slots, or null. */
    newest() { return this.list(["auto", 1, 2, 3])[0] ?? null; },
    /** @param {{id?: string, version?: number, migrate?: (data: SaveData, from: number) => SaveData}} o */
    configure(o) {
      gameId = o.id ?? gameId; version = o.version ?? version; migrate = o.migrate ?? migrate;
    },
    init() {
      Cutaway.events.on("room.entered", (/** @type {{peek?: boolean}} */ e) => {
        if (loading || filming || Cutaway.script.stopping || e?.peek) return;
        if (Cutaway.script.busy) pending = true; else write("auto");
      });
      Cutaway.events.on("script.busy", (/** @type {boolean} */ on) => {
        if (on || !pending) return;
        pending = false;
        if (!loading && !Cutaway.script.stopping) write("auto");   // (scripts ended because the game is replaced leave none)
      });
      // a sequence's shots aren't places to continue from
      Cutaway.events.on("sequence.start", () => { filming = true; });
      Cutaway.events.on("sequence.end", () => { filming = false; });
    },
  };
})();
