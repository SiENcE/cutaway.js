// Cutaway.js acts, the title screen and the end of the game (or of the demo).
//   Cutaway.act("act1", { title: "Act 1", name: "The Hall", room: "hall", actor: "pip", start: [...] })
// A game is a row of acts, in the order they are defined. An act begins with its `start` steps (place
// the actors, lock party members, set flags), its title card, then its room. A new game begins its first
// act from an empty state: no flags, the actors where their data puts them, the party as it started.
// The step { act: "next" } (or { act: "act2" }) ends the act being played and begins that one; after the
// last act it ends the game (the "end.text" card). An act with `fresh: true` begins from a clean state
// even then, and its `start` gives what it carries over; `keep: ["flag"]` lists flags that come along
// when the act before goes on into it (not when it is started from the title screen); `leave: ["flag"]` names
// flags an act before sets that it leaves behind on purpose (for the tools only). The act being played is in the save; acts
// begun once stay unlocked (in localStorage, like the settings) and can be started from the title screen.
// The end: { end: "Thanks for playing!" } shows a card and emits "game.end". A demo
// (Cutaway.start({ demo: { acts: ["act1"], link: "https://...", text: "..." } })) ends where it
// would go on to an act that isn't in it (or isn't made yet): the "end of the demo" card, with a button
// that opens the link (the full game) and one back to the title screen.
// The title screen (Cutaway.start({ title: { room, view, logo, name, tagline, footer } })): a room
// behind it (only shown: no enter script, no autosave), the logo (a sprite, or the game's name drawn
// large as a placeholder), and new game, continue (the newest save), acts, load, "watch intro" (when
// the game has one: Cutaway.start({ intro }), unless introMenu: false), settings, fullscreen, and quit when the shell can
// (Cutaway.start({ quit })).
// A prologue: an act's `prologue` is a sequence (a film that tells the story so far) played when the act
// is begun as a new game from the title screen, before its card; Esc skips it. The title menu plays the
// first act's prologue again ("watch the prologue"). Only where Cutaway.start allows it (not with
// ?nointro, ?act= or ?edit, and never in the Node tools). The music fades out as it begins: the film
// sets its own ({ music: { theme, fade } } fades a theme in from the silence).
// The title screen's entrance: the logo and the small print fade in, then the menu rises from below
// the screen; a click or a key finishes it at once.
// A splash before it (title.splash: { room, view, prompt, music }): on start-up only, a screen of its own
// (the game's key art, its people) with a blinking prompt, until a click or a key; then the title screen.
// Left out where the intro is (?nointro, ?act=, ?edit) and on the way back from the game.
"use strict";

/**
 * @typedef {object} ActDef
 * @property {string} room       where it begins
 * @property {string} [actor]    who the player controls first
 * @property {string} [title]    the card's heading ("Act 1")
 * @property {string} [name]     the card's text, the act's name ("The Hall")
 * @property {Script} [start]    steps before the card and the room: place actors, lock members, set flags
 * @property {string} [prologue] a sequence played before it all when the act is begun as a new game from the title screen
 * @property {boolean} [fresh]   always begin from a clean state, also when the act before goes on into it:
 *                               what it carries over, its `start` gives (the same act from the title screen
 *                               and from the end of the one before, and one state for the solver)
 * @property {string[]} [keep]   with `fresh`: flags that come along when the act before goes on into this one
 *                               (an optional deed that pays off later); started from the title, they're unset
 * @property {string[]} [leave]  with `fresh`: flags an act before sets that this one reads but leaves behind on purpose
 *                               (always unset here); only the tools read it (validate, handoff), the game does nothing with it
 */
/**
 * @typedef {object} TitleOptions
 * @property {string} [room]               the room behind the title screen
 * @property {[number, number]} [view]     where the camera stays in it (top left)
 * @property {string} [logo]               sprite or animation (it plays); without one, `name` is drawn large (a placeholder)
 * @property {string} [name]               the game's name
 * @property {string} [tagline]            the heading of the title's menu
 * @property {string} [footer]             small print at the bottom right (version, licence)
 * @property {any} [music]                 music state (default: the room's)
 * @property {{room: string, view?: [number, number], prompt?: string, music?: any}} [splash]  a screen before the
 *                                         title on start-up (key art), with a blinking prompt (default "@cutaway.title.press")
 * @property {{x?: number, y?: number, w?: number, dim?: number}} [menu]  where the menu goes: `x` its left (below 0: its right edge,
 *                                         counted from the screen's), `y` its top (below 0: its bottom), `w` its width, `dim`
 */
