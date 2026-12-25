// Web Audio sound for the aquarium: sampled one-shots and looping ambience beds (mp3s under `base`) plus a
// few synthesized voices (bubbles, a flake sprinkle, a water swish, glass chimes, a soft pad).
//
// Everything plays through one of three buses, each a low-pass filter and a send to a shared reverb:
//   ui    - on the glass (clicks, windows)
//   air   - above the water
//   water - in the sea
// The page moves the filters and sends as the view changes (see filter / send), e.g. muffling the air when
// the view goes underwater.
//
// Browsers only allow audio after a user gesture, so the AudioContext is created on the first click, tap or
// key press. The one-shots are fetched and decoded before that, on an OfflineAudioContext (which needs no
// gesture), so the very first click already makes a sound. Each bed and its associated one-shots only
// load when that part of the scene is audible, leaving connections available for streamed music.
//
//   shots: { name: count or per-take dB trims } -> `${name}.mp3`, or `${name}-1.mp3`..`${name}-n.mp3`
//   later: { bed name: shots } -> one-shots to load alongside that bed
//   beds:  { name: bus }       -> looping `${name}.mp3`, silent until given a level with bed()
//   music: a long track, streamed on demand through the master rather than decoded into a bed
//
// `volume` scales everything, and the listener's own level (setLevel, 0..1; `level` until they pick one)
// scales that again. Returns null without Web Audio. The mute choice and level persist in localStorage under
// `storeKey`.

export type Bus = "ui" | "air" | "water";
export type PlayOptions = { x?: number | null; gain?: number; rate?: number; bus?: Bus; delay?: number; gap?: number; wet?: number };
export type BubbleOptions = { x?: number | null; f?: number; gain?: number; bus?: Bus; delay?: number; wet?: number };
export type GrainOptions = { x?: number | null; n?: number; spread?: number; lo?: number; hi?: number; gain?: number; len?: [number, number]; bus?: Bus; delay?: number };
export type SwishOptions = { x?: number | null; gain?: number; bus?: Bus; from?: number; to?: number; dur?: number };
export type ChimeOptions = { x?: number | null; gain?: number; gap?: number; bus?: Bus; wet?: number; decay?: number; delay?: number };
export type PadOptions = { gain?: number; attack?: number; hold?: number; release?: number; bus?: Bus; wet?: number; cutoff?: number };
export type DroneOptions = { from: number; to: number; dur: number; gain?: number; f?: number; bus?: Bus };
export type HornOptions = { x?: number | null; gain?: number; blasts?: number; bus?: Bus };
export type SquawkOptions = { x?: number | null; gain?: number; calls?: number; bus?: Bus };
export type Sound = {
  play(name: string, options?: PlayOptions): void;
  bubble(options?: BubbleOptions): void;
  grains(options?: GrainOptions): void;
  swish(options?: SwishOptions): void;
  chime(notes: number[], options?: ChimeOptions): void;
  pad(notes: number[], options?: PadOptions): void;
  // a sound that goes on until it's done or stopped: null when it can't play (sound not started, muted)
  drone(options: DroneOptions): { stop(): void } | null;
  horn(options?: HornOptions): void;
  squawk(options?: SquawkOptions): void;
  bed(name: string, level: number): void;
  filter(bus: Bus, hz: number): void;
  send(bus: Bus, amount: number): void;
  freeze(on: boolean): void;
  prepareMusic(): void;
  setMusic(on: boolean): void;
  readonly muted: boolean;
  setMuted(muted: boolean): void;
  readonly level: number;
  setLevel(level: number): void;
};
type Shots = Record<string, number | number[]>;
export type SoundOptions = {
  base: string;
  shots: Shots;
  later?: Record<string, Shots>;
  beds: Record<string, Bus>;
  music: { file: string; gain: number; onError(): void };
  volume?: number;
  level?: number;
  storeKey?: string;
};

type Sample = { buf: AudioBuffer; start: number; gain: number };
type BusNodes = { input: BiquadFilterNode; wet: BiquadFilterNode; send: GainNode };
interface BedState {
  bus: Bus;
  level: number;
  buf: AudioBuffer | null;
  gain: GainNode | null;
  srcs: Set<AudioBufferSourceNode>;
}

