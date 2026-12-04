// Cutaway.js music director: the game sets music states, not tracks.
//   { music: { theme: "lounge", section: "sneak", intensity: 0.4 } }   script action (or room `music`)
//   { music: { intensity: 0.9 } }                                     only the layers change
//   { stinger: "discovery" }                                          a one-shot on the next beat, in key
//   { music: { speaker: 1 } } ... { music: { speaker: 0, fade: 4 } }  the music from a radio in the scene,
//                                                                     then opening up to the full score
//   { music: { stop: true, fade: 1 } }                                fade out (seconds) and stop: silence
//   { music: { theme: "storm", fade: 5 } }                            a theme starting from silence fades in
// The director turns each request into a musical move: wait for the next jump point, play the
// transition segment, fade the layers over a bar. It ducks the music a little under speech. A stop
// doesn't wait for the music: what plays fades away at once, and the next theme starts at once.
// A room's `music` may be a theme id or a state object. Music starts once audio is unlocked.
// Cutaway.music.render() renders offline (tools, tests: the timing can be checked exactly).
"use strict";

/**
 * speaker: 0..1, how much it sounds like a small speaker in the scene; fade: seconds to get there (also
 * how long a stop fades out, and how long a theme that starts from silence fades in). at, reach, near (a room's music
 * only): the music plays at that room point (a radio on a stall), heard by distance (sfx.js, "sound places").
 * @typedef {{theme?: string, section?: string, intensity?: number, speaker?: number, fade?: number, stop?: boolean, at?: [number, number], reach?: number, near?: number}} MusicState
 */

