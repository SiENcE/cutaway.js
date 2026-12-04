// The opening in headless Chrome on the demo (src/sequence.js, engine.js): the intro plays on the first
// start in cutscene mode, Space goes to the next shot and Esc skips it (not the pause menu), then the
// title; the next start goes straight to the title; ?act= and ?nointro leave it out; where sound needs
// a click first, the gate shows its room and prompt until a click, then the intro plays.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { launch, sleep } from "../tools/lib/chrome.mjs";

export default async function (t) {
  const chrome = await launch({ width: 960, height: 540 });
  const url = pathToFileURL(resolve("demo/index.html")).href;
  const until = async (expr, n = 100) => { for (let i = 0; i < n && !(await chrome.ev(expr)); i++) await sleep(30); return chrome.ev(expr); };
  try {
    await chrome.open(url + "?manual");
    await chrome.ev(`window.__shots = []; Cutaway.events.on("sequence.shot", (e) => __shots.push(e.shot));`);
    t.ok("intro: plays on the first start", await until("Cutaway.sequence.playing() === 'intro'"));
    t.ok("intro: a cutscene (no cursor or interface), not the title yet", await chrome.ev("Cutaway.ui.cutscene && !Cutaway.acts.titleOpen && Cutaway.script.busy"));
    await chrome.ev("(async () => { for (let i = 0; i < 20; i++) { Cutaway.clock.advance(50); await new Promise((r) => setTimeout(r, 0)); } })()");
    const first = await chrome.ev("Cutaway.scene.room.id");
    await chrome.key("Space");
    await sleep(300);
    const after = await chrome.ev("[Cutaway.scene.room.id, Cutaway.sequence.playing(), Cutaway.cinema.bars]");
    t.ok("intro: Space skips to the next shot", first === "hall" && after[0] === "intro_sky" && after[1] === "intro" && after[2] === 23, JSON.stringify([first, after]));
    await chrome.key("Escape");
    await sleep(300);
    await chrome.ev("Cutaway.debug.settle()");
    t.ok("intro: Esc skips it to the title screen (no pause menu)", await chrome.ev("!Cutaway.sequence.playing() && Cutaway.acts.titleOpen && Cutaway.menu.rows?.[0] === 'New game' && !Cutaway.ui.cutscene"));
    t.ok("intro: then the letterbox is gone and the room is the title's", await chrome.ev("Cutaway.cinema.bars === 0 && Cutaway.scene.room.id === 'yard' && Cutaway.scene.backdrop"));
    t.ok("intro: remembered as seen", await chrome.ev("Cutaway.settings.seen('intro')"));

    await chrome.open(url + "?manual");
    await until("Cutaway.acts.titleOpen");
    t.ok("intro: the next start goes straight to the title", await chrome.ev("Cutaway.acts.titleOpen && !Cutaway.sequence.playing()"));
    t.ok("title: offers \"Watch intro\"", await chrome.ev("Cutaway.menu.rows.includes('Watch intro')"));

    await chrome.ev("localStorage.clear()");
    await chrome.open(url + "?manual&act=act1");
    await until("!!Cutaway.scene.active");
    t.ok("intro: ?act= leaves it out", await chrome.ev("!Cutaway.sequence.playing() && Cutaway.acts.current === 'act1' && !Cutaway.settings.seen('intro')"));
    await chrome.open(url + "?manual&nointro");
    await until("Cutaway.acts.titleOpen");
    t.ok("intro: ?nointro leaves it out", await chrome.ev("Cutaway.acts.titleOpen && !Cutaway.sequence.playing()"));

    // where sound needs a click: the browser says no to autoplay
    await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(Navigator.prototype, 'getAutoplayPolicy', { configurable: true, value: () => 'disallowed' });" });
    await chrome.open(url + "?manual");
    await until("Cutaway.sequence.gated()");
    t.ok("gate: its room as a still, waiting (no intro, no title yet)", await chrome.ev("Cutaway.sequence.gated() && Cutaway.scene.room?.id === 'yard' && Cutaway.scene.backdrop && !Cutaway.sequence.playing() && !Cutaway.acts.titleOpen && !Cutaway.audio.ctx"));
    await chrome.mouse("click", 160, 90);
    t.ok("gate: a click lets sound start and the intro play", await until("Cutaway.sequence.playing() === 'intro'") && await chrome.ev("!!Cutaway.audio.ctx && !Cutaway.sequence.gated()"));
    await chrome.key("Escape");
    await chrome.ev("Cutaway.debug.settle()");

    // music: a stop fades away at once and leaves silence; a theme from the silence starts at once, fading in
    const m = await chrome.ev(`(async () => {
      Cutaway.music.set({ theme: "yard", intensity: 0.5 });
      await new Promise((r) => setTimeout(r, 250));
      const before = Cutaway.music.state.playing?.theme;
      Cutaway.music.set({ stop: true, fade: 0.2 });
      const stopped = Cutaway.music.state.playing === null && !Cutaway.music.state.theme;
      Cutaway.music.set({ theme: "hall", intensity: 0.4, fade: 1 });
      const p = Cutaway.music.state.playing;
      return [before, stopped, p?.theme, p?.bar, p?.step];
    })()`);
    t.ok("music: a stop leaves silence, the next theme starts at once", m[0] === "yard" && m[1] && m[2] === "hall" && m[3] === 0 && m[4] === 0, JSON.stringify(m));
    // a fade that doesn't wait; the worn tape's level (the clock is manual: a waiting step would hang)
    const f = await chrome.ev(`Promise.race([
      Cutaway.script.run([{ fade: 1, ms: 5000, wait: false }, { tape: 0.7 }, { set: "fade_went_on" }]).then(() => [Cutaway.state.flag("fade_went_on"), Cutaway.fx.level(), Cutaway.fx.tapeLevel()]),
      new Promise((r) => setTimeout(() => r("hung"), 1500))])`);
    t.ok("fade: wait: false goes on while it fades; tape sets the tape's level", Array.isArray(f) && f[0] === true && f[1] < 0.5 && f[2] === 0.7, JSON.stringify(f));
    await chrome.ev("Cutaway.script.run([{ tape: 0 }, { fade: 0, ms: 0 }])");
    const shot = await chrome.ev(`(async () => { await Cutaway.script.run([{ tape: 1 }]); Cutaway.clock.advance(40); return Cutaway.fx.tapeLevel(); })()`);
    t.ok("tape: drawn without errors at full level", shot === 1 && chrome.errors.length === 0, chrome.errors.join(" | "));
    await chrome.ev("Cutaway.script.run([{ tape: 0 }])");
    // a coloured fade (a flash) leaves no colour to later ones: from a clear screen a fade without one is black again
    const colours = await chrome.ev(`(async () => {
      await Cutaway.script.run([{ fade: 1, ms: 0, color: "#ffffff" }]); const flash = Cutaway.fx.fadeColor;
      await Cutaway.script.run([{ fade: 0.5, ms: 0 }]); const half = Cutaway.fx.fadeColor;
      await Cutaway.script.run([{ fade: 0, ms: 0 }]); Cutaway.fx.transition("out"); const next = Cutaway.fx.fadeColor;
      await Cutaway.script.run([{ fade: 0, ms: 0 }]);
      return [flash, half, next]; })()`);
    t.ok("fade: a flash's colour stays while it covers, the next fade from clear is black", colours[0] === "#ffffff" && colours[1] === "#ffffff" && colours[2] === "#000", JSON.stringify(colours));
    // the demo's gate is introOnly: the intro has been seen, so sound or no sound there is no gate now
    await chrome.open(url + "?manual");
    await until("Cutaway.acts.titleOpen");
    t.ok("gate: introOnly, no gate once the intro has been seen", await chrome.ev("Cutaway.acts.titleOpen && !Cutaway.sequence.gated() && !Cutaway.sequence.playing()"));
    // a dissolve's old picture has its room's post-effects (here all of it red), though the room it gives way to has none
    const red = await chrome.ev(`(async () => {
      Cutaway.menu.close();
      Cutaway.room("dissolve_test", { name: "Test", color: "#203040" }); await Cutaway.scene.load("dissolve_test");
      const r = Cutaway.scene.room, was = r.post;
      r.post = [{ palette: ["#ff0000", "#ff0000"] }];
      Cutaway.fx.dissolve(60000);
      r.post = was;
      Cutaway.clock.advance(1);
      const px = Cutaway.display.ctx.getImageData(160, 90, 1, 1).data;
      Cutaway.fx.stopDissolve();
      return [px[0], px[1], px[2]]; })()`);
    t.ok("dissolve: the old picture with its post-effects", red[0] === 255 && red[1] === 0 && red[2] === 0, JSON.stringify(red));
    // the editor's timeline, closed, leaves the sound and the picture as they were: the music, a radio's speaker, the tape, the fade's colour
    const sounds = await chrome.ev(`(async () => {
      if (!Cutaway.timeline) await new Promise((r) => { const s = document.createElement("script"); s.src = "../src/timeline.js"; s.onload = r; document.head.append(s); });
      Cutaway.sequence("sounds", { steps: [{ music: { theme: "yard", intensity: 0.9, speaker: 1 } }, { tape: 0.6 }, { fade: 0.5, ms: 0, color: "#ff0000" }, { wait: 300 }] });
      Cutaway.music.set({ theme: "hall", intensity: 0.4 });
      const now = () => JSON.stringify([Cutaway.music.state.theme, Cutaway.music.state.intensity, Cutaway.audio.speakerAmount, Cutaway.fx.tapeLevel(), Cutaway.fx.fadeColor]);
      const before = now();
      await Cutaway.timeline.seek("sounds", 200);
      const during = now();
      await Cutaway.timeline.close();
      return [before, during, now()]; })()`);
    t.ok("timeline: closed, the music, the speaker, the tape and the fade's colour are as they were", sounds[2] === sounds[0] && sounds[1] !== sounds[0], JSON.stringify(sounds));
    // a fractional device pixel ratio and a window of an odd size: the screen's canvas covers its device pixels (to Chrome's 1/64 px layout)
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1001, height: 563, deviceScaleFactor: 1.25, mobile: false });
    await sleep(200);
    const dpr = await chrome.ev(`(() => { Cutaway.display.resize(); const c = document.querySelector("canvas.cutaway-screen"), r = c.getBoundingClientRect();
      return [c.width, c.height, r.width * devicePixelRatio, r.height * devicePixelRatio]; })()`);
    await chrome.send("Emulation.clearDeviceMetricsOverride", {});
    t.ok("display: at 125 % the canvas's CSS size is its device pixels, not resampled", Math.abs(dpr[0] - dpr[2]) < 0.05 && Math.abs(dpr[1] - dpr[3]) < 0.05, JSON.stringify(dpr));
    t.ok("opening: no page errors", chrome.errors.length === 0, chrome.errors.join(" | "));
  } finally {
    await chrome.close();
  }
}
