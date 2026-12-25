import { BLUE_N, blueNoise } from "./bluenoise";
import { createAquaGlass } from "./glass";
import type { AquaGlass } from "./glass";
import { scene } from "./scene";
import { atStart, cfg, needsReload, onSetting, resetSettings, SETTINGS, setSetting } from "./settings";
import type { Setting } from "./settings";
import { createSound } from "./sound";
import { stat, stats } from "./stats";
import type { StatKey } from "./stats";
import { forget, report, visitors, you } from "./swarm";
import { ZONE_ALIASES, ZONES } from "./zones";
import type { Visitor } from "./swarm";

type Point = [x: number, y: number];

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const rand = (a: number, b: number) => a + Math.random() * (b - a);
// a wait (ms) for something that comes `k` times as often as usual (a settings multiplier; 0 is off and is
// checked where it happens, so this just keeps the wait finite)
const often = (ms: number, k: number) => ms / Math.max(k, 0.05);

// ---------- saved state ----------
// The page picks up where it was left (saved in localStorage; see the end of this script): the sea clock and
// whether the sea is paused, a day/night flip, the weather, the windows (closed, dragged) and the fish, plants
// and food. Everything in the sea keys off the sea clock, so carrying it on makes the rest simply continue.
// Positions are kept as fractions of the page (x of its width; world y of its height, like the scene) so a
// different window size still lines up.
const STATE_KEY = "aqua-state";
interface SavedState {
  v: 1;
  sea: number;
  paused: boolean;
  flipped: { night: number; clockNight: boolean } | null;
  weather: { level: number; target: number; storm: boolean };
  windows: { closed: boolean; dx: number; dy: number }[];
  // x, y, vx, vy, facing, plumpness (null when the fish was never placed)
  fish: ([x: number, y: number, vx: number, vy: number, face: number, fed: number] | null)[];
  // baby fish: parent (index into the school), x, y, vx, vy, born (sea clock ms), bites, leaving (see Fry)
  fry?: [parent: number, x: number, y: number, vx: number, vy: number, born: number, ate: number, leaving: number][];
  plants: Plant[];
  pellets: Pellet[];
}
const saved = ((): SavedState | null => {
  try {
    const state = JSON.parse(localStorage.getItem(STATE_KEY) ?? "null") as SavedState | null;
    return state?.v === 1 ? state : null;
  } catch {
    return null;
  }
})();

// ---------- sound ----------
// CC0 recordings (/assets/sound, see CREDITS.md) plus a few synthesized voices, through ./sound:
// `ui` sounds sit on the glass, `air` ones above the water and `water` ones in the sea. Where the view is
// sets the mix (see the end of this script): the air muffles as you go under, the sea is muffled from above.
const clam = document.querySelector<HTMLButtonElement>("[data-clam]")!;
let musicOn = false;
const showMusic = (on: boolean) => {
  musicOn = on;
  clam.setAttribute("aria-pressed", String(on));
  clam.title = `${on ? "Pause" : "Play"} Underwater Theme — Cleyton Kauffman`;
};
const sound = createSound({
  base: "/assets/sound/",
  storeKey: "aqua-sound",
  volume: 0.55,
  level: 0.5, // where the volume slider starts
  // Per-take dB trims based on the loudest 400 ms (EBU R128), not just peak amplitude.
  // Close thunder stays a few dB stronger than the distant rolls.
  shots: {
    "splash-in": [-3, 1], "splash-out": [-6, -4, 3], flake: [0, -3, -3], bubbles: 5, "bubble-form": 1,
    pop: [0, -3], sand: 1, crunch: [0, -3, 1], drip: 4,
    "ui-tick-001": 1, "ui-tick-002": 1, "ui-select-001": 1, "ui-glass-001": 1, "ui-minimize-001": 1,
    "ui-maximize-001": 1, "ui-switch-002": 1, "ui-toggle-001": 1, "ui-toggle-002": 1,
  },
  later: { "bed-storm": { "thunder-far": 2, "thunder-near": [3, -5], "thunder-close": [-4, -9] } },
  beds: { "bed-under": "water", "bed-day": "air", "bed-night": "air", "bed-rain": "air", "bed-storm": "air" },
  music: {
    file: "underwater-theme.mp3",
    gain: 0.24,
    onError() {
      showMusic(false);
      clam.title = "Music couldn't play. Click to retry.";
    },
  },
});
// the element an event happened on (pointer and mouse events always target elements here)
const targetOf = (e: Event) => e.target as Element;
// hovering a link or button ticks softly; following a link drips
{
  let hovered: Element | null = null;
  window.addEventListener("pointerover", (e) => {
    if (e.pointerType !== "mouse") return;
    const el = targetOf(e).closest("a, button");
    if (el === hovered) return;
    hovered = el;
    if (el && !(el instanceof HTMLButtonElement && el.disabled)) sound?.play("ui-tick-002", { x: e.clientX, gain: 0.05, rate: rand(0.95, 1.08), gap: 60 });
  }, { passive: true });
  window.addEventListener("click", (e) => {
    if (targetOf(e).closest("a")) sound?.play("drip", { x: e.clientX, gain: 0.3 });
  });
}

// rotating name: depth and chrome face swap together so the extrusion never lags the letters
{
  const names = ["logix.wtf", "logixism", "logix.lol", "logix"];
  const word = document.querySelector<HTMLElement>("[data-word]")!;
  const layers = [...word.children];
  let i = 0;
  setInterval(async () => {
    i = (i + 1) % names.length;
    if (reduced) { for (const l of layers) l.textContent = names[i]; return; }
    const out = word.animate([{ opacity: 1, transform: "none", filter: "blur(0)" }, { opacity: 0, transform: "translateY(-.3em) scale(.92)", filter: "blur(6px)" }], { duration: 200, easing: "cubic-bezier(.4,0,1,1)", fill: "forwards" });
    await out.finished;
    for (const l of layers) l.textContent = names[i];
    out.cancel();
    word.animate([{ opacity: 0, transform: "translateY(.35em) scale(.92)", filter: "blur(6px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: 480, easing: "cubic-bezier(.16,1,.3,1)" });
  }, 2800);
}

// odometer: one drum per digit. Each strip is 0-9 plus a trailing 0, so 9 -> 0 keeps rolling
// forward onto the extra 0 and then snaps back to the first one.
const odo = document.querySelector<HTMLElement>("[data-odo]")!;
const DRUMS = 7, STEP = 100 / 11;
let count = Number(odo.dataset.odo);
const drums = Array.from({ length: DRUMS }, () => {
  const s = document.createElement("span"); const b = document.createElement("b");
  s.className = "drum";
  b.innerHTML = [..."01234567890"].map((d) => `<i>${d}</i>`).join("");
  s.append(b); odo.append(s);
  return { b, d: 0 };
});
const showCount = ({ stagger = 0, duration = "" }: { stagger?: number; duration?: string } = {}) => {
  const ds = String(count).padStart(DRUMS, "0").slice(-DRUMS);
  const odoX = odo.getBoundingClientRect().left, secs = parseFloat(duration) || 2.4; // .drum b's transition
  drums.forEach((dr, i) => {
    const next = Number(ds[i]);
    if (next === dr.d) return;
    const wrap = dr.d === 9 && next === 0;
    // the drum ratchets once per digit it rolls past, quick at first then slowing as the spring settles
    // (ticks spaced on an ease-out cubic over the first ~45% of the transition)
    const steps = (next - dr.d + 10) % 10;
    for (let k = 1; k <= steps; k++) {
      const delay = (stagger * i) / 1000 + secs * 0.45 * (1 - (1 - k / steps) ** (1 / 3));
      sound?.play("ui-tick-001", { x: odoX + 24 * i, gain: 0.14, rate: 1 + i * 0.04 + rand(-0.03, 0.03), delay, gap: 0 });
    }
    dr.d = next;
    const spin = () => {
      dr.b.style.transitionDuration = duration;
      dr.b.style.translate = `0 ${-(wrap ? 10 : next) * STEP}%`;
      if (!wrap) return;
      dr.b.addEventListener("transitionend", () => {
        if (dr.d !== 0) return;
        dr.b.style.transition = "none"; dr.b.style.translate = "0 0";
        void dr.b.offsetWidth; dr.b.style.transition = "";
      }, { once: true });
    };
    if (stagger) setTimeout(spin, i * stagger);
    else spin();
  });
  odo.setAttribute("aria-label", `${count.toLocaleString("en")} page views`);
};
document.querySelector<HTMLButtonElement>(".counter .ok")!.addEventListener("click", (e) => {
  count++;
  showCount({ duration: ".7s" });
  sound?.play("drip", { x: e.clientX, gain: 0.3 });
  sound?.play("ui-glass-001", { gain: 0.2, delay: 0.32 });
  // the server keeps the real count: once it answers, the odometer rolls on to it (a refused or failed
  // request just keeps the local count)
  fetch("/api/views", { method: "POST" })
    .then(async (res) => {
      if (!res.ok) return;
      const body: unknown = await res.json();
      if (typeof body !== "object" || body === null || !("views" in body) || typeof body.views !== "string") return;
      const views = Number(body.views);
      if (views === count) return;
      count = views;
      showCount({ duration: ".7s" });
    })
    .catch(() => {});
});

// scroll reveal
const io = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    io.unobserve(e.target);
    if (e.target === clam) {
      sound?.prepareMusic();
      continue;
    }
    e.target.classList.add("in");
    if (e.target.classList.contains("w-counter")) showCount({ stagger: 90 });
  }
}, { threshold: 0.15 });
document.querySelectorAll(".reveal").forEach((el) => io.observe(el));

// draggable windows (mouse only; touch keeps scrolling), back where they were dragged to before
let z = 1;
const draggable = (win: HTMLElement) => {
  const bar = win.querySelector<HTMLElement>(".xp-title")!;
  let start: { x: number; y: number; dx: number; dy: number } | null = null;
  bar.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse" || targetOf(e).closest(".xp-close")) return;
    const s = getComputedStyle(win);
    start = { x: e.clientX, y: e.clientY, dx: parseFloat(s.getPropertyValue("--dx")) || 0, dy: parseFloat(s.getPropertyValue("--dy")) || 0 };
    win.style.zIndex = String(++z); win.classList.add("dragging"); bar.setPointerCapture(e.pointerId);
    sound?.play("ui-select-001", { x: e.clientX, gain: 0.18 });
  });
  bar.addEventListener("pointermove", (e) => {
    if (!start) return;
    win.style.setProperty("--dx", `${start.dx + e.clientX - start.x}px`);
    win.style.setProperty("--dy", `${start.dy + e.clientY - start.y}px`);
  });
  const end = () => { start = null; win.classList.remove("dragging"); };
  bar.addEventListener("pointerup", end); bar.addEventListener("pointercancel", end);
};
document.querySelectorAll<HTMLElement>(".xp").forEach((win, i) => {
  const was = saved?.windows[i];
  if (was) {
    win.style.setProperty("--dx", `${was.dx}px`);
    win.style.setProperty("--dy", `${was.dy}px`);
  }
  draggable(win);
});

// Ordered dither for the XP windows: the background's 8×8 Bayer quantiser as an SVG filter, with the same
// threshold cells (3 css px unless the settings say otherwise). Colours are quantised per device pixel without
// pixelating, so text stays readable.
{
  const LEVELS = atStart.colours, CELL = atStart.pixel, n = LEVELS - 1;
  // same matrix as bayer8() in glass.ts
  const b2 = (x: number, y: number) => (y & 1 ? (x & 1 ? 0.25 : 0.75) : (x & 1 ? 0.5 : 0));
  let rects = "";
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const g = Math.round((b2(x, y) + b2(x >> 1, y >> 1) / 4 + b2(x >> 2, y >> 2) / 16) * 255);
    rects += `<rect x="${x}" y="${y}" width="1" height="1" fill="rgb(${g} ${g} ${g})"/>`;
  }
  const tile = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" shape-rendering="crispEdges">${rects}</svg>`)}`;
  const steps = Array.from({ length: LEVELS }, (_, k) => (k / n).toFixed(4)).join(" ");
  // floor(c*n + t)/n: bias by the threshold, then a discrete table with LEVELS bins over (c*n + t)/LEVELS.
  // The colour is quantised fully opaque and the source alpha (rounded corners) is restored at the end.
  // (The stylesheet takes the .dither-defs svg out of the layout.)
  // the filter for one threshold tile (`size` cells square): #dither with the Bayer matrix, #dither-blue
  // with the blue-noise map, which is only made if that filter is chosen
  const filter = (id: string, href: string, size: number) => `
      <filter id="${id}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
        <feImage href="${href}" x="0" y="0" width="${size * CELL}" height="${size * CELL}" preserveAspectRatio="none" result="cell"/>
        <feTile in="cell" result="bayer"/>
        <feColorMatrix in="SourceGraphic" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1" result="opaque"/>
        <feComposite in="opaque" in2="bayer" operator="arithmetic" k2="${n / LEVELS}" k3="${1 / LEVELS}" result="biased"/>
        <feComponentTransfer in="biased" result="quantised">
          <feFuncR type="discrete" tableValues="${steps}"/>
          <feFuncG type="discrete" tableValues="${steps}"/>
          <feFuncB type="discrete" tableValues="${steps}"/>
        </feComponentTransfer>
        <feComposite in="quantised" in2="SourceGraphic" operator="in"/>
      </filter>`;
  document.body.insertAdjacentHTML("beforeend", `<svg width="0" height="0" class="dither-defs" aria-hidden="true">${filter("dither", tile, 8)}</svg>`);
  // The windows follow the scene's filter (html[data-filter], see aqua.css): the Bayer dither for the dithered
  // ones, the blue-noise one for blue noise, none for the smooth ones.
  const NAMES = ["bayer", "blue", "clean", "palette", "crt", "halftone"];
  let blue = false;
  const follow = () => {
    document.documentElement.dataset.filter = NAMES[cfg.filter];
    if (cfg.filter === 1 && !blue) {
      blue = true;
      const c = document.createElement("canvas");
      c.width = c.height = BLUE_N;
      const img = c.getContext("2d")!.createImageData(BLUE_N, BLUE_N), noise = blueNoise();
      for (let i = 0; i < noise.length; i++) img.data.set([noise[i], noise[i], noise[i], 255], i * 4);
      c.getContext("2d")!.putImageData(img, 0, 0);
      document.querySelector(".dither-defs")!.insertAdjacentHTML("beforeend", filter("dither-blue", c.toDataURL(), BLUE_N));
    }
  };
  follow();
  onSetting((key) => { if (key === "filter") follow(); });
}

// cursor sparkle trail
if (!reduced) {
  const glyphs = ["✦", "✧", "⋆", "✦"], colors = ["#ffffff", "#bff6ff", "#ffd6f7", "#fff6b0"];
  let last = 0;
  window.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || !cfg.sparkles || performance.now() - last < 40) return;
    last = performance.now();
    const s = document.createElement("span");
    s.className = "spark"; s.textContent = glyphs[(Math.random() * glyphs.length) | 0];
    s.style.left = `${e.clientX - 6}px`; s.style.top = `${e.clientY - 8}px`; s.style.color = colors[(Math.random() * colors.length) | 0];
    document.body.append(s);
    s.animate([{ opacity: 1, transform: "scale(1) rotate(0)" }, { opacity: 0, transform: `translate(${(Math.random() - .5) * 30}px, ${20 + Math.random() * 30}px) scale(.3) rotate(${Math.random() * 180}deg)` }], { duration: 800, easing: "ease-out" }).finished.then(() => s.remove());
  }, { passive: true });
}

// ---------- background: Bliss sky, glossy hills, waterline, aquarium ----------
// (the shader is `scene`, in ./scene)

// How far down the scene the view is (0 = sky, 1 = sea floor): the scroll position, or during the
// screensaver a slow drift through the water (blended in and out; see the screensaver section).
const scrollProgress = () => scrollY / Math.max(1, document.documentElement.scrollHeight - innerHeight);
const progress = () => {
  const b = saverBlend(), p = scrollProgress();
  return b ? p + (saverView() - p) * b : p;
};
const camera = () => progress() * innerHeight * 0.95;
const waterline = () => innerHeight * 0.86 - camera();
// the sea floor at x, in world px (mirrors floorY in the shader)
const floorAt = (x: number) => innerHeight * 1.84 + Math.sin(x * 0.008) * 14 + Math.sin(x * 0.03) * 4;
const smooth = (a: number, b: number, x: number) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };

// ---------- sea clock ----------
// Everything in the sea (fish, food, plants, splashes, day and night, sinking window bubbles) runs on this
// clock, which skips the time the sea spent frozen by the media player's pause button.
let seaFrozenAt: number | null = null, seaLost = saved ? performance.now() - saved.sea : 0;
const seaNow = () => (seaFrozenAt ?? performance.now()) - seaLost;

// ---------- screensaver ----------
// After a minute without input (cfg.screensaver s; 0: never) the page fades away, the cursor hides and the
// view drifts slowly through the aquarium, from just under the surface down to the sea floor and back. Any
// input brings it all back; the click that wakes it does nothing else. Skipped with reduced motion.
interface Saver {
  on: boolean;
  // the blend eases from `from` to `to`, starting at `edge` (performance.now ms)
  from: number;
  to: number;
  edge: number;
}
const SAVER_FADE = 3000;
const saver: Saver = { on: false, from: 0, to: 0, edge: -Infinity };
// 0..1, eased over SAVER_FADE from wherever it was when it last switched
const saverBlend = () => saver.from + (saver.to - saver.from) * smooth(0, 1, (performance.now() - saver.edge) / SAVER_FADE);
const saverView = () => 0.55 - 0.3 * Math.cos((seaNow() / 1000) * 0.05);
if (!reduced) {
  let idle: ReturnType<typeof setTimeout> | undefined, at: Point | null = null, swallow = false;
  const set = (on: boolean) => {
    if (on === saver.on) return;
    Object.assign(saver, { on, from: saverBlend(), to: on ? 1 : 0, edge: performance.now() });
    document.documentElement.classList.toggle("screensaver", on);
  };
  const awake = () => {
    set(false);
    clearTimeout(idle);
    if (cfg.screensaver) idle = setTimeout(() => set(true), cfg.screensaver * 1000);
  };
  window.addEventListener("pointermove", (e) => {
    // a still mouse can report tiny moves; it has to really move to wake the page
    if (saver.on && at && Math.hypot(e.clientX - at[0], e.clientY - at[1]) < 4) return;
    at = [e.clientX, e.clientY];
    awake();
  }, { passive: true });
  window.addEventListener("pointerdown", (e) => {
    if (saver.on) {
      e.stopPropagation();
      e.preventDefault();
      swallow = true;
    }
    awake();
  }, { capture: true });
  window.addEventListener("click", (e) => {
    if (!swallow) return;
    swallow = false;
    e.stopPropagation();
    e.preventDefault();
  }, { capture: true });
  for (const type of ["keydown", "wheel", "touchstart", "scroll"]) window.addEventListener(type, awake, { passive: true, capture: true });
  awake();
}

// ---------- day and night ----------
// The sky follows the real sun where the visitor is: day while it's more than 6° up, the sunset (into the
// night's moon, stars, aurora and glowing plankton) as it goes from 6° up to 8° below the horizon, and the
// same backwards at dawn, so the page's sun meets the hills when the real one sets. Where is the visitor's time
// zone's own place (./zones, from the tz database: Europe/Kyiv is Kyiv), so no location is asked for. A zone
// not in there gets a guess from its offsets: the longitude its standard offset is the solar time of, and a
// latitude from its daylight saving (summer time in July: the north, 45°N; in January: the south, 35°S;
// none: mostly lower latitudes, 30°N). Clicking the sun or moon flips it; that holds until the real sun next
// rises or sets, then the sky follows it again. `night` (0 day … 1 night) eases toward its target and drives
// the shader's u_night.
// the visitor's time zone by its tz database name (an old alias like Europe/Kiev is its zone, Europe/Kyiv)
const ZONE = (() => {
  const named = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return ZONE_ALIASES.split("|").find((a) => a.startsWith(`${named}>`))?.split(">")[1] ?? named;
})();
const SKY_AT = (() => {
  const cut = ZONE.indexOf("/"), region = cut > 0 ? ZONES.split(";").find((r) => r.startsWith(`${ZONE.slice(0, cut)}:`)) : undefined;
  const place = region?.slice(cut + 1).split(",").find((z) => z.startsWith(`${ZONE.slice(cut + 1)} `));
  if (place) {
    const [, lat, lon] = place.split(" ");
    return { lat: Number(lat), lon: Number(lon) };
  }
  // minutes behind UTC, in winter and summer
  const year = new Date().getFullYear(), jan = new Date(year, 0, 1).getTimezoneOffset(), jul = new Date(year, 6, 1).getTimezoneOffset();
  return { lat: jul < jan ? 45 : jan < jul ? -35 : 30, lon: (-Math.max(jan, jul) / 60) * 15 };
})();
// the sun's elevation (degrees) at `at` (ms) seen from lat, lon (a low-precision solar position, good to a
// fraction of a degree)
const sunElevation = (at: number, lat: number, lon: number) => {
  const rad = Math.PI / 180, d = at / 86_400_000 - 10_957.5; // days from J2000
  const g = (357.529 + 0.98560028 * d) * rad, q = 280.459 + 0.98564736 * d;
  const ecl = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad, tilt = (23.439 - 0.00000036 * d) * rad;
  const dec = Math.asin(Math.sin(tilt) * Math.sin(ecl)), ra = Math.atan2(Math.cos(tilt) * Math.sin(ecl), Math.cos(ecl));
  const hour = (18.697374558 + 24.06570982441908 * d) * 15 * rad + lon * rad - ra;
  return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(hour)) / rad;
};
const clockNight = () => Math.min(1, Math.max(0, (6 - sunElevation(Date.now(), SKY_AT.lat, SKY_AT.lon)) / 14));
// a click's choice, and which side of the day the real sky was on then
let flipped: { night: number; clockNight: boolean } | null = saved?.flipped ?? null;
const nightTarget = () => {
  const clock = clockNight();
  if (flipped && clock >= 0.5 !== flipped.clockNight) flipped = null;
  return flipped ? flipped.night : clock;
};
let night = nightTarget(), nightClock = seaNow();
const nightLevel = () => {
  const now = seaNow(), step = (now - nightClock) / 3500, target = nightTarget();
  nightClock = now;
  night = target > night ? Math.min(target, night + step) : Math.max(target, night - step);
  return night;
};
// the sun or moon, whichever is up, in screen px, with how near counts as on it (mirrors the shader: sun
// radius 58, moon 46)
const skyBody = () => {
  const V = innerHeight, x = innerWidth * 0.84, cam = camera();
  return night < 0.5
    ? { x, y: V * (0.1 + 0.55 * smooth(0, 0.55, night)) - cam, r: 70 }
    : { x, y: V * (0.65 - 0.53 * smooth(0.45, 1, night)) - cam, r: 58 };
};
const onSkyBody = (x: number, y: number) => { const b = skyBody(); return Math.hypot(x - b.x, y - b.y) < b.r && y < waterline(); };

