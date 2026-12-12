import { FILTERS } from "./glass";

// ---------- local settings ----------
// The aquarium's limits and pacing, changed in the settings window (the Konami code opens it, or ?cheats) and
// kept in this browser only (localStorage "aqua-settings", only the ones changed from their defaults). The
// defaults are how the page normally runs. `cfg` is live: the page reads it as it goes, so most changes take
// effect at once; the few marked `reload` are read once at start.

export const DEFAULTS = {
  food: 40,
  foodRest: 8,
  plantRoom: 16,
  maxPlants: 40,
  fishSpeed: 1,
  plump: 60,
  island: 1,
  gulls: 2,
  maxFry: 12,
  growMin: 4,
  broodGap: 90,
  stars: 1,
  planes: 1,
  boats: 1,
  visitors: 1,
  rain: 1,
  stormChance: 35,
  rainbowSec: 60,
  fireflies: 1,
  pixel: 3,
  colours: 8,
  drawnCursor: 1,
  sparkles: 1,
  screensaver: 60,
  filter: 0,
  bloom: 100,
};
export type SettingKey = keyof typeof DEFAULTS;

// how one shows in the window: its group, label, range and unit; a toggle is 0/1, a choice the index of one
// of its options; `reload` ones apply after a reload
export interface Setting { key: SettingKey; group: string; label: string; min: number; max: number; step: number; unit?: string; toggle?: boolean; options?: string[]; reload?: boolean }
export const SETTINGS: Setting[] = [
  { key: "food", group: "Sea", label: "Food in the water at once", min: 5, max: 200, step: 5 },
  { key: "foodRest", group: "Sea", label: "Food lies on the sand for", min: 2, max: 60, step: 1, unit: "s" },
  { key: "plantRoom", group: "Sea", label: "Plants the fish leave alone", min: 0, max: 60, step: 1 },
  { key: "maxPlants", group: "Sea", label: "Most plants", min: 1, max: 120, step: 1 },
  { key: "fishSpeed", group: "Sea", label: "Fish speed", min: 0.25, max: 3, step: 0.25, unit: "×" },
  { key: "plump", group: "Sea", label: "How plump fed fish get", min: 0, max: 200, step: 10, unit: "%" },
  { key: "island", group: "Sea", label: "Island", min: 0, max: 1, step: 1, toggle: true },
  { key: "gulls", group: "Sea", label: "Seagulls on the island", min: 0, max: 8, step: 1 },
  { key: "maxFry", group: "Baby fish", label: "Most fry at once (0: none)", min: 0, max: 60, step: 1 },
  { key: "growMin", group: "Baby fish", label: "They grow up over", min: 0.5, max: 30, step: 0.5, unit: "min" },
  { key: "broodGap", group: "Baby fish", label: "A fish's broods at least", min: 10, max: 600, step: 10, unit: "s apart" },
  { key: "stars", group: "Sky", label: "Shooting stars", min: 0, max: 10, step: 0.5, unit: "×" },
  { key: "planes", group: "Sky", label: "Planes", min: 0, max: 10, step: 0.5, unit: "×" },
  { key: "boats", group: "Sky", label: "Boats", min: 0, max: 10, step: 0.5, unit: "×" },
  { key: "visitors", group: "Sky", label: "Rare visitors in the sea", min: 0, max: 10, step: 0.5, unit: "×" },
  { key: "rain", group: "Sky", label: "How often it rains", min: 0, max: 5, step: 0.25, unit: "×" },
  { key: "stormChance", group: "Sky", label: "Rain that turns to storm", min: 0, max: 100, step: 5, unit: "%" },
  { key: "rainbowSec", group: "Sky", label: "A rainbow lasts", min: 10, max: 300, step: 10, unit: "s" },
  { key: "fireflies", group: "Sky", label: "Fireflies", min: 0, max: 4, step: 0.25, unit: "×" },
  { key: "filter", group: "Display", label: "Filter", min: 0, max: FILTERS.length - 1, step: 1, options: FILTERS },
  { key: "bloom", group: "Display", label: "Bloom", min: 0, max: 200, step: 10, unit: "%" },
  { key: "pixel", group: "Display", label: "Pixel size", min: 1, max: 6, step: 1, unit: "px", reload: true },
  { key: "colours", group: "Display", label: "Colour levels", min: 2, max: 32, step: 1, reload: true },
  { key: "drawnCursor", group: "Display", label: "Animated cursor", min: 0, max: 1, step: 1, toggle: true, reload: true },
  { key: "sparkles", group: "Display", label: "Cursor sparkles", min: 0, max: 1, step: 1, toggle: true },
  { key: "screensaver", group: "Display", label: "Screensaver after (0: never)", min: 0, max: 600, step: 15, unit: "s" },
];

const KEY = "aqua-settings";
const META = Object.fromEntries(SETTINGS.map((s) => [s.key, s])) as Record<SettingKey, Setting>;
// a value fitted to its range and step
const fit = (key: SettingKey, v: number) => {
  const s = META[key];
  if (!Number.isFinite(v)) return DEFAULTS[key];
  return Math.min(s.max, Math.max(s.min, Math.round((v - s.min) / s.step) * s.step + s.min));
};
export const cfg: Record<SettingKey, number> = { ...DEFAULTS };
try {
  const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Record<SettingKey, number>>;
  for (const key of Object.keys(DEFAULTS) as SettingKey[]) if (typeof stored[key] === "number") cfg[key] = fit(key, stored[key]);
} catch {
  // unreadable: the defaults
}
// the values the page started with (the `reload` ones stay at these until the next load)
export const atStart: Readonly<Record<SettingKey, number>> = { ...cfg };

const listeners = new Set<(key: SettingKey) => void>();
export const onSetting = (fn: (key: SettingKey) => void) => { listeners.add(fn); };
const store = () => {
  const changed = Object.fromEntries((Object.keys(DEFAULTS) as SettingKey[]).filter((k) => cfg[k] !== DEFAULTS[k]).map((k) => [k, cfg[k]]));
  try {
    if (Object.keys(changed).length) localStorage.setItem(KEY, JSON.stringify(changed));
    else localStorage.removeItem(KEY);
  } catch {
    // storage off: the change holds until the page is left
  }
};
export const setSetting = (key: SettingKey, v: number) => {
  cfg[key] = fit(key, v);
  store();
  for (const fn of listeners) fn(key);
};
export const resetSettings = () => {
  for (const key of Object.keys(DEFAULTS) as SettingKey[]) {
    if (cfg[key] === DEFAULTS[key]) continue;
    cfg[key] = DEFAULTS[key];
    for (const fn of listeners) fn(key);
  }
  store();
};
// whether a `reload` setting differs from what the page started with
export const needsReload = () => SETTINGS.some((s) => s.reload && cfg[s.key] !== atStart[s.key]);
