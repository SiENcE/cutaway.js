// Cutaway.sfx.render (the Sound tab's WAV export) in headless Chrome on the demo: a sound that plays an instrument ({ inst })
// renders like any other. The synth builds its notes in Cutaway.audio's context, so the render has the graph on its own
// context for the time it is set up: without that the file was silent (no sound started yet) or the export threw (a live
// context: "cannot connect to an AudioNode belonging to a different audio context").
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { launch } from "../tools/lib/chrome.mjs";

export default async function (t) {
  const chrome = await launch({ width: 960, height: 540 });
  try {
    await chrome.open(pathToFileURL(resolve("demo/index.html")).href + "?manual&nointro");
    const r = await chrome.ev(`(async () => {
      Cutaway.synth.define("t_ping", { type: "fm", gain: 0.3, reverb: 0.4, hall: 0.3, delay: 0.2 });
      Cutaway.synth.define("t_gated", { type: "drum", kind: "snare", gain: 0.5, gate: 0.2 });
      Cutaway.sfx.define("t_beep", { tone: { wave: "square", from: 440, ms: 100 } });
      Cutaway.sfx.define("t_jingle", { inst: { inst: "t_ping", notes: "C5 E5 G5", step: 90 } });
      Cutaway.sfx.define("t_hit", { inst: { inst: "t_gated", notes: "x" } });
      const peak = (b, from = 0) => { let p = 0; for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = Math.floor(from * b.sampleRate); i < d.length; i++) p = Math.max(p, Math.abs(d[i])); } return p; };
      const one = async (name, from) => { try { const b = await Cutaway.sfx.render(name); return b ? peak(b, from) : -1; } catch (e) { return String(e.message); } };
      const out = { before: { live: !!Cutaway.audio.ctx, beep: await one("t_beep"), jingle: await one("t_jingle"), kept: Cutaway.audio.ctx === null && Cutaway.audio.buses === null } };
      const live = Cutaway.audio.init(), buses = Cutaway.audio.buses;
      Cutaway.audio.setVolume({ sfx: 0, master: 0.1 });
      out.after = { beep: await one("t_beep"), jingle: await one("t_jingle"), tail: await one("t_jingle", 0.6), hit: await one("t_hit"),
        kept: Cutaway.audio.ctx === live && Cutaway.audio.buses === buses };
      return out;
    })()`);
    const num = (/** @type {any} */ v) => typeof v === "number";
    t.ok("render: a plain sound, before any sound started", num(r.before.beep) && r.before.beep > 0.1, JSON.stringify(r.before));
    t.ok("render: a sound with an instrument is heard in it, before any sound started", num(r.before.jingle) && r.before.jingle > 0.05, JSON.stringify(r.before));
    t.ok("... and leaves the game without a context, as it was", r.before.kept === true);
    t.ok("render: a sound with an instrument, the game's sound running", num(r.after.jingle) && r.after.jingle > 0.05, JSON.stringify(r.after));
    t.ok("... its reverb and echoes are in the file (it rings on after the last note)", num(r.after.tail) && r.after.tail > 0.001, JSON.stringify(r.after));
    t.ok("... a drum with a gated room too", num(r.after.hit) && r.after.hit > 0.05, JSON.stringify(r.after));
    t.ok("... as loud as the sound is, whatever the volumes say (effects at 0 here)", num(r.after.beep) && Math.abs(r.after.beep - r.before.beep) < 1e-6 && Math.abs(r.after.jingle - r.before.jingle) < 1e-6, JSON.stringify(r));
    t.ok("... and the game's own context and buses are back", r.after.kept === true);
    t.ok("render: no page errors", chrome.errors.length === 0, chrome.errors.join("; "));
  } finally {
    await chrome.close();
  }
}