// ---------- weather ----------
// Every few minutes clouds roll in and it rains for a minute or two (a third of the time a thunderstorm),
// then clears. `weather.level` (0 clear .. 1 storm) eases toward its target like day and night do and drives
// the shader's u_rain, the rain, and the rain sounds. Rain falls in world coordinates and lands on the
// surface with a ring (and now and then a ripple underwater); in a storm, lightning flashes in the clouds,
// sometimes as a bolt, and thunder follows after a delay that grows with distance. Flashes stay soft and at
// least 5 s apart; with reduced motion there is no lightning or falling rain, only the overcast and the
// rain's sound. ?rain starts a storm right away.
interface Weather {
  level: number;
  target: number;
  storm: boolean;
  // when `level` last eased (sea clock ms)
  clock: number;
}
// a falling raindrop (world px, px/s)
interface Raindrop { x: number; y: number; vx: number; vy: number }
// a ring where a raindrop landed (world x, sea clock ms)
interface Ring { x: number; t0: number }
// a lightning flash (sea clock ms); pts are the bolt's lines (world px) when it struck within sight
interface Bolt { t0: number; peak: number; pts: Point[][] | null }
const weather: Weather = { level: 0, target: 0, storm: false, clock: seaNow() };
const rainLevel = () => {
  const now = seaNow(), step = (now - weather.clock) / 10000; // clouds roll in over ~10s
  weather.clock = now;
  weather.level = weather.target > weather.level ? Math.min(weather.target, weather.level + step) : Math.max(weather.target, weather.level - step);
  return weather.level;
};
{
  const forced = new URLSearchParams(location.search).has("rain");
  const clearIn = (wait: number) => setTimeout(() => {
    weather.target = 0;
    weather.storm = false;
    cycle(often(rand(120, 300) * 1000, cfg.rain));
  }, wait);
  const cycle = (wait: number) => setTimeout(() => {
    // (with rain turned off in the settings, it looks again later)
    if (!forced && !cfg.rain) { cycle(30000); return; }
    weather.storm = forced || Math.random() < cfg.stormChance / 100;
    weather.target = weather.storm ? 1 : rand(0.45, 0.75);
    clearIn(rand(50, 110) * 1000);
  }, wait);
  // a shower still falling when the page was left goes on for a while
  if (!forced && saved && saved.weather.target > 0) {
    Object.assign(weather, saved.weather);
    clearIn(rand(20, 60) * 1000);
  } else {
    if (saved) weather.level = saved.weather.level;
    cycle(forced ? 300 : often(rand(40, 80) * 1000, cfg.rain));
  }
}
// When rain heavier than 0.6 clears in the daytime a rainbow fades in over the hills, stays a while and fades
// over cfg.rainbowSec; it goes sooner if the rain comes back or night falls. ?rainbow shows one right away.
let rainbowArmed = false, rainbowAt = new URLSearchParams(location.search).has("rainbow") ? seaNow() : -Infinity;
const rainbowLevel = () => {
  const now = seaNow(), R = weather.level;
  if (R > 0.6) rainbowArmed = true;
  else if (rainbowArmed && R < 0.25 && night < 0.35) {
    rainbowArmed = false;
    rainbowAt = now;
  }
  const a = (now - rainbowAt) / (cfg.rainbowSec * 1000);
  if (a < 0 || a > 1) return 0;
  // in over the first tenth, out over the last quarter
  return smooth(0, 0.1, a) * (1 - smooth(0.75, 1, a)) * (1 - smooth(0.25, 0.5, R)) * (1 - smooth(0.3, 0.5, night));
};
// night for the CSS (the display picture's frame glows at night)
{
  const root = document.documentElement.style;
  let n0 = -1;
  setInterval(() => {
    if (Math.abs(night - n0) > 0.01) root.setProperty("--night", (n0 = night).toFixed(2));
  }, 150);
}
const raindrops: Raindrop[] = [], rings: Ring[] = [];
let rainCarry = 0, plinkAt = 0, boltAt = 0, bolt: Bolt | null = null;
// The water surface at world x (world y), as the scene shader draws it (WL0 there: its swell and chop on the
// scene's clock, rougher in the rain), less the dips a splash makes, which only the GPU's ripple field knows.
// Rain and flakes land on it.
const surfaceAt = (x: number) => {
  const t = glass?.time() ?? 0, R = weather.level;
  const swell = Math.sin(x * 0.006 + t * 0.7) * 6 + Math.sin(x * 0.017 - t * 1.1) * 3 + Math.sin(x * 0.041 + t * 2.3) * 1.2;
  const chop = (Math.sin(x * 0.023 - t * 1.7) + 0.6 * Math.sin(x * 0.053 + t * 2.9)) * (1.5 + 3.5 * R);
  return innerHeight * 0.86 + swell * (1 + 0.5 * R) + chop;
};
// a bolt's light: a bright flick and a second, weaker one, fading in a fraction of a second
const flashLevel = () => {
  if (!bolt) return 0;
  const a = (seaNow() - bolt.t0) / 1000;
  if (a > 1.2) return 0;
  return bolt.peak * (Math.exp(-a / 0.08) + (a > 0.17 ? 0.7 * Math.exp(-(a - 0.17) / 0.12) : 0));
};
const strike = (now: number, W: number, V: number) => {
  // how far: close strikes are bright with a sharp crack right after; far ones only light the clouds and
  // rumble in seconds later
  const far = Math.random(), x = rand(0.08, 0.92) * W;
  bolt = { t0: now, peak: 0.6 * (1 - 0.55 * far), pts: null };
  if (far < 0.6) {
    // a jagged bolt from the clouds to the hills, with one fork (world y)
    const pts: Point[] = [[x, V * 0.06]], end = V * rand(0.5, 0.58);
    let bx = x;
    for (let y = V * 0.06; y < end;) {
      y = Math.min(end, y + rand(14, 34));
      bx += rand(-22, 22);
      pts.push([bx, y]);
    }
    const at = pts[(pts.length * rand(0.3, 0.6)) | 0], fork = [at], side = Math.random() < 0.5 ? -1 : 1;
    for (let i = 0, fx = at[0], fy = at[1]; i < 4; i++) fork.push([(fx += side * rand(6, 26)), (fy += rand(14, 26))]);
    bolt.pts = [pts, fork];
  }
  const kind = far < 0.25 ? "thunder-close" : far < 0.6 ? "thunder-near" : "thunder-far";
  sound?.play(kind, { x, gain: 0.75 - 0.35 * far, rate: rand(0.9, 1.05), bus: "air", wet: 0.2 + 0.3 * far, delay: 0.15 + far * 3.5, gap: 0 });
};
const drawWeather = (ctx: CanvasRenderingContext2D, now: number, dt: number, cam: number, V: number, W: number) => {
  const R = weather.level, S = V * 0.86, wl = S - cam;
  if (reduced || wl < -40) { raindrops.length = rings.length = 0; return; }
  // new drops across the top of the view (and a bit to the right, since the wind blows them left)
  rainCarry += dt * R * 300 * (W / 1400);
  for (; rainCarry >= 1; rainCarry--) {
    const vy = rand(850, 1150);
    raindrops.push({ x: rand(-20, W + 220), y: cam - rand(0, 80), vy, vx: -vy * 0.2 });
  }
  ctx.lineWidth = 3;
  ctx.strokeStyle = `rgb(215 232 255 / ${((0.3 + 0.25 * R) * (1 - 0.35 * night)).toFixed(3)})`;
  ctx.beginPath();
  for (let i = raindrops.length - 1; i >= 0; i--) {
    const d = raindrops[i];
    d.x += d.vx * dt;
    d.y += d.vy * dt;
    // (only the drops low enough to be near the water look up where its surface is)
    if (d.y >= S - 40 && d.y >= surfaceAt(d.x)) {
      // into the sea: a ring on the surface, now and then a ripple below and a tiny high plink (the bubble a
      // raindrop traps is what rain on water sounds like)
      raindrops.splice(i, 1);
      if (d.x < -10 || d.x > W + 10) continue;
      if (rings.length < 160) rings.push({ x: d.x, t0: now });
      if (Math.random() < 0.08) glass!.ripple(d.x, surfaceAt(d.x) - cam + 8, 0.12);
      if (now > plinkAt) {
        plinkAt = now + rand(240, 650);
        sound?.bubble({ x: d.x, f: rand(2200, 5200), gain: 0.03 * R, bus: "air" });
      }
      continue;
    }
    ctx.moveTo(d.x, d.y - cam);
    ctx.lineTo(d.x - d.vx * 0.022, d.y - cam - d.vy * 0.022);
  }
  ctx.stroke();
  // rings: flattened by perspective, widening and fading over 0.6s, riding the surface where they fell; drawn
  // in 5 fade steps, one stroke each
  while (rings.length && now - rings[0].t0 >= 600) rings.shift();
  ctx.lineWidth = 2;
  for (let step = 0; step < 5; step++) {
    ctx.strokeStyle = `rgb(235 248 255 / ${(0.55 * (1 - (step + 0.5) / 5)).toFixed(3)})`;
    ctx.beginPath();
    for (const r of rings) {
      const a = (now - r.t0) / 600;
      if (((a * 5) | 0) !== step) continue;
      const rx = 3 + a * 22, ry = surfaceAt(r.x) - cam + 3;
      ctx.moveTo(r.x + rx, ry);
      ctx.ellipse(r.x, ry, rx, rx * 0.28, 0, 0, Math.PI * 2);
    }
    ctx.stroke();
  }
  // lightning, in a storm while the sky is in view
  if (weather.storm && R > 0.75 && wl > 60 && seaFrozenAt === null && now > boltAt) {
    if (boltAt) strike(now, W, V);
    boltAt = now + rand(5000, 16000);
  }
  if (bolt?.pts && now - bolt.t0 < 260) {
    const fade = 1 - (now - bolt.t0) / 260;
    ctx.lineCap = ctx.lineJoin = "round";
    for (const [w, a] of [[10, 0.25], [3, 0.95]]) {
      ctx.lineWidth = w;
      ctx.strokeStyle = `rgb(238 244 255 / ${(a * fade).toFixed(3)})`;
      ctx.beginPath();
      for (const line of bolt.pts) line.forEach(([x, y], i) => (i ? ctx.lineTo(x, y - cam) : ctx.moveTo(x, y - cam)));
      ctx.stroke();
    }
  }
};

// ---------- fish ----------
// Kenney fish sprites (CC0, see /assets/fish/CREDITS.md), drawn into the scene's sprite layer so they are
// pixelated and dithered together with the water. All sprites face right.
const FISH = Object.fromEntries(["orange", "yellow", "red", "pink", "green", "brown", "grey"].map((name): [string, HTMLImageElement] => {
  const img = new Image();
  img.src = `/assets/fish/${name}.png`;
  return [name, img];
}));
// how a fish of the school looks and where it swims
interface FishSpec {
  src: string;
  w: number;
  speed: number;
  depth: number;
  phase: number;
  alpha?: number;
}
// A leap (see leapStep): queued with its direction, distance D, height H above the surface and start time
// (sea clock ms; an aimed leap also sets its duration T). Taking off fixes x0 and d0 and, if unset, T.
interface Leap {
  dir: number;
  D: number;
  H: number;
  T?: number;
  start: number;
  above: boolean;
  x0?: number;
  d0?: number;
}
interface Fish extends FishSpec {
  img: HTMLImageElement;
  wig: number;
  x: number | null;
  y: number;
  vx: number;
  vy: number;
  face: number;
  beat: number;
  plant: Plant | null;
  full: number;
  leap: Leap | null;
  // whether it was darting off from the pointer last frame
  spooked?: boolean;
  // feeding plumps a fish up: fed is how much bigger it is getting (0..cfg.plump %, wearing off), size its
  // width now (px; w is its normal width)
  fed: number;
  size: number;
  // after a gulp it swims on the way it came at the food (along awayX, awayY until awayUntil) and leaves
  // food alone until chew (sea clock ms)
  awayX: number;
  awayY: number;
  awayUntil: number;
  chew: number;
  // when it can next have a brood of fry (sea clock ms; see brood)
  brood: number;
}
// each bite of food makes a fish 12% bigger, up to cfg.plump (60%); that wears off with a 45 s time constant
const FED_STEP = 0.12, FED_TAU = 45;
// a fish that grabs food darts on with it (px/s, for AWAY_MS), then comes back for more after its chew
const AWAY_SPEED = 130, AWAY_MS = 800, CHEW_MIN = 1800, CHEW_MAX = 2800;
// (dx, dy) is the way it was going when it grabbed the food; mostly level, so it veers off rather than dives
const gulp = (f: Fish, now: number, dx: number, dy: number) => {
  stat("fishFed");
  f.fed = Math.min(cfg.plump / 100, f.fed + FED_STEP);
  // a well-fed fish may have a brood (not mid-leap: fry are born in the water)
  if (f.fed >= BROOD_FED && now >= f.brood && !f.leap && Math.random() < 0.5) brood(f, now);
  const d = Math.hypot(dx, dy * 0.5) || 1;
  f.awayX = dx / d;
  f.awayY = (dy * 0.5) / d;
  f.awayUntil = now + AWAY_MS;
  f.chew = now + rand(CHEW_MIN, CHEW_MAX);
};
// a fish that has been placed (it has an x)
type PlacedFish = Fish & { x: number };
// The school lives in the shader's world coordinates, so it stays below the waterline while scrolling.
const SCHOOL = [
  { src: "orange", w: 44, speed: 48, depth: .1, phase: .1 },
  { src: "orange", w: 38, speed: 48, depth: .14, phase: .135 },
  { src: "orange", w: 34, speed: 48, depth: .07, phase: .16 },
  { src: "yellow", w: 50, speed: -34, depth: .3, phase: .55 },
  { src: "red", w: 46, speed: 26, depth: .45, phase: .3 },
  { src: "pink", w: 32, speed: -44, depth: .58, phase: .8 },
  { src: "pink", w: 28, speed: -44, depth: .62, phase: .83, alpha: .7 },
  { src: "green", w: 44, speed: 30, depth: .7, phase: .05 },
  { src: "brown", w: 40, speed: -14, depth: .82, phase: .65 },
  { src: "grey", w: 48, speed: 36, depth: .38, phase: .9, alpha: .7 },
].map((f: FishSpec, i): Fish => ({
  ...f, img: FISH[f.src], wig: 0.5 + (i % 4) * 0.12,
  // steered state: position (x screen, y world px; set on the first frame), velocity, facing (±1), tail-beat phase
  x: null, y: 0, vx: 0, vy: 0, face: Math.sign(f.speed), beat: f.phase * 20,
  // grazing: the plant it's heading for, and when it's hungry again (performance.now ms)
  plant: null, full: 0,
  // a leap in progress or queued (see leapStep), else null
  leap: null,
  fed: 0, size: f.w,
  awayX: 0, awayY: 0, awayUntil: 0, chew: 0, brood: 0,
}));
// how fast the sea's swimmers go: slow with reduced motion, times the settings' fish speed
let speedScale = (reduced ? 0.2 : 1) * cfg.fishSpeed;
onSetting((key) => { if (key === "fishSpeed") speedScale = (reduced ? 0.2 : 1) * cfg.fishSpeed; });
const WIGGLE = reduced ? 0 : (4 * Math.PI) / 180; // tail swing, ±4°
const GRAVITY = 900; // px/s², splash droplets
// a splash droplet: thrown from (x, y) (screen px) at t0 (sea clock ms) with velocity (vx, vy), radius r,
// gone after T s
interface SplashDrop { x: number; y: number; t0: number; vx: number; vy: number; r: number; T: number }
const drops: SplashDrop[] = [];

// Interaction: fish scatter from the pointer, and clicking drops food that nearby fish swim over to eat.
// In the water a click drops one pellet (plus the bubbles); above it, it sprinkles a pinch of flakes that
// fall in. Pellets live in world coordinates, so they scroll with the water.
const FLEE_R = 120, FOOD_R = 380;
// A tub of flake food: mostly warm, some spirulina green and yellow, the odd fancy colour (weights sum to 1)
const FOOD_COLORS: [color: string, weight: number][] = [
  ["#e07a2a", .28], ["#b8642c", .16], ["#d6402c", .16], ["#f0b43a", .1], ["#6fa83a", .12],
  ["#8a5a32", .08], ["#ff6fb4", .04], ["#9a6cf0", .03], ["#3fa6ff", .03],
];
const foodColor = () => {
  let r = Math.random();
  for (const [c, w] of FOOD_COLORS) if ((r -= w) < 0) return c;
  return FOOD_COLORS[0][0];
};
// a pellet or flake (world px): in the air (falling with velocity vx, vy), sinking in the water (wobbling on
// phase ph) or, from landed (sea clock ms), lying on the sand. It lasts until it's eaten, has lain there
// cfg.foodRest s, or is the oldest when cfg.food are out.
interface Pellet { x: number; y: number; air: boolean; vx: number; vy: number; ph: number; color: string; landed: number | null }
// how long food lies on the sand for the fish to find, the last FADE_MS of it dissolving away
const FADE_MS = 1000;
const pellets: Pellet[] = [];
let pointer: { x: number; y: number } | null = null;
window.addEventListener("pointermove", (e) => { pointer = { x: e.clientX, y: e.clientY }; }, { passive: true });
document.documentElement.addEventListener("pointerleave", () => { pointer = null; });
// a finger only scares fish while it is down
window.addEventListener("pointerup", (e) => { if (e.pointerType !== "mouse") pointer = null; });
const dropFood = (x: number, y: number, air: boolean, vx = 0, vy = 0) => {
  // (the oldest goes when there's too much: it counts as gone to waste)
  while (pellets.length >= cfg.food) { pellets.shift(); stat("dissolved"); }
  stat("flakes");
  pellets.push({ x, y: y + camera(), air, vx, vy, ph: rand(0, 6.3), color: foodColor(), landed: null });
};
// ---------- plants ----------
// Clicking the sand plants something colourful that grows in and sways. The sea floor comfortably holds
// cfg.plantRoom plants: fish nibble those now and then, but a bite never takes more than they can regrow.
// Plant past that and the fish eat the excess (the newest plants first) down to nothing, sooner and harder
// the more crowded it is. At cfg.maxPlants the sand takes no more until the fish have cleared some.
type PlantKind = "kelp" | "coral" | "anemone" | "grass";
// kelp: ribbons offset dx from the root, h tall and w wide, swaying on phase ph
interface KelpBlade { dx: number; h: number; w: number; ph: number }
// grass: blades offset dx from the root, h tall, leaning by lean, swaying on phase ph
interface GrassBlade { dx: number; h: number; lean: number; ph: number }
// coral: segments [x1, y1, x2, y2, width, isTip] (see growCoral)
type CoralSegment = [x1: number, y1: number, x2: number, y2: number, w: number, tip: boolean];
// anemone: tentacles at angle a, len long, swaying on phase ph
interface Tentacle { a: number; len: number; ph: number }
// x is world px; born is when it was planted (sea clock ms); size (0..1) is how much is left uneaten
interface PlantBase { main: string; light: string; x: number; born: number; size: number; h: number }
type Plant = PlantBase & (
  | { kind: "kelp"; parts: KelpBlade[] }
  | { kind: "grass"; parts: GrassBlade[] }
  | { kind: "coral"; parts: CoralSegment[] }
  | { kind: "anemone"; parts: Tentacle[] }
);
// a crumb from a bitten plant or a snapped-up flake (world px, sea clock ms; life in s)
interface Crumb { x: number; y: number; color: string; vx: number; vy: number; t0: number; life: number }
const NIBBLE_FLOOR = 0.4, REGROW = 0.04; // regrow: size per second
const PLANT_COLORS: Record<PlantKind, [body: string, highlight: string][]> = { // [body, highlight]
  kelp: [["#2fd36b", "#9dffb8"], ["#1fc7a6", "#9ffff0"], ["#ff5fa8", "#ffc2de"], ["#a86bff", "#dcc4ff"], ["#ffb02e", "#ffe2a0"]],
  coral: [["#ff5f6d", "#ffb3ba"], ["#ff9a3c", "#ffd3a8"], ["#ff6fd8", "#ffc4f0"], ["#9b6bff", "#d6c2ff"], ["#3fd6ff", "#b8f1ff"]],
  anemone: [["#ff7ad9", "#fff0fa"], ["#7dffb2", "#f0fff6"], ["#ffd84a", "#fffbe0"], ["#6fd3ff", "#effaff"]],
  grass: [["#6be36b", "#c8ffc8"], ["#36c9a0", "#b8ffe9"], ["#c6f04a", "#f2ffc4"], ["#ff8ad6", "#ffd6f1"]],
};
const plants: Plant[] = [], bits: Crumb[] = [];
const pick = <T>(list: readonly T[]): T => list[(Math.random() * list.length) | 0];
// how loud something at world y is: full on screen, fading to 15% a screen away (still heard, muffled)
const heard = (wy: number) => {
  const y = wy - camera(), V = innerHeight;
  return 1 - 0.85 * smooth(0, V * 0.6, Math.max(-y, y - V));
};
// Shapes stay chunky (≥ 2 scene pixels wide) so they survive the 3px pixelation.
// branching coral: segments [x1, y1, x2, y2, width, isTip] growing up from (x, y)
const growCoral = (out: CoralSegment[], x: number, y: number, ang: number, len: number, w: number, depth: number): void => {
  const x2 = x + Math.sin(ang) * len, y2 = y - Math.cos(ang) * len;
  out.push([x, y, x2, y2, w, depth === 0]);
  if (depth > 0) for (let i = Math.random() < 0.3 ? 3 : 2; i > 0; i--) growCoral(out, x2, y2, ang + rand(-0.7, 0.7), len * rand(0.6, 0.8), w * 0.7, depth - 1);
};
// a plant sounds as it blooms: a muffled sand thump, a bubble and a glass arpeggio in C major pentatonic,
// lowest for kelp, highest for grass
const PLANT_NOTES: Record<PlantKind, number[]> = { kelp: [392, 523.3, 587.3], coral: [523.3, 659.3, 784], anemone: [659.3, 784, 1046.5], grass: [784, 1046.5, 1174.7] };
const plantAt = (x: number) => {
  if (plants.length >= cfg.maxPlants) {
    // the sand takes no more: just a dull thump
    sound?.play("sand", { x, gain: 0.35, rate: 0.75, bus: "water" });
    return;
  }
  const kind = pick<PlantKind>(["kelp", "kelp", "coral", "coral", "anemone", "grass"]);
  const [main, light] = pick(PLANT_COLORS[kind]);
  const born = seaNow();
  let p: Plant;
  if (kind === "kelp") {
    const h = rand(90, 170), parts: KelpBlade[] = [];
    for (let i = 1 + ((Math.random() * 3) | 0); i > 0; i--) parts.push({ dx: rand(-10, 10), h: h * rand(0.7, 1), w: rand(10, 16), ph: rand(0, 6.3) });
    p = { kind, main, light, x, born, size: 1, h, parts };
  } else if (kind === "grass") {
    const h = rand(40, 75), parts: GrassBlade[] = [];
    for (let i = 5 + ((Math.random() * 4) | 0); i > 0; i--) parts.push({ dx: rand(-14, 14), h: h * rand(0.6, 1), lean: rand(-0.4, 0.4), ph: rand(0, 6.3) });
    p = { kind, main, light, x, born, size: 1, h, parts };
  } else if (kind === "coral") {
    const h = rand(55, 95), parts: CoralSegment[] = [];
    growCoral(parts, 0, 0, rand(-0.15, 0.15), h * 0.42, 12, 3);
    p = { kind, main, light, x, born, size: 1, h, parts };
  } else {
    const h = rand(36, 54), parts: Tentacle[] = [];
    const n = 9 + ((Math.random() * 5) | 0);
    for (let i = 0; i < n; i++) parts.push({ a: -1.1 + (2.2 * i) / (n - 1), len: h * rand(0.7, 1), ph: rand(0, 6.3) });
    p = { kind, main, light, x, born, size: 1, h, parts };
  }
  plants.push(p);
  stat("plants");
  sound?.play("sand", { x, gain: 0.5, rate: rand(0.9, 1.1), bus: "water" });
  sound?.bubble({ x, f: rand(350, 450), gain: 0.1, delay: 0.05 });
  sound?.chime(PLANT_NOTES[kind], { x, gain: 0.05, gap: 0.07, bus: "water", wet: 0.45, decay: 1.2, delay: 0.08 });
};
// A click on a plant pulls it up: a puff of sand, and it floats up and away, tumbling a little and fading over
// PULL_MS. (A fish on its way to graze on it just finds it gone.) The desktop menu's "Clear all plants" pulls
// every one, a few at a time.
interface Pulled { p: Plant; t0: number; spin: number }
const pulled: Pulled[] = [];
const PULL_MS = 1400;
// the plant under (x, y) (screen px), if any: above the sand within its height, and within a few px of its stem
// (wider for a bushy one); the nearest by its stem
const plantUnder = (x: number, y: number) => {
  const now = seaNow(), wy = y + camera();
  let best: Plant | null = null, near = Infinity;
  for (const p of plants) {
    const base = floorAt(p.x), h = p.h * plantScale(p, now), d = Math.abs(x - p.x);
    if (d < Math.max(12, h * 0.3) && wy < base + 6 && wy > base - h && d < near) { best = p; near = d; }
  }
  return best;
};
const pullUp = (p: Plant, delay = 0) => {
  plants.splice(plants.indexOf(p), 1);
  pulled.push({ p, t0: seaNow() + delay, spin: rand(-1, 1) });
  stat("pulled");
  const base = floorAt(p.x);
  setTimeout(() => {
    crumbs(p.x, base - 2, "#e2cf98", 8);
    sound?.play("sand", { x: p.x, gain: 0.4, rate: rand(1.25, 1.45), bus: "water" });
    sound?.bubble({ x: p.x, f: rand(500, 700), gain: 0.07 });
  }, delay);
};
// a click on a plant
const pullAt = (x: number, y: number) => {
  const p = plantUnder(x, y);
  if (p) pullUp(p);
  return !!p;
};
// pops in over 1.2s with a little overshoot, then shrinks as it's eaten
const plantScale = (p: Plant, now: number) => {
  const k = Math.min(1, (now - p.born) / 1200) - 1;
  return (1 + 2.4 * k ** 3 + 1.4 * k ** 2) * (0.3 + 0.7 * p.size);
};
// where a fish bites (world px): a bit over halfway up
const biteSpot = (p: Plant, now: number): Point => [p.x, floorAt(p.x) + 3 - p.h * plantScale(p, now) * 0.6];
const crumbs = (x: number, y: number, color: string, n: number) => {
  for (let i = 0; i < n; i++) bits.push({ x, y, color, vx: rand(-30, 30), vy: rand(-30, 10), t0: seaNow(), life: rand(0.6, 1.2) });
};

