// ---------- your stats ----------
// What you've done and seen in the aquarium, for the Properties window (right-click the scene, Alt+Enter, or
// your name tag): counts kept in this browser only (localStorage "aqua-stats"), with when you first came, how
// many visits (one a browser session) and the time you've spent here while the page was in view.

export const STAT_KEYS = [
  "flakes", "fishFed", "crabFed", "gullFed", "dissolved", "bubbles", "plants", "pulled", "flips", "wishes", "horns", "gulls",
  "leaps", "broods", "planes", "boats", "stars", "visitors",
] as const;
export type StatKey = (typeof STAT_KEYS)[number];
export type Stats = Record<StatKey, number> & { since: number; visits: number; seconds: number };

const KEY = "aqua-stats";
export const stats: Stats = (() => {
  const s = { ...Object.fromEntries(STAT_KEYS.map((k) => [k, 0])), since: Date.now(), visits: 0, seconds: 0 } as Stats;
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (kept && typeof kept === "object") {
      for (const k of Object.keys(s) as (keyof Stats)[]) {
        const v = (kept as Record<string, unknown>)[k];
        if (typeof v === "number" && Number.isFinite(v) && v >= 0) s[k] = v;
      }
    }
  } catch {
    // unreadable: start over
  }
  return s;
})();
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(stats));
  } catch {
    // storage full or blocked: they last this visit
  }
};
try {
  if (!sessionStorage.getItem(KEY)) {
    sessionStorage.setItem(KEY, "1");
    stats.visits++;
  }
} catch {
  stats.visits ||= 1;
}

export const stat = (key: StatKey, n = 1) => {
  stats[key] += n;
};

// the time here, a second at a time while the page is in view; saved every 10 s and on the way out
setInterval(() => {
  if (!document.hidden) stats.seconds++;
}, 1000);
setInterval(save, 10000);
addEventListener("pagehide", save);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) save();
});
