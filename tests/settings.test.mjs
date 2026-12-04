// The player's settings (src/settings.js) and the menu's pages (src/menu.js), in headless Chrome on the
// demo: lines that wait for a click (and settle() going past them), the settings' pages and their option
// rows by keys, steady lamps, swapped mouse buttons in the room, filling the window, the old screen's
// overlay, back to the defaults.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { launch, sleep } from "../tools/lib/chrome.mjs";

export default async function (t) {
  const chrome = await launch({ width: 1400, height: 800 });
  const key = (code) => `Cutaway.events.emit("key", { key: "", code: "${code}", event: { preventDefault() {} } });`;
  try {
    await chrome.open(pathToFileURL(resolve("demo/index.html")).href + "?manual&act=act1");
    for (let i = 0; i < 60 && !(await chrome.ev("!!(Cutaway.scene && Cutaway.scene.active)")); i++) await sleep(100);
    await chrome.ev("Cutaway.debug.settle()");
    t.ok("settings: the defaults", await chrome.ev("JSON.stringify(Cutaway.settings.values)").then((s) => /"advance":"auto"/.test(s) && /"crt":"off"/.test(s) && /"fit":"sharp"/.test(s)));

    // lines: by themselves, or waiting for a click
    const said = await chrome.ev("Cutaway.ui.say(Cutaway.scene.active, 'A line.'); Cutaway.clock.advance(20000); !Cutaway.ui.line");
    t.ok("lines: auto, a line goes by itself", said);
    // an actor's lineBox: its lines show at its own place (right-aligned at x, the bottom at y, wrapped to w)
    const pl = await chrome.ev(`Cutaway.actor("speaker", { name: "Speaker", color: "#8ef5d8", lineBox: { x: 300, y: 170, w: 120, align: "right" } });
      Cutaway.ui.say(Cutaway.actors.get("speaker"), "A voice from a small speaker in the corner of the screen.");
      const p = Cutaway.ui.linePlacement(), f = Cutaway.ui.font();
      Cutaway.clock.advance(20000);
      ({ ...p, bottom: p.y + p.lines.length * f.lineHeight, widest: Math.max(...p.lines.map((l) => f.measure(l))) })`);
    t.ok("lineBox: right-aligned at its x, its bottom at y, wrapped to its width", pl.align === "right" && pl.x === 300 && pl.bottom === 170 && pl.widest <= 120 && pl.lines.length > 1, JSON.stringify(pl));
    const waits = await chrome.ev(`Cutaway.settings.set({ advance: "click" }); Cutaway.ui.say(Cutaway.scene.active, "A line."); Cutaway.clock.advance(20000);
      [Cutaway.ui.line?.waiting, Cutaway.scene.active.state]`);
    t.ok("lines: on click, a line waits when its time is up (and the actor stops talking)", waits[0] === true && waits[1] !== "talk", JSON.stringify(waits));
    t.ok("lines: Space goes on", await chrome.ev(`${key("Space")} !Cutaway.ui.line`));
    t.ok("lines: settle() goes past waiting lines", await chrome.ev(`Cutaway.ui.say(Cutaway.scene.active, "A line."); Cutaway.debug.settle().then(() => !Cutaway.ui.line)`));
    // each line's mark: more to come (an arrow) or the last (a square), looking ahead through ifs and the script around
    const marks = await chrome.ev(`(async () => {
      const seen = [];
      Cutaway.state.set("mark_flag");
      const run = Cutaway.script.run(["One.", { wait: 0 }, { if: "!mark_flag", then: ["Never."] }, { if: "mark_flag", then: ["Two.", { wait: 10 }] },
        { set: "mark_later" }, { if: "mark_later", then: [{ narrate: "Three." }] }]);
      for (let i = 0; i < 30 && seen.length < 3; i++) {
        const l = Cutaway.ui.line;
        if (l && seen[seen.length - 1]?.[0] !== l.text) seen.push([l.text, l.more]);
        ${key("Space")} Cutaway.clock.advance(50); await new Promise((r) => setTimeout(r, 5));
      }
      await Cutaway.debug.settle(); await run;
      return seen;
    })()`);
    t.ok("lines: an arrow while more follows, a square on the last", JSON.stringify(marks) === JSON.stringify([["One.", true], ["Two.", true], ["Three.", false]]), JSON.stringify(marks));
    t.ok("lines: a lone line (a look, a hint) is the last", await chrome.ev(`Cutaway.script.run("Alone."); const m = Cutaway.ui.line?.more; Cutaway.debug.settle().then(() => m === false)`));

    // the settings' pages
    const pages = await chrome.ev("Cutaway.menu.settings(); Cutaway.menu.rows.length");
    const text = await chrome.ev(`(() => { const p = Cutaway.menu.rowPoint(1); Cutaway.events.emit("pointer.click", { x: p.x, y: p.y, button: 0 }); return Cutaway.menu.rows; })()`);
    t.ok("menu: settings has four pages, defaults and back", pages === 6 && text.some((r) => /^Next line: on click$/.test(r)), JSON.stringify(text));
    const stepped = await chrome.ev(`${key("ArrowDown")} ${key("ArrowDown")} ${key("ArrowRight")} const a = Cutaway.settings.values.advance; ${key("ArrowRight")} ${key("ArrowLeft")} ${key("ArrowLeft")}
      [a, Cutaway.settings.values.advance, Cutaway.menu.rows[1]]`);
    t.ok("menu: left and right step an option row both ways", stepped[0] === "auto" && stepped[1] === "click" && stepped[2] === "Next line: on click", JSON.stringify(stepped));
    // the arrow keys' row stays while the pointer rests on another (hover is asked every frame); moved, the pointer picks again
    const p0 = await chrome.ev("Cutaway.menu.rowPoint(0)");
    await chrome.mouse("move", p0.x, p0.y);
    const frames = "for (let i = 0; i < 5; i++) Cutaway.clock.advance(20);";
    const rest = await chrome.ev(`(() => { ${frames} const first = Cutaway.menu.hovered; ${key("ArrowDown")} ${key("ArrowDown")} ${frames} return [first, Cutaway.menu.hovered]; })()`);
    await chrome.mouse("move", p0.x + 3, p0.y);
    const moved = await chrome.ev(`${frames} Cutaway.menu.hovered`);
    t.ok("menu: a pointer at rest leaves the arrow keys' row, moved it picks again", rest[0] === 0 && rest[1] === 2 && moved === 0, JSON.stringify({ rest, moved }));
    t.ok("menu: Esc goes back a page, then closes", await chrome.ev(`${key("Escape")} const r = Cutaway.menu.rows.length === 6; ${key("Escape")} ${key("Escape")} r && !Cutaway.menu.isOpen`));

    // motion off: lamps burn steady; swapped buttons: in the room, the right button walks
    t.ok("motion off: steady lamps", await chrome.ev(`Cutaway.settings.set({ motion: false }); Cutaway.light.flicker({ at: [0, 0], r: 1, flicker: 0.5 }, 0, 1234) === 1`));
    const walks = await chrome.ev(`(async () => {
      Cutaway.settings.set({ swapButtons: true, advance: "auto" });
      const a = Cutaway.scene.active, x0 = a.x, p = Cutaway.scene.walkMap.nearest({ x: a.x + 30, y: a.y }), s = Cutaway.scene.toScreen(p.x, p.y);
      Cutaway.events.emit("pointer.click", { x: s.x, y: s.y, button: 0 }); await Cutaway.debug.settle();
      const left = a.x;
      Cutaway.events.emit("pointer.click", { x: s.x, y: s.y, button: 2 }); await Cutaway.debug.settle();
      return [x0, left, a.x, p.x];
    })()`);
    t.ok("swapped buttons: left looks (no walk), right walks", walks[1] === walks[0] && Math.abs(walks[2] - walks[3]) <= 2, JSON.stringify(walks));

    // the picture
    const scales = await chrome.ev(`const s0 = Cutaway.display.scale; Cutaway.settings.set({ fit: "fill", crt: "crt" }); const s1 = Cutaway.display.scale;
      const c = Cutaway.display.toClient(100, 50), l = Cutaway.display.toLogical(c.x, c.y); [s0, s1, l.x, l.y]`);
    t.ok("picture: fill the window (not a whole number), clicks still land", scales[0] === 4 && scales[1] > 4 && scales[1] < 5 && scales[2] === 100 && scales[3] === 50, JSON.stringify(scales));
    t.ok("settings: back to the defaults", await chrome.ev(`Cutaway.settings.reset(); const v = Cutaway.settings.values;
      v.fit === "sharp" && v.crt === "off" && v.motion && !v.swapButtons && Cutaway.display.scale === 4`));
    t.ok("settings: stored for the next visit", await chrome.ev(`Cutaway.settings.set({ textBox: true }); Object.values(localStorage).some((s) => /"textBox":true/.test(s))`));
    // a game's own setting: its page in the settings, kept, tested in conditions
    const own = await chrome.ev(`(() => {
      Cutaway.settings.define("violence", { page: "content", pageLabel: "Content", label: "Violence", options: [["bars", "Black bars"], ["shown", "Shown"]], default: "bars" });
      const before = Cutaway.state.test("setting:violence=bars");
      Cutaway.menu.settings();
      const page = (Cutaway.menu.rows ?? []).includes("Content");
      Cutaway.settings.set({ violence: "shown" });
      const after = Cutaway.state.test("setting:violence=shown") && !Cutaway.state.test("setting:violence=bars");
      Cutaway.settings.reset();
      const reset = Cutaway.settings.get("violence") === "bars";
      Cutaway.menu.close();
      return JSON.stringify({ before, after, reset, page, defined: Cutaway.settings.defined.length });
    })()`).then((s) => JSON.parse(s));
    t.ok("settings: a game's own setting, its page, its default, set, tested, reset", own.before && own.after && own.reset && own.page && own.defined === 1, JSON.stringify(own));
    // a game's own frames and cards (the skin's frame.draw and card.draw): the menu asks, the game draws
    const drawn = await chrome.ev(`(async () => {
      const kinds = new Set(), cards = [];
      const old = { frame: Cutaway.ui.style.frame, card: Cutaway.ui.style.card };
      Cutaway.ui.skin({ frame: { draw: (ctx, x, y, w, h, o) => kinds.add(o.kind) }, card: { draw: (ctx, c) => cards.push(c) } });
      Cutaway.menu.open();
      Cutaway.clock.advance(50);
      await new Promise((r) => setTimeout(r, 120));
      Cutaway.menu.close();
      const picked = Cutaway.menu.showCard("A text.", { title: "A title", buttons: ["Yes", "No"] });
      Cutaway.clock.advance(500);
      await new Promise((r) => setTimeout(r, 120));
      Cutaway.menu.closeCard();
      await picked;
      Cutaway.ui.skin(old);
      const c = cards[cards.length - 1];
      return JSON.stringify({ kinds: [...kinds].sort(), title: c?.title, lines: c?.lines, buttons: c?.buttons, ms: c?.ms, layout: c && c.textY > c.titleY && c.buttonsY > c.textY });
    })()`).then((s) => JSON.parse(s));
    t.ok("skin: a game draws the menu's frames (page, plate) and the cards itself", JSON.stringify(drawn.kinds) === '["page","plate"]' && drawn.title === "A title"
      && drawn.lines[0] === "A text." && drawn.buttons.length === 2 && drawn.ms >= 490 && drawn.layout, JSON.stringify(drawn));
    // a game's own choice panel (the skin's choices.draw): told the texts, the box and the line distance; clicks still pick
    const chose = await chrome.ev(`(async () => {
      const seen = [];
      Cutaway.ui.skin({ choices: { draw: (ctx, c) => seen.push(c) } });
      const picked = Cutaway.dialogs.choose(["First.", "Second."]);
      Cutaway.clock.advance(50);
      await new Promise((r) => setTimeout(r, 120));
      Cutaway.dialogs.pick(1);
      const i = await picked;
      Cutaway.ui.skin({ choices: undefined });
      const c = seen[seen.length - 1];
      return JSON.stringify({ i, texts: c?.texts, line: c?.line, box: c && c.y + c.h === Cutaway.display.height && c.textY > c.y });
    })()`).then((s) => JSON.parse(s));
    t.ok("skin: a game draws the dialogue's choices itself; picking still works", chose.i === 1 && chose.texts?.length === 2 && chose.line === 10 && chose.box, JSON.stringify(chose));
    // a game's own room change (fx.setTransition draw and ms): told the level, the direction and the rooms
    const changed = await chrome.ev(`(async () => {
      const seen = [], from = Cutaway.scene.room.id, to = from === "hall" ? "yard" : "hall";
      Cutaway.fx.setTransition({ draw: (ctx, t) => seen.push(t), ms: (t) => t.to === to ? { out: 300, in: 300 } : null });
      let arrived = false;
      Cutaway.scene.go(to).then(() => { arrived = true; });
      for (let i = 0; i < 60 && !(arrived && Cutaway.fx.level() === 0); i++) { Cutaway.clock.advance(50); await new Promise((r) => setTimeout(r, 20)); }
      Cutaway.fx.setTransition({ draw: null, ms: null });
      const outs = seen.filter((t) => t.dir === "out"), ins = seen.filter((t) => t.dir === "in");
      return JSON.stringify({ outs: outs.length, ins: ins.length, rooms: seen.every((t) => t.from === from && t.to === to),
        rises: outs.length > 1 && outs[outs.length - 1].level >= outs[0].level, long: Math.max(...outs.map((t) => t.ms)) >= 250,
        arrived, over: Cutaway.fx.changing === null });
    })()`).then((s) => JSON.parse(s));
    t.ok("fx: a game draws the room change itself, told the rooms, its own lengths", changed.outs > 1 && changed.ins > 1 && changed.rooms && changed.rises && changed.long && changed.over, JSON.stringify(changed));
    // the frame's order: the game's screens under the fade, its interface over it
    const order = await chrome.ev(`(async () => {
      const seen = [];
      const a = (ctx) => seen.push(["screen", Cutaway.fx.level()]), b = () => seen.push(["ui"]);
      Cutaway.events.on("frame.screen", a); Cutaway.events.on("frame.ui", b);
      Cutaway.clock.advance(20);
      await new Promise((r) => setTimeout(r, 80));
      Cutaway.events.off?.("frame.screen", a); Cutaway.events.off?.("frame.ui", b);
      return JSON.stringify(seen.slice(0, 2).map((x) => x[0]));
    })()`);
    t.ok("frame: frame.screen comes before frame.ui", order === '["screen","ui"]', order);
    // a page placed by x: from the left, or its right edge from the screen's right
    const placed = await chrome.ev(`(() => {
      Cutaway.menu.page("T", [{ label: "A", run() {} }], null, { x: 10, w: 80 });
      const left = Cutaway.menu.rowPoint(0).x;
      Cutaway.menu.page("T", [{ label: "A", run() {} }], null, { x: -6, w: 80 });
      const right = Cutaway.menu.rowPoint(0).x;
      Cutaway.menu.close();
      return [left, right, Cutaway.display.width];
    })()`);
    t.ok("menu: a page placed by x (left, or from the right)", placed[0] > 10 && placed[0] < 90 && placed[1] > placed[2] - 86 && placed[1] < placed[2] - 6, JSON.stringify(placed));
    // deleting a save: the load page offers it only when there is one, asks first, and comes back to what is left
    const deleting = await chrome.ev(`(async () => {
      const wait = () => new Promise((r) => setTimeout(r, 60));
      const press = (i) => { const q = Cutaway.menu.rowPoint(i); Cutaway.events.emit("pointer.click", { x: q.x, y: q.y, button: 0 }); };
      const pressCard = (i) => { const q = Cutaway.menu.cardButtonPoint(i); Cutaway.events.emit("pointer.click", { x: q.x, y: q.y, button: 0 }); };
      const del = Cutaway.i18n.t("@cutaway.menu.delete"), out = {};
      for (const s of ["auto", 1, 2, 3]) Cutaway.save.remove(s);
      Cutaway.menu.loadPage(() => Cutaway.menu.close());
      out.none = Cutaway.menu.rows.includes(del);
      Cutaway.save.write(1); Cutaway.save.write(2);
      Cutaway.menu.loadPage(() => Cutaway.menu.close());
      press(Cutaway.menu.rows.indexOf(del));
      out.listed = Cutaway.menu.rows.length;
      press(0); await wait();
      out.asks = [Cutaway.menu.cardButtons?.length, !!Cutaway.save.read(1)];
      pressCard(1); await wait();
      out.kept = [!Cutaway.menu.card, !!Cutaway.save.read(1), Cutaway.menu.rows.length];
      press(0); await wait();
      pressCard(0); await wait();
      out.gone = [!Cutaway.save.read(1), !!Cutaway.save.read(2), Cutaway.menu.rows.length];
      press(0); await wait();
      pressCard(0); await wait();
      out.last = [!Cutaway.save.read(2), Cutaway.menu.rows.includes(del)];
      Cutaway.menu.close();
      return out;
    })()`);
    t.ok("saves: nothing to delete, no row for it", deleting.none === false, JSON.stringify(deleting));
    t.ok("saves: the delete page lists what is saved, and the way back", deleting.listed === 3, JSON.stringify(deleting));
    t.ok("saves: it asks first", deleting.asks[0] === 2 && deleting.asks[1], JSON.stringify(deleting));
    t.ok("saves: keeping it keeps it", deleting.kept[0] && deleting.kept[1] && deleting.kept[2] === 3, JSON.stringify(deleting));
    t.ok("saves: deleting it deletes that one only", deleting.gone[0] && deleting.gone[1] && deleting.gone[2] === 2, JSON.stringify(deleting));
    t.ok("saves: the last one gone, back on the load page without the row", deleting.last[0] && !deleting.last[1], JSON.stringify(deleting));
    // the title's menu takes no input while it rises: the first click or key only brings it in, the next one chooses
    const rising = await chrome.ev(`(async () => {
      let chosen = 0;
      const click = () => { const p = Cutaway.menu.rowPoint(0); Cutaway.events.emit("pointer.click", { x: p.x, y: p.y, button: 0 }); };
      const open = () => { Cutaway.acts.showTitle(); Cutaway.menu.page("T", [{ label: "row", run: () => { chosen++; } }], null,
        { below: () => (Cutaway.tween.has("title.entrance") ? 1 : 0), fixed: true, pause: false }); };
      open();
      click(); const afterFirst = [chosen, Cutaway.tween.has("title.entrance")];
      click(); const afterSecond = chosen;
      open();
      ${key("ArrowDown")} ${key("Enter")} const afterKey = chosen;
      ${key("ArrowDown")} ${key("Enter")} const afterKeys = chosen;
      Cutaway.menu.close();
      return { afterFirst, afterSecond, afterKey, afterKeys };
    })()`);
    t.ok("title: a click while it rises finishes the entrance and chooses nothing", rising.afterFirst[0] === 0 && rising.afterFirst[1] === false, JSON.stringify(rising));
    t.ok("title: once it is there, a click chooses", rising.afterSecond === 1, JSON.stringify(rising));
    t.ok("title: a key while it rises chooses nothing either", rising.afterKey === 1 && rising.afterKeys === 2, JSON.stringify(rising));

    t.ok("settings: no page errors", chrome.errors.length === 0, chrome.errors.join(" | "));
  } finally {
    await chrome.close();
  }
}
