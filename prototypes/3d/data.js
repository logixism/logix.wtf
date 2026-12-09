export { BRAND } from "../shared/icons.js";

export const NAMES = ["logix.wtf", "logixism", "logix.lol", "logix"];
export const MONKEYTYPE = "https://monkeytype.com/profile/logixlol";
export const AVATAR = "https://api.lanyard.rest/804066391614423061.webp";

export const PROJECTS = [
  { icon: "home", label: "This site", description: "Small personal page", href: "https://github.com/logixism/logix.wtf", trail: "github" },
  { icon: "trending_up", label: "JBValues", description: "The #1 value list for Roblox Jailbreak", href: "https://jbvalues.com/" },
  { icon: "chat", label: "BloxChat", description: "Roblox chat client that bypasses age verification", href: "https://github.com/logixism/bloxchat" },
];

export const SOCIALS = [
  { brand: "steam", label: "Steam", handle: "@/id/logixwtf", href: "https://store.steampowered.com/wishlist/id/logixwtf/", color: "#66c0f4" },
  { brand: "roblox", label: "Roblox", handle: "@logixism", href: "https://www.roblox.com/users/2947401001/profile", color: "#ff5e5e" },
  { brand: "discord", label: "Discord", handle: "@logix.lol", href: "https://discord.com/users/804066391614423061", color: "#8b9bff" },
];

export const VIEWS = 12481;

export const fmt = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};

const params = new URLSearchParams(location.search);

export async function getActivity() {
  if (params.get("state") === "idle") return { active: false };
  if (params.has("live")) {
    try {
      const { data } = await (await fetch("https://api.lanyard.rest/v1/users/804066391614423061")).json();
      if (data.spotify) {
        return { active: true, icon: "graphic_eq", label: "Listening for", name: data.spotify.song, details: data.spotify.artist, art: data.spotify.album_art_url, start: data.spotify.timestamps.start, end: data.spotify.timestamps.end, href: `https://open.spotify.com/track/${data.spotify.track_id}` };
      }
      const a = data.activities.find((x) => x.type === 0);
      if (a) return { active: true, icon: "stadia_controller", label: "Playing for", name: a.name, details: a.details, start: a.timestamps?.start ?? Date.now() };
    } catch {}
    return { active: false };
  }
  const start = Date.now() - 83_000;
  return { active: true, icon: "graphic_eq", label: "Listening for", name: "Windowlicker", details: "Aphex Twin", art: "https://picsum.photos/seed/aerolagoon/400", start, end: start + 367_000, href: "https://open.spotify.com/" };
}

export function loadFonts() {
  return Promise.all([
    document.fonts.load('900 64px "Nunito"'),
    document.fonts.load('700 40px "Nunito"'),
    document.fonts.load('600 40px "Nunito"'),
    document.fonts.load('48px "Material Symbols Rounded"', "graphic_eq home"),
  ]).catch(() => undefined);
}
