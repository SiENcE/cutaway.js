// Acts, the demo's end and hints, on the demo game in Node: a new game starts from a clean state, the
// act is in the save, { act: "next" } goes on or ends the demo, hints get clearer, and the tools catch
// broken acts and hints.
import { loadGame, boot } from "../tools/lib/game.mjs";
import { validate } from "../tools/lib/validate.mjs";
import { makeSolver } from "../tools/lib/solver.mjs";

/** The demo, booted without a screen; `patch` runs on the data before it starts. */
async function demo(patch, opts) {
  const g = loadGame("demo/index.html");
  if (patch) patch(g.C);
  if (opts) Object.assign(g.options, opts);
  const run = await boot(g, { instant: true });
  return { C: g.C, g, run };
}

export default async function (t) {
  {
    // a prologue: a sequence before the act's card on a new game, only where it is allowed (not in the tools)
    const pro = (C) => {
      C.sequence("pro", { steps: [{ shot: "one" }, { set: "~pro_seen" }] });
      C.act.get("act1").prologue = "pro";
    };
    const { C } = await demo(pro);
    t.ok("prologue: the tools leave it out", !C.state.flag("~pro_seen"));
    C.acts.configure({ prologues: true });
    await C.acts.begin("act1", { fresh: true });
    t.ok("prologue: a new game plays it, then the act", C.state.flag("~pro_seen") === true && C.acts.current === "act1" && C.scene.room.id === "hall");
    C.state.unset("~pro_seen");
    await C.acts.begin("act1", { fresh: true, prologue: false });
    t.ok("prologue: prologue: false leaves it out (?act=)", !C.state.flag("~pro_seen"));
    await C.acts.begin("act1");
    t.ok("prologue: not when an act goes on", !C.state.flag("~pro_seen"));
  }
  {
    // a splash before the title screen: its own room and a prompt, until a key; then the title
    const { C } = await demo();
    C.acts.configure({ title: { room: "yard", tagline: "T", splash: { room: "hall" } } });
    C.acts.showTitle({ splash: true });
    const on = C.acts.splashing && C.scene.room.id === "hall" && !C.acts.titleOpen;
    C.events.emit("key", { code: "Space", event: {} });                 // too soon: the click that started it
    const early = C.acts.splashing;
    C.clock.advance(400);
    C.events.emit("key", { code: "Space", event: {} });
    await new Promise((r) => setTimeout(r, 0));
    t.ok("title: a splash first (its room), a key goes on to the title screen", on && early && !C.acts.splashing && C.acts.titleOpen && C.scene.room.id === "yard",
      JSON.stringify({ on, early, splashing: C.acts.splashing, open: C.acts.titleOpen, room: C.scene.room.id }));
    C.acts.showTitle();
    t.ok("title: on the way back from the game, no splash", !C.acts.splashing && C.acts.titleOpen);
    const bad = validate(C, { languages: ["en"], title: { room: "yard", splash: { room: "nowhere" } } }).issues;
    const good = validate(C, { languages: ["en"], title: { room: "yard", splash: { room: "hall" } } }).issues;
    t.ok("title: validate checks the splash's room (and doesn't want it walkable)", bad.some((i) => i.level === "error" && /title\.splash\.room/.test(i.where))
      && !good.some((i) => /title\.splash/.test(i.where)), JSON.stringify(bad.filter((i) => /splash/.test(i.where))));
    // "Watch intro" on the title, unless introMenu: false (an intro that is only a studio's logo)
    const rows = (o) => { C.acts.configure({ title: { room: "yard", tagline: "T" }, ...o }); C.acts.showTitle(); return C.menu.rows ?? []; };
    const shown = rows({ intro: "intro" }), hidden = rows({ intro: "intro", introMenu: false });
    t.ok("title: \"Watch intro\" offered, and not with introMenu: false", shown.includes("Watch intro") && !hidden.includes("Watch intro") && hidden.includes("New game"),
      JSON.stringify({ shown, hidden }));
    C.menu.close();
    C.acts.configure({ title: undefined });
  }
  {
    const { C } = await demo();
    t.ok("acts: the demo begins its act", C.acts.current === "act1" && C.scene.room.id === "hall" && C.scene.active.id === "pip");
    C.state.set("got_key");
    C.actors.get("bolt").place("yard", 100, 160);
    const saved = C.save.capture();
    t.ok("acts: the act is in the save", saved.act === "act1");
    await C.acts.begin("act1", { fresh: true });
    t.ok("acts: a new game starts clean", !C.state.flag("got_key") && C.actors.get("bolt").room === "hall");
    await C.save.apply(saved);
    t.ok("acts: loading brings the state back", C.state.flag("got_key") && C.acts.current === "act1");
    t.ok("acts: begun acts stay unlocked", C.acts.unlocked().includes("act1"));
    // a game that isn't the player's own (the editor puts the game in a state of the solver's): no autosave of it, so the
    // player's own stays; a slot is written when asked; a save loaded or a new game is the player's own again
    C.save.init();                                         // (the tools' boot leaves the autosave out)
    C.save.write("auto");
    const own = JSON.stringify(C.save.read("auto")), other = C.scene.room.id === "hall" ? "yard" : "hall";
    await C.save.apply(saved, { foreign: true });
    await C.scene.load(other);
    t.ok("save: a foreign game writes no autosave when a room is entered", C.save.foreign && JSON.stringify(C.save.read("auto")) === own, C.save.read("auto")?.room);
    t.ok("... nor when asked for one (the menu's way to the title), but a slot", C.save.write("auto") === false && JSON.stringify(C.save.read("auto")) === own && C.save.write(3) === true && C.save.read(3)?.room === other);
    C.save.remove(3);
    await C.save.apply(saved);
    await C.scene.load(other);
    t.ok("... a save loaded is the player's own again: the autosave is written", !C.save.foreign && C.save.read("auto")?.room === other);
    await C.save.apply(saved, { foreign: true });
    await C.acts.begin("act1", { fresh: true });
    t.ok("... and so is a new game", !C.save.foreign && C.save.read("auto")?.room === C.scene.room.id && C.save.read("auto")?.state.flags.got_key === undefined);
  }
  {
    // a second act: { act: "next" } goes on to it; in a demo of act 1 it ends the game instead
    const second = (C) => C.act("act2", { title: "Act 2", name: "Night", room: "yard", actor: "bolt", start: [{ set: "night" }] });
    const ride = async (C) => { await C.script.run({ act: "next" }); };
    const a = await demo(second);
    await ride(a.C);
    t.ok("acts: next begins the next act", a.C.acts.current === "act2" && a.C.scene.room.id === "yard" && a.C.state.flag("night") && !a.run.ended);
    t.ok("acts: an act begun is unlocked for the title", a.C.acts.unlocked().includes("act2"));
    // ... but not one a foreign game goes on into (the editor watching the solver's way to an act's end)
    const w = await demo(second);
    await w.C.save.apply(w.C.save.capture(), { foreign: true });
    await ride(w.C);
    t.ok("acts: an act a foreign game begins isn't unlocked", w.C.acts.current === "act2" && !w.C.acts.unlocked().includes("act2"), w.C.acts.unlocked().join());
    // a build that lacks an act (a demo beside the full game, one storage) keeps it among the acts begun
    const dg = loadGame("demo/index.html");
    second(dg.C);
    Object.assign(dg.options, { demo: { acts: ["act1"] } });
    const store = `cutaway.${dg.options.id ?? "game"}.acts`;
    dg.ctx.localStorage.setItem(store, JSON.stringify(["act2"]));
    await boot(dg, { instant: true });
    await dg.C.acts.begin("act1", { fresh: true });
    const kept = JSON.parse(dg.ctx.localStorage.getItem(store) ?? "[]");
    t.ok("acts: a build without an act keeps it among those begun", kept.includes("act2") && kept.includes("act1") && !dg.C.acts.unlocked().includes("act2"), JSON.stringify(kept));
    // a word wider than the line is broken between its characters, not left to run out of the box
    const font = dg.C.ui.font(), long = "Ein Donaudampfschifffahrtsgesellschaftskapitän kam.", lines = font.wrap(long, 60);
    t.ok("font: a word wider than the line is broken", lines.length > 2 && lines.every((/** @type {string} */ l) => font.measure(l) <= 60) && lines.join("").replace(/ /g, "") === long.replace(/ /g, ""), JSON.stringify(lines));
    // "hidden:" counts a hotspot the room's data hides, until a script shows it
    dg.C.room.get("hall").hotspots.secret = { name: "secret", rect: [0, 0, 20, 20], hidden: true };
    const hid = dg.C.state.test("hidden:hall/secret");
    dg.C.state.setHidden("hall/secret", false);
    t.ok("hidden: the data's hidden: true counts until a script shows it", hid && !dg.C.state.test("hidden:hall/secret") && !dg.C.state.test("hidden:hall/nothing") && !dg.C.state.test("hidden:nowhere/x"));
    const b = await demo(second, { demo: { acts: ["act1"], link: "https://example.org" } });
    await ride(b.C);
    t.ok("acts: a demo ends before an act it doesn't have", b.run.ended && b.C.acts.current === "act1");
    const c = await demo();
    await ride(c.C);
    t.ok("acts: with no act after it, the game ends", c.run.ended);
    // a fresh act forgets the act before it: only what its start gives comes along
    const d = await demo((C) => C.act("act2", { room: "yard", actor: "bolt", fresh: true, start: [{ set: "night" }] }));
    d.C.state.set("got_key");
    await ride(d.C);
    t.ok("acts: a fresh act begins clean after the one before", d.C.acts.current === "act2" && d.C.state.flag("night") && !d.C.state.flag("got_key"));
    // ... except the flags it keeps, and those only when the act before goes on into it
    const e = await demo((C) => C.act("act2", { room: "yard", actor: "bolt", fresh: true, keep: ["got_key", "lamp_lit"] }));
    e.C.state.set("got_key"); e.C.state.set("bulb_clean");
    await ride(e.C);
    t.ok("acts: a fresh act keeps the flags it lists", e.C.state.flag("got_key") === true && !e.C.state.flag("bulb_clean") && !("lamp_lit" in e.C.state.snapshot().flags));
    await e.C.acts.begin("act2", { fresh: true });
    t.ok("acts: started anew, a fresh act keeps nothing", !e.C.state.flag("got_key"));
    // its start gives what a kept flag says was carried: to whoever plays the act, already in the start
    const f = await demo((C) => C.act("act2", { room: "yard", actor: "bolt", fresh: true, keep: ["got_key"], start: [{ if: "got_key", then: [{ give: "key" }] }] }));
    const errs = /** @type {string[]} */ ([]), oe = console.error;
    console.error = (/** @type {any[]} */ ...a) => { errs.push(a.join(" ")); };
    try { f.C.state.set("got_key"); await ride(f.C); } finally { console.error = oe; }
    t.ok("acts: a fresh act's start gives to the act's actor", errs.length === 0 && f.C.state.has("key", "bolt"), errs.join(" | ") || JSON.stringify(f.C.state.snapshot().inv));
  }
  {
    const { C } = await demo();
    const lines = [];
    C.events.on("hint", (h) => lines.push(`${h.index}.${h.line}`));
    for (let i = 0; i < 4; i++) await C.hints.ask();
    C.state.set("got_key");
    await C.hints.ask();
    t.ok("hints: asking again gets clearer, a new hint starts over", lines.join(" ") === "0.0 0.1 0.2 0.2 1.0", lines.join(" "));
    // { hint: true } in a script gives the next line, as the button does (this hint has two: the plainest stays)
    lines.length = 0;
    await C.script.run([{ hint: true }, { hint: true }]);
    t.ok("hints: the hint action asks like the button", lines.join(" ") === "1.1 1.1", lines.join(" "));
    // a hint giver: configure({ by }) has an actor say the hints, no prefix (ui.say is the tools' stub here: watched)
    const said = [];
    const realSay = C.ui.say;
    C.ui.say = async (/** @type {any} */ a, /** @type {string} */ text) => { said.push({ actor: a.id, text }); };
    C.hints.configure({ by: "bolt" });
    await C.hints.ask();
    C.ui.say = realSay; C.hints.configure({ by: null });
    t.ok("hints: said by the hint giver", said.length === 1 && said[0].actor === "bolt" && !said[0].text.startsWith(C.i18n.t("@cutaway.hint.prefix")), JSON.stringify(said));
    // an act's own hints count only while it is played, before the game's others
    const all = C.hints.all();
    C.hints([{ text: "Night hint." }], { act: "act2" });
    t.ok("hints: an act's hints wait for their act", C.hints.all().length === all.length + 1 && C.hints.current() !== C.hints.all()[all.length]);
    C.hints([{ text: "Night hint, again." }], { act: "act2" });
    t.ok("hints: giving an act its hints again replaces only them", C.hints.all().length === all.length + 1 && C.hints.all()[all.length].text === "Night hint, again.");
  }
  {
    const errorsOf = async (patch, opts) => {
      const { C, g } = await demo(patch, opts);
      return validate(C, { languages: g.options.languages, demo: g.options.demo, title: g.options.title }).issues.filter((i) => i.level === "error").map((i) => `${i.where}: ${i.msg}`);
    };
    const broken = [
      ["unknown act", (C) => { C.room.get("yard").hotspots.hills.use = [{ act: "act9" }]; }, null, /unknown act "act9"/],
      ["act in an unknown room", (C) => { C.act("act2", { room: "attic" }); }, null, /act act2.room: unknown room "attic"/],
      ["demo of an unknown act", null, { demo: { acts: ["act7"] } }, /demo: unknown act "act7"/],
      ["hint about nothing", (C) => { C.hints([...C.hints.all(), { about: "fridge", text: "Hungry?" }]); }, null, /"fridge" is no hotspot/],
    ];
    for (const [name, patch, opts, re] of broken) {
      const errs = await errorsOf(patch, opts);
      t.ok(`validate fails: ${name}`, errs.some((e) => re.test(e)), errs.join(" | ") || "no errors");
    }
  }
  {
    // the solver's hint check: a hint about the wrong thing, and states without any hint
    const stale = await makeSolver((await demo()).g);
    const solver = async (patch) => { const g = loadGame("demo/index.html"); patch(g.C); return makeSolver(g); };
    t.ok("solve: the demo's hints fit every state", (await stale.search({ full: true })).hints.problems.length === 0);
    const wrong = await (await solver((C) => { const h = C.hints.all(); h[2].about = "shelf"; C.hints(h); })).search({ full: true });
    t.ok("solve: a hint about something no longer needed is found", wrong.hints.problems.some((p) => p.hint === 2 && /no longer needs/.test(p.problem)));
    const gap = await (await solver((C) => { C.hints(C.hints.all().slice(0, 4)); })).search({ full: true });
    t.ok("solve: states without a hint are found", gap.hints.problems.some((p) => p.hint === -1));
  }
}