// (alpha: how solid it's drawn, for one floating away)
const drawPlant = (ctx: CanvasRenderingContext2D, p: Plant, t: number, now: number, cam: number, alpha = 1) => {
  const s = plantScale(p, now);
  if (s <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(p.x, floorAt(p.x) - cam + 3);
  ctx.scale(s, s);
  if (night > 0.05) {
    // at night plants glow softly in their highlight colour, like the fish
    const r = p.h * 0.75, cy = -p.h * 0.45, glow = ctx.createRadialGradient(0, cy, 0, 0, cy, r);
    glow.addColorStop(0, p.light);
    glow.addColorStop(1, `${p.light}00`);
    ctx.globalAlpha = alpha * 0.4 * smooth(0.3, 0.85, night);
    ctx.fillStyle = glow;
    ctx.fillRect(-r, cy - r, 2 * r, 2 * r);
    ctx.globalAlpha = alpha;
  }
  ctx.lineCap = ctx.lineJoin = "round";
  if (p.kind === "kelp") {
    // ribbons that sway more toward the tip, with a rippling edge and a light midrib
    for (const b of p.parts) {
      const N = 10, mid: Point[] = [], halves: number[] = [];
      for (let i = 0; i <= N; i++) {
        const k = i / N;
        mid.push([b.dx + Math.sin(t * 1.1 + b.ph + k * 2.2) * k ** 1.4 * 12, -k * b.h]);
        halves.push((b.w * (1 - k * 0.6) * (0.8 + 0.2 * Math.sin(k * 14 + t * 2 + b.ph))) / 2);
      }
      ctx.fillStyle = p.main;
      ctx.beginPath();
      mid.forEach(([x, y], i) => ctx.lineTo(x - halves[i], y));
      for (let i = N; i >= 0; i--) ctx.lineTo(mid[i][0] + halves[i], mid[i][1]);
      ctx.fill();
      ctx.strokeStyle = p.light;
      ctx.lineWidth = 3;
      ctx.beginPath();
      mid.forEach(([x, y]) => ctx.lineTo(x, y));
      ctx.stroke();
    }
  } else if (p.kind === "grass") {
    ctx.strokeStyle = p.main;
    ctx.lineWidth = 5;
    ctx.fillStyle = p.light;
    for (const b of p.parts) {
      const tipX = b.dx + b.lean * b.h + Math.sin(t * 1.4 + b.ph) * 6;
      ctx.beginPath();
      ctx.moveTo(b.dx, 0);
      ctx.quadraticCurveTo(b.dx + b.lean * b.h * 0.3, -b.h * 0.55, tipX, -b.h);
      ctx.stroke();
      ctx.fillRect(tipX - 2.5, -b.h - 2.5, 5, 5);
    }
  } else if (p.kind === "coral") {
    ctx.strokeStyle = p.main;
    for (const [x1, y1, x2, y2, w] of p.parts) {
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.strokeStyle = p.light;
    ctx.fillStyle = p.light;
    for (const [x1, y1, x2, y2, w, tip] of p.parts) {
      ctx.lineWidth = Math.max(3, w * 0.35);
      ctx.beginPath();
      ctx.moveTo(x1 - w * 0.2, y1);
      ctx.lineTo(x2 - w * 0.2, y2);
      ctx.stroke();
      if (tip) { ctx.beginPath(); ctx.arc(x2, y2, w * 0.7, 0, Math.PI * 2); ctx.fill(); }
    }
  } else {
    // anemone: a squat body and a crown of swaying tentacles with bright tips
    ctx.fillStyle = p.main;
    ctx.beginPath();
    ctx.ellipse(0, -7, 18, 11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = p.main;
    ctx.lineWidth = 5.5;
    const tips: Point[] = [];
    for (const b of p.parts) {
      const ex = Math.sin(b.a) * b.len * 0.85 + Math.sin(t * 1.6 + b.ph) * 5, ey = -6 - Math.cos(b.a) * b.len;
      ctx.beginPath();
      ctx.moveTo(Math.sin(b.a) * 11, -8);
      ctx.quadraticCurveTo(Math.sin(b.a) * b.len * 0.25, -6 - b.len * 0.6, ex, ey);
      ctx.stroke();
      tips.push([ex, ey]);
    }
    ctx.fillStyle = p.light;
    for (const [x, y] of tips) { ctx.beginPath(); ctx.arc(x, y, 3.6, 0, Math.PI * 2); ctx.fill(); }
  }
  ctx.restore();
};

// ---------- shooting stars ----------
// On a clear night, every so often a shooting star streaks across the sky (a bright head on a fading tail,
// gone within a second, with the faintest twinkle). Clicking one as it goes makes a wish: it bursts into
// sparkles with a rising chime. ?stars sends them every second or two. None with reduced motion.
// x, y is where it starts (world px), vx, vy its velocity (px/s), t0 when (sea clock ms), life in s, len the
// tail (px)
interface Meteor { x: number; y: number; vx: number; vy: number; t0: number; life: number; len: number }
const meteors: Meteor[] = [];
// a click lands a moment after the eye sees the streak, by which time the star has flown on, so a wish counts
// anywhere along where it has been for the last WISH_GRACE s, even just after it's gone
const WISH_GRACE = 0.45;
const manyStars = new URLSearchParams(location.search).has("stars");
let nextMeteor = seaNow() + (manyStars ? 800 : rand(4000, 10000));
// a meteor's head and the end of its tail at `now`, in screen px
const meteorAt = (m: Meteor, now: number, cam: number) => {
  const age = (now - m.t0) / 1000, speed = Math.hypot(m.vx, m.vy);
  const hx = m.x + m.vx * age, hy = m.y + m.vy * age - cam, k = Math.min(m.len, speed * age) / speed;
  return { age, hx, hy, tx: hx - m.vx * k, ty: hy - m.vy * k };
};
const drawMeteors = (ctx: CanvasRenderingContext2D, now: number, cam: number, V: number, W: number) => {
  if (now > nextMeteor) {
    nextMeteor = now + (manyStars ? rand(800, 2000) : often(rand(5000, 16000), cfg.stars));
    // only while the night sky is clear and in view (and the settings haven't turned them off)
    if (!reduced && (manyStars || cfg.stars) && night > 0.7 && weather.level < 0.3 && waterline() > V * 0.35) {
      // high up and shallow, so it's well across the sky before it would reach the hills (where it burns out)
      const dir = Math.random() < 0.5 ? -1 : 1, a = rand(0.2, 0.42), speed = rand(900, 1300);
      const y = rand(V * 0.03, V * 0.2), vy = Math.sin(a) * speed;
      meteors.push({ x: rand(W * 0.1, W * 0.9), y, vx: dir * Math.cos(a) * speed, vy, t0: now, life: Math.min(rand(0.7, 1.1), (V * 0.5 - y) / vy), len: rand(120, 200) });
      stat("stars");
      sound?.chime([2637, 3136], { gain: 0.015, gap: 0.07, wet: 0.85, decay: 1.6 });
    }
  }
  for (let i = meteors.length - 1; i >= 0; i--) {
    const m = meteors[i], { age, hx, hy, tx, ty } = meteorAt(m, now, cam);
    if (age > m.life + WISH_GRACE) { meteors.splice(i, 1); continue; }
    if (age > m.life) continue; // gone, but can still be wished on
    // flares up, then fades
    const alpha = Math.sin((Math.PI * age) / m.life);
    const tail = ctx.createLinearGradient(hx, hy, tx, ty);
    tail.addColorStop(0, `rgb(255 255 255 / ${alpha.toFixed(3)})`);
    tail.addColorStop(0.3, `rgb(190 235 255 / ${(alpha * 0.6).toFixed(3)})`);
    tail.addColorStop(1, "rgb(160 210 255 / 0)");
    // (at least two scene pixels wide, or the 3px pixelation would lose it)
    ctx.strokeStyle = tail;
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(tx, ty);
    ctx.stroke();
    ctx.fillStyle = `rgb(255 255 255 / ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(hx, hy, 4, 0, Math.PI * 2);
    ctx.fill();
  }
};
// ---------- fireflies ----------
// From dusk on, fireflies drift over the hills (between the hilltops and the water), each blinking on its own
// slow rhythm and drifting out of the pointer's way; they hide from the rain. None with reduced motion.
// x, y world px, a heading (rad), v speed (px/s), next when its next flash starts (sea clock ms)
interface Firefly { x: number; y: number; a: number; v: number; next: number }
const fireflies: Firefly[] = [];
const FLASH_MS = 650;
// a flash, outside in: a wide halo that tints the grass, a glow, and a core three scene pixels across (smaller
// ones the 3px pixelation smudges away); [radius px, alpha, colour]
const FIREFLY_GLOW = [[18, 0.18, "170 255 90"], [9, 0.45, "215 255 120"], [4.5, 1, "250 255 200"]] as const;
const drawFireflies = (ctx: CanvasRenderingContext2D, now: number, dt: number, cam: number, V: number, W: number) => {
  const out = Math.min(1, Math.max(0, (night - 0.5) / 0.35)) * Math.max(0, 1 - weather.level * 1.6);
  const lo = V * 0.6, hi = V * 0.83;
  if (reduced || out < 0.01 || hi - cam < -20) return;
  const n = Math.round((W / 90) * cfg.fireflies);
  while (fireflies.length < n) fireflies.push({ x: rand(0, W), y: rand(lo, hi), a: rand(0, Math.PI * 2), v: rand(12, 28), next: now + rand(0, 3000) });
  fireflies.length = n;
  for (const f of fireflies) {
    // a wandering heading, nudged back into the band and away from the pointer
    f.a += rand(-3, 3) * dt;
    let vx = Math.cos(f.a) * f.v, vy = Math.sin(f.a) * f.v * 0.6;
    if (f.y < lo) vy += (lo - f.y) * 0.8;
    else if (f.y > hi) vy -= (f.y - hi) * 0.8;
    if (pointer) {
      const dx = f.x - pointer.x, dy = f.y - cam - pointer.y, d = Math.hypot(dx, dy);
      if (d < 90 && d > 0.1) { vx += (dx / d) * 110 * (1 - d / 90); vy += (dy / d) * 110 * (1 - d / 90); }
    }
    f.x += vx * dt;
    f.y += vy * dt;
    if (f.x < -20) f.x += W + 40;
    else if (f.x > W + 20) f.x -= W + 40;
    // a flash: up and down over FLASH_MS, then dark (but for a faint speck) for 1-4 s
    if (now > f.next + FLASH_MS) f.next = now + rand(1000, 4000);
    const e = Math.max(now >= f.next ? Math.sin((Math.PI * (now - f.next)) / FLASH_MS) : 0, 0.08) * out;
    const x = f.x, y = f.y - cam;
    for (const [r, a, rgb] of FIREFLY_GLOW) {
      ctx.fillStyle = `rgb(${rgb} / ${(a * e).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
};
// ---------- plane ----------
// Now and then on a fair day a little propeller plane crosses the sky high above the hills, its propeller
// spinning and small clouds puffing out behind it, with a distant drone panned along its way, towing a banner
// with the Konami code (the way into the settings window). Not at night or in a storm; none with reduced
// motion. ?plane sends one every few seconds. Kenney's Tappy Plane (CC0, see /assets/visitors/CREDITS.md); the
// sprites face right, three frames of the propeller each.
const PLANE_COLORS = ["red", "green", "yellow"];
const visitorImg = (name: string) => {
  const img = new Image();
  img.src = `/assets/visitors/${name}.png`;
  return img;
};
const PLANES = Object.fromEntries(PLANE_COLORS.map((c) => [c, [1, 2, 3].map((n) => visitorImg(`plane-${c}-${n}`))]));
const PUFFS = [visitorImg("puff-small"), visitorImg("puff-large")];
// a crossing: from x0 (screen px) at t0 (sea clock ms), going dir (±1) at speed (px/s) at world height y,
// bobbing on phase ph; w its width (px). hum is its drone while that plays; puffAt when the next puff comes.
interface Plane { color: string; x0: number; t0: number; dir: number; speed: number; y: number; w: number; ph: number; hum: { stop(): void } | null; puffAt: number }
// a puff of smoke (world px) let out at t0 (sea clock ms), drifting back at vx (px/s) and rising `rise` px
// over its life (the plane's and the boat's)
interface Puff { x: number; y: number; t0: number; big: boolean; vx: number; rise: number }
let plane: Plane | null = null;
const puffs: Puff[] = [];
// the plane is drawn PLANE_W wide and stretched out from the chunky sprite to PLANE_ASPECT (height / width),
// so it reads long and sleek
const PLANE_W = 78, PLANE_ASPECT = 0.55, PUFF_MS = 1800;
const manyPlanes = new URLSearchParams(location.search).has("plane");
let nextPlane = seaNow() + (manyPlanes ? 1500 : rand(20000, 60000));
// where a plane is at `now` (screen x, world y) and how steeply it's climbing or diving (rad)
const planeAt = (p: Plane, now: number) => {
  const s = (now - p.t0) / 1000;
  return { x: p.x0 + p.dir * p.speed * s, y: p.y + Math.sin(s * 1.4 + p.ph) * 7, pitch: Math.atan2(Math.cos(s * 1.4 + p.ph) * 7 * 1.4, p.speed) };
};
// The banner is built once at the scene's pixel size (atStart.pixel css px a pixel), one glyph pixel to a
// scene pixel so it stays crisp: cream cloth with red hems and the code in red, as pixel glyphs (a font's
// arrows are a smudge at this size). It's drawn a pixel-wide slice at a time, each slice where the plane was
// when it passed that spot, so the banner follows its climbs and dips, rippling more toward the loose end; it
// goes on the matte, so the bloom leaves its letters readable. BANNER_ROPE: css px of tow line.
// The glyphs ('#' ink): block arrows 7 across, letters 5; down, left and right are up flipped and turned.
const ARROW_UP = ["...#...", "..###..", ".#####.", "#######", "..###..", "..###..", "..###.."];
const ARROW_DOWN = [...ARROW_UP].reverse();
const ARROW_LEFT = ARROW_UP.map((_, c) => ARROW_UP.map((row) => row[c]).join(""));
const ARROW_RIGHT = ARROW_LEFT.map((row) => [...row].reverse().join(""));
const LETTER_B = ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."];
const LETTER_A = [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"];
// (null: a wider gap)
const BANNER_GLYPHS = [ARROW_UP, ARROW_UP, ARROW_DOWN, ARROW_DOWN, ARROW_LEFT, ARROW_RIGHT, ARROW_LEFT, ARROW_RIGHT, null, LETTER_B, LETTER_A];
const BANNER_ROPE = 28;
let bannerArt: HTMLCanvasElement | null = null;
const bannerCanvas = () => {
  if (bannerArt) return bannerArt;
  // in scene pixels: between glyphs, the wider gap, the padding at each end, the cloth's height
  const SPACE = 2, GAP = 4, PAD = 5, H = 13;
  const w = PAD * 2 - SPACE + BANNER_GLYPHS.reduce((s, g) => s + (g ? g[0].length + SPACE : GAP), 0);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = H;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fbf4e2";
  g.fillRect(0, 0, w, H);
  g.fillStyle = "#dcd2b8";
  g.fillRect(0, 0, 1, H);
  g.fillRect(w - 1, 0, 1, H);
  g.fillStyle = "#d8322c";
  g.fillRect(0, 0, w, 1);
  g.fillRect(0, H - 1, w, 1);
  g.fillStyle = "#c41e2a";
  const top = (H - 7) >> 1;
  let x = PAD;
  for (const glyph of BANNER_GLYPHS) {
    if (!glyph) { x += GAP; continue; }
    glyph.forEach((row, y) => { for (let i = 0; i < row.length; i++) if (row[i] === "#") g.fillRect(x + i, top + y, 1, 1); });
    x += glyph[0].length + SPACE;
  }
  return (bannerArt = c);
};
// the banner's length behind the plane's centre (css px): tail, tow line and cloth
const bannerReach = (p: Plane) => p.w * 0.45 + BANNER_ROPE + bannerCanvas().width * atStart.pixel;
const drawBanner = (ctx: CanvasRenderingContext2D, m: CanvasRenderingContext2D, p: Plane, now: number, cam: number, x: number, y: number, pitch: number) => {
  const art = bannerCanvas(), px = atStart.pixel, n = art.width, bh = art.height * px, lead = p.w * 0.45 + BANNER_ROPE, t = now / 1000;
  // where the plane was `back` css px ago along its way
  const at = (back: number) => planeAt(p, now - (back / p.speed) * 1000);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  m.fillStyle = "#000";
  let top0 = 0;
  for (let i = 0; i < n; i++) {
    // d: slices from the leading edge, which is the end nearest the plane
    const d = p.dir > 0 ? n - 1 - i : i, pos = at(lead + d * px);
    const wave = Math.round(Math.sin(t * 9 - d * 0.35) * (d / n) * 2.2) * px;
    const dx = p.dir > 0 ? pos.x - px : pos.x, dy = Math.round((pos.y - cam - bh / 2) / px) * px + wave;
    if (d === 0) top0 = dy;
    ctx.drawImage(art, i, 0, 1, art.height, dx, dy, px, bh);
    m.fillRect(dx, dy, px, bh);
  }
  // the tow lines, from the tail to the banner's leading corners
  const tx = x - p.dir * p.w * 0.42 * Math.cos(pitch), ty = y - cam - p.w * 0.42 * Math.sin(pitch), lx = x - p.dir * lead;
  ctx.strokeStyle = "rgb(70 60 55 / .85)";
  ctx.lineWidth = px * 0.8;
  ctx.beginPath();
  ctx.moveTo(tx, ty);
  ctx.lineTo(lx, top0 + px);
  ctx.moveTo(tx, ty);
  ctx.lineTo(lx, top0 + bh - px);
  ctx.stroke();
  ctx.restore();
};
const drawPlane = (ctx: CanvasRenderingContext2D, matte: () => CanvasRenderingContext2D, now: number, cam: number, V: number, W: number) => {
  if (!plane && now > nextPlane) {
    nextPlane = now + (manyPlanes ? rand(4000, 8000) : often(rand(60000, 150000), cfg.planes));
    // only while the day sky is fair and in view (and the settings haven't turned them off)
    if (!reduced && (manyPlanes || cfg.planes) && night < 0.35 && weather.level < 0.5 && waterline() > V * 0.35) {
      const dir = Math.random() < 0.5 ? 1 : -1, w = PLANE_W * rand(0.85, 1.1);
      plane = { color: pick(PLANE_COLORS), x0: dir > 0 ? -w : W + w, t0: now, dir, speed: rand(70, 105), y: rand(V * 0.1, V * 0.26), w, ph: rand(0, 6.3), hum: null, puffAt: now };
      stat("planes");
    }
  }
  // the puffs, behind the plane: growing, drifting back and up, fading
  for (let i = puffs.length - 1; i >= 0; i--) {
    const q = puffs[i], a = (now - q.t0) / PUFF_MS;
    if (a >= 1) { puffs.splice(i, 1); continue; }
    const img = PUFFS[q.big ? 1 : 0], w = (q.big ? 21 : 14) * (0.6 + a * 0.9);
    if (!img.naturalWidth) continue;
    const h = (w * img.naturalHeight) / img.naturalWidth;
    ctx.globalAlpha = 0.85 * (1 - a);
    ctx.drawImage(img, q.x + q.vx * a * (PUFF_MS / 1000) - w / 2, q.y - q.rise * a - cam - h / 2, w, h);
  }
  ctx.globalAlpha = 1;
  const p = plane;
  if (!p) return;
  const { x, y, pitch } = planeAt(p, now);
  // (gone once its banner has cleared the screen too)
  if (p.dir > 0 ? x - bannerReach(p) > W : x + bannerReach(p) < 0) {
    p.hum?.stop();
    plane = null;
    return;
  }
  // its drone: started once sound can play (and again after a pause), quiet while the sea is paused
  if (seaFrozenAt !== null) {
    p.hum?.stop();
    p.hum = null;
  } else if (!p.hum) {
    const exit = p.dir > 0 ? W + p.w : -p.w;
    p.hum = sound?.drone({ from: x, to: exit, dur: Math.abs(exit - x) / p.speed }) ?? null;
  }
  if (now > p.puffAt) {
    p.puffAt = now + rand(180, 320);
    puffs.push({ x: x - p.dir * p.w * 0.55, y: y + p.w * 0.05, t0: now, big: Math.random() < 0.35, vx: -p.dir * rand(4, 12), rise: 6 });
  }
  drawBanner(ctx, matte(), p, now, cam, x, y, pitch);
  const img = PLANES[p.color][((now / 50) | 0) % 3];
  if (!img.naturalWidth) return;
  const h = p.w * PLANE_ASPECT;
  ctx.save();
  ctx.translate(x, y - cam);
  ctx.scale(p.dir, 1);
  ctx.rotate(pitch);
  ctx.drawImage(img, -p.w / 2, -h / 2, p.w, h);
  ctx.restore();
};

// ---------- boat ----------
// Every few minutes a little tugboat chugs across the sea's surface. It rides the swell where it is (rising
// and falling with surfaceAt, and rolling with the waves' slope on a spring), sits low enough that its keel
// shows only faintly through the water, and leaves a wake in the ripple field. By day smoke puffs from its
// funnel; by night it runs moonlit, its portholes lit and a lantern at the masthead (the day and night sprites
// crossfade with the dusk). It toots as it comes in, and a click sounds its horn and rocks it. Not in a storm;
// none with reduced motion. ?boat sends one every few seconds. Game Developer Studio's "2d boat" (see
// /assets/visitors/CREDITS.md): the sprites face left, the night ones darkened with the windows lit.
const BOAT_COLORS = ["yellow", "red", "blue", "green"];
// [day, night] per colour, loaded the first time a boat of that colour sets off rather than with the page
const BOATS: Record<string, [HTMLImageElement, HTMLImageElement]> = {};
const boatImgs = (color: string) => (BOATS[color] ??= [visitorImg(`boat-${color}-day`), visitorImg(`boat-${color}-night`)]);
// a crossing: from x0 (screen px) at t0 (sea clock ms), going dir (±1) at speed (px/s); w its width (px);
// roll its tilt (rad) and spin how fast that's changing; greeted once it has tooted coming in; hornAt when
// its horn last sounded, wakeAt and puffAt when the next wake ripple and puff of smoke come
interface Boat { color: string; x0: number; t0: number; dir: number; speed: number; w: number; roll: number; spin: number; greeted: boolean; hornAt: number; wakeAt: number; puffAt: number }
let boat: Boat | null = null;
// the sprites' shape (height / width), and where on them (fractions of width and height, facing left) the
// waterline runs, the funnel's mouth, the masthead lantern and the six portholes are
const BOAT_W = 140, BOAT_ASPECT = 215 / 260, BOAT_SINK = 0.76;
const BOAT_FUNNEL: Point = [0.23, 0.14], BOAT_MAST: Point = [0.75, 0.015];
const BOAT_GLASS: Point[] = [[0.667, 0.613], [0.736, 0.613], [0.226, 0.369], [0.276, 0.368], [0.358, 0.705], [0.245, 0.686]];
const manyBoats = new URLSearchParams(location.search).has("boat");
let nextBoat = seaNow() + (manyBoats ? 1000 : rand(30000, 90000));
const boatX = (b: Boat, now: number) => b.x0 + b.dir * b.speed * ((now - b.t0) / 1000);
// the surface under the boat (world y): the average over its hull, so it heaves rather than jitters
const boatSurface = (b: Boat, x: number) => (surfaceAt(x - b.w * 0.3) + surfaceAt(x) + surfaceAt(x + b.w * 0.3)) / 3;
// whether (x, y) (screen px) is on the boat
const boatHit = (x: number, y: number) => {
  const b = boat;
  if (!b) return false;
  const bx = boatX(b, seaNow()), sy = boatSurface(b, bx) - camera(), h = b.w * BOAT_ASPECT;
  return Math.abs(x - bx) < b.w * 0.45 && y > sy - h * BOAT_SINK && y < sy + h * 0.1;
};
// a click on the boat: its horn (no more than about once a second) and a rock
const tootAt = (x: number, y: number) => {
  if (!boatHit(x, y)) return false;
  const b = boat!, now = seaNow();
  if (now - b.hornAt > 900) {
    b.hornAt = now;
    stat("horns");
    sound?.horn({ x });
  }
  b.spin += (Math.random() < 0.5 ? -1 : 1) * 1.4;
  return true;
};
// a lantern or a lit porthole's light: layered discs, outside in ([radius px, alpha]), in a warm white
const boatLight = (ctx: CanvasRenderingContext2D, x: number, y: number, rings: [number, number][], e: number) => {
  for (const [r, a] of rings) {
    ctx.fillStyle = `rgb(255 222 150 / ${(a * e).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
};
const drawBoat = (ctx: CanvasRenderingContext2D, now: number, dt: number, cam: number, V: number, W: number) => {
  if (!boat && now > nextBoat) {
    nextBoat = now + (manyBoats ? rand(6000, 10000) : often(rand(120000, 240000), cfg.boats));
    if (!reduced && (manyBoats || cfg.boats) && weather.level < 0.6) {
      const dir = Math.random() < 0.5 ? 1 : -1, w = BOAT_W * rand(0.9, 1.1), color = pick(BOAT_COLORS);
      boatImgs(color);
      boat = { color, x0: dir > 0 ? -w : W + w, t0: now, dir, speed: rand(22, 34), w, roll: 0, spin: 0, greeted: false, hornAt: 0, wakeAt: now, puffAt: now };
      stat("boats");
    }
  }
  const b = boat;
  if (!b) return;
  const x = boatX(b, now);
  if (b.dir > 0 ? x - b.w > W : x + b.w < 0) {
    boat = null;
    return;
  }
  const [day, dark] = BOATS[b.color], h = b.w * BOAT_ASPECT;
  const sy = boatSurface(b, x) - cam;
  // rolling toward the waves' slope under it, sprung so it rocks a little past and back
  const slope = Math.atan2(surfaceAt(x + b.w * 0.35) - surfaceAt(x - b.w * 0.35), b.w * 0.7);
  b.spin += ((slope - b.roll) * 28 - b.spin * 4) * dt;
  b.roll += b.spin * dt;
  if (sy < -h || sy > V + h || !day.naturalWidth) return;
  // a point on the sprite (fractions, as it faces left) on screen
  const at = ([fx, fy]: Point): Point => {
    const lx = -b.dir * (fx - 0.5) * b.w, ly = (fy - BOAT_SINK) * h, c = Math.cos(b.roll), s = Math.sin(b.roll);
    return [x + lx * c - ly * s, sy + lx * s + ly * c];
  };
  if (!b.greeted && x > W * 0.15 && x < W * 0.85) {
    b.greeted = true;
    sound?.horn({ x, gain: 0.025, blasts: 1 });
  }
  // the wake: little ripples off the bow and stern
  if (now > b.wakeAt) {
    b.wakeAt = now + 140;
    glass!.ripple(x - b.dir * b.w * 0.4, sy + 6, 0.14);
    glass!.ripple(x + b.dir * b.w * 0.42, sy + 6, 0.08);
  }
  const n = smooth(0.3, 0.8, night);
  if (n < 0.4 && now > b.puffAt) {
    b.puffAt = now + rand(380, 650);
    const [fx, fy] = at(BOAT_FUNNEL);
    puffs.push({ x: fx, y: fy - 4 + cam, t0: now, big: Math.random() < 0.3, vx: -b.dir * rand(6, 14), rise: 24 });
  }
  ctx.save();
  ctx.translate(x, sy);
  ctx.rotate(b.roll);
  ctx.scale(-b.dir, 1);
  // above the waterline in full; below it faint, as if seen through the water
  for (const under of [false, true]) {
    ctx.save();
    ctx.beginPath();
    if (under) ctx.rect(-b.w, 0, b.w * 2, h);
    else ctx.rect(-b.w, -h * 2, b.w * 2, h * 2);
    ctx.clip();
    const alpha = under ? 0.3 : 1;
    ctx.globalAlpha = alpha;
    ctx.drawImage(day, -b.w / 2, -h * BOAT_SINK, b.w, h);
    if (n > 0.01 && dark.naturalWidth) {
      ctx.globalAlpha = alpha * n;
      ctx.drawImage(dark, -b.w / 2, -h * BOAT_SINK, b.w, h);
    }
    ctx.restore();
  }
  ctx.restore();
  // at night the portholes glow and the masthead lantern flickers
  if (n > 0.01) {
    for (const g of BOAT_GLASS) {
      const [gx, gy] = at(g);
      boatLight(ctx, gx, gy, [[b.w * 0.07, 0.22]], n);
    }
    const [mx, my] = at(BOAT_MAST);
    boatLight(ctx, mx, my, [[b.w * 0.14, 0.16], [b.w * 0.06, 0.4], [2.5, 1]], n * (0.9 + 0.1 * Math.sin(now / 130)));
  }
};

// ---------- island ----------
// A little palm island sits on the sea toward the right, its base faint under the water, small waves lapping
// at it. A few seagulls (cfg.gulls) chill on its sand: they look around, peck, waddle from spot to spot, turn
// to watch the boat go by, call now and then, and sleep through the night. Flakes tossed over the island land
// on its sand as crumbs, and the nearest gull that's awake waddles over and gobbles them; a click on a gull
// makes it hop and squawk. Both are moonlit at night. Haiyoooo's ocean pack (see /assets/visitors/CREDITS.md);
// the gulls face left, the two frames a step.
const ISLE_IMG = visitorImg("island"), GULL_IMGS = [visitorImg("gull-1"), visitorImg("gull-2")];
// the island's sand surface (fractions of the sprite's height) at 21 points across it, measured off the sprite
// (under the palm's trunk, levelled); the sprite's width (px), height / width, and how far down it the
// waterline runs. Gulls are GULL_H px tall.
const ISLE_SAND = [0.97, 0.882, 0.819, 0.768, 0.731, 0.701, 0.679, 0.661, 0.649, 0.648, 0.647, 0.646, 0.646, 0.657, 0.675, 0.697, 0.723, 0.76, 0.808, 0.871, 0.97];
// (deep enough that the sprite's flat bottom stays under even a storm's troughs); ISLE_MATTE is how much of
// the bloom the island and its gulls hold back
const ISLE_W = 190, ISLE_ASPECT = 271 / 226, ISLE_SINK = 0.87, ISLE_STEP = 6, ISLE_MATTE = 0.8, GULL_H = 36, GULL_ASPECT = 122 / 155;
// where the island is (world px): left edge, size and the sprite's top
const isleBox = () => {
  const W = innerWidth, w = Math.min(ISLE_W, W * 0.32), h = w * ISLE_ASPECT;
  return { x0: W * (W < 700 ? 0.8 : 0.87) - w / 2, w, h, top: innerHeight * 0.86 - h * ISLE_SINK };
};
const sandFrac = (fx: number) => {
  const k = Math.max(0, Math.min(1, fx)) * (ISLE_SAND.length - 1), i = Math.min(ISLE_SAND.length - 2, Math.floor(k));
  return ISLE_SAND[i] + (ISLE_SAND[i + 1] - ISLE_SAND[i]) * (k - i);
};
// the island's sand at world x (world y), or null where there's no island
const sandAt = (x: number) => {
  if (!cfg.island) return null;
  const b = isleBox(), fx = (x - b.x0) / b.w;
  return fx < 0.05 || fx > 0.95 ? null : b.top + sandFrac(fx) * b.h;
};
// a sprite as moonlight shows it, darkened and blued (made once per image: canvas filters aren't in Safari;
// only once it has finished loading, since its size is known while it's still coming in, and a copy made then
// would be the tint with no sprite to cut it to, kept for good)
const MOONLIT = new Map<HTMLImageElement, HTMLCanvasElement>();
const moonlit = (img: HTMLImageElement) => {
  let c = MOONLIT.get(img);
  if (!c && img.complete && img.naturalWidth) {
    c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    g.globalCompositeOperation = "multiply";
    g.fillStyle = "rgb(70 84 135)";
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = "destination-in";
    g.drawImage(img, 0, 0);
    MOONLIT.set(img, c);
  }
  return c;
};
// draws img, with its moonlit version over it by n (0 day .. 1 night)
const drawLit = (ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number, n: number) => {
  ctx.drawImage(img, x, y, w, h);
  const dark = n > 0.01 ? moonlit(img) : undefined;
  if (!dark) return;
  const a = ctx.globalAlpha;
  ctx.globalAlpha = a * n;
  ctx.drawImage(dark, x, y, w, h);
  ctx.globalAlpha = a;
};
// a gull at fx (a fraction across the island) facing face (±1, -1 left), doing `state` from t0 until `until`
// (sea clock ms); walking, toward `to`
interface Gull { fx: number; face: number; state: "idle" | "walk" | "peck" | "hop"; to: number; t0: number; until: number }
// a flake lying on the island's sand (world px), landed at t0
interface IsleCrumb { x: number; y: number; color: string; t0: number }
const gulls: Gull[] = [], isleCrumbs: IsleCrumb[] = [];
// where each gull was drawn last frame (screen px: left, top, width, height), for clicks and the cursor
let gullBoxes: [number, number, number, number][] = [];
let lapAt = 0, callAt = seaNow() + rand(15000, 40000), boatSeen = false;
const PECK_MS = 450, HOP_MS = 480, WADDLE = 26; // px/s
// a spot for a gull near fx that keeps clear of the others (where they stand or are headed), if there is one
const roomy = (fx: number, self?: Gull) => {
  for (let k = 0; k < 8; k++) {
    const at = k ? rand(0.14, 0.86) : fx;
    if (gulls.every((g) => g === self || Math.abs((g.state === "walk" ? g.to : g.fx) - at) > 0.14)) return at;
  }
  return fx;
};
const gullAt = (x: number, y: number) => gullBoxes.findIndex(([l, t, w, h]) => x >= l && x <= l + w && y >= t && y <= t + h);
// a click on a gull: it hops and squawks
const shooAt = (x: number, y: number) => {
  const i = gullAt(x, y);
  if (i < 0) return false;
  const g = gulls[i], now = seaNow();
  if (g.state !== "hop") {
    stat("gulls");
    Object.assign(g, { state: "hop", t0: now, until: now + HOP_MS });
    sound?.squawk({ x, calls: night > 0.6 ? 1 : 2 });
  }
  return true;
};
// a flake falling onto the island stays there as a crumb
const landOnIsle = (p: Pellet, now: number) => {
  const s = sandAt(p.x);
  if (s === null || p.y < s || s > surfaceAt(p.x)) return false;
  isleCrumbs.push({ x: p.x, y: s, color: p.color, t0: now });
  sound?.play("flake", { x: p.x, gain: 0.06, rate: rand(0.8, 1), bus: "air", gap: 35 });
  return true;
};
const drawIsland = (ctx: CanvasRenderingContext2D, matte: () => CanvasRenderingContext2D, now: number, dt: number, cam: number, V: number) => {
  if (!cfg.island) {
    gulls.length = isleCrumbs.length = 0;
    gullBoxes = [];
    return;
  }
  const b = isleBox(), sea = V * 0.86 - cam, n = smooth(0.3, 0.8, night), asleep = night > 0.6;
  if (b.top - cam > V || sea + b.h * 0.2 < 0 || !ISLE_IMG.naturalWidth) {
    gullBoxes = [];
    return;
  }
  // small waves lapping at its shores
  if (!reduced && now > lapAt) {
    lapAt = now + rand(700, 1300);
    const x = b.x0 + b.w * pick([0.07, 0.93]);
    glass!.ripple(x, surfaceAt(x) - cam + 6, 0.07);
  }
  // above the water in full; below it faint, as if seen through it. The cut follows the surface as it rolls
  // (sampled every ISLE_STEP px), so a trough bares more of the shore rather than leaving it hanging. The part
  // above the water goes on the matte too, so its pale sand and leaves don't glow like the sky does.
  const m = matte();
  m.globalAlpha = ISLE_MATTE;
  for (const under of [false, true]) {
    const cut = new Path2D(), y0 = under ? b.top - cam + b.h + 10 : b.top - cam - 10, x1 = b.x0 + b.w + ISLE_STEP;
    cut.moveTo(b.x0 - ISLE_STEP, y0);
    for (let x = b.x0 - ISLE_STEP; x < x1 + ISLE_STEP; x += ISLE_STEP) cut.lineTo(x, surfaceAt(x) - cam);
    cut.lineTo(x1 + ISLE_STEP, y0);
    ctx.save();
    ctx.clip(cut);
    ctx.globalAlpha = under ? 0.3 : 1;
    drawLit(ctx, ISLE_IMG, b.x0, b.top - cam, b.w, b.h, n);
    ctx.restore();
    if (under) continue;
    m.save();
    m.clip(cut);
    m.drawImage(ISLE_IMG, b.x0, b.top - cam, b.w, b.h);
    m.restore();
  }
  // crumbs on the sand, fading out over their last FADE_MS
  for (let i = isleCrumbs.length - 1; i >= 0; i--) {
    const c = isleCrumbs[i], left = Math.min(1, (cfg.foodRest * 1000 - (now - c.t0)) / FADE_MS);
    if (left <= 0) { isleCrumbs.splice(i, 1); stat("dissolved"); continue; }
    ctx.fillStyle = "rgb(255 255 255 / .9)";
    ctx.beginPath();
    ctx.arc(c.x, c.y - cam, 5.5 * left, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = c.color;
    ctx.beginPath();
    ctx.arc(c.x, c.y - cam, 3.5 * left, 0, Math.PI * 2);
    ctx.fill();
  }
  // the gulls: as many as the settings ask, spread over the sand
  while (gulls.length < cfg.gulls) gulls.push({ fx: roomy(rand(0.15, 0.85)), face: Math.random() < 0.5 ? -1 : 1, state: "idle", to: 0, t0: now, until: now + rand(500, 3000) });
  gulls.length = cfg.gulls;
  const bx = boat ? boatX(boat, now) : null, watching = bx !== null && Math.abs(bx - (b.x0 + b.w / 2)) < 320;
  if (!reduced && !asleep) {
    // now and then one calls; one always does when the boat comes by
    if (gulls.length && (now > callAt || (watching && !boatSeen))) {
      callAt = now + rand(20000, 60000);
      sound?.squawk({ x: b.x0 + b.w / 2, gain: 0.025, calls: pick([1, 2, 3]) });
    }
    boatSeen = watching;
    // each crumb draws the nearest gull that isn't busy
    for (const c of isleCrumbs) {
      const cf = (c.x - b.x0) / b.w;
      if (gulls.some((g) => g.state === "walk" && Math.abs(g.to - cf) < 0.01)) continue;
      let best: Gull | null = null;
      for (const g of gulls) if (g.state === "idle" && (!best || Math.abs(g.fx - cf) < Math.abs(best.fx - cf))) best = g;
      if (best) Object.assign(best, { state: "walk", to: cf, t0: now, until: Infinity });
    }
    for (const g of gulls) {
      if (g.state === "walk") {
        const step = (WADDLE / b.w) * dt, d = g.to - g.fx;
        g.face = Math.sign(d) || g.face;
        if (Math.abs(d) <= step) {
          g.fx = g.to;
          // arrived: peck (a crumb here gets eaten)
          Object.assign(g, { state: "peck", t0: now, until: now + PECK_MS });
          const ci = isleCrumbs.findIndex((c) => Math.abs((c.x - b.x0) / b.w - g.fx) < 0.03);
          if (ci >= 0) { isleCrumbs.splice(ci, 1); stat("gullFed"); }
        } else g.fx += Math.sign(d) * step;
      } else if (now > g.until) {
        // done: something else, now and then
        const r = Math.random();
        if (r < 0.4) Object.assign(g, { state: "idle", face: -g.face, t0: now, until: now + rand(1500, 4500) });
        else if (r < 0.65) Object.assign(g, { state: "peck", t0: now, until: now + PECK_MS });
        else if (r < 0.9) Object.assign(g, { state: "walk", to: roomy(Math.max(0.14, Math.min(0.86, g.fx + rand(-0.3, 0.3))), g), t0: now, until: Infinity });
        else Object.assign(g, { state: "idle", t0: now, until: now + rand(3000, 8000) });
      }
      if (watching && g.state === "idle") g.face = Math.sign(bx! - (b.x0 + g.fx * b.w)) || g.face;
    }
  } else {
    // asleep (or holding still): a gull caught mid-waddle stops where it is, and picks up again on waking;
    // a peck or hop just runs out
    for (const g of gulls) if (g.state === "walk") Object.assign(g, { state: "idle", t0: now, until: now });
  }
  gullBoxes = [];
  const gw = GULL_H * GULL_ASPECT;
  for (const g of gulls) {
    const x = b.x0 + g.fx * b.w, y = b.top + sandFrac(g.fx) * b.h - cam + 2;
    const k = Math.min(1, (now - g.t0) / (g.state === "hop" ? HOP_MS : PECK_MS));
    const lift = g.state === "hop" && now < g.until ? Math.sin(Math.PI * k) * 14 : 0;
    const dip = g.state === "peck" && now < g.until ? Math.sin(Math.PI * k) * 0.5 : 0;
    // a step every 140 ms while walking, with a little bob; asleep, a slow breath
    const walking = g.state === "walk", frame = walking ? ((now / 140) | 0) % 2 : 0;
    const bob = walking ? Math.abs(Math.sin(now / 140 * Math.PI)) * 1.2 : 0, breath = asleep ? 1 + Math.sin(now / 900 + g.fx * 20) * 0.02 : 1;
    // (and its silhouette on the matte: white gulls would glow too)
    for (const c of [ctx, m]) {
      c.save();
      c.translate(x, y - lift - bob);
      c.scale(g.face > 0 ? -1 : 1, breath);
      c.rotate(-dip);
      if (c === ctx) drawLit(ctx, GULL_IMGS[frame], -gw / 2, -GULL_H, gw, GULL_H, n);
      else c.drawImage(GULL_IMGS[frame], -gw / 2, -GULL_H, gw, GULL_H);
      c.restore();
    }
    gullBoxes.push([x - gw / 2 - 4, y - lift - GULL_H - 4, gw + 8, GULL_H + 8]);
  }
};

// the shooting star whose recent path (its tail and the last WISH_GRACE s) passes within 34 px of (x, y), as
// an index into meteors; -1 if none
const meteorNear = (x: number, y: number) => {
  const now = seaNow(), cam = camera();
  for (let i = meteors.length - 1; i >= 0; i--) {
    const m = meteors[i], { age, hx, hy } = meteorAt(m, now, cam), speed = Math.hypot(m.vx, m.vy);
    const back = Math.min(age, m.len / speed + WISH_GRACE);
    const dx = -m.vx * back, dy = -m.vy * back, k = Math.max(0, Math.min(1, ((x - hx) * dx + (y - hy) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(x - (hx + dx * k), y - (hy + dy * k)) <= 34) return i;
  }
  return -1;
};
// a click on (or near) a shooting star's streak: wish on it
const wishAt = (x: number, y: number) => {
  const i = meteorNear(x, y);
  if (i >= 0) {
    meteors.splice(i, 1);
    stat("wishes");
    sound?.chime([1568, 1975.5, 2349.3, 3136, 3951], { x, gain: 0.07, gap: 0.06, wet: 0.75, decay: 2 });
    const colors = ["#ffffff", "#bff6ff", "#ffd6f7", "#fff6b0"];
    for (let j = 0; j < 14; j++) {
      const s = document.createElement("span"), a = (j / 14) * Math.PI * 2 + rand(-0.2, 0.2), r = rand(40, 95);
      s.className = "spark";
      s.textContent = pick(["✦", "✧", "⋆"]);
      s.style.left = `${x - 6}px`;
      s.style.top = `${y - 8}px`;
      s.style.color = pick(colors);
      document.body.append(s);
      s.animate(
        [{ opacity: 1, transform: "scale(1.3)" }, { opacity: 0, transform: `translate(${(Math.cos(a) * r).toFixed(1)}px, ${(Math.sin(a) * r).toFixed(1)}px) scale(.4) rotate(${rand(-180, 180).toFixed(0)}deg)` }],
        { duration: rand(700, 1100), easing: "cubic-bezier(.2, .8, .3, 1)" },
      ).finished.then(() => s.remove());
    }
    return true;
  }
  return false;
};

// ---------- cursor ----------
// The cursor shows what a click would do there, in the order the click handler below tries them: a wish on a
// shooting star, day or night on the sun or moon (time), a plant on the sand (shovel), bubbles in the water,
// food from the jar in the sky; over the windows the arrow, the hand on links and buttons. It's worked out
// every frame from where the pointer last was, not only when it moves, since the sun sets, stars fly by and the
// page scrolls under a still pointer. (What element is under it is looked up again on scroll and every 100 ms
// otherwise, not every frame, which would force a hit test each time.)
// The scene's part goes to html[data-cursor] for the CSS cursors (aqua.css). With a mouse or pen and motion
// allowed the page draws the cursor itself instead, so it can change smoothly: the new one springs in as the
// old one shrinks away, and the jar tips further for POUR_MS as a click pours it.
const POUR_MS = 350;
// the drawn cursors: image (/assets/cursor/<img>.png and @2x), hotspot in its 32px box, and for the jar its
// tilt (deg about the hotspot, its mouth) at rest and while pouring
const DRAWN: Record<string, { img: string; hx: number; hy: number; tilt?: [number, number] }> = {
  arrow: { img: "arrow", hx: 8, hy: 4 },
  link: { img: "link", hx: 11, hy: 1 },
  food: { img: "jar", hx: 16, hy: 1, tilt: [35, 110] },
  water: { img: "water", hx: 16, hy: 16 },
  shovel: { img: "shovel", hx: 5, hy: 27 },
  time: { img: "time", hx: 16, hy: 16 },
  wish: { img: "wish", hx: 29, hy: 5 },
};
// (what gets the hand in aqua.css)
const LINKISH = "a, button, .counter .ok, .vol input, .cheat input, .cheat select";
const sceneCursor = (x: number, y: number) =>
  meteorNear(x, y) >= 0 ? "wish"
  : boatHit(x, y) || gullAt(x, y) >= 0 || plantUnder(x, y) ? "link"
  : onSkyBody(x, y) ? "time"
  : y + camera() > floorAt(x) - 6 ? "shovel"
  : y > waterline() ? "water"
  : "food";
{
  const root = document.documentElement;
  // over the page's own UI: "link" or "arrow"; "" over the scene
  const uiCursor = (el: Element | null) => (el?.closest(LINKISH) ? "link" : el?.closest(".xp") ? "arrow" : "");
  let at: Point | null = null, ui = "", looked = 0, scene = "", pourUntil = 0;
  // the drawn cursor, made on the first mouse or pen move (never on touch, or with reduced motion)
  const canDraw = !reduced && !!atStart.drawnCursor && matchMedia("(hover: hover) and (pointer: fine)").matches;
  let layer: HTMLDivElement | null = null, drawn = "", pouring = false;
  const imgs = new Map<string, HTMLImageElement>();
  const startDrawing = () => {
    layer = document.createElement("div");
    layer.className = "cursor";
    for (const [kind, d] of Object.entries(DRAWN)) {
      const img = new Image(32, 32);
      img.alt = "";
      img.srcset = `/assets/cursor/${d.img}.png 1x, /assets/cursor/${d.img}@2x.png 2x`;
      img.src = `/assets/cursor/${d.img}.png`;
      img.style.left = `${-d.hx}px`;
      img.style.top = `${-d.hy}px`;
      img.style.transformOrigin = `${d.hx}px ${d.hy}px`;
      if (d.tilt) { img.classList.add("turns"); img.style.setProperty("--tilt", `${d.tilt[0]}deg`); }
      layer.append(img);
      imgs.set(kind, img);
    }
    document.body.append(layer);
    root.classList.add("drawn-cursor");
  };
  window.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    at = [e.clientX, e.clientY];
    ui = uiCursor(targetOf(e));
    looked = performance.now();
    if (!layer && canDraw) startDrawing();
    if (layer) layer.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
  }, { passive: true });
  window.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch") at = null;
    else if (e.button === 0 && !ui && scene === "food") pourUntil = performance.now() + POUR_MS;
  });
  window.addEventListener("scroll", () => { looked = 0; }, { passive: true });
  root.addEventListener("pointerleave", () => { at = null; });
  const tick = () => {
    requestAnimationFrame(tick);
    const now = performance.now();
    if (at && now - looked > 100) {
      ui = uiCursor(document.elementFromPoint(at[0], at[1]));
      looked = now;
    }
    const c = at && !ui ? sceneCursor(at[0], at[1]) : "";
    if (c !== scene) {
      scene = c;
      if (c) root.dataset.cursor = c;
      else delete root.dataset.cursor;
    }
    if (!layer) return;
    layer.classList.toggle("gone", !at);
    const kind = at ? ui || c : drawn;
    if (kind !== drawn) {
      imgs.get(drawn)?.classList.remove("on");
      imgs.get(kind)?.classList.add("on");
      drawn = kind;
    }
    if (pouring !== now < pourUntil) {
      pouring = !pouring;
      imgs.get("food")!.style.setProperty("--tilt", `${DRAWN.food.tilt![pouring ? 1 : 0]}deg`);
    }
  };
  requestAnimationFrame(tick);
}

window.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || targetOf(e).closest("a, button, .xp")) return;
  const x = e.clientX;
  if (wishAt(x, e.clientY) || tootAt(x, e.clientY) || shooAt(x, e.clientY)) return;
  if (onSkyBody(x, e.clientY)) {
    flipped = { night: nightTarget() >= 0.5 ? 0 : 1, clockNight: clockNight() >= 0.5 };
    stat("flips");
    if (flipped.night) {
      // dusk: a glass arpeggio falling into a warm, low chord
      sound?.chime([1318.5, 1108.7, 880, 659.3, 554.4], { x, gain: 0.09, gap: 0.13, wet: 0.7, decay: 2.4 });
      sound?.pad([220, 277.2, 329.6], { gain: 0.05 });
    } else {
      // dawn: rising and brighter
      sound?.chime([659.3, 880, 1108.7, 1318.5, 1760], { x, gain: 0.08, gap: 0.09, wet: 0.55 });
      sound?.pad([440, 554.4, 659.3], { gain: 0.035, attack: 0.6, hold: 0.4, release: 2, cutoff: 1800 });
    }
    return;
  }
  if (pullAt(x, e.clientY)) return;
  if (e.clientY + camera() > floorAt(x) - 6) { plantAt(x); return; }
  const depth = e.clientY - waterline();
  if (depth > 0) {
    dropFood(x, e.clientY, false);
    stat("bubbles");
    // Deeper clouds sound larger. Close to the surface the fastest bubbles reach air at ~160 px/s.
    const deep = smooth(0, innerHeight * 0.85, depth);
    sound?.play("bubbles", { x, gain: 0.36, rate: rand(1.1, 1.22) - 0.46 * deep, bus: "water", wet: 0.18 * deep });
    if (depth < 120) sound?.play("pop", { x, gain: 0.14 * (1 - depth / 120), rate: rand(1.1, 1.3), bus: "air", delay: depth / 160, gap: 120 });
  } else {
    // a pinch of flakes rustles out of the tub
    sound?.grains({ x, n: 7, spread: 0.12, gain: 0.12 });
    for (let i = 0; i < 3; i++) dropFood(x + rand(-6, 6), e.clientY, true, rand(-50, 50), rand(-160, -40));
    // now and then a fish leaps to snap one out of the air
    if (Math.random() < 0.25) leapFor(pellets[pellets.length - 1]);
  }
});
let lastFishFrame = seaNow(), swishAt = 0;

// (x, y) is the sprite centre; the wiggle pivots a little ahead of it, like a tail beat.
const drawSprite = (ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, flip: number, pitch: number, wiggle: number, alpha: number) => {
  if (!img.naturalWidth) return;
  const h = (w * img.naturalHeight) / img.naturalWidth;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.scale(flip, 1);
  ctx.rotate(pitch);
  ctx.translate(w * 0.1, 0);
  ctx.rotate(wiggle);
  ctx.drawImage(img, -w * 0.6, -h / 2, w, h);
  ctx.restore();
};

// Direction chooses the recording; size sets its weight, even for a small fish diving back in.
const splash = (x: number, y: number, size: number, entering: boolean) => {
  glass!.ripple(x, y + 6, 0.6 + size * 0.9);
  const weight = Math.min(1, size);
  sound?.play(entering ? "splash-in" : "splash-out", { x, gain: 0.16 + 0.46 * weight, rate: rand(0.92, 1.08) * (1.25 - 0.3 * weight), bus: "air", gap: 80 });
  // A big landing leaves a short, lower wash on the other side of the waterline.
  if (entering && size > 0.7) sound?.play("bubbles", { x, gain: 0.13 * weight, rate: 0.78, bus: "water", delay: 0.08, gap: 150 });
  const t0 = seaNow();
  for (let i = Math.round(5 + size * 9); i > 0; i--) {
    const vy = -rand(70, 110 + size * 150);
    drops.push({ x, y, t0, vx: rand(-1, 1) * (50 + size * 90), vy, r: rand(1.5, 3.5), T: (2 * -vy) / GRAVITY + 0.08 });
  }
};

// bioluminescence: a soft glow behind a fish at night
const fishGlow = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number) => {
  if (night <= 0.05) return;
  const glow = ctx.createRadialGradient(x, y, 0, x, y, w * 0.9);
  glow.addColorStop(0, `rgb(120 255 230 / ${(0.45 * smooth(0.3, 0.85, night)).toFixed(3)})`);
  glow.addColorStop(1, "rgb(120 255 230 / 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(x - w, y - w, w * 2, w * 2);
};

// ---------- leaps ----------
// Any fish can leap. A fish picked to leap first swims up toward the surface (its steering aims there while
// a leap is queued) and takes off once within TAKEOFF px, giving up after 5 s. The leap is a parabola (in
// world px) from the depth d0 it takes off at, up to H above the surface and back down to d0, over T ms,
// moving D px along dir; the sprite pitches along the arc. Crossing the surface splashes, and a flake in
// the air on the way gets snapped up. Returns whether it drew the fish (false while it's still swimming up,
// and once the leap is over and normal swimming takes back over).
const TAKEOFF = 100, LEAP_G = 750; // px below the surface; px/s² for timing
const surfaceDepth = (f: Fish) => f.y - innerHeight * 0.86;
const onScreen = (f: Fish): f is PlacedFish => f.x !== null && f.x > 0 && f.x < innerWidth;
const canLeap = (f: Fish): f is PlacedFish => onScreen(f) && !f.leap && surfaceDepth(f) < 420;
const nearSurface = (f: Fish): f is PlacedFish => onScreen(f) && !f.leap && surfaceDepth(f) < 170;
const leapStep = (ctx: CanvasRenderingContext2D, f: Fish, now: number, t: number, V: number, cam: number) => {
  const L = f.leap!, S = V * 0.86;
  if (L.x0 === undefined) {
    if (now - L.start > 5000) { f.leap = null; return false; } // never made it up
    if (f.y - S > TAKEOFF && !L.T) return false; // still swimming up (an aimed leap goes from where it is)
    // the arc's clock starts at take-off, not when the leap was queued (else a fish that had to swim up
    // first would jump straight to the middle of its arc)
    L.start = now;
    L.x0 = f.x!;
    L.d0 = f.y - S; // swimming fish stay below the surface (ceil), so this is > 0
    L.T ??= 2000 * Math.sqrt((2 * (L.H + L.d0)) / LEAP_G);
  }
  // (all three were fixed at take-off)
  const x0 = L.x0, d0 = L.d0!, T = L.T!;
  const s = (now - L.start) / T, k = L.H + d0, secs = T / 1000;
  if (s >= 1) {
    // back in: hand over to swimming at the arc's end speed (the dive softened by the water)
    f.x = x0 + L.dir * L.D;
    f.y = S + d0;
    f.vx = (L.dir * L.D) / secs;
    f.vy = (0.5 * 4 * k) / secs;
    f.leap = null;
    return false;
  }
  f.x = x0 + L.dir * L.D * s;
  f.y = S + d0 - 4 * k * s * (1 - s);
  f.face = L.dir;
  const above = f.y < S;
  // bigger fish, bigger splash
  if (above !== L.above) {
    splash(f.x, S - cam, (above ? 0.45 : 1) * (f.size / 44), !above);
    L.above = above;
    if (above) stat("leaps");
  }
  for (let i = pellets.length - 1; i >= 0; i--) {
    const p = pellets[i];
    if (p.air && Math.hypot(p.x - f.x, p.y - f.y) < f.size * 0.6) {
      pellets.splice(i, 1);
      gulp(f, now, L.dir, 0);
      crumbs(p.x, p.y, p.color, 5);
      sound?.play("pop", { x: f.x, gain: 0.3, rate: rand(1.4, 1.7), bus: "air" });
    }
  }
  fishGlow(ctx, f.x, f.y - cam, f.size);
  drawSprite(ctx, f.img, f.x, f.y - cam, f.size, L.dir, Math.atan2(-4 * k * (1 - 2 * s), L.D), Math.sin((t * Math.PI) / 0.22) * WIGGLE, f.alpha ?? 1);
  return true;
};
// Aims a leap so its peak meets a tossed flake: follows the flake's fall to where it's low enough to
// reach, picks the fish near the surface closest below that point, and times the arc to peak there.
const leapFor = (p: Pellet) => {
  if (!glass || reduced || seaFrozenAt !== null) return;
  const S = innerHeight * 0.86;
  for (let tau = 0.45; tau < 3; tau += 0.02) {
    const ay = p.y + p.vy * tau + 0.5 * GRAVITY * tau * tau, H = S - ay;
    if (H > 220) continue; // still too high
    if (H < 40) return; // too low by the time a fish could get there
    const ax = p.x + p.vx * tau;
    let fish: PlacedFish | null = null, near = 300;
    for (const f of SCHOOL) if (nearSurface(f) && Math.abs(f.x - ax) < near) { near = Math.abs(f.x - ax); fish = f; }
    if (fish) fish.leap = { dir: Math.sign(ax - fish.x) || fish.face, D: Math.max(30, 2 * near), H, T: 2000 * tau, start: seaNow(), above: false };
    return;
  }
};

// ---------- other visitors ----------
// Everyone else on the page (./swarm) is where their pointer is (or, on touch, the middle of their view): a
// butterfly in the sky that folds its wings into a jellyfish's bell as it goes under, splashing through the
// surface. They're live people, so they run on the page's clock, not the sea's (pausing the sea doesn't stop
// them). The name tags are page elements, placed here, so they stay sharp.
const CREATURE = 1.4; // drawing scale
const ellipse = (ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, rot = 0) => {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2);
};
const drawVisitor = (ctx: CanvasRenderingContext2D, v: Pick<Visitor, "hue" | "phase" | "jelly">, x: number, y: number, t: number, vx: number, alpha: number, size = CREATURE) => {
  const m = v.jelly, hue = v.hue;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  if (m < 0.98) {
    // the wings beat (seen face-on, so a beat narrows them) and fold away as it goes under; it banks into turns
    const beat = reduced ? 0.8 : Math.abs(Math.sin(t * 9 + v.phase));
    const open = (0.25 + 0.75 * beat) * (1 - m);
    ctx.save();
    ctx.globalAlpha = alpha * (1 - m);
    ctx.translate(0, reduced ? 0 : Math.sin(t * 3 + v.phase) * 3);
    ctx.rotate(Math.max(-0.35, Math.min(0.35, vx / 600)));
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = `hsl(${hue} 70% 30%)`;
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.scale(side * open, 1);
      ctx.fillStyle = `hsl(${hue} 85% 62%)`;
      ellipse(ctx, 7, -4, 7, 5.5, -0.5);
      ctx.fill();
      ctx.stroke();
      ellipse(ctx, 5.5, 3.5, 5, 4, 0.5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "rgb(255 255 255 / .8)";
      ellipse(ctx, 8.5, -5, 2, 1.6);
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = `hsl(${hue} 40% 20%)`;
    ellipse(ctx, 0, 0, 1.6, 6.5);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-0.5, -6); ctx.lineTo(-3, -11);
    ctx.moveTo(0.5, -6); ctx.lineTo(3, -11);
    ctx.stroke();
    ctx.restore();
  }
  if (m > 0.02) {
    // a jellyfish: a domed bell with a scalloped skirt, a deeper inner dome and a gloss, two frilly arms and
    // four thin trailing tentacles. It swims in beats, a quick squeeze (narrower, taller, a lift) and a slow
    // relax. The bell blooms as the wings fold.
    const c = reduced ? 0.3 : Math.pow(0.5 + 0.5 * Math.sin(t * 2.6 + v.phase), 3);
    const grow = 0.5 + 0.5 * m, rx = 10 * (1 - 0.14 * c), ry = 9 * (1 + 0.12 * c), base = 2;
    const sway = (i: number, k: number) => (reduced ? 0 : Math.sin(t * 3 + i * 1.7 + v.phase) * k);
    ctx.save();
    ctx.globalAlpha = alpha * m;
    ctx.translate(0, -c * 2.5);
    ctx.scale(grow, grow);
    ctx.lineCap = "round";
    ctx.strokeStyle = `hsl(${hue} 85% 80% / .8)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const x0 = (-0.75 + i * 0.5) * rx, len = (10 + 8 * m) * (1 + 0.15 * c);
      ctx.moveTo(x0, base);
      ctx.bezierCurveTo(x0 + sway(i, 3), base + len * 0.35, x0 - sway(i + 2, 3), base + len * 0.7, x0 + sway(i + 1, 2), base + len);
    }
    ctx.stroke();
    ctx.strokeStyle = `hsl(${hue} 90% 66% / .95)`;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    for (const s of [-1, 1]) {
      const len = 8 + 7 * m;
      ctx.moveTo(s * 1.8, base);
      ctx.quadraticCurveTo(s * 1.8 + sway(s + 5, 2.5), base + len * 0.5, s * 1.2 - sway(s + 7, 2), base + len);
    }
    ctx.stroke();
    // the dome, then the skirt's scallops back along the bottom
    ctx.beginPath();
    ctx.ellipse(0, base, rx, ry, 0, Math.PI, 0);
    for (let i = 0; i < 4; i++) {
      const x1 = rx - (i * rx) / 2, x2 = rx - ((i + 1) * rx) / 2;
      ctx.quadraticCurveTo((x1 + x2) / 2, base + 2.4, x2, base);
    }
    ctx.closePath();
    const bell = ctx.createLinearGradient(0, base - ry, 0, base + 2);
    bell.addColorStop(0, `hsl(${hue} 95% 86%)`);
    bell.addColorStop(1, `hsl(${hue} 85% 62%)`);
    ctx.fillStyle = bell;
    ctx.fill();
    ctx.strokeStyle = `hsl(${hue} 70% 36%)`;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = `hsl(${hue} 90% 52% / .7)`;
    ctx.beginPath();
    ctx.ellipse(0, base, rx * 0.5, ry * 0.55, 0, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = "rgb(255 255 255 / .75)";
    ellipse(ctx, -rx * 0.38, base - ry * 0.62, rx * 0.26, ry * 0.16, -0.5);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
};
// your own creature, in the corner badge's bead: 18 px drawn at 2 css px a pixel, pixelated like the scene
const pet = document.querySelector<HTMLCanvasElement>("[data-you-pet]")!.getContext("2d")!;
const petBead = document.querySelector<HTMLElement>("[data-you-bead]")!;
const mine = { hue: you.hue, phase: 0, jelly: 0 };
let lastVisitorFrame = performance.now();
const drawVisitors = (ctx: CanvasRenderingContext2D, cam: number, V: number, W: number) => {
  const now = performance.now(), dt = Math.min(0.05, (now - lastVisitorFrame) / 1000), t = now / 1000;
  lastVisitorFrame = now;
  // where you are, for the others: your pointer, else the middle of the view (swarm units)
  const at = pointer ?? { x: W / 2, y: V / 2 };
  report(at.x / W, (at.y + cam) / V);
  const S = V * 0.86, k = 1 - Math.exp(-dt * 4);
  const under = at.y + cam > S;
  mine.jelly += ((under ? 1 : 0) - mine.jelly) * Math.min(1, dt * 5);
  petBead.classList.toggle("under", under);
  // (a jellyfish trails below its middle, so it goes up as it turns into one)
  pet.clearRect(0, 0, 18, 18);
  drawVisitor(pet, mine, 9, 9.5 - 4 * mine.jelly, t, 0, 1, 0.55);
  for (const v of visitors.values()) {
    const alpha = v.gone !== null ? 1 - (now - v.gone) / 600 : Math.min(1, (now - v.born) / 600);
    if (v.gone !== null && alpha <= 0) { forget(v); continue; }
    const tx = v.tx * W, ty = v.ty * V;
    if (v.x === null) { v.x = tx; v.y = ty; v.jelly = ty > S ? 1 : 0; }
    const px = v.x, py = v.y;
    v.x += (tx - v.x) * k;
    v.y += (ty - v.y) * k;
    if (py < S !== v.y < S) splash(v.x, S - cam, 0.35, v.y >= S);
    v.jelly += ((v.y > S ? 1 : 0) - v.jelly) * Math.min(1, dt * 5);
    const sy = v.y - cam;
    if (v.jelly > 0.02) fishGlow(ctx, v.x, sy, 24 * v.jelly);
    drawVisitor(ctx, v, v.x, sy, t, (v.x - px) / Math.max(dt, 1e-3), alpha);
    const off = sy < -40 || sy > V + 40;
    v.tag.hidden = off;
    if (!off) {
      // (below its wings, or below a jellyfish's tentacles)
      v.tag.style.transform = `translate(${v.x.toFixed(1)}px, ${(sy + (16 + 12 * v.jelly) * CREATURE).toFixed(1)}px)`;
      v.tag.style.opacity = alpha.toFixed(2);
    }
  }
};

// ---------- rare visitors ----------
// Every minute or two of sea time, when enough of the sea is in view, something passes through, one at a
// time: a whale's shadow gliding by in the deep, a sea turtle paddling across (the fish make way), or a
// school of thirty tiny fish sweeping past together, scattering around the pointer. ?visitor=whale (turtle,
// school) sends one right away. The turtle and whale are from Haiyoooo's Ocean animals
// (/assets/visitors/CREDITS.md); the whale is only ever its silhouette.
type GuestKind = "whale" | "turtle" | "school";
// a fish of the school: its place in the formation (ox, oy), where it is (world px) and how fast it goes
interface Minnow { ox: number; oy: number; x: number; y: number; vx: number; vy: number; w: number; ph: number }
// heading dir (±1) at speed px/s; x, y is its middle (world px); w its width
interface Guest { kind: GuestKind; dir: number; x: number; y: number; speed: number; w: number; ph: number; school: Minnow[] }
const GUEST_ART = Object.fromEntries((["turtle", "whale"] as const).map((name): [string, HTMLImageElement] => {
  const img = new Image();
  img.src = `/assets/visitors/${name}.png`;
  return [name, img];
}));
let guest: Guest | null = null, whaleShade: HTMLCanvasElement | null = null;
// (?visitor= only picks the first one)
let forcedGuest = new URLSearchParams(location.search).get("visitor") as GuestKind | null;
if (forcedGuest && !["whale", "turtle", "school"].includes(forcedGuest)) forcedGuest = null;
let nextGuest = seaNow() + (forcedGuest ? 1000 : rand(50, 120) * 1000);
// the whale, filled in a deep blue
const shadeOf = (img: HTMLImageElement) => {
  if (whaleShade || !img.naturalWidth) return whaleShade;
  const c = document.createElement("canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext("2d")!;
  g.drawImage(img, 0, 0);
  g.globalCompositeOperation = "source-in";
  g.fillStyle = "#041c46";
  g.fillRect(0, 0, c.width, c.height);
  return (whaleShade = c);
};
const sendGuest = (kind: GuestKind, cam: number, V: number, W: number) => {
  const dir = Math.random() < 0.5 ? 1 : -1;
  // somewhere in the water in view, the whale deep down
  const top = Math.max(V * 0.86 + 70, cam + 60), bottom = Math.min(V * 1.72, cam + V - 60);
  const w = kind === "whale" ? Math.min(560, W * 0.5) : kind === "turtle" ? 96 : 200;
  const y = top + (bottom - top) * (kind === "whale" ? rand(0.55, 0.85) : rand(0.2, 0.8));
  const x = dir > 0 ? -w : W + w;
  const school: Minnow[] = [];
  if (kind === "school") {
    for (let i = 0; i < 30; i++) {
      // a loose oval, denser in the middle
      const a = rand(0, Math.PI * 2), r = Math.sqrt(Math.random());
      const ox = Math.cos(a) * r * 95, oy = Math.sin(a) * r * 34;
      school.push({ ox, oy, x: x + ox, y: y + oy, vx: dir * 150, vy: 0, w: rand(13, 19), ph: rand(0, 6.3) });
    }
  }
  guest = { kind, dir, x, y, speed: kind === "whale" ? 55 : kind === "turtle" ? 42 : 150, w, ph: rand(0, 6.3), school };
  stat("visitors");
};
// layer: the whale's shadow goes behind the plants, the turtle and the school swim with the fish
const drawGuest = (ctx: CanvasRenderingContext2D, layer: "back" | "front", now: number, t: number, dt: number, cam: number, V: number, W: number) => {
  if (layer === "back" && !guest && now > nextGuest) {
    // only when enough of the sea is in view (and the settings haven't turned them off); otherwise look again
    // shortly
    if (waterline() < V * 0.55 && (forcedGuest || cfg.visitors)) {
      sendGuest(forcedGuest ?? pick<GuestKind>(["whale", "turtle", "turtle", "school", "school", "school"]), cam, V, W);
      forcedGuest = null;
    } else nextGuest = now + 5000;
  }
  const g = guest;
  if (!g || (layer === "back") !== (g.kind === "whale")) return;
  // a turtle swims in strokes: each beat of its flippers surges it forward, then it glides
  const stroke = g.kind === "turtle" ? 0.5 + 0.5 * Math.sin(t * 2.2 + g.ph) : 0.5;
  g.x += g.dir * g.speed * (g.kind === "turtle" ? 0.55 + 0.9 * stroke : 1) * speedScale * dt;
  if (g.kind === "whale") {
    const img = shadeOf(GUEST_ART.whale), h = img ? (g.w * img.height) / img.width : 0;
    if (img) {
      ctx.save();
      ctx.globalAlpha = 0.3 + 0.12 * night;
      ctx.translate(g.x, g.y - cam + Math.sin(t * 0.35 + g.ph) * 12);
      ctx.scale(g.dir, 1);
      ctx.rotate(Math.sin(t * 0.5 + g.ph) * 0.03);
      ctx.drawImage(img, -g.w / 2, -h / 2, g.w, h);
      ctx.restore();
    }
  } else if (g.kind === "turtle") {
    const img = GUEST_ART.turtle;
    if (img.naturalWidth) {
      const h = (g.w * img.naturalHeight) / img.naturalWidth;
      ctx.save();
      // rising a little with each stroke; the sprite faces left, so it's mirrored to swim right
      ctx.translate(g.x, g.y - cam + Math.sin(t * 0.9 + g.ph) * 5 - stroke * 3);
      ctx.scale(-g.dir, 1);
      // nose tipped up on the stroke, levelling out in the glide (the sprite's front is its left, which a
      // positive turn lifts)
      ctx.rotate(stroke * 0.09 - 0.03);
      ctx.drawImage(img, -g.w / 2, -h / 2, g.w, h);
      ctx.restore();
    }
  } else {
    // each fish springs to its place in the formation (which sways as the school goes), darting from the pointer
    for (const m of g.school) {
      const tx = g.x + m.ox, ty = g.y + m.oy + Math.sin(t * 1.3 + g.x * 0.01 + m.ox * 0.02) * 14;
      let ax = 7 * (tx - m.x) - 3.5 * (m.vx - g.dir * g.speed * speedScale), ay = 7 * (ty - m.y) - 3.5 * m.vy;
      if (pointer) {
        const dx = m.x - pointer.x, dy = m.y - cam - pointer.y, d = Math.hypot(dx, dy);
        if (d < 110 && d > 0.1) { ax += (dx * 4000 * (1 - d / 110)) / d; ay += (dy * 4000 * (1 - d / 110)) / d; }
      }
      m.vx += ax * dt;
      m.vy += ay * dt;
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      const face = Math.abs(m.vx) > 10 ? Math.sign(m.vx) : g.dir, pitch = Math.max(-0.5, Math.min(0.5, Math.atan2(m.vy, Math.abs(m.vx) + 1)));
      drawSprite(ctx, FISH.grey, m.x, m.y - cam, m.w, face, pitch, Math.sin(t * 14 + m.ph) * WIGGLE * 1.5, 1);
    }
  }
  // gone off the far side
  const margin = g.w / 2 + 40;
  if ((g.dir > 0 && g.x - margin > W) || (g.dir < 0 && g.x + margin < 0)) {
    guest = null;
    nextGuest = now + often(rand(60, 150) * 1000, cfg.visitors);
  }
};

// The clam is drawn with the fish, so it gets the same pixels, bloom and colour quantisation.
// Its hinge sits just above the sand. The fan opens behind the pearl, the lower lip stays put.
const fan = new Path2D("M-25 1Q-36-12-24-17Q-23-29-11-27Q0-39 11-27Q23-29 24-17Q36-12 25 1Z");
const ribs = new Path2D("M-24-17Q-14-14-8 0L-16 0ZM-11-27Q-3-20-2 0L-8-8ZM11-27Q3-20 2 0L8-8ZM24-17Q14-14 8 0L16 0Z");
const lip = new Path2D("M-30-15Q-22-10-16-13Q-9-8 0-11Q9-8 16-13Q22-10 30-15Q23 3 0 2Q-23 3-30-15Z");
let clamX = 0, clamY = 0, lift = 0;
const drawClam = (ctx: CanvasRenderingContext2D, cam: number, V: number, t: number, dt: number) => {
  if (!sound) return;
  const y = clamY - cam;
  if (y > V + 58) return;
  const target = musicOn ? 1 : 0;
  lift += (target - lift) * (reduced || !dt ? 1 : Math.min(1, dt * 16));
  ctx.save();
  ctx.translate(clamX, y);
  ctx.fillStyle = "rgba(10,36,78,.4)";
  ctx.beginPath();
  ctx.ellipse(0, 0, 32, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#532f49";
  ctx.save();
  ctx.translate(0, -13);
  ctx.scale(1, 0.48 + 0.52 * lift);
  ctx.fillStyle = "#ffb376";
  ctx.fill(fan);
  ctx.stroke(fan);
  ctx.fillStyle = "#d36654";
  ctx.fill(ribs);
  ctx.fillStyle = "#fff1bd";
  ctx.fillRect(-4, -30, 8, 5);
  ctx.fillRect(-21, -22, 6, 4);
  ctx.restore();
  ctx.fillStyle = "#653856";
  ctx.beginPath();
  ctx.ellipse(0, -13, 27, 5 + 6 * lift, 0, 0, Math.PI * 2);
  ctx.fill();
  const pearl = -15 - 9 * lift, radius = 6 + 4 * lift;
  ctx.fillStyle = "rgba(97,250,255,.18)";
  ctx.beginPath();
  ctx.arc(0, pearl, radius * (1.6 + night * 0.5), 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#5dd6ef";
  ctx.beginPath();
  ctx.arc(0, pearl, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#edffff";
  ctx.beginPath();
  ctx.arc(-1, pearl - 2, radius * 0.73, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ed835d";
  ctx.fill(lip);
  ctx.stroke(lip);
  ctx.fillStyle = "#ffdf9d";
  ctx.fillRect(-21, -11, 8, 4);
  ctx.fillRect(-10, -9, 20, 4);
  ctx.fillRect(13, -11, 8, 4);
  // A glint while resting; a few little bubbles drift off the open shell.
  if (musicOn && !reduced) {
    ctx.strokeStyle = "#c3faff";
    ctx.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      const a = (t * 0.44 + i / 3) % 1;
      ctx.globalAlpha = (1 - a) * lift;
      ctx.beginPath();
      ctx.arc(20 + Math.sin(8 * a) * 5, -22 - 55 * a, 3 + i, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (!reduced) {
    ctx.globalAlpha = Math.max(0, Math.cos(t * 2)) ** 8;
    ctx.fillRect(-11, -21, 13, 3);
    ctx.fillRect(-6, -26, 3, 13);
  }
  ctx.restore();
};

// ---------- crab ----------
// A crab lives on the sea floor. It scuttles sideways in short bursts (legs stepping, a little bob) and stops
// to look about; food that reaches the sand draws it over to snap it up; and when the pointer comes near it
// runs for the nearest plant and hides behind it a while (with none in reach, it just runs). The two frames
// are the underwater crab from malekith97's "Crab" (CC0, see /assets/fish/CREDITS.md), facing out of the tank.
const CRAB = [1, 2].map((n) => {
  const img = new Image();
  img.src = `/assets/fish/crab-${n}.png`;
  return img;
});
const CRAB_W = 44, CRAB_SPOOK = 110;
// x (screen px) and vx; goal the x it's making for (null: standing) at speed (px/s); restUntil when it next
// wanders (sea clock ms); hideUntil while it shelters behind a plant; walked (px, steps its legs); snapAt its
// last bite
const crab = { x: rand(0.15, 0.85) * innerWidth, vx: 0, goal: null as number | null, speed: 50, restUntil: 0, hideUntil: 0, walked: 0, snapAt: -Infinity };
const drawCrab = (ctx: CanvasRenderingContext2D, now: number, dt: number, cam: number, W: number) => {
  const c = crab, hiding = now < c.hideUntil;
  // the pointer near it: off to the nearest plant to hide (or keep hiding), else just away
  if (pointer && Math.hypot(pointer.x - c.x, pointer.y + cam - (floorAt(c.x) - 15)) < CRAB_SPOOK) {
    if (!hiding) {
      let near = 400, spot: number | null = null;
      for (const p of plants) if (Math.abs(p.x - c.x) < near) { near = Math.abs(p.x - c.x); spot = p.x; }
      c.goal = spot ?? c.x + Math.sign(c.x - pointer.x || 1) * rand(120, 200);
      c.speed = 160;
    }
    c.hideUntil = now + rand(3000, 5000);
  } else if (!hiding) {
    // food on the sand (or about to land on it) draws it over; else now and then it wanders off a bit
    let food: Pellet | null = null, best = 320;
    for (const p of pellets) {
      if (p.air || (p.landed === null && p.y < floorAt(p.x) - 40)) continue;
      const d = Math.abs(p.x - c.x);
      if (d < best) { best = d; food = p; }
    }
    if (food) {
      c.goal = food.x;
      c.speed = 90;
      if (best < 10 && food.landed !== null) {
        pellets.splice(pellets.indexOf(food), 1);
        stat("crabFed");
        c.snapAt = now;
        sound?.play("crunch", { x: c.x, gain: 0.14 * heard(floorAt(c.x)), rate: rand(1.7, 2.1), bus: "water" });
      }
    } else if (c.goal === null && now > c.restUntil) {
      c.goal = Math.max(30, Math.min(W - 30, c.x + rand(60, 220) * (Math.random() < 0.5 ? -1 : 1)));
      c.speed = 45;
    }
  }
  let want = 0;
  if (c.goal !== null) {
    const dx = c.goal - c.x;
    if (Math.abs(dx) < 2) {
      c.goal = null;
      c.restUntil = now + rand(1500, 5000);
    } else want = Math.sign(dx) * Math.min(c.speed * speedScale, Math.abs(dx) * 4);
  }
  c.vx += (want - c.vx) * Math.min(1, dt * 8);
  c.x = Math.max(20, Math.min(W - 20, c.x + c.vx * dt));
  c.walked += Math.abs(c.vx) * dt;
  // legs step as it walks, with a little bob; it presses down into the sand while hiding; a bite is a quick
  // squash and stretch
  const moving = Math.abs(c.vx) > 3, img = CRAB[moving ? ((c.walked / 7) | 0) % 2 : 0];
  if (!img.naturalWidth) return;
  const h = (CRAB_W * img.naturalHeight) / img.naturalWidth, k = (now - c.snapAt) / 300, snap = k < 1 ? Math.sin(Math.PI * k) : 0;
  const y = floorAt(c.x) - cam + 2 + (now < c.hideUntil && !moving ? 5 : 0) - (moving ? Math.abs(Math.sin(c.walked * 0.45)) * 2 : 0);
  ctx.save();
  ctx.translate(c.x, y);
  ctx.scale(1 - 0.08 * snap, 1 + 0.15 * snap);
  ctx.drawImage(img, -CRAB_W / 2, -h, CRAB_W, h);
  ctx.restore();
};

// ---------- fry ----------
// A well-fed fish (plumped up to BROOD_FED) has a brood now and then, at most once every cfg.broodGap s: a few
// tiny fry drop from its belly, tumbling as they sink for DROP_MS, then right themselves and swim, keeping
// near their parent, chasing food close by and darting from the pointer. They grow up over cfg.growMin
// minutes (each bite brings that closer) to FRY_ADULT of their parent's size, and some while after swim off out
// of the tank.
// ?fry starts a brood right away.
// parent: index into SCHOOL; x, y world px; born (sea clock ms); ate: bites so far; ox, oy where it keeps by
// its parent; spin how it tumbles as it drops (rad/s); leaving the way it swims off (±1), else 0
interface Fry { parent: number; x: number; y: number; vx: number; vy: number; born: number; ate: number; ox: number; oy: number; spin: number; face: number; beat: number; leaving: number }
const fry: Fry[] = [];
// (at most cfg.maxFry at once)
const BROOD_FED = 0.45, DROP_MS = 1400, FRY_BITE = 0.12;
// (a newborn is FRY_MIN px wide: about four scene pixels, the least that still reads as a fish)
const FRY_MIN = 13, FRY_ADULT = 0.7;
// how grown up it is (0..1), and its width (px)
const fryGrowth = (b: Fry, now: number) => Math.min(1, (now - b.born) / (cfg.growMin * 60000) + b.ate * FRY_BITE);
const frySize = (b: Fry, now: number) => FRY_MIN + (SCHOOL[b.parent].w * FRY_ADULT - FRY_MIN) * fryGrowth(b, now);
// where a fry likes to keep by its parent (it trails a little behind and around it)
const fryPlace = (w: number) => ({ ox: rand(-1.4, 1.4) * w, oy: rand(-0.5, 0.9) * w });
const brood = (f: Fish, now: number) => {
  const n = Math.min(Math.round(rand(3, 5)), cfg.maxFry - fry.length);
  if (n <= 0 || f.x === null) return;
  f.brood = now + cfg.broodGap * 1000;
  stat("broods");
  const parent = SCHOOL.indexOf(f);
  for (let k = 0; k < n; k++) {
    fry.push({
      parent, x: f.x - f.face * f.size * 0.1 + rand(-6, 6), y: f.y + f.size * 0.15, vx: f.vx * 0.3 + rand(-25, 25), vy: rand(10, 40),
      born: now, ate: 0, ...fryPlace(f.w), spin: rand(4, 9) * (Math.random() < 0.5 ? -1 : 1), face: f.face, beat: rand(0, 6.3), leaving: 0,
    });
  }
  glass!.burst(f.x, f.y - camera());
  for (let k = 0; k < n; k++) sound?.bubble({ x: f.x, f: rand(1500, 2600), gain: 0.05 * heard(f.y), delay: k * 0.07 });
};
let fryDemo = new URLSearchParams(location.search).has("fry");
const drawFry = (ctx: CanvasRenderingContext2D, now: number, dt: number, cam: number, V: number, W: number) => {
  if (fryDemo) {
    const f = SCHOOL.find((s) => s.x !== null && s.x > 100 && s.x < W - 100 && !s.leap);
    if (f) { brood(f, now); fryDemo = false; }
  }
  for (let i = fry.length - 1; i >= 0; i--) {
    const b = fry[i], P = SCHOOL[b.parent], age = now - b.born, size = frySize(b, now);
    let ax: number, ay: number, food: Pellet | null = null, best = 160;
    if (age < DROP_MS) {
      // dropping: slowing to a gentle sink
      ax = -2 * b.vx;
      ay = 2 * (35 - b.vy);
    } else {
      // grown up, it sets off on its own some while later (about 20 s on average)
      if (!b.leaving && fryGrowth(b, now) >= 1 && Math.random() < dt / 20) b.leaving = b.face || 1;
      if (b.leaving) {
        ax = 3 * (b.leaving * 110 - b.vx);
        ay = -2 * b.vy;
      } else {
        // food close by first, else its place by its parent (by the copy of the parent nearest it, since the
        // school wraps around the screen)
        for (const p of pellets) {
          if (p.air) continue;
          const d = Math.hypot(p.x - b.x, p.y - b.y);
          if (d < best) { best = d; food = p; }
        }
        if (food) {
          ax = 5 * (food.x - b.x) - 3 * b.vx;
          ay = 5 * (food.y - b.y) - 3 * b.vy;
        } else {
          const span = W + P.w * 2, px = P.x === null ? b.x : P.x + span * Math.round((b.x - P.x) / span);
          ax = 2.2 * (px + b.ox - b.x) - 2 * (b.vx - P.vx);
          ay = 2.2 * (P.y + b.oy - b.y) - 2 * (b.vy - P.vy);
        }
      }
      // keeping apart from the others, and darting from the pointer
      for (const o of fry) {
        if (o === b) continue;
        const dx = b.x - o.x, dy = (b.y - o.y) * 1.6, d = Math.hypot(dx, dy), r = size * 1.1;
        if (d < r && d > 0.01) { ax += (dx * 700 * (1 - d / r)) / d; ay += (dy * 700 * (1 - d / r)) / d; }
      }
      if (pointer) {
        const dx = b.x - pointer.x, dy = b.y - cam - pointer.y, d = Math.hypot(dx, dy), r = FLEE_R * 0.7;
        if (d < r && d > 0.1) { ax += (dx * 2200 * (1 - d / r)) / d; ay += (dy * 2200 * (1 - d / r)) / d; }
      }
    }
    b.vx += ax * dt;
    b.vy += ay * dt;
    const sp = Math.hypot(b.vx, b.vy);
    if (sp > 240) { b.vx *= 240 / sp; b.vy *= 240 / sp; }
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    if (b.leaving) {
      if (b.x < -size * 2 || b.x > W + size * 2) { fry.splice(i, 1); continue; }
    } else if (b.x > W + P.w) b.x -= W + P.w * 2;
    else if (b.x < -P.w) b.x += W + P.w * 2;
    // in the water, like the grown-ups
    const ceil = V * 0.86 + size * 0.5, sand = floorAt(b.x) - size * 0.35;
    if (b.y < ceil) { b.y = ceil; b.vy = Math.max(b.vy, 0); }
    if (b.y > sand) { b.y = sand; b.vy = Math.min(b.vy, 0); }
    if (food && best < size * 0.7 + 4) {
      pellets.splice(pellets.indexOf(food), 1);
      b.ate++;
      stat("fishFed");
      sound?.bubble({ x: food.x, f: rand(900, 1300), gain: 0.08 * heard(food.y) });
    }
    if (Math.abs(b.vx) > 8) b.face = Math.sign(b.vx);
    // a dropping fry tumbles, slowing as it rights itself; then it pitches with its climb like the others
    const k = Math.min(1, age / DROP_MS);
    const pitch = k < 1 ? b.spin * (age / 1000) * (1 - k) : Math.max(-0.6, Math.min(0.6, Math.atan2(b.vy, Math.abs(b.vx) + 1)));
    b.beat += dt * (9 + sp / 25);
    fishGlow(ctx, b.x, b.y - cam, size);
    drawSprite(ctx, P.img, b.x, b.y - cam, size, b.face, pitch, Math.sin(b.beat) * WIGGLE * 1.6, (P.alpha ?? 1) * Math.min(1, age / 250));
  }
};

const drawFish = (ctx: CanvasRenderingContext2D, matte: () => CanvasRenderingContext2D) => {
  const now = seaNow(), t = now / 1000, dt = Math.min(0.05, (now - lastFishFrame) / 1000);
  lastFishFrame = now;
  const V = innerHeight, W = innerWidth, cam = camera();
  const top = V * 0.86 + 70, bottom = V * 1.78;
  drawWeather(ctx, now, dt, cam, V, W);
  drawMeteors(ctx, now, cam, V, W);
  drawFireflies(ctx, now, dt, cam, V, W);
  drawPlane(ctx, matte, now, cam, V, W);
  drawIsland(ctx, matte, now, dt, cam, V);
  drawBoat(ctx, now, dt, cam, V, W);

  for (let i = pellets.length - 1; i >= 0; i--) {
    const p = pellets[i];
    if (p.air) {
      // a flake tossed above the water falls in and settles into the slow sink
      p.vy += GRAVITY * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      // (or onto the island, where it stays for the gulls)
      if (landOnIsle(p, now)) { pellets.splice(i, 1); continue; }
      if (p.y >= V * 0.8 && p.y >= surfaceAt(p.x)) {
        p.air = false;
        glass!.ripple(p.x, p.y - cam + 6, 0.5);
        sound?.play("flake", { x: p.x, gain: 0.12, rate: rand(1.3, 2), bus: "air", gap: 35 });
      }
      continue;
    }
    if (p.landed !== null) {
      if (now - p.landed > cfg.foodRest * 1000) { pellets.splice(i, 1); stat("dissolved"); }
      continue;
    }
    p.y += 22 * dt;
    p.x += Math.sin(t * 2 + p.ph) * 0.2;
    // settles on the sand, sitting on its surface
    const sand = floorAt(p.x) - 3;
    if (p.y >= sand) { p.y = sand; p.landed = now; }
  }

  // plants sit behind the fish. Within the room they regrow and only get the odd nibble; past it the fish
  // graze the excess away, sooner, more often and in bigger bites the more excess there is.
  const room = cfg.plantRoom, crowd = plants.length, excess = Math.max(0, crowd - room);
  if (!excess) for (const p of plants) p.size = Math.min(1, p.size + REGROW * dt);
  drawGuest(ctx, "back", now, t, dt, cam, V, W);
  // (the crab before the plants, so it can hide behind them)
  drawCrab(ctx, now, dt, cam, W);
  for (const p of plants) drawPlant(ctx, p, t, now, cam);
  drawClam(ctx, cam, V, t, dt);
  // pulled-up plants rising away from the sand
  for (let i = pulled.length - 1; i >= 0; i--) {
    const u = pulled[i], a = (now - u.t0) / PULL_MS;
    if (a >= 1) { pulled.splice(i, 1); continue; }
    const k = Math.max(0, a), rise = 90 * k * (0.6 + k), base = floorAt(u.p.x) - cam;
    ctx.save();
    ctx.translate(u.p.x, base - rise);
    ctx.rotate(u.spin * 0.7 * k);
    ctx.translate(-u.p.x, -base);
    drawPlant(ctx, u.p, t, now, cam, 1 - k * k);
    ctx.restore();
  }
  const grace = excess ? Math.max(3000, 12000 - excess * 1000) : 15000;
  const grazeRate = excess ? 0.1 * (1 + excess / 3) : 0.02, bite = excess ? 0.25 * (1 + excess / 6) : 0.15;

  for (const f of SCHOOL) {
    // the path: a lane at the fish's depth that wraps around the screen (y in world px)
    const ts = t * speedScale, span = W + f.w * 2, pathV = f.speed * speedScale;
    const px = ((((ts * f.speed + f.phase * span) % span) + span) % span) - f.w / 2;
    // (fish come up toward the surface in the rain, the shallow ones most)
    const py = top + f.depth * (bottom - top) + Math.sin(ts * 0.8 + f.phase * 9) * 12 - weather.level * 60 * (1 - f.depth);
    if (f.x === null) { f.x = px; f.y = py; f.vx = pathV; }
    // the plumpness from feeding wears off; the size eases after it, so a bite swells rather than jumps
    f.fed *= Math.exp(-dt / FED_TAU);
    f.size += (f.w * (1 + f.fed) - f.size) * Math.min(1, dt * 4);
    if (f.leap && now >= f.leap.start && leapStep(ctx, f, now, t, V, cam)) continue;
    // aim for the copy of the wrapping path nearest the fish, so pulling it away never makes it jump
    const tx = px + span * Math.round((f.x - px) / span);

    // steering: swim toward the nearest pellet in reach (unless still chewing the last), else dart on with
    // a mouthful, else a spring back onto the path (matching its speed); the pointer pushes fish away
    let food: Pellet | null = null, best = FOOD_R;
    if (now >= f.chew) for (const p of pellets) {
      if (p.air) continue;
      const d = Math.hypot(p.x - f.x, p.y - f.y);
      if (d < best) { best = d; food = p; }
    }
    let ax: number, ay: number;
    if (food) {
      ax = 4 * (food.x - f.x) - 3 * f.vx;
      ay = 4 * (food.y - f.y) - 3 * f.vy;
    } else if (now < f.awayUntil) {
      ax = 4 * (f.awayX * AWAY_SPEED - f.vx);
      ay = 4 * (f.awayY * AWAY_SPEED - f.vy);
    } else {
      // grazing: a hungry fish swims over for a bite once a plant has been there a while. The excess are the
      // newest plants (planting order, index >= room), so it goes for the newest of those; otherwise
      // the nearest plant. (The live list, not `crowd`: an earlier fish may have finished one off this frame.)
      if (f.plant && !plants.includes(f.plant)) f.plant = null;
      if (!f.plant && plants.length && now > f.full && Math.random() < dt * grazeRate) {
        if (plants.length > room) {
          for (let i = plants.length - 1; i >= room; i--) {
            if (now - plants[i].born > grace) { f.plant = plants[i]; break; }
          }
        } else {
          let near = 700;
          for (const p of plants) {
            const d = Math.hypot(p.x - f.x, floorAt(p.x) - f.y);
            if (now - p.born > grace && d < near) { near = d; f.plant = p; }
          }
        }
      }
      if (f.plant) {
        const [gx, gy] = biteSpot(f.plant, now);
        ax = 3 * (gx - f.x) - 2.6 * f.vx;
        ay = 3 * (gy - f.y) - 2.6 * f.vy;
      } else {
        // a queued leap pulls the fish up toward the surface; otherwise it keeps to its lane
        ax = 2.5 * (tx - f.x) + 2.2 * (pathV - f.vx);
        ay = 2.5 * ((f.leap ? V * 0.86 + 60 : py) - f.y) - 2.2 * f.vy;
      }
    }
    // personal space: fish ease apart instead of swimming through each other. The distance is measured on
    // an ellipse (vertical gaps count 1.6x) since fish are long and flat, so neighbours mostly slip above
    // or below one another.
    for (const o of SCHOOL) {
      if (o === f || o.x === null) continue;
      const dx = f.x - o.x, dy = (f.y - o.y) * 1.6, d = Math.hypot(dx, dy), r = (f.size + o.size) * 0.55;
      if (d < r && d > 0.01) {
        const push = (900 * (1 - d / r)) / d;
        ax += dx * push;
        ay += dy * push;
      }
    }
    // and make way for a passing turtle
    if (guest?.kind === "turtle") {
      const dx = f.x - guest.x, dy = (f.y - guest.y) * 1.3, d = Math.hypot(dx, dy), r = guest.w * 0.75 + f.size * 0.4;
      if (d < r && d > 0.01) {
        const push = (1400 * (1 - d / r)) / d;
        ax += dx * push;
        ay += dy * push;
      }
    }
    if (pointer) {
      const dx = f.x - pointer.x, dy = f.y - cam - pointer.y, d = Math.hypot(dx, dy);
      if (d < FLEE_R && d > 0.1) {
        const push = (1800 * (1 - d / FLEE_R)) / d;
        ax += dx * push;
        ay += dy * push;
      }
      // a fish darting off from the pointer swishes (once as it gets spooked, not all the while)
      const spooked = d < FLEE_R * 0.55 && seaFrozenAt === null;
      if (spooked && !f.spooked && now > swishAt) {
        swishAt = now + 150;
        sound?.swish({ x: f.x, gain: 0.07 * (f.size / 44) });
      }
      f.spooked = spooked;
    }
    f.vx += ax * dt;
    f.vy += ay * dt;
    const sp = Math.hypot(f.vx, f.vy);
    if (sp > 420) { f.vx *= 420 / sp; f.vy *= 420 / sp; }
    f.x += f.vx * dt;
    f.y += f.vy * dt;
    if (f.x > W + f.w) f.x -= span;
    else if (f.x < -f.w) f.x += span;
    // stay in the water (world waterline is V * .86)
    const ceil = V * 0.86 + f.size * 0.5, sand = floorAt(f.x) - f.size * 0.35;
    if (f.y < ceil) { f.y = ceil; f.vy = Math.max(f.vy, 0); }
    if (f.y > sand) { f.y = sand; f.vy = Math.min(f.vy, 0); }

    if (food && best < f.size * 0.4) {
      pellets.splice(pellets.indexOf(food), 1);
      // on the way it came at it (or, if it had all but stopped, the way the food was)
      if (Math.hypot(f.vx, f.vy) > 20) gulp(f, now, f.vx, f.vy);
      else gulp(f, now, food.x - f.x, food.y - f.y);
      glass!.burst(food.x, food.y - cam);
      // a gulp: a low bubble and a little one after it
      const loud = heard(food.y);
      sound?.bubble({ x: food.x, f: rand(230, 300), gain: 0.2 * loud });
      sound?.bubble({ x: food.x, f: rand(650, 900), gain: 0.07 * loud, delay: 0.05 });
    }
    if (!food && f.plant) {
      const p = f.plant, [gx, gy] = biteSpot(p, now);
      if (Math.hypot(gx - f.x, gy - f.y) < f.size * 0.6) {
        // only excess plants (the newest) can be eaten away; the rest just get trimmed and regrow
        p.size = plants.indexOf(p) >= room ? p.size - bite : Math.max(NIBBLE_FLOOR, p.size - bite);
        crumbs(gx, gy, p.main, 4);
        sound?.play("crunch", { x: gx, gain: 0.16 * heard(gy), rate: rand(1.2, 1.6), bus: "water" });
        if (p.size <= 0) {
          plants.splice(plants.indexOf(p), 1);
          crumbs(gx, gy, p.light, 8);
          sound?.play("pop", { x: gx, gain: 0.22 * heard(gy), rate: 0.6, bus: "water" });
        }
        f.plant = null;
        f.full = now + rand(3000, 7000) / (1 + excess / 3);
      }
    }

    // face the way it actually moves; pitch with its climb; beat the tail faster when darting
    if (Math.abs(f.vx) > 12) f.face = Math.sign(f.vx);
    const pitch = Math.max(-0.6, Math.min(0.6, Math.atan2(f.vy, Math.abs(f.vx) + 1)));
    f.beat += (dt * Math.PI * (1 + Math.abs(sp - Math.abs(pathV)) / 120)) / f.wig;
    fishGlow(ctx, f.x, f.y - cam, f.size);
    drawSprite(ctx, f.img, f.x, f.y - cam, f.size, f.face, pitch, Math.sin(f.beat) * WIGGLE, f.alpha ?? 1);
  }
  drawFry(ctx, now, dt, cam, V, W);
  drawGuest(ctx, "front", now, t, dt, cam, V, W);

  // crumbs from bitten plants drift and fade
  for (let i = bits.length - 1; i >= 0; i--) {
    const b = bits[i], age = (now - b.t0) / 1000;
    if (age > b.life) { bits.splice(i, 1); continue; }
    ctx.globalAlpha = 1 - age / b.life;
    ctx.fillStyle = b.color;
    ctx.fillRect(b.x + b.vx * age - 1.5, b.y + b.vy * age - 10 * age * age - cam - 1.5, 3, 3);
  }
  ctx.globalAlpha = 1;

  drawVisitors(ctx, cam, V, W);

  // a pale halo behind each pellet (a stroke would be thinner than a scene pixel) keeps dark and blue
  // flakes readable against the water
  // (food lying on the sand shrinks away over its last FADE_MS)
  const left = (p: Pellet) => (p.landed === null ? 1 : Math.min(1, Math.max(0, (cfg.foodRest * 1000 - (now - p.landed)) / FADE_MS)));
  ctx.fillStyle = "rgb(255 255 255 / .9)";
  ctx.beginPath();
  for (const p of pellets) {
    const r = 5.5 * left(p);
    ctx.moveTo(p.x + r, p.y - cam);
    ctx.arc(p.x, p.y - cam, r, 0, Math.PI * 2);
  }
  ctx.fill();
  for (const p of pellets) {
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y - cam, 3.5 * left(p), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#e9fbff";
  for (let i = drops.length - 1; i >= 0; i--) {
    const d = drops[i], a = (now - d.t0) / 1000;
    if (a >= d.T) { drops.splice(i, 1); continue; }
    ctx.globalAlpha = Math.min(1, (d.T - a) / (d.T * 0.2));
    ctx.beginPath();
    ctx.arc(d.x + d.vx * a, d.y + d.vy * a + 0.5 * GRAVITY * a * a, d.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
};

const glass: AquaGlass | undefined = createAquaGlass({
  canvas: document.querySelector<HTMLCanvasElement>("#gl")!,
  scene,
  uniforms: { u_progress: progress, u_night: nightLevel, u_rain: rainLevel, u_flash: flashLevel, u_rainbow: rainbowLevel },
  sprites: drawFish,
  // scene pixels of cfg.pixel css px (3), glowing by cfg.bloom, finished with cfg.filter (ordered-dithered to
  // cfg.colours levels per channel, 8)
  dither: { size: atStart.pixel, levels: atStart.colours, mode: () => cfg.filter, glow: () => cfg.bloom / 100 },
  // ripples and bubble clouds live in the scene, which scrolls by camera() (shader: progress*V*.95)
  camera,
  // ripples only start below the waterline (shader WL = V*.86)
  ripples: { active: (_x, y) => y > waterline() + 4 },
  // above the water a click sprinkles fish food instead (see dropFood)
  clickBubbles: (_x, y) => y > waterline(),
});

// Every few seconds, while the surface is on screen, a fish swimming near it leaps out the way it's
// heading; close neighbours often follow right behind (like the orange trio).
if (glass && !reduced) {
  const leap = (): void => {
    const wl = waterline();
    if (!document.hidden && seaFrozenAt === null && wl > 80 && wl < innerHeight - 40) {
      const ready = SCHOOL.filter(canLeap);
      if (ready.length) {
        const f = pick(ready), now = seaNow(), dir = f.face, D = rand(140, 260), H = rand(80, 160);
        f.leap = { dir, D, H, start: now, above: false };
        let k = 0;
        for (const o of ready) {
          if (o === f || k >= 2 || Math.hypot(o.x - f.x, o.y - f.y) > 110 || Math.random() > 0.7) continue;
          k++;
          o.leap = { dir, D, H: H - 14 * k, start: now + 180 * k, above: false };
        }
      }
    }
    setTimeout(leap, rand(2500, 6500));
  };
  setTimeout(leap, 1800);
}

// Closing windows: the red X shrinks a window into a bubble (carrying its icon) that sinks to the dock at the
// bottom of the screen and becomes the button there; clicking it brings the window back where it was.
{
  const dock = document.createElement("nav");
  dock.className = "dock";
  dock.setAttribute("aria-label", "Closed windows");
  document.body.append(dock);
  const SPRING = "cubic-bezier(.2, 1.5, .35, 1)";

  // A dock slot opens or closes by animating its width and margins, so the neighbours slide over.
  const SLOT: Keyframe[] = [{ width: "0px", marginLeft: "0px", marginRight: "0px" }, { width: "44px", marginLeft: "5px", marginRight: "5px" }];
  const SLIDE = { duration: 450, easing: "cubic-bezier(.3, 0, .2, 1)" };

  // Sinks from (x, y) into `slot` (an invisible dock button holding its place): it sinks against water drag
  // at its own pace, wanders on a few slow random sways, is steered toward the slot more and more as it nears
  // the dock's height, and settles in on a soft spring, shrinking to dock size on the way. Everything keys off
  // the distance to the slot (not how far it has come), so a bubble that starts below the dock or gets
  // scrolled around still homes in instead of hovering beside it. It moves in the scene's
  // world coordinates, so scrolling carries it along with the water, while the slot stays put on screen
  // (re-read every frame, so the bubble also lands right while the dock shifts); far from the slot after a
  // scroll, it sinks faster to catch up. It's the page's doing, not the sea's, so it runs on the page's clock:
  // on the sea clock a bubble sent off while the sea is paused would never land, leaving its window (the
  // media player, with the play button) closed for good.
  const sinkTo = (slot: HTMLElement, icon: string, x: number, y: number, done: () => void) => {
    const el = document.createElement("i");
    el.className = "float-bubble";
    el.setAttribute("aria-hidden", "true");
    el.innerHTML = `<span class="icon">${icon}</span>`;
    el.style.transform = `translate(${x}px, ${y}px)`;
    document.body.append(el);
    el.animate([{ scale: 0 }, { scale: 1 }], { duration: 300, easing: SPRING });
    const sink = rand(120, 170); // terminal sinking speed, px/s
    const sways = Array.from({ length: 3 }, () => ({ a: rand(25, 60), f: rand(0.7, 2.4), p: rand(0, 6.3) }));
    const t0 = performance.now();
    let wy = y + camera(), vx = rand(-20, 20), vy = -30, last = t0, wasAir = y < waterline();
    // once within reach the bubble rides with the slot on screen: a spring pulls its offset to 0, so
    // scrolling can't knock it off the landing
    let near: { ox: number; oy: number } | null = null;
    const step = (): void => {
      const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000), t = (now - t0) / 1000, cam = camera();
      last = now;
      // the slot is on screen; in world coordinates it moves with the scroll
      const r = slot.getBoundingClientRect(), tx = r.left + r.width / 2, sty = r.top + r.height / 2, ty = sty + cam;
      let dist = Math.hypot(tx - x, ty - wy);
      if (!near && dist <= 70) near = { ox: x - tx, oy: wy - ty };
      if (near) {
        vx += (-7 * near.ox - 4.5 * vx) * dt;
        vy += (-7 * near.oy - 4.5 * vy) * dt;
        near.ox += vx * dt;
        near.oy += vy * dt;
        x = tx + near.ox;
        y = sty + near.oy;
        wy = y + cam;
        dist = Math.hypot(near.ox, near.oy);
      } else {
        let ax = 0;
        // wander, fading out as it gets close
        for (const s of sways) ax += s.a * Math.sin(t * s.f + s.p);
        ax *= smooth(60, 250, dist);
        // drag toward the sinking speed (rising if it's below the slot; faster when far behind after a scroll),
        // easing off near the dock's height so a bubble still off to the side hovers there while it's steered in
        const speed = sink + Math.max(0, dist - 400) * 0.6;
        const ay = (Math.max(-speed, Math.min(speed, (ty - wy) * 2.5)) - vy) * 1.5;
        // steer sideways harder the nearer it is to the dock's height
        ax += (1 - smooth(60, 450, Math.abs(ty - wy))) * (2.5 * (tx - x) - 2 * vx);
        vx += ax * dt;
        vy += ay * dt;
        x += vx * dt;
        wy += vy * dt;
        y = wy - cam;
      }
      const shrink = 1 - smooth(0, 350, dist); // to dock size over the last stretch
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${(1 - shrink * (1 - r.width / 64)).toFixed(3)})`;
      if (wasAir && y > waterline()) {
        wasAir = false;
        if (glass) splash(x, waterline(), 0.5, true);
      }
      if ((near && dist < 3 && Math.hypot(vx, vy) < 30) || t > 12) {
        el.remove();
        done();
        return;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  // keyboard: the click came from Enter/Space (detail 0), so focus follows the window to the dock and back;
  // already: it was closed when the page was left, so it starts out in the dock
  const close = (win: HTMLElement, keyboard: boolean, already = false) => {
    if (win.dataset.closed) return; // a second click during the shrink
    win.dataset.closed = "1";
    const title = win.querySelector(".xp-title .t")!.textContent, icon = win.querySelector(".xp-title .icon")!.textContent;
    const r = win.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (already) win.classList.add("closed");
    else {
      // the window whisks shut and a bubble wobbles into being (rising fizz underwater, a soft bloop either way)
      sound?.play("ui-minimize-001", { x: cx, gain: 0.25 });
      if (!reduced) {
        sound?.bubble({ x: cx, f: 260, gain: 0.22, bus: "ui", delay: 0.14, wet: 0.2 });
        if (cy > waterline()) sound?.play("bubble-form", { x: cx, gain: 0.12, bus: "water", delay: 0.18 });
      }
      // script animations outrank the reveal animation, which otherwise holds opacity at 1
      const shrink = win.animate([{ scale: 1, opacity: 1 }, { scale: 0.1, opacity: 0 }], { duration: reduced ? 0 : 320, easing: "cubic-bezier(.5, 0, .75, 0)", fill: "forwards" });
      shrink.finished.then(() => { win.classList.add("closed"); shrink.cancel(); });
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.title = title;
    btn.setAttribute("aria-label", `Reopen ${title}`);
    btn.innerHTML = `<span class="icon">${icon}</span>`;
    dock.append(btn);
    if (!reduced && !already) btn.animate(SLOT, SLIDE);
    const arrived = () => {
      btn.classList.remove("arriving");
      const b = btn.getBoundingClientRect();
      sound?.play("drip", { x: b.left + b.width / 2, gain: 0.35, rate: 0.8 });
      if (!reduced) btn.animate([{ scale: 0.8 }, { scale: 1 }], { duration: 300, easing: SPRING });
      if (keyboard) btn.focus();
    };
    // (a window that was already closed is simply in the dock)
    if (!already && reduced) arrived();
    else if (!already) {
      btn.classList.add("arriving");
      sinkTo(btn, icon, cx, cy, arrived);
    }
    btn.addEventListener("click", (e) => {
      btn.disabled = true;
      // the bubble pops and the window springs back open
      const b = btn.getBoundingClientRect();
      sound?.play("pop", { x: b.left + b.width / 2, gain: 0.4 });
      sound?.play("ui-maximize-001", { x: b.left + b.width / 2, gain: 0.22, delay: 0.04 });
      if (reduced) btn.remove();
      else {
        // pop, then close the slot
        btn.animate([{ scale: 1, opacity: 1 }, { scale: 1.3, opacity: 0 }], { duration: 160, fill: "forwards" });
        btn.animate([...SLOT].reverse(), { ...SLIDE, delay: 120, fill: "forwards" }).finished.then(() => btn.remove());
      }
      delete win.dataset.closed;
      win.classList.remove("closed");
      win.animate([{ scale: 0.1, opacity: 0 }, { scale: 1, opacity: 1 }], { duration: reduced ? 0 : 420, easing: SPRING });
      if (e.detail === 0) win.querySelector<HTMLElement>(".xp-close")!.focus();
    });
  };
  for (const x of document.querySelectorAll<HTMLElement>(".xp-close")) x.addEventListener("click", (e) => close(x.closest<HTMLElement>(".xp")!, e.detail === 0));
  const wins = document.querySelectorAll<HTMLElement>(".xp");
  saved?.windows.forEach((w, i) => { if (w.closed && wins[i]) close(wins[i], false, true); });
}

// The media player's pause button freezes the whole sea: the shader clock and ripples (glass), everything on
// the sea clock, and all CSS animations; play picks up exactly where it stopped.
{
  const btn = document.querySelector<HTMLButtonElement>("[data-pause]")!, glyph = btn.querySelector(".icon")!;
  // quiet: no switch sound (a sea that was paused when the page was left stays paused)
  const setFrozen = (freeze: boolean, quiet = false) => {
    if (freeze) seaFrozenAt = performance.now();
    else {
      seaLost += performance.now() - seaFrozenAt!;
      seaFrozenAt = null;
    }
    glass?.freeze(freeze);
    // a switch, and the ambience tape-stops (or spins back up)
    if (!quiet) sound?.play("ui-switch-002", { gain: 0.3, rate: freeze ? 1 : 1.12 });
    sound?.freeze(freeze);
    document.documentElement.classList.toggle("sea-frozen", freeze);
    glyph.textContent = freeze ? "play_arrow" : "pause";
    btn.setAttribute("aria-pressed", String(freeze));
    btn.setAttribute("aria-label", freeze ? "Play the sea" : "Pause the sea");
  };
  btn.addEventListener("click", () => setFrozen(seaFrozenAt === null));
  if (saved?.paused) setFrozen(true, true);
}

// The speaker (or M) and volume slider control the whole mix. Raising the slider also unmutes.
{
  const btn = document.querySelector<HTMLButtonElement>("[data-sound]")!, slider = document.querySelector<HTMLInputElement>("[data-volume]")!;
  if (!sound) btn.closest<HTMLElement>(".vol")!.hidden = true;
  else {
    const show = () => {
      const on = !sound.muted, l = sound.level;
      btn.querySelector(".icon")!.textContent = !on ? "volume_off" : l === 0 ? "volume_mute" : l < 0.5 ? "volume_down" : "volume_up";
      btn.setAttribute("aria-pressed", String(on));
      btn.title = on ? "Sound on (M)" : "Sound off (M)";
      slider.value = String(Math.round(l * 100));
      slider.style.setProperty("--v", `${slider.value}%`);
      slider.setAttribute("aria-valuetext", `${slider.value}%`);
    };
    const adjust = () => {
      const level = slider.valueAsNumber / 100;
      sound.setLevel(level);
      if (sound.muted && level > 0) sound.setMuted(false);
      show();
    };
    slider.addEventListener("input", adjust);
    slider.addEventListener("change", adjust);
    const toggle = () => {
      if (sound.muted) {
        sound.setMuted(false);
        sound.play("ui-toggle-001", { gain: 0.3 });
      } else {
        sound.play("ui-toggle-002", { gain: 0.3 });
        sound.setMuted(true);
      }
      show();
    };
    show();
    btn.addEventListener("click", toggle);
    window.addEventListener("keydown", (e) => {
      if (e.key.toLowerCase() === "m" && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) toggle();
    });
  }
}

// The clam belongs to the sand, not the desktop windows. A real button keeps it keyboard accessible
// and excludes it from feeding and planting. Its playhead is independent of the sea clock.
if (sound) {
  const place = () => {
    clamX = Math.round(innerWidth * 0.81);
    clamY = floorAt(clamX) + 3;
    clam.style.transform = `translate(${clamX}px, ${Math.round(clamY - camera() + 5)}px)`;
  };
  if (!glass) {
    const icon = document.createElement("span");
    icon.className = "tbtn icon";
    icon.textContent = "music_note";
    clam.append(icon);
  }
  place();
  clam.hidden = false;
  io.observe(clam);
  for (const type of ["scroll", "resize"]) window.addEventListener(type, place, { passive: true });
  clam.addEventListener("focus", () => {
    if (clam.matches(":focus-visible") && clam.getBoundingClientRect().bottom > innerHeight) {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
    }
  });
  clam.addEventListener("click", () => {
    showMusic(!musicOn);
    sound.setMusic(musicOn);
  });
}

// The mix follows the view: how far it has gone under the water (0 with the sky in view, 1 once the
// surface has scrolled away) muffles the air and opens up the sea, and the beds crossfade with it, with
// day and night, and with the weather (birds and crickets hush in the rain; light rain, then a downpour).
// Underwater, the odd few bubbles drift up somewhere nearby.
if (sound) {
  let last = -1, lastNight = -1, lastRain = -1;
  let submerged = waterline() < innerHeight * 0.45, crossedAt = -Infinity;
  const mix = () => {
    const V = innerHeight, under = smooth(V * 0.8, V * 0.1, waterline()), n = night, R = weather.level;
    // Leave a band around the listener so small scroll reversals can't keep firing splashes.
    if (submerged ? under < 0.35 : under > 0.65) {
      submerged = !submerged;
      const now = seaNow();
      if (seaFrozenAt === null && now - crossedAt > 900) {
        crossedAt = now;
        if (submerged) sound.play("bubble-form", { bus: "water", gain: 0.17, rate: 0.85 });
        else {
          sound.play("splash-out", { bus: "air", gain: 0.23, rate: 0.95 });
          sound.play("drip", { bus: "air", gain: 0.12, delay: 0.3 });
        }
      }
    }
    if (under > 0.4 && seaFrozenAt === null && Math.random() < 0.03) {
      const x = rand(0, innerWidth);
      for (let i = 0; i < 3; i++) sound.bubble({ x: x + rand(-30, 30), f: rand(450, 1100), gain: 0.035, delay: i * rand(0.05, 0.15), wet: 0.3 });
    }
    if (Math.abs(under - last) < 0.003 && Math.abs(n - lastNight) < 0.003 && Math.abs(R - lastRain) < 0.003) return;
    last = under; lastNight = n; lastRain = R;
    sound.filter("air", 20000 * (600 / 20000) ** under);
    sound.filter("water", 1400 * (20000 / 1400) ** under);
    sound.send("water", 0.1 + 0.3 * under);
    // Crossfade in power: no hollow spot at dusk or two full-strength rain beds in a storm.
    const air = 1 - 0.65 * under, rain = smooth(0, 0.5, R), storm = smooth(0.55, 1, R);
    sound.bed("bed-under", 0.1 + 0.28 * under);
    sound.bed("bed-day", 0.35 * air * Math.sqrt((1 - n) * (1 - rain)));
    sound.bed("bed-night", 0.32 * air * Math.sqrt(n * (1 - 0.96 * rain)));
    sound.bed("bed-rain", 0.36 * air * Math.sqrt(rain * (1 - 0.85 * storm)));
    sound.bed("bed-storm", 0.46 * air * Math.sqrt(storm));
  };
  mix();
  setInterval(mix, 100);
}

// ---------- settings window ----------
// ↑ ↑ ↓ ↓ ← → ← → B A (or ?cheats) opens a window of the aquarium's settings (./settings): its limits and
// pacing, as sliders and switches grouped Sea, Baby fish, Sky and Display, kept in this browser only. The
// code again, its close button or Escape shuts it. It's an XP window like the rest (dragged by its title bar)
// but stands apart: fixed in the middle of the view, after the page's own windows (so their saved positions,
// kept in page order, still line up).
{
  const CODE = ["arrowup", "arrowup", "arrowdown", "arrowdown", "arrowleft", "arrowright", "arrowleft", "arrowright", "b", "a"];
  const show = (s: Setting, v: number) =>
    s.options ? "" : s.toggle ? (v ? "On" : "Off") : s.unit === "×" ? `${v}×` : s.unit === "%" ? `${v}%` : s.unit ? `${v} ${s.unit}` : `${v}`;
  let win: HTMLElement | null = null;
  const build = () => {
    const w = document.createElement("article");
    w.className = "xp cheats";
    w.setAttribute("role", "dialog");
    w.setAttribute("aria-label", "Aquarium settings");
    w.tabIndex = -1;
    const groups = [...new Set(SETTINGS.map((s) => s.group))];
    w.innerHTML = `
      <div class="xp-title"><span class="icon">tune</span><span class="t">Aquarium Settings</span><button type="button" class="xp-close" aria-label="Close"></button></div>
      <div class="xp-body cheats-body">
        <p class="cheats-note">Cheat code accepted! Change how the aquarium runs; it's saved in this browser only.</p>
        ${groups.map((g) => `<fieldset><legend>${g}</legend>${SETTINGS.filter((s) => s.group === g).map((s) => `
          <label class="cheat"><span>${s.label}${s.reload ? ' <i title="applies after a reload">↻</i>' : ""}</span>${s.options
            ? `<select data-key="${s.key}">${s.options.map((o, i) => `<option value="${i}">${o}</option>`).join("")}</select>`
            : s.toggle
            ? `<input type="checkbox" data-key="${s.key}">`
            : `<input type="range" data-key="${s.key}" min="${s.min}" max="${s.max}" step="${s.step}">`}<output></output></label>`).join("")}</fieldset>`).join("")}
        <div class="cheats-foot"><button type="button" class="cheats-btn" data-act="reset">Reset all</button><span class="cheats-reload" hidden>↻ Reload to apply <button type="button" class="cheats-btn" data-act="reload">Reload</button></span></div>
      </div>`;
    // each control shows its value (and a range fills its track up to the thumb)
    const sync = () => {
      for (const input of w.querySelectorAll<HTMLInputElement>("[data-key]")) {
        const s = SETTINGS.find((x) => x.key === input.dataset.key)!, v = cfg[s.key];
        if (s.toggle) input.checked = !!v;
        else if (s.options) input.value = String(v);
        else {
          input.value = String(v);
          input.style.setProperty("--v", `${((v - s.min) / (s.max - s.min)) * 100}%`);
        }
        input.nextElementSibling!.textContent = show(s, v);
      }
      w.querySelector<HTMLElement>(".cheats-reload")!.hidden = !needsReload();
    };
    w.addEventListener("input", (e) => {
      const input = targetOf(e) as HTMLInputElement, key = input.dataset.key as Setting["key"] | undefined;
      if (!key) return;
      setSetting(key, input.type === "checkbox" ? Number(input.checked) : Number(input.value));
      sync();
    });
    // A single detent on release, not a stream of ticks while dragging.
    w.addEventListener("change", (e) => {
      const input = targetOf(e);
      if (input instanceof HTMLInputElement && input.type === "checkbox") {
        sound?.play(input.checked ? "ui-toggle-001" : "ui-toggle-002", { gain: 0.14 });
      } else sound?.play("ui-select-001", { gain: 0.18, gap: 80 });
    });
    w.addEventListener("click", (e) => {
      const act = targetOf(e).closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act === "reset") { resetSettings(); sync(); sound?.play("ui-select-001", { gain: 0.2 }); }
      else if (act === "reload") location.reload();
      else if (targetOf(e).closest(".xp-close")) toggle(false);
    });
    draggable(w);
    sync();
    return w;
  };
  const toggle = (open = !win?.isConnected) => {
    if (!open) { win?.remove(); sound?.play("ui-minimize-001", { gain: 0.15 }); return; }
    win ??= build();
    document.body.append(win);
    win.style.zIndex = String(++z);
    win.focus({ preventScroll: true });
    // a little fanfare: a rising glass arpeggio
    sound?.chime([784, 987.8, 1174.7, 1568, 1975.5], { gain: 0.08, gap: 0.07, wet: 0.5 });
  };
  // the last keys pressed, as many as the code is long
  const typed: string[] = [];
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && win?.isConnected) { toggle(false); return; }
    // (not while using a control, where arrows move it)
    if (targetOf(e).closest("input, textarea, select")) return;
    typed.push(e.key.toLowerCase());
    if (typed.length > CODE.length) typed.shift();
    if (typed.length === CODE.length && typed.every((k, i) => k === CODE[i])) { typed.length = 0; toggle(); }
  });
  if (new URLSearchParams(location.search).has("cheats")) toggle(true);
}

// ---------- properties window ----------
// Your stats (./stats) as an XP Properties dialog: right-click the scene for the desktop's context menu and pick
// Properties, press Alt+Enter, or click your name tag. General: who and where you are, when you first came,
// your visits and time here, and where your food went as a disk-space pie (eaten by fish; by the crab and the
// gulls; gone to waste). Statistics: counts of what you've done and seen. It updates every second while open;
// OK, Cancel, its close button or Escape shut it. Fixed in the middle of the view, like the settings window.
{
  // the pie's slices: the stats in each, label and swatch class
  const FOOD: [StatKey[], string, string][] = [[["fishFed"], "Eaten by fish", "fish"], [["crabFed", "gullFed"], "By the crab and gulls", "others"], [["dissolved"], "Went to waste", "waste"]];
  const ROWS: [string, [StatKey, string][]][] = [
    ["Feeding", [["flakes", "Food dropped"], ["fishFed", "Bites by fish"], ["crabFed", "Snapped up by the crab"], ["gullFed", "Taken by the gulls"]]],
    ["Things you did", [["bubbles", "Bubbles blown"], ["plants", "Plants planted"], ["pulled", "Plants pulled up"], ["flips", "Days and nights turned"], ["wishes", "Wishes made"], ["horns", "Boat horns honked"], ["gulls", "Seagulls bothered"]]],
    ["Things you saw", [["leaps", "Fish leaps"], ["broods", "Broods of fry"], ["stars", "Shooting stars"], ["planes", "Planes"], ["boats", "Boats"], ["visitors", "Rare visitors"]]],
  ];
  const num = (n: number) => Math.round(n).toLocaleString("en-US");
  const plural = (n: number, one: string) => `${num(n)} ${one}${Math.round(n) === 1 ? "" : "s"}`;
  const spent = (s: number) => (s < 60 ? plural(s, "second") : s < 3600 ? plural(Math.floor(s / 60), "minute") : `${plural(Math.floor(s / 3600), "hour")} ${plural(Math.floor(s / 60) % 60, "minute")}`);
  // where you are, by your time zone's city
  const place = ZONE.split("/").pop()?.replaceAll("_", " ") || "Somewhere";
  const pet = document.querySelector<HTMLCanvasElement>("[data-you-pet]")!;
  let win: HTMLElement | null = null, timer = 0;
  const refresh = () => {
    const w = win!;
    for (const el of w.querySelectorAll<HTMLElement>("[data-s]")) {
      const k = el.dataset.s as keyof typeof stats;
      el.textContent = k === "since"
        ? new Date(stats.since).toLocaleString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })
        : k === "seconds" ? spent(stats.seconds) : num(stats[k]);
    }
    const parts = FOOD.map(([keys]) => keys.reduce((s, k) => s + stats[k], 0)), total = parts[0] + parts[1] + parts[2];
    FOOD.forEach(([, , cls], i) => { w.querySelector(`[data-food="${cls}"]`)!.textContent = plural(parts[i], "flake"); });
    const pie = w.querySelector<HTMLElement>(".pie")!;
    pie.style.setProperty("--a", `${total ? (parts[0] / total) * 360 : 0}deg`);
    pie.style.setProperty("--b", `${total ? ((parts[0] + parts[1]) / total) * 360 : 0}deg`);
    pie.classList.toggle("empty", !total);
    pie.setAttribute("aria-label", total ? FOOD.map(([, label], i) => `${label}: ${Math.round((parts[i] / total) * 100)}%`).join(", ") : "No food yet");
    // your creature, as in your name tag
    const g = w.querySelector<HTMLCanvasElement>(".props-bead canvas")!.getContext("2d")!;
    g.clearRect(0, 0, 18, 18);
    g.drawImage(pet, 0, 0);
  };
  const build = () => {
    const w = document.createElement("article");
    w.className = "xp props";
    w.setAttribute("role", "dialog");
    w.setAttribute("aria-label", "Your properties");
    w.tabIndex = -1;
    w.style.setProperty("--hue", String(you.hue));
    w.innerHTML = `
      <div class="xp-title"><span class="icon">info</span><span class="t"></span><button type="button" class="xp-close" aria-label="Close"></button></div>
      <div class="xp-body props-body">
        <div class="props-tabs" role="tablist"><button type="button" role="tab" aria-selected="true" data-tab="general">General</button><button type="button" role="tab" aria-selected="false" data-tab="stats">Statistics</button></div>
        <div class="props-page" role="tabpanel" data-page="general">
          <div class="props-head"><span class="you-bead props-bead" aria-hidden="true"><canvas width="18" height="18"></canvas></span><input class="props-name" readonly aria-label="Name"></div>
          <dl class="props-list"><dt>Type:</dt><dd>Aquarium visitor</dd><dt>Location:</dt><dd data-place></dd></dl>
          <dl class="props-list"><dt>First visit:</dt><dd data-s="since"></dd><dt>Visits:</dt><dd data-s="visits"></dd><dt>Time here:</dt><dd data-s="seconds"></dd></dl>
          <div class="props-food">
            <ul>${FOOD.map(([, label, cls]) => `<li><i class="swatch ${cls}"></i><span>${label}:</span><b data-food="${cls}"></b></li>`).join("")}</ul>
            <div class="pie" role="img"></div>
          </div>
        </div>
        <div class="props-page" role="tabpanel" data-page="stats" hidden>
          ${ROWS.map(([group, rows]) => `<fieldset><legend>${group}</legend><dl class="props-list">${rows.map(([k, label]) => `<dt>${label}:</dt><dd data-s="${k}"></dd>`).join("")}</dl></fieldset>`).join("")}
        </div>
        <div class="props-foot"><button type="button" class="cheats-btn" data-act="close">OK</button><button type="button" class="cheats-btn" data-act="close">Cancel</button><button type="button" class="cheats-btn" disabled>Apply</button></div>
      </div>`;
    w.querySelector(".t")!.textContent = `${you.name} Properties`;
    w.querySelector<HTMLInputElement>(".props-name")!.value = you.name;
    w.querySelector("[data-place]")!.textContent = place;
    w.addEventListener("click", (e) => {
      const t = targetOf(e), tab = t.closest<HTMLElement>("[data-tab]")?.dataset.tab;
      if (tab) {
        if (t.closest("[aria-selected='true']")) return;
        sound?.play("ui-select-001", { gain: 0.22 });
        for (const b of w.querySelectorAll<HTMLElement>("[data-tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
        for (const p of w.querySelectorAll<HTMLElement>("[data-page]")) p.hidden = p.dataset.page !== tab;
      } else if (t.closest(".xp-close, [data-act='close']")) toggle(false);
    });
    draggable(w);
    return w;
  };
  const toggle = (open = !win?.isConnected) => {
    clearInterval(timer);
    if (!open) { win?.remove(); sound?.play("ui-minimize-001", { gain: 0.15 }); return; }
    win ??= build();
    document.body.append(win);
    win.style.zIndex = String(++z);
    refresh();
    timer = window.setInterval(refresh, 1000);
    win.focus({ preventScroll: true });
    sound?.play("ui-maximize-001", { gain: 0.2 });
  };
  document.querySelector("[data-you]")!.addEventListener("click", () => toggle(true));
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && win?.isConnected) toggle(false);
    else if (e.key === "Enter" && e.altKey) { e.preventDefault(); toggle(); }
  });

  // the desktop's context menu, on a right-click (or a long press) over the scene; the page's windows, links and
  // controls keep the browser's own
  let menu: HTMLElement | null = null;
  const closeMenu = () => { menu?.remove(); menu = null; };
  window.addEventListener("contextmenu", (e) => {
    closeMenu();
    if (targetOf(e).closest("a, button, input, select, textarea, .xp, [data-you]")) return;
    e.preventDefault();
    const m = (menu = document.createElement("div"));
    m.className = "xp-menu";
    m.setAttribute("role", "menu");
    m.innerHTML = `<button type="button" role="menuitem" data-act="refresh">Refresh</button><hr><button type="button" role="menuitem" data-act="clear"${plants.length ? "" : " disabled"}>Clear all plants</button><hr><button type="button" role="menuitem" data-act="props">Properties</button>`;
    m.addEventListener("click", (ev) => {
      const act = targetOf(ev).closest<HTMLElement>("[data-act]")?.dataset.act;
      closeMenu();
      if (act === "refresh") location.reload();
      else if (act === "clear") [...plants].forEach((p, i) => pullUp(p, i * 70));
      else if (act === "props") toggle(true);
    });
    document.body.append(m);
    // at the pointer, kept on screen
    m.style.left = `${Math.min(e.clientX, innerWidth - m.offsetWidth - 4)}px`;
    m.style.top = `${Math.min(e.clientY, innerHeight - m.offsetHeight - 4)}px`;
    m.querySelector<HTMLElement>("button")!.focus({ preventScroll: true });
    sound?.play("ui-tick-001", { x: e.clientX, gain: 0.15 });
  });
  window.addEventListener("pointerdown", (e) => { if (menu && !menu.contains(targetOf(e))) closeMenu(); }, { capture: true });
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
  for (const type of ["scroll", "resize", "blur"]) window.addEventListener(type, closeMenu, { passive: true });
}

// ---------- saved state: the sea, and saving ----------
// (The fish, plants and food come back here, before the first frame; the rest came back where it's set up.)
if (saved) {
  const W = innerWidth, V = innerHeight;
  saved.fish.forEach((was, i) => {
    const f = SCHOOL[i];
    if (!was || !f) return;
    const [x, y, vx, vy, face, fed] = was;
    Object.assign(f, { x: x * W, y: y * V, vx: vx * W, vy: vy * V, face, fed, size: f.w * (1 + fed) });
  });
  for (const [parent, x, y, vx, vy, born, ate, leaving] of (saved.fry ?? []).slice(0, cfg.maxFry)) {
    if (!SCHOOL[parent]) continue;
    fry.push({ parent, x: x * W, y: y * V, vx: vx * W, vy: vy * V, born, ate, ...fryPlace(SCHOOL[parent].w), spin: 0, face: Math.sign(vx) || 1, beat: rand(0, 6.3), leaving });
  }
  for (const p of saved.plants.slice(0, cfg.maxPlants)) plants.push({ ...p, x: p.x * W });
  for (const p of saved.pellets.slice(-cfg.food)) pellets.push({ ...p, x: p.x * W, y: p.y * V, vx: p.vx * W, vy: p.vy * V });
}
{
  const save = () => {
    const W = innerWidth, V = innerHeight;
    const state: SavedState = {
      v: 1,
      sea: seaNow(),
      paused: seaFrozenAt !== null,
      flipped,
      weather: { level: weather.level, target: weather.target, storm: weather.storm },
      windows: [...document.querySelectorAll<HTMLElement>(".xp")].map((w) => ({
        closed: w.dataset.closed === "1",
        dx: parseFloat(w.style.getPropertyValue("--dx")) || 0,
        dy: parseFloat(w.style.getPropertyValue("--dy")) || 0,
      })),
      fish: SCHOOL.map((f) => (f.x === null ? null : [f.x / W, f.y / V, f.vx / W, f.vy / V, f.face, f.fed])),
      fry: fry.map((b) => [b.parent, b.x / W, b.y / V, b.vx / W, b.vy / V, b.born, b.ate, b.leaving]),
      plants: plants.map((p) => ({ ...p, x: p.x / W })),
      pellets: pellets.map((p) => ({ ...p, x: p.x / W, y: p.y / V, vx: p.vx / W, vy: p.vy / V })),
    };
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(state));
    } catch {
      // storage full or off: the page just starts fresh next time
    }
  };
  setInterval(save, 5000);
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });
}