export function createSound({ base, shots, later = {}, beds, music, volume = 1, level: startLevel = 1, storeKey = "sound" }: SoundOptions): Sound | null {
  const AC = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC || !window.OfflineAudioContext) return null;

  const rand = (a: number, b: number) => a + Math.random() * (b - a);
  const decoder = new OfflineAudioContext(1, 1, 44100);
  const load = async (file: string, db = 0): Promise<Sample> => {
    const buf = await decoder.decodeAudioData(await (await fetch(base + file)).arrayBuffer());
    // skip the codec's leading silence (mp3 frames start padded), so a sound lands with its visual
    const d = buf.getChannelData(0);
    let i = 0;
    while (i < d.length && Math.abs(d[i]) < 0.002) i++;
    return { buf, start: Math.max(0, i - 32) / buf.sampleRate, gain: 10 ** (db / 20) };
  };
  const samples = new Map<string, { takes: Sample[]; last: number; at: number }>();
  const loadShots = (set: Shots) => {
    for (const [name, spec] of Object.entries(set)) {
      const n = typeof spec === "number" ? spec : spec.length;
      const files = Array.from({ length: n }, (_, i) =>
        load(n > 1 ? `${name}-${i + 1}.mp3` : `${name}.mp3`, typeof spec === "number" ? 0 : spec[i]));
      Promise.all(files).then((takes) => samples.set(name, { takes, last: -1, at: -Infinity }), () => {});
    }
  };
  if (document.readyState === "complete") loadShots(shots);
  else addEventListener("load", () => loadShots(shots), { once: true });

  let ctx: AudioContext | null = null, master: GainNode, verb: ConvolverNode, noise: AudioBuffer;
  let effects: DynamicsCompressorNode;
  let buses: Record<Bus, BusNodes>;
  // The view can settle before the first gesture; keep its mix even without a context.
  const cutoff = { ui: 20000, air: 20000, water: 20000 };
  const sends = { ui: 0.08, air: 0.08, water: 0.08 };
  const bedState = Object.fromEntries(Object.entries(beds).map(([name, bus]): [string, BedState] => [name, { bus, level: 0, buf: null, gain: null, srcs: new Set() }]));
  let muted = localStorage.getItem(storeKey) === "off", frozen = false;
  let level = Math.min(1, Math.max(0, Number(localStorage.getItem(`${storeKey}-level`) ?? startLevel)));
  // the master gain for the current level: squared, so the slider feels even to the ear
  const gainFor = () => volume * level * level;
  // the context, if sounds should play now (a fresh context may still be starting; sounds scheduled meanwhile
  // play as soon as it runs)
  const live = () => (ctx && ctx.state !== "closed" && !muted && !document.hidden ? ctx : null);

  // a synthetic room: decaying noise that darkens as it fades, 2.6s
  const impulse = (ctx: AudioContext, secs: number) => {
    const n = Math.round(secs * ctx.sampleRate), pre = Math.round(0.012 * ctx.sampleRate), b = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      let lp = 0;
      for (let i = pre; i < n; i++) {
        const t = i / n;
        lp += (Math.random() * 2 - 1 - lp) * (0.85 - 0.8 * t);
        d[i] = lp * Math.exp(-6.9 * t);
      }
    }
    return b;
  };
  // Both the room send and any extra wet signal follow the same cutoff as the direct sound.
  const bus = (ctx: AudioContext, name: Bus): BusNodes => {
    const input = ctx.createBiquadFilter(), wet = ctx.createBiquadFilter(), send = ctx.createGain();
    for (const filter of [input, wet]) {
      filter.frequency.value = cutoff[name];
      filter.Q.value = 0.5;
    }
    send.gain.value = sends[name];
    input.connect(effects);
    input.connect(send).connect(verb);
    wet.connect(verb);
    return { input, wet, send };
  };

  const start = () => {
    if (ctx) {
      if (ctx.state === "suspended" && !muted && !document.hidden) ctx.resume();
      return;
    }
    ctx = new AC({ latencyHint: "interactive" });
    master = ctx.createGain();
    master.gain.value = muted ? 0 : gainFor();
    // Compress the aquarium, not the user's volume changes. Both the effects and the music go
    // through the same final fader, with nothing between it and the speakers.
    effects = ctx.createDynamicsCompressor();
    effects.threshold.value = -16; effects.knee.value = 12; effects.ratio.value = 4; effects.attack.value = 0.004; effects.release.value = 0.25;
    effects.connect(master).connect(ctx.destination);
    verb = ctx.createConvolver();
    verb.buffer = impulse(ctx, 2.6);
    verb.connect(effects);
    buses = { ui: bus(ctx, "ui"), air: bus(ctx, "air"), water: bus(ctx, "water") };
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const nd = noise.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    for (const [name, b] of Object.entries(bedState)) mixBed(name, b, 1.2);
    if (muted) ctx.suspend();
  };
  // pointerdown is a user activation for mice, touchend for touch; keydown for keyboards
  for (const type of ["pointerdown", "touchend", "keydown"]) addEventListener(type, start, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => {
    if (!ctx || muted) return;
    if (document.hidden) suspend();
    else resume();
  });

  // (x in screen px) pans across the stereo field; `wet` adds extra reverb on top of the bus's send
  const panOf = (x: number) => Math.max(-1, Math.min(1, (x / innerWidth) * 2 - 1)) * 0.7;
  const route = (node: AudioNode, x: number | null, bus: Bus, wet?: number) => {
    const ctx = node.context;
    let out = node;
    if (x != null) {
      const p = ctx.createStereoPanner();
      p.pan.value = panOf(x);
      out = out.connect(p);
    }
    out.connect(buses[bus].input);
    if (wet) {
      const w = ctx.createGain();
      w.gain.value = wet;
      out.connect(w).connect(buses[bus].wet);
    }
  };
  let voices = 0;
  const VOICES = 32;
  const done = (src: AudioScheduledSourceNode, ...nodes: AudioNode[]) => { voices++; src.onended = () => { voices--; for (const n of nodes) n.disconnect(); }; };

  // a sample: a random variant, `gap` ms apart at least (per name), `delay` s from now
  const play = (name: string, { x = null, gain = 1, rate = 1, bus = "ui", delay = 0, gap = 30, wet = 0 }: PlayOptions = {}) => {
    const set = samples.get(name), ctx = live();
    if (!ctx || !set || voices >= VOICES) return;
    const now = ctx.currentTime;
    if (now - set.at < gap / 1000) return;
    // Draw uniformly from the other takes, without retrying or shuffling.
    const n = set.takes.length;
    let i = 0;
    if (n > 1) {
      i = Math.floor(Math.random() * (set.last < 0 ? n : n - 1));
      if (set.last >= 0 && i >= set.last) i++;
    }
    set.last = i;
    set.at = now;
    const v = set.takes[i], src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = v.buf;
    src.playbackRate.value = rate;
    g.gain.value = gain * v.gain;
    route(src.connect(g), x, bus, wet);
    src.start(now + delay, v.start);
    done(src, g);
  };

  // A bubble rings as a sine that rises in pitch while it decays; bigger (lower) bubbles ring longer.
  const bubble = ({ x = null, f = 600, gain = 0.2, bus = "water", delay = 0, wet = 0 }: BubbleOptions = {}) => {
    const ctx = live();
    if (!ctx || voices >= VOICES) return;
    const t = ctx.currentTime + delay, dur = 0.035 + 22 / f, o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * 1.8, t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    route(o.connect(g), x, bus, wet);
    o.start(t);
    o.stop(t + dur + 0.02);
    done(o, g);
  };

  // short bursts of filtered noise: `n` grains over `spread` s, band-passed around `lo`..`hi` Hz
  const grains = ({ x = null, n = 6, spread = 0.15, lo = 3500, hi = 7500, gain = 0.1, len = [0.008, 0.022], bus = "air", delay = 0 }: GrainOptions = {}) => {
    const ctx = live();
    if (!ctx) return;
    for (let i = 0; i < n && voices < VOICES; i++) {
      const t = ctx.currentTime + delay + rand(0, spread), d = rand(len[0], len[1]);
      const src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
      src.buffer = noise;
      bp.type = "bandpass"; bp.frequency.value = rand(lo, hi); bp.Q.value = 1.6;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(gain * rand(0.5, 1), t + 0.001);
      g.gain.exponentialRampToValueAtTime(0.0005, t + d);
      route(src.connect(bp).connect(g), x, bus);
      src.start(t, rand(0, 0.9), d + 0.01);
      done(src, bp, g);
    }
  };

  // a soft swish through the water: noise swept down through a band-pass
  const swish = ({ x = null, gain = 0.1, bus = "water", from = 1500, to = 320, dur = 0.24 }: SwishOptions = {}) => {
    const ctx = live();
    if (!ctx || voices >= VOICES) return;
    const t = ctx.currentTime, src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = noise;
    bp.type = "bandpass"; bp.Q.value = 0.9;
    bp.frequency.setValueAtTime(from, t);
    bp.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + dur * 0.25);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    route(src.connect(bp).connect(g), x, bus);
    src.start(t, rand(0, 0.7), dur + 0.02);
    done(src, bp, g);
  };

  // Glass chimes: each note a sine with two quickly fading inharmonic partials (glass, not a piano),
  // `gap` s apart, through plenty of reverb.
  const chime = (notes: number[], { x = null, gain = 0.1, gap = 0.11, bus = "ui", wet = 0.5, decay = 1.8, delay = 0 }: ChimeOptions = {}) => {
    const ctx = live();
    if (!ctx) return;
    notes.forEach((f, i) => {
      if (voices >= VOICES) return;
      const t = ctx.currentTime + delay + i * gap, g = ctx.createGain();
      g.gain.value = gain * rand(0.85, 1);
      route(g, x, bus, wet);
      for (const [ratio, amp, len] of [[1, 1, decay], [2.76, 0.28, decay * 0.35], [5.4, 0.1, decay * 0.15]]) {
        const o = ctx.createOscillator(), a = ctx.createGain();
        o.frequency.value = f * ratio;
        a.gain.setValueAtTime(0, t);
        a.gain.linearRampToValueAtTime(amp, t + 0.006);
        a.gain.exponentialRampToValueAtTime(0.0003, t + len);
        o.connect(a).connect(g);
        o.start(t);
        o.stop(t + len + 0.05);
        done(o, a);
      }
      setTimeout(() => g.disconnect(), (delay + i * gap + decay + 0.3) * 1000);
    });
  };

  // a slow, warm chord under a moment (detuned triangles through a low-pass)
  const pad = (notes: number[], { gain = 0.05, attack = 1.2, hold = 0.8, release = 2.8, bus = "ui", wet = 0.4, cutoff = 900 }: PadOptions = {}) => {
    const ctx = live();
    if (!ctx) return;
    const t = ctx.currentTime, lp = ctx.createBiquadFilter(), g = ctx.createGain(), end = t + attack + hold + release;
    lp.type = "lowpass"; lp.frequency.value = cutoff;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.setValueAtTime(gain, t + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0003, end);
    route(lp.connect(g), null, bus, wet);
    for (const f of notes) for (const cents of [-7, 7]) {
      const o = ctx.createOscillator();
      o.type = "triangle"; o.frequency.value = f; o.detune.value = cents;
      o.connect(lp);
      o.start(t);
      o.stop(end + 0.05);
      done(o);
    }
    setTimeout(() => { lp.disconnect(); g.disconnect(); }, (end - t + 0.2) * 1000);
  };

  // A distant propeller plane crossing from `from` to `to` (screen px) over `dur` s: a low buzz (two detuned
  // saws through a low-pass) fluttering at the propeller's rate, panned along its way, loudest mid-screen and
  // a touch higher in pitch as it comes than as it goes. It fades in, so it can start partway across.
  const DRONE_STEPS = 48;
  const drone = ({ from, to, dur, gain = 0.03, f = 86, bus = "air" }: DroneOptions) => {
    const ctx = live();
    if (!ctx || voices >= VOICES || dur <= 0.1) return null;
    const t = ctx.currentTime, end = t + dur, mid = innerWidth / 2, dir = Math.sign(to - from) || 1;
    const along = (i: number) => from + ((to - from) * i) / (DRONE_STEPS - 1);
    const lp = ctx.createBiquadFilter(), flutter = ctx.createGain(), depth = ctx.createGain(), swell = ctx.createGain(), fade = ctx.createGain(), p = ctx.createStereoPanner(), lfo = ctx.createOscillator();
    lp.type = "lowpass"; lp.frequency.value = 600;
    flutter.gain.value = 0.65; depth.gain.value = 0.35;
    lfo.frequency.value = 26;
    lfo.connect(depth).connect(flutter.gain);
    swell.gain.setValueCurveAtTime(Float32Array.from({ length: DRONE_STEPS }, (_, i) => gain * Math.sin(Math.PI * Math.max(0, Math.min(1, along(i) / innerWidth))) ** 1.5), t, dur);
    fade.gain.setValueAtTime(0, t);
    fade.gain.linearRampToValueAtTime(1, t + 0.4);
    p.pan.setValueAtTime(panOf(from), t);
    p.pan.linearRampToValueAtTime(panOf(to), end);
    lp.connect(flutter).connect(swell).connect(fade).connect(p).connect(buses[bus].input);
    const pitch = Float32Array.from({ length: DRONE_STEPS }, (_, i) => f * (1 + 0.03 * Math.max(-1, Math.min(1, ((mid - along(i)) * dir) / mid))));
    const saws = [0, 9].map((cents) => {
      const o = ctx.createOscillator();
      o.type = "sawtooth";
      o.detune.value = cents;
      o.frequency.setValueCurveAtTime(pitch, t, dur);
      o.connect(lp);
      o.start(t);
      o.stop(end + 0.05);
      return o;
    });
    lfo.start(t);
    lfo.stop(end + 0.05);
    done(saws[0], saws[1], lfo, lp, flutter, depth, swell, fade, p);
    return {
      stop() {
        const now = ctx.currentTime;
        fade.gain.cancelScheduledValues(now);
        fade.gain.setTargetAtTime(0, now, 0.12);
        for (const o of [...saws, lfo]) try { o.stop(now + 0.6); } catch { /* already stopped */ }
      },
    };
  };

  // A tugboat's horn from x (screen px): `blasts` toots, the last one long, of a low and slightly sour chord
  // (two detuned saws a note through a low-pass that opens as each toot swells, each scooping up into pitch).
  const horn = ({ x = null, gain = 0.05, blasts = 2, bus = "air" }: HornOptions = {}) => {
    const ctx = live();
    if (!ctx || voices >= VOICES) return;
    const t0 = ctx.currentTime + 0.02, lp = ctx.createBiquadFilter(), g = ctx.createGain(), starts: number[] = [];
    lp.type = "lowpass"; lp.Q.value = 1.5;
    g.gain.value = 0;
    route(lp.connect(g), x, bus, 0.45);
    let t = t0;
    for (let i = 0; i < blasts; i++) {
      const len = i === blasts - 1 ? 0.75 : 0.28;
      starts.push(t);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.05);
      g.gain.setValueAtTime(gain, t + len - 0.1);
      g.gain.linearRampToValueAtTime(0, t + len);
      lp.frequency.setValueAtTime(250, t);
      lp.frequency.exponentialRampToValueAtTime(1000, t + 0.1);
      lp.frequency.setValueAtTime(1000, t + len - 0.1);
      lp.frequency.exponentialRampToValueAtTime(350, t + len);
      t += len + 0.14;
    }
    const saws: OscillatorNode[] = [];
    for (const f of [146.8, 185]) for (const cents of [-8, 8]) {
      const o = ctx.createOscillator();
      o.type = "sawtooth";
      o.detune.value = cents;
      for (const s of starts) {
        o.frequency.setValueAtTime(f * 0.94, s);
        o.frequency.exponentialRampToValueAtTime(f, s + 0.08);
      }
      o.connect(lp);
      o.start(t0);
      o.stop(t);
      saws.push(o);
    }
    done(saws[0], ...saws.slice(1), lp, g);
  };

  // A seagull's call from x (screen px): `calls` short "kyow"s, each a little lower, of a raspy saw (its level
  // fluttering fast) through a band-pass, gliding up and then falling away.
  const squawk = ({ x = null, gain = 0.04, calls = 2, bus = "air" }: SquawkOptions = {}) => {
    const ctx = live();
    if (!ctx || voices >= VOICES) return;
    const t0 = ctx.currentTime + 0.01, o = ctx.createOscillator(), lfo = ctx.createOscillator(), depth = ctx.createGain(), rasp = ctx.createGain(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
    o.type = "sawtooth";
    lfo.frequency.value = 38;
    depth.gain.value = 0.5;
    rasp.gain.value = 0.5;
    lfo.connect(depth).connect(rasp.gain);
    bp.type = "bandpass"; bp.frequency.value = 1800; bp.Q.value = 3;
    g.gain.value = 0;
    o.connect(rasp).connect(bp).connect(g);
    route(g, x, bus, 0.25);
    let t = t0;
    for (let i = 0; i < calls; i++) {
      const f = 1150 * (1 - 0.06 * i), len = 0.22;
      o.frequency.setValueAtTime(f * 0.8, t);
      o.frequency.exponentialRampToValueAtTime(f * 1.25, t + 0.05);
      o.frequency.exponentialRampToValueAtTime(f * 0.7, t + len);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, t + len);
      t += len + 0.09;
    }
    o.start(t0);
    o.stop(t);
    lfo.start(t0);
    lfo.stop(t);
    done(o, lfo, depth, rasp, bp, g);
  };

  // Beds loop seamlessly by overlapping copies with equal-power crossfades, each starting at a random point
  // so the loop never repeats the same way. Both only run once the context exists and the bed has loaded.
  const XF = 4, CURVE = 64;
  const fadeIn = Float32Array.from({ length: CURVE }, (_, i) => Math.sin(((i / (CURVE - 1)) * Math.PI) / 2));
  const fadeOut = fadeIn.slice().reverse();
  // Queue one overlap ahead on the audio clock. A hidden or muted tab suspends that clock, not wall
  // timers. Even the shortest take leaves at least a second after the previous copy ends to queue another.
  const loop = (b: BedState, spinUp = false) => {
    const ac = ctx!, buf = b.buf!;
    const maxOffset = Math.max(0, Math.min(buf.duration * 0.5, buf.duration - 2 * XF - 1));
    let when = ac.currentTime + 0.05;
    const queue = (spin: boolean) => {
      const from = rand(0, maxOffset), len = buf.duration - from;
      const src = ac.createBufferSource(), g = ac.createGain();
      src.buffer = buf;
      if (spin) {
        src.playbackRate.setValueAtTime(0.35, when);
        src.playbackRate.setTargetAtTime(1, when, 0.15);
      }
      g.gain.value = 0;
      g.gain.setValueCurveAtTime(fadeIn, when, spin ? 0.3 : XF);
      src.connect(g).connect(b.gain!);
      src.start(when, from);
      when += len - XF;
      g.gain.setValueCurveAtTime(fadeOut, when, XF);
      b.srcs.add(src);
      src.onended = () => {
        g.disconnect();
        if (b.srcs.delete(src)) queue(false);
      };
    };
    queue(spinUp);
    queue(false);
  };

  const ramp = (param: AudioParam, value: number, tau: number) => param.setTargetAtTime(value, ctx!.currentTime, tau);

  const mixBed = (name: string, b: BedState, fade: number) => {
    if (!ctx || frozen) return;
    if (!b.gain) {
      if (!b.level || muted || document.hidden) return;
      b.gain = ctx.createGain();
      b.gain.gain.value = 0;
      b.gain.connect(buses[b.bus].input);
      load(`${name}.mp3`).then(({ buf }) => {
        b.buf = buf;
        if (!frozen) loop(b);
      }, () => {});
      if (later[name]) loadShots(later[name]);
    }
    ramp(b.gain.gain, b.level, fade);
  };

  // The media element owns buffering, looping and the playhead. Suspending Web Audio alone doesn't
  // stop that clock, so also pause the element while muted or away.
  let track: HTMLAudioElement | undefined, musicGain: GainNode | undefined, musicOn = false, pauseTimer = 0;
  const musicFailed = () => {
    if (!musicOn) return;
    musicOn = false;
    music.onError();
  };
  const prepareMusic = () => {
    if (track || muted || document.hidden) return;
    track = new Audio();
    track.loop = true;
    track.preload = "metadata";
    track.onerror = musicFailed;
    track.src = base + music.file;
  };
  const playMusic = () => {
    prepareMusic();
    if (!track) return;
    if (!musicGain) {
      musicGain = ctx!.createGain();
      musicGain.gain.value = music.gain;
      ctx!.createMediaElementSource(track).connect(musicGain).connect(master);
    } else {
      ramp(musicGain.gain, music.gain, 0.012);
    }
    if (track.error) track.load();
    track.play().catch((error) => {
      if (error.name !== "AbortError") musicFailed();
    });
  };
  const suspend = () => {
    track?.pause();
    ctx!.suspend();
  };
  const resume = () => {
    ctx!.resume();
    if (musicOn) playMusic();
    for (const [name, b] of Object.entries(bedState)) if (!b.gain) mixBed(name, b, 0.5);
  };

  // Replace any pending fade on every drag and reach exactly zero at the bottom of the range.
  const setOutput = (gain: number) => {
    const now = ctx!.currentTime, param = master.gain, from = param.value;
    param.cancelScheduledValues(now);
    param.setValueAtTime(from, now);
    param.linearRampToValueAtTime(gain, now + 0.012);
  };

  return {
    play, bubble, grains, swish, chime, pad, drone, horn, squawk,
    // a bed's level, 0..1 (eased)
    bed(name, level) {
      const b = bedState[name];
      if (Math.abs(level - b.level) < 0.002) return;
      b.level = level;
      mixBed(name, b, 0.5);
    },
    // a bus's low-pass cutoff in Hz, and how much of it goes to the reverb
    filter(bus, hz) {
      cutoff[bus] = hz;
      if (!ctx) return;
      ramp(buses[bus].input.frequency, hz, 0.08);
      ramp(buses[bus].wet.frequency, hz, 0.08);
    },
    send(bus, amount) {
      sends[bus] = amount;
      if (ctx) ramp(buses[bus].send.gain, amount, 0.1);
    },
    // a tape stop: the beds slow down and fade out, then spin back up on unfreeze
    freeze(on) {
      if (on === frozen) return;
      frozen = on;
      if (!ctx) return;
      for (const [name, b] of Object.entries(bedState)) {
        if (on) {
          if (!b.gain) continue;
          for (const s of b.srcs) {
            s.playbackRate.setTargetAtTime(0.2, ctx.currentTime, 0.25);
            s.stop(ctx.currentTime + 0.9);
          }
          b.srcs.clear(); // retired copies must not queue successors after a quick unfreeze
          ramp(b.gain.gain, 0, 0.22);
        } else {
          if (b.buf) loop(b, true);
          mixBed(name, b, 0.2);
        }
      }
    },
    prepareMusic,
    setMusic(on) {
      clearTimeout(pauseTimer);
      musicOn = on;
      if (on) {
        start();
        if (!muted && !document.hidden) playMusic();
      } else if (musicGain) {
        ramp(musicGain.gain, 0, 0.02);
        pauseTimer = window.setTimeout(() => track?.pause(), 120);
      }
    },
    get muted() { return muted; },
    get level() { return level; },
    setLevel(l) {
      const next = Math.min(1, Math.max(0, l));
      if (level === next) return;
      level = next;
      if (ctx && !muted) setOutput(gainFor());
      localStorage.setItem(`${storeKey}-level`, level.toFixed(3));
    },
    setMuted(m) {
      muted = m;
      if (ctx) {
        if (m) {
          setOutput(0);
          setTimeout(() => muted && suspend(), 20);
        } else {
          if (!document.hidden) resume();
          setOutput(gainFor());
        }
      }
      localStorage.setItem(storeKey, m ? "off" : "on");
    },
  };
}