/**
 * @typedef {object} DemoOptions
 * @property {string[]} [acts]   the acts in the demo (default: every act)
 * @property {string} [link]     the full game's page: the end card gets a button that opens it
 * @property {string} [text]     the end card's text
 */

/** Define an act: `Cutaway.act(id, def)`; acts come in the order they are defined. */
Cutaway.act = (function () {
  /** @type {Map<string, ActDef>} */
  const defs = new Map();
  /** @param {string} id @param {ActDef} def */
  function act(id, def) { defs.set(id, def); return id; }
  /** @param {string} id */
  act.get = (id) => defs.get(id) ?? null;
  act.ids = () => [...defs.keys()];
  return act;
})();

Cutaway.acts = (function () {
  const TITLE_LOOK = { y: -18, w: 136, dim: 0.2, pause: false, fixed: true };   // above the small print
  /** The title's menu: where it goes (the title's `menu`: x, y, w, dim) over the defaults. */
  const titleLook = () => ({ ...TITLE_LOOK, ...(title?.menu ?? {}), pause: false, fixed: true });
  // the title's entrance (ms from its start): the logo and the small print fade in, then the menu rises
  // from below the screen. A click or a key finishes it at once and does nothing else: the menu takes input once it is there.
  const LOGO = [100, 1100], RISE = [1000, 1700];
  // a prologue begins in silence: the music fades out with the picture (s), the film brings its own
  const PROLOGUE_FADE = 0.8;
  /** @type {string | null} the act being played */
  let current = null;
  /** @type {TitleOptions | null} */
  let title = null;
  /** @type {DemoOptions | null} */
  let demo = null;
  /** @type {(() => void) | null} */
  let quit = null;
  /** @type {string | null} the intro sequence ("watch intro" on the title screen) */
  let intro = null;
  /** May an act's prologue play? (Cutaway.start allows it; the tools and ?nointro don't) */
  let prologues = false;
  let gameId = "game", titleOpen = false;
  /** how far the title's entrance is, 0..1 (a tween: settle() waits for it, the Node tools skip it) */
  let entrance = 1;
  /** @type {{members: string[], locked: string[], staying?: string[]} | null} the party as the game started */
  let party0 = null;
  /** @type {Map<string, HTMLCanvasElement>} */
  const bigText = new Map();

  /** @param {string} k */
  function t(k) { return Cutaway.i18n.t("@cutaway." + k); }

  /** Is an act in this build (defined, and in the demo if this is one)? @param {string} id */
  function available(id) { return !!Cutaway.act.get(id) && (!demo?.acts || demo.acts.includes(id)); }
  function first() { return Cutaway.act.ids().find(available) ?? null; }

  /** Every act begun once on this machine, as stored: also those this build lacks (a demo's storage keeps the full game's). */
  function begun() {
    /** @type {string[]} */
    let seen = [];
    try { seen = JSON.parse(localStorage.getItem(`cutaway.${gameId}.acts`) ?? "[]"); } catch { /* none yet */ }
    return Array.isArray(seen) ? seen : [];
  }
  /** Acts begun once, in any game, that this build has. */
  function unlocked() {
    const seen = begun();
    return Cutaway.act.ids().filter((id) => seen.includes(id) && available(id));
  }
  /** @param {string} id */
  function unlock(id) {
    const seen = begun();
    if (seen.includes(id)) return;
    try { localStorage.setItem(`cutaway.${gameId}.acts`, JSON.stringify([...seen, id])); } catch { /* private mode */ }
  }

  /** Back to the start: an empty state, actors where their data puts them, the party as it began. */
  function reset() {
    Cutaway.ui.hold(null);
    Cutaway.ui.cancelClick();
    Cutaway.cinema?.reset();
    Cutaway.inventory.setOpen(false);
    Cutaway.state.reset();
    Cutaway.time?.reset();                               // (game time, if the game loads it: nobody has been put anywhere yet)
    if (party0) Cutaway.party.restore(party0);
    for (const a of Cutaway.actors.all()) a.place(a.def.room ?? null, a.def.at?.[0] ?? 0, a.def.at?.[1] ?? 0, a.def.facing ?? "right");
    Cutaway.scene.setActive(null);
    current = null;
  }

  /**
   * Begin an act: its start steps, its card, its room (whose enter script runs). `fresh` makes it a
   * new game; `card: false` leaves the card out, `prologue: false` its prologue (it plays only on a
   * fresh begin). Resolves when the room's enter script has finished.
   * @param {string} id
   * @param {{fresh?: boolean, card?: boolean, prologue?: boolean}} [o]
   */
  async function begin(id, o = {}) {
    splashing = false;
    const a = Cutaway.act.get(id);
    if (!a) throw new Error(`Cutaway: no act "${id}"`);
    titleOpen = false;
    const film = o.fresh && o.prologue !== false && prologues && a.prologue && Cutaway.sequence?.get(a.prologue) ? a.prologue : null;
    if (film) Cutaway.events.emit("music", { stop: true, fade: PROLOGUE_FADE });
    if (Cutaway.scene.room) await Cutaway.fx.transition("out");     // (at start-up there is nothing to fade)
    // flags a fresh act keeps from the act before (not on a new game or a start from the title)
    const kept = !o.fresh && a.fresh ? (a.keep ?? []).filter((f) => Cutaway.state.flag(f) !== undefined).map((f) => [f, Cutaway.state.flag(f)]) : [];
    if (o.fresh || a.fresh) reset();
    if (o.fresh) Cutaway.save.foreign = false;           // a new game is the player's own (after the editor watched the solver's)
    for (const [f, v] of kept) Cutaway.state.set(f, v);
    current = id;
    if (!Cutaway.save.foreign) unlock(id);               // (an act the solver's game goes on into is none the player has begun)
    // whoever plays the act already plays its start: a give or a place without an actor is theirs (after a fresh begin nobody plays)
    if (a.actor) Cutaway.scene.setActive(a.actor);
    if (film) await prologue(film);
    Cutaway.events.emit("act", { id });
    const steps = a.start === undefined ? [] : Array.isArray(a.start) ? a.start : [a.start];
    const card = (a.title || a.name) && o.card !== false ? [{ card: a.name ?? "", title: a.title }] : [];
    await Cutaway.script.run([...steps, ...card], { path: `act.${id}` });
    if (a.actor) Cutaway.scene.setActive(a.actor);
    const loaded = Cutaway.scene.load(a.room);
    Cutaway.fx.transition("in");
    await loaded;
  }

  /**
   * The end card: the game's own end, or the demo's (with the link to the full game). Then the title.
   * @param {string} text
   * @param {boolean} isDemo
   */
  async function end(text, isDemo) {
    Cutaway.events.emit("game.end", { demo: isDemo });
    const buttons = [...(isDemo && demo?.link ? ["@cutaway.demo.link"] : []), ...(title ? ["@cutaway.demo.toTitle"] : [])];
    for (;;) {
      const i = await Cutaway.menu.showCard(text, { title: isDemo ? "@cutaway.demo.title" : undefined, buttons });
      if (buttons[i] !== "@cutaway.demo.link") break;
      window.open(demo?.link, "_blank", "noopener");    // the card stays: the page opens beside the game
    }
    if (title) await toTitle();
  }

  /** A part of the entrance (0..1) between two of its moments. @param {number[]} span */
  function part(span) { return Cutaway.util.clamp((entrance * RISE[1] - span[0]) / (span[1] - span[0]), 0, 1); }

  /** The title screen's menu. */
  function titlePage() {
    if (!title) return;
    const newest = Cutaway.save.newest(), acts = unlocked(), start = first();
    const rise = Cutaway.util.ease("out"), look = { ...titleLook(), below: () => 1 - rise(part(RISE)) };
    Cutaway.menu.page(Cutaway.i18n.t(title.tagline ?? ""), [
      ...(start ? [{ label: t("title.new"), run: () => { Cutaway.menu.close(); begin(start, { fresh: true }); } }] : []),
      ...(newest ? [{ label: t("title.continue"), run: () => resume(newest.slot) }] : []),
      ...(acts.length > 1 ? [{ label: t("title.acts"), run: actsPage }] : []),
      ...(newest ? [{ label: t("menu.load"), run: () => Cutaway.menu.loadPage(titlePage, titleLook()) }] : []),
      ...(intro && Cutaway.sequence?.get(intro) ? [{ label: t("title.intro"), run: watchIntro }] : []),
      ...(prologues && start && Cutaway.sequence?.get(Cutaway.act.get(start)?.prologue ?? "") ? [{ label: t("title.prologue"), run: watchPrologue }] : []),
      { label: t("menu.settings"), run: () => Cutaway.menu.settings(titlePage, titleLook()) },
      { label: t("menu.fullscreen"), run: () => Cutaway.display.toggleFullscreen() },
      ...(quit ? [{ label: t("title.quit"), run: quit }] : []),
    ], null, look);
  }

  function actsPage() {
    Cutaway.menu.page(t("title.acts"), [
      ...unlocked().map((id) => {
        const a = /** @type {ActDef} */ (Cutaway.act.get(id));
        return { label: [a.title, a.name].filter(Boolean).map((s) => Cutaway.i18n.t(String(s))).join(": "), run: () => { Cutaway.menu.close(); begin(id, { fresh: true }); } };
      }),
      { label: t("menu.back"), run: titlePage },
    ], titlePage, titleLook());
  }

  /** A prologue: from black, the film, and black again for what follows (the act's card). @param {string} seq */
  async function prologue(seq) {
    Cutaway.scene.unload();
    Cutaway.fx.fade(0, 0);
    await Cutaway.sequence.play(seq, { restore: false });
    Cutaway.scene.unload();
    Cutaway.fx.fade(0, 0);
  }

  /** The first act's prologue again, from the title screen, and back. */
  async function watchPrologue() {
    const seq = Cutaway.act.get(first() ?? "")?.prologue;
    if (!seq) return;
    Cutaway.menu.close();
    titleOpen = false;
    Cutaway.events.emit("music", { stop: true, fade: PROLOGUE_FADE });
    await Cutaway.fx.transition("out");
    await prologue(seq);
    showTitle();
  }

  /** The intro again, from the title screen, and back. */
  async function watchIntro() {
    if (!intro) return;
    Cutaway.menu.close();
    titleOpen = false;
    await Cutaway.fx.transition("out");
    Cutaway.scene.unload();                                // as on the first start: black until its first shot
    Cutaway.fx.fade(0, 0);
    await Cutaway.sequence.play(intro, { restore: false });
    showTitle();
  }

  /** @param {string | number} slot */
  async function resume(slot) {
    Cutaway.menu.close();
    await Cutaway.fx.transition("out");
    titleOpen = false;
    await Cutaway.save.load(slot);
    Cutaway.fx.transition("in");
  }

  /** Show the title screen (at start, after the end, or from the pause menu). */
  /**
   * The title screen; with `splash` (start-up), the title's splash comes first, if it has one.
   * @param {{splash?: boolean}} [o]
   */
  function showTitle(o = {}) {
    if (!title) return;
    if (o.splash && title.splash) { showSplash(); return; }
    reset();
    titleOpen = true;
    // after an intro that ends on the title's room, it stays as it is (its clock, its rain)
    if (title.room) Cutaway.scene.load(title.room, { backdrop: title.view ?? [0, 0], keep: true });
    if (title.music) Cutaway.events.emit("music", title.music);
    Cutaway.fx.transition("in");
    entrance = 0;
    Cutaway.tween.to({ key: "title.entrance", ms: RISE[1], ease: "linear", step: (k) => { entrance = k; } });
    titlePage();
  }

  let splashing = false, splashSince = 0;
  /** The splash: its room as a backdrop, its prompt blinking, until a click or a key. */
  function showSplash() {
    const sp = /** @type {NonNullable<TitleOptions["splash"]>} */ (title?.splash);
    reset();
    splashing = true; splashSince = Cutaway.clock.time;
    Cutaway.scene.load(sp.room, { backdrop: sp.view ?? [0, 0], keep: true });
    const music = sp.music ?? title?.music;
    if (music) Cutaway.events.emit("music", music);
    Cutaway.fx.transition("in");
  }
  /** From the splash on to the title screen. */
  async function endSplash() {
    if (!splashing || Cutaway.clock.time - splashSince < 250) return;    // not the click that started the game
    splashing = false;
    await Cutaway.fx.transition("out", { from: title?.splash?.room, to: title?.room ?? "" });
    showTitle();
  }

  /** Leave the game for the title screen (the game so far is in the autosave of the last room change). */
  async function toTitle() {
    await Cutaway.fx.transition("out");
    showTitle();
  }

  /** The game's name, drawn at twice the font's size (with its outline): a placeholder logo. @param {string} text */
  function big(text) {
    let c = bigText.get(text);
    if (c) return c;
    const f = Cutaway.ui.font(), s = Cutaway.ui.style, small = document.createElement("canvas");
    small.width = f.measure(text) + 2; small.height = f.lineHeight + 2;
    f.draw(/** @type {CanvasRenderingContext2D} */ (small.getContext("2d")), text, 1, 1, { color: s.accent, outline: s.outline });
    c = document.createElement("canvas");
    c.width = small.width * 2; c.height = small.height * 2;
    const g = /** @type {CanvasRenderingContext2D} */ (c.getContext("2d"));
    g.imageSmoothingEnabled = false;
    g.drawImage(small, 0, 0, c.width, c.height);
    bigText.set(text, c);
    return c;
  }

  /** @type {UiLayer} the logo and the small print, over the title's menu; its entrance */
  const layer = {
    z: 101, modal: true,
    click() {
      if (splashing) { endSplash(); return true; }
      if (titleOpen && Cutaway.tween.has("title.entrance")) { Cutaway.tween.finish("title.entrance"); return true; }
      return false;
    },
    hover() { return splashing ? null : undefined; },
    render(ctx) {
      if (splashing && title?.splash) {                     // the prompt, blinking, at the bottom
        const ms = Cutaway.clock.time - splashSince;
        if (ms < 900 || Math.floor(ms / 650) % 2) return;
        const f = Cutaway.ui.font(), s = Cutaway.ui.style, W = Cutaway.display.width, H = Cutaway.display.height;
        const txt = Cutaway.i18n.t(title.splash.prompt ?? "@cutaway.title.press");
        f.draw(ctx, txt, Math.floor((W - f.measure(txt)) / 2), H - 16, { color: s.labelColor, outline: s.outline });
        return;
      }
      if (!titleOpen || !title || Cutaway.menu.card) return;
      const W = Cutaway.display.width, H = Cutaway.display.height, f = Cutaway.ui.font(), s = Cutaway.ui.style;
      const alpha = part(LOGO);
      if (alpha <= 0) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      const logo = title.logo && Cutaway.assets.get(title.logo)?.frames[0];
      if (logo) Cutaway.assets.draw(ctx, /** @type {string} */ (title.logo), Math.floor(W / 2), 10, { anchor: [Math.floor(logo.w / 2), 0], t: Cutaway.clock.time });   // may be an animation
      else if (title.name) { const c = big(Cutaway.i18n.t(title.name)); ctx.drawImage(c, Math.floor((W - c.width) / 2), 22); }
      if (title.footer) {
        const txt = Cutaway.i18n.t(title.footer);
        f.draw(ctx, txt, W - 4 - f.measure(txt), H - 11, { color: s.labelColor, outline: s.outline });
      }
      ctx.restore();
    },
  };

  return {
    begin, toTitle, showTitle, available, unlocked, reset, watchIntro, watchPrologue,
    /** The act being played. */
    get current() { return current; },
    get titleOpen() { return titleOpen; },
    /** Has the game a title screen? */
    get hasTitle() { return !!title; },
    /** Is the title's splash showing (before the title screen)? */
    get splashing() { return splashing; },
    /** The title screen's options (room, view, logo, name, tagline, footer), or null: for the editor. */
    get title() { return title; },
    /** The act to begin a new game with. */
    first,
    /**
     * Set up from the start options. Call after the party is set (a new game starts with it).
     * `introMenu: false`: the intro isn't offered again on the title screen (only a studio's logo).
     * @param {{id?: string, title?: TitleOptions, demo?: DemoOptions, quit?: () => void, intro?: string, introMenu?: boolean, prologues?: boolean}} o
     */
    configure(o) {
      gameId = o.id ?? gameId; title = o.title ?? null; demo = o.demo ?? null; quit = o.quit ?? null;
      intro = o.introMenu === false ? null : o.intro ?? null;
      prologues = !!o.prologues;
      party0 = Cutaway.party.snapshot();
    },
    /** The act a save was made in. @param {string | null | undefined} id */
    restore(id) { current = id ?? null; titleOpen = false; },
    init() {
      Cutaway.ui.addLayer(layer);
      Cutaway.events.on("key", (k) => {
        if (splashing) { if (!k?.event?.repeat) endSplash(); return; }
        if (titleOpen && Cutaway.tween.has("title.entrance")) Cutaway.tween.finish("title.entrance");
      });
      Cutaway.script.action("act", (s, ctx) => {
        const ids = Cutaway.act.ids();
        const next = s.act === "next" ? ids[ids.indexOf(current ?? "") + 1] : s.act;
        if (next && available(next)) return begin(next);
        // a demo ends where it lacks the next act; a game without one ends after its last act
        if (!demo) return Cutaway.script.exec({ end: "@cutaway.end.text" }, ctx);
        return Cutaway.script.exec({ end: demo.text ?? "@cutaway.demo.text", demo: true }, ctx);
      });
      Cutaway.script.action("end", (s) => end(s.end, !!s.demo));
    },
  };
})();