Cutaway.music = (function () {
  // (a quarter of a second ahead: a frame that takes long, a room being loaded, doesn't leave the music without its next notes)
  const LOOKAHEAD = 0.25, TICK_MS = 25;
  /** @type {InstanceType<typeof Cutaway.sequencer.Player> | null} */
  let player = null;
  /** @type {Map<string, GainNode>} */
  const layers = new Map();
  /** @type {GainNode | null} between the layers and the music bus: a stop fades it out, a start from silence in */
  let fader = null;
  /** @type {MusicState} */
  let wanted = { intensity: 0.5 };
  let timer = 0, ducked = false;
  /** @type {WeakMap<BaseAudioContext, GainNode>} between the fader and the music bus: the ducking (the bus's own gain is the player's volume) */
  const duckers = new WeakMap();
  /** The ducking gain of a context. @param {BaseAudioContext} c @param {{music: GainNode}} b */
  function duckNode(c, b) {
    let d = duckers.get(c);
    if (!d) { d = c.createGain(); d.gain.value = 1; d.connect(b.music); duckers.set(c, d); }
    return d;
  }
  /** @type {((e: any) => void) | null} */
  let log = null;

  /** @param {string} name */
  function layerNode(name) {
    let g = layers.get(name);
    const c = Cutaway.audio.ctx, b = Cutaway.audio.buses;
    if (!c || !b) throw new Error("Cutaway.music: no audio");
    if (!fader) { fader = c.createGain(); fader.connect(duckNode(c, b)); }
    if (!g) { g = c.createGain(); g.gain.value = name === "base" ? 1 : 0; g.connect(fader); layers.set(name, g); }
    return g;
  }

  /**
   * Is a note worth playing? Not when its layer is turned down to nothing (its reverb would still sound), when the music
   * plays at a place out of earshot, nor when its time is past (the page was held up longer than the look-ahead: the
   * notes missed would all sound at once; the music goes on in time from the next).
   * @param {{time: number, silent?: boolean}} e
   */
  function audible(e) {
    const c = Cutaway.audio.ctx;
    return !e.silent && Cutaway.audio.placeNow.gain > 0.002 && !(c && e.time < c.currentTime - 0.03);
  }

  function makePlayer() {
    return new Cutaway.sequencer.Player({
      note(e) {
        log?.({ kind: "note", ...e });
        if (!audible(e)) return;
        Cutaway.synth.play(e.inst, { time: e.time, note: e.note, duration: e.duration, velocity: e.velocity, out: layerNode(e.layer) });
      },
      layerGain(name, gain, time, ramp) {
        log?.({ kind: "layer", layer: name, gain, time, ramp });
        const p = layerNode(name).gain;
        // from the value its ramps give at that time: a second change in the same bar went on from the value now
        // (often 0 before the first ramp began), and the track dropped out for a moment
        if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(time);
        else { p.cancelScheduledValues(time); p.setValueAtTime(p.value, time); }   // (a browser without it, Firefox)
        p.linearRampToValueAtTime(gain, time + Math.max(0.01, ramp));
      },
      section(e) { log?.({ kind: "section", ...e }); Cutaway.events.emit("music.section", e); },
    });
  }

  /** Apply the wanted state to the player; from silence, the theme fades in over `fadeIn` s. @param {number} now @param {number} [fadeIn] */
  function apply(now, fadeIn = 0) {
    if (!player || !wanted.theme) return;
    if (!player.pos) {
      player.intensity = wanted.intensity ?? 0.5;
      player.start(wanted.theme, now + 0.05, wanted.section);
      if (fadeIn > 0) {
        layerNode("base");
        const p = /** @type {GainNode} */ (fader).gain;
        p.cancelScheduledValues(now);
        p.setValueAtTime(0, now);
        p.linearRampToValueAtTime(1, now + fadeIn);
      }
    } else player.request(wanted.theme, wanted.section);
    player.setIntensity(wanted.intensity ?? 0.5, now);
  }

  function startLive() {
    const c = Cutaway.audio.ctx;
    if (!c || player) return;
    player = makePlayer();
    apply(c.currentTime);
    timer = window.setInterval(() => { if (player && Cutaway.audio.ctx) player.pump(Cutaway.audio.ctx.currentTime + LOOKAHEAD); }, TICK_MS);
  }

  /**
   * Change the music state. Missing fields keep their value; a theme id string is short for { theme }.
   * @param {MusicState | string} s
   */
  function set(s) {
    if (typeof s === "object" && s.stop) { fadeOut(s.fade ?? 0); return; }
    merge(s);
    if (typeof s === "object" && s.speaker !== undefined) Cutaway.audio.speaker(s.speaker, s.fade ?? 0);
    const c = Cutaway.audio.ctx;
    if (c && player) apply(c.currentTime, typeof s === "object" ? s.fade : 0);
  }

  /**
   * Stop: what plays fades out over `seconds` (its notes already scheduled with it), and a fresh player
   * waits, silent, for the next theme, which then starts at once.
   * @param {number} seconds
   */
  function fadeOut(seconds) {
    wanted = { intensity: wanted.intensity };
    const c = Cutaway.audio.ctx;
    if (!c || !player) return;
    const old = fader, nodes = [...layers.values()], now = c.currentTime, s = Math.max(0.03, seconds);
    layers.clear();
    fader = null;
    player = makePlayer();
    if (!old) return;
    old.gain.cancelScheduledValues(now);
    old.gain.setValueAtTime(old.gain.value, now);
    old.gain.linearRampToValueAtTime(0, now + s);
    setTimeout(() => { for (const g of [...nodes, old]) g.disconnect(); }, (s + LOOKAHEAD + 0.2) * 1000);
  }

  /** @param {MusicState | string} s */
  function merge(s) {
    const st = typeof s === "string" ? { theme: s } : s;
    if (st.theme && st.theme !== wanted.theme) wanted = { ...wanted, theme: st.theme, section: st.section };
    else if (st.section) wanted = { ...wanted, section: st.section };
    if (st.intensity !== undefined) wanted = { ...wanted, intensity: st.intensity };
  }

  /**
   * Play a stinger on the next beat, transposed into the playing theme's key.
   * @param {string} id
   */
  function stinger(id) {
    const c = Cutaway.audio.ctx;
    if (c && player) stingerAt(id, c.currentTime + 0.02);
  }

  /** Lower the music while someone speaks. @param {boolean} on */
  function duck(on) {
    const c = Cutaway.audio.ctx, b = Cutaway.audio.buses;
    if (!c || !b || on === ducked) return;
    ducked = on;
    // a gain of its own: the music's volume (the bus) may change while it is down, and stays the player's
    const p = duckNode(c, b).gain;
    p.cancelScheduledValues(c.currentTime);
    p.setTargetAtTime(on ? 0.6 : 1, c.currentTime, on ? 0.05 : 0.3);
  }

  /**
   * Render music offline and return the samples (tools, tests, the music lab's export).
   * `steps` run in order: { at: seconds, set: MusicState }, { at, stinger: id } or { at, say: [actor, text] }
   * (a line in the actor's blip voice, ducking the music as in the game).
   * @param {{seconds: number, sampleRate?: number, steps: ({at: number, set?: MusicState | string, stinger?: string, say?: [string, string]})[], onEvent?: (e: any) => void}} o
   * @returns {Promise<AudioBuffer>}
   */
  async function render(o) {
    const sr = o.sampleRate ?? 44100, c = new OfflineAudioContext(2, Math.ceil(o.seconds * sr), sr);
    const keepPlayer = player, keepLayers = new Map(layers), keepFader = fader, keepWanted = wanted, keepLog = log, keepAudio = Cutaway.audio.save();
    layers.clear();
    fader = null;
    Cutaway.audio.init({ context: c });
    Cutaway.audio.speaker(0, 0, 0);
    Cutaway.audio.place({}, 0);                       // a render is heard from nowhere in particular: full and in the middle
    player = makePlayer();
    wanted = { intensity: 0.5 };
    log = o.onEvent ?? null;
    try {
      for (const s of o.steps.slice().sort((a, b) => a.at - b.at)) {
        player.pump(s.at);
        if (s.set !== undefined) {
          merge(s.set); apply(s.at - 0.05);
          if (typeof s.set === "object" && s.set.speaker !== undefined) Cutaway.audio.speaker(s.set.speaker, s.set.fade ?? 0, s.at);
        }
        if (s.stinger) stingerAt(s.stinger, s.at);
        if (s.say) {
          const [actor, text] = s.say, a = Cutaway.actors?.get(actor);
          const ms = Math.max(1400, text.length * 55), b = Cutaway.audio.buses;
          Cutaway.voice?.blips({ actor, text, source: text, id: text, ms, profile: a?.def.voice ?? {}, at: s.at });
          if (b) {                                      // duck the music under the line
            const d = duckNode(c, b).gain;
            d.setTargetAtTime(0.6, s.at, 0.05);
            d.setTargetAtTime(1, s.at + ms / 1000, 0.3);
          }
        }
      }
      player.pump(o.seconds);
      return await c.startRendering();
    } finally {
      player = keepPlayer; wanted = keepWanted; log = keepLog; fader = keepFader;
      Cutaway.audio.restore(keepAudio);
      layers.clear();
      for (const [k, v] of keepLayers) layers.set(k, v);
    }
  }

  /** A stinger on the first beat at or after `now`. @param {string} id @param {number} now */
  function stingerAt(id, now) {
    const s = Cutaway.score.getStinger(id);
    if (!s || !player) return;
    const t = player.pos ? Cutaway.score.get(player.pos.theme) : null;
    const shift = t ? (((Cutaway.score.KEYS[t.key ?? "C"] - Cutaway.score.KEYS[s.key ?? "C"]) % 12) + 12) % 12 : 0;
    const step = (player.pos ? player.stepDur : 0.15) * (s.stepsPerNote ?? 1);
    let time = player.pos ? Math.max(now, player.nextBeat()) : now;
    log?.({ kind: "stinger", id, time, shift });
    for (const ev of Cutaway.sequencer.parse(s.notes)) {
      if (ev) for (const n of ev.notes) Cutaway.synth.play(s.inst, { time, note: n + (shift > 6 ? shift - 12 : shift), duration: ev.len * step * 0.9, velocity: ev.vel * (s.gain ?? 1), out: layerNode("base") });
      time += step;
    }
  }

  /** Encode an AudioBuffer as a 16-bit WAV file. @param {AudioBuffer} buf @returns {Uint8Array} */
  function wav(buf) {
    const ch = buf.numberOfChannels, n = buf.length, bytes = 44 + n * ch * 2, out = new DataView(new ArrayBuffer(bytes));
    const str = (/** @type {number} */ o, /** @type {string} */ s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
    str(0, "RIFF"); out.setUint32(4, bytes - 8, true); str(8, "WAVEfmt "); out.setUint32(16, 16, true);
    out.setUint16(20, 1, true); out.setUint16(22, ch, true); out.setUint32(24, buf.sampleRate, true);
    out.setUint32(28, buf.sampleRate * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true);
    str(36, "data"); out.setUint32(40, n * ch * 2, true);
    const data = [...Array(ch)].map((_, i) => buf.getChannelData(i));
    for (let i = 0, o = 44; i < n; i++) for (let c = 0; c < ch; c++, o += 2) out.setInt16(o, Math.max(-1, Math.min(1, data[c][i])) * 32767, true);
    return new Uint8Array(out.buffer);
  }

  return {
    set, stinger, duck, render, wav,
    /** The wanted state and where the music is (bar, step, layers). */
    get state() {
      return { ...wanted, playing: player?.pos ? { ...player.pos } : null, layers: player ? Object.fromEntries(player.layerGains) : {} };
    },
    stop() {
      clearInterval(timer);
      player = null;
      for (const g of layers.values()) g.disconnect();
      layers.clear();
      fader?.disconnect();
      fader = null;
    },
    /** Hook the director to the game: rooms, script actions, speech. */
    init() {
      Cutaway.audio.ready(startLive);
      Cutaway.events.on("room.enter", (e) => {
        // a room plays its music full range unless it says otherwise (a radio scene ends with the room)
        const m = typeof e.music === "string" ? { theme: e.music } : e.music;
        if (Cutaway.audio.speakerAmount > 0 && m?.speaker === undefined) Cutaway.audio.speaker(0, 0.5);
        if (m) set(m);
      });
      Cutaway.events.on("music", (s) => set(s));
      Cutaway.events.on("stinger", (id) => { if (!Cutaway.audio.quiet) stinger(id); });
      Cutaway.events.on("say", () => duck(true));
      Cutaway.events.on("say.end", () => duck(false));
    },
  };
})();
