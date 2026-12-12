// Page content: brand icons and the mock/live activity (?live for Lanyard, ?state=idle).
import { BRAND } from "./icons.js";

const params = new URLSearchParams(location.search);

for (const el of document.querySelectorAll("[data-brand]")) {
  el.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${BRAND[el.dataset.brand]}"/></svg>`;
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

// `status` is Discord's: online, idle, dnd or offline
async function livePresence() {
  const res = await fetch("https://api.lanyard.rest/v1/users/804066391614423061");
  const { data } = await res.json();
  const status = data.discord_status;
  if (data.spotify) {
    return { status, active: true, icon: "graphic_eq", label: "Listening for", name: data.spotify.song, details: data.spotify.artist, art: data.spotify.album_art_url, start: data.spotify.timestamps.start, end: data.spotify.timestamps.end, href: `https://open.spotify.com/track/${data.spotify.track_id}` };
  }
  const a = data.activities.find((x) => x.type === 0);
  if (a) return { status, active: true, icon: "stadia_controller", label: "Playing for", name: a.name, details: a.details, start: a.timestamps?.start ?? Date.now() };
  return { status, active: false };
}

let act = params.get("state") === "idle" ? { active: false, status: "online" } : { ...MOCK, status: "online" };
if (params.has("live")) act = await livePresence().catch(() => ({ active: false, status: "online" }));

// the status bead on the avatar, worded the MSN way
const STATUS = { online: "Online", idle: "Away", dnd: "Busy", offline: "Offline" };
for (const el of document.querySelectorAll("[data-status]")) {
  el.dataset.status = act.status in STATUS ? act.status : "online";
  el.title = STATUS[el.dataset.status];
  el.setAttribute("aria-label", el.title);
}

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
