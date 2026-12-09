// Shared prototype behaviour: rotating name, mock/live activity, brand icons.
import { BRAND } from "./icons.js";

const params = new URLSearchParams(location.search);

for (const el of document.querySelectorAll("[data-brand]")) {
  el.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${BRAND[el.dataset.brand]}"/></svg>`;
}

// Rotating name
const names = ["logix.wtf", "logixism", "logix.lol", "logix"];
const nameEl = document.querySelector("[data-name]");
if (nameEl) {
  let i = 0;
  setInterval(async () => {
    i = (i + 1) % names.length;
    const out = nameEl.animate(
      [{ opacity: 1, filter: "blur(0)", transform: "none" }, { opacity: 0, filter: "blur(6px)", transform: "translateY(-.3em) scale(.92)" }],
      { duration: 200, easing: "cubic-bezier(.4,0,1,1)", fill: "forwards" },
    );
    await out.finished;
    nameEl.textContent = names[i];
    out.cancel();
    nameEl.animate(
      [{ opacity: 0, filter: "blur(6px)", transform: "translateY(.35em) scale(.92)" }, { opacity: 1, filter: "blur(0)", transform: "none" }],
      { duration: 480, easing: "cubic-bezier(.16,1,.3,1)" },
    );
  }, 2800);
}

// Activity
const MOCK = {
  active: true,
  icon: "graphic_eq",
  label: "Listening for",
  name: "Windowlicker",
  details: "Aphex Twin",
  art: "https://picsum.photos/seed/aerolagoon/400",
  start: Date.now() - 83_000,
  end: Date.now() - 83_000 + 367_000,
  href: "https://open.spotify.com/",
};

const $ = (s) => document.querySelector(s);
const fmt = (ms) => {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};

async function livePresence() {
  const res = await fetch("https://api.lanyard.rest/v1/users/804066391614423061");
  const { data } = await res.json();
  if (data.spotify) {
    return { active: true, icon: "graphic_eq", label: "Listening for", name: data.spotify.song, details: data.spotify.artist, art: data.spotify.album_art_url, start: data.spotify.timestamps.start, end: data.spotify.timestamps.end, href: `https://open.spotify.com/track/${data.spotify.track_id}` };
  }
  const a = data.activities.find((x) => x.type === 0);
  if (a) return { active: true, icon: "stadia_controller", label: "Playing for", name: a.name, details: a.details, start: a.timestamps?.start ?? Date.now() };
  return { active: false };
}

let act = params.get("state") === "idle" ? { active: false } : MOCK;
if (params.has("live")) act = await livePresence().catch(() => ({ active: false }));

function renderActivity() {
  const active = $("[data-active]"), idle = $("[data-idle]");
  if (!active) return;
  active.hidden = !act.active;
  if (idle) idle.hidden = act.active;
  document.documentElement.dataset.activity = act.active ? "active" : "idle";
  if (!act.active) return;
  $("[data-act-name]").textContent = act.name;
  $("[data-act-details]").textContent = act.details ?? "";
  $("[data-act-label]").textContent = act.label;
  for (const el of document.querySelectorAll("[data-act-icon]")) el.textContent = act.icon;
  for (const el of document.querySelectorAll("[data-act-art]")) {
    el.hidden = !act.art;
    if (act.art) el.src = act.art;
  }
  const link = $("[data-act-link]");
  if (link) { link.hidden = !act.href; link.href = act.href ?? "#"; }
  const tick = () => {
    const now = Date.now();
    const el = now - act.start;
    $("[data-act-elapsed]").textContent = fmt(el);
    const total = $("[data-act-total]");
    if (total) total.textContent = act.end ? `/ ${fmt(act.end - act.start)}` : "";
    const prog = $("[data-act-progress]");
    if (prog) {
      prog.hidden = !act.end;
      if (act.end) prog.style.setProperty("--p", String(Math.min(1, el / (act.end - act.start))));
    }
  };
  tick();
  setInterval(tick, 1000);
}
renderActivity();
