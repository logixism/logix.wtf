// The other people on the page right now (see ../../shared/swarm): the connection to /api/swarm, where you
// are for them, their name tags, and the corner badge with your own name. ./page draws them.
import { hueOf, isToken, visitorName } from "../../shared/swarm";
import type { SwarmHello, SwarmVisitor } from "../../shared/swarm";

export interface Visitor {
  id: string;
  name: string;
  hue: number;
  // where it's heading (swarm units, from the stream) and where it is (world px; x is null until drawn)
  tx: number;
  ty: number;
  x: number | null;
  y: number;
  // 0 a butterfly … 1 a jellyfish, easing after which side of the surface it's on
  jelly: number;
  // when it came and when it left the stream (performance.now ms; gone is null while it's here)
  born: number;
  gone: number | null;
  phase: number;
  tag: HTMLElement;
}

const token = (): string => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
// this device's id, kept across visits (a new one each visit where the browser keeps no storage)
const device = ((): string => {
  try {
    const kept = localStorage.getItem("aqua-device");
    if (kept !== null && isToken(kept)) return kept;
    const id = token();
    localStorage.setItem("aqua-device", id);
    return id;
  } catch {
    return token();
  }
})();

const layer = document.querySelector<HTMLElement>(".swarm")!;
const badge = document.querySelector<HTMLElement>("[data-you]")!;
const others = badge.querySelector<HTMLElement>("[data-you-others]")!;
// you, as the others see you (./page draws your creature in the badge)
export const you = { name: visitorName(device), hue: 0 };
you.hue = hueOf(you.name);
badge.querySelector<HTMLElement>("[data-you-name]")!.textContent = you.name;
badge.style.setProperty("--hue", String(you.hue));
badge.hidden = false;

export const visitors = new Map<string, Visitor>();

// a visitor that has faded out after leaving
export const forget = (v: Visitor): void => {
  visitors.delete(v.id);
  v.tag.remove();
};

let me: string | null = null;
let tab = "";
let events: EventSource | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;

const apply = (list: SwarmVisitor[]): void => {
  const now = performance.now(), here = new Set<string>();
  for (const [id, name, x, y] of list) {
    if (id === me) continue;
    here.add(id);
    let v = visitors.get(id);
    if (!v) {
      const tag = document.createElement("span");
      tag.className = "swarm-tag";
      tag.textContent = name;
      tag.style.setProperty("--hue", String(hueOf(name)));
      tag.hidden = true;
      layer.append(tag);
      v = { id, name, hue: hueOf(name), tx: x, ty: y, x: null, y: 0, jelly: 0, born: now, gone: null, phase: Math.random() * 6.3, tag };
      visitors.set(id, v);
    }
    v.tx = x;
    v.ty = y;
    v.gone = null;
  }
  for (const v of visitors.values()) if (!here.has(v.id) && v.gone === null) v.gone = now;
  others.hidden = here.size === 0;
  others.textContent = here.size === 1 ? " · 1 other here" : ` · ${here.size} others here`;
};

// (ack: the last token the server sent on the stream; reports echo it, showing the stream is being read)
let sent = { x: NaN, y: NaN }, sentAt = 0, posting = false, ack = "";

// one stream at a time: joining again ends the last one, and anything it still says is ignored
const connect = (): void => {
  clearTimeout(retry);
  events?.close();
  tab = token();
  me = null;
  ack = "";
  const source = new EventSource(`/api/swarm?tab=${tab}&device=${device}`);
  events = source;
  source.addEventListener("hello", (e) => {
    if (events !== source) return;
    me = (JSON.parse((e as MessageEvent<string>).data) as SwarmHello).you;
    sent = { x: NaN, y: NaN };
  });
  source.addEventListener("ack", (e) => {
    if (events === source) ack = (e as MessageEvent<string>).data;
  });
  source.onmessage = (e: MessageEvent<string>) => {
    if (events === source) apply(JSON.parse(e.data) as SwarmVisitor[]);
  };
  // After a dropped connection it reconnects by itself, but as the same tab, which the server may still be
  // letting go of (refused); then, or when there's no room, join again later as a new tab.
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED && events === source) {
      events = null;
      me = null;
      retry = setTimeout(connect, 5000);
    }
  };
};
const disconnect = (): void => {
  clearTimeout(retry);
  events?.close();
  events = null;
  me = null;
  const now = performance.now();
  for (const v of visitors.values()) v.gone ??= now;
  others.hidden = true;
};
// a hidden tab leaves (and comes back when shown)
document.addEventListener("visibilitychange", () => {
  if (document.hidden) disconnect();
  else if (events === null) connect();
});
if (!document.hidden) connect();

// Where you are, in swarm units; sent at most every 125 ms when it moves, and every 20 s regardless (the
// server lets go of a tab it hasn't heard from in 45 s).
export const report = (x: number, y: number): void => {
  const now = performance.now();
  if (me === null || posting || now - sentAt < 125) return;
  if (Math.abs(x - sent.x) < 0.002 && Math.abs(y - sent.y) < 0.002 && now - sentAt < 20_000) return;
  sent = { x, y };
  sentAt = now;
  posting = true;
  fetch("/api/swarm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tab, x: Math.round(x * 1e4) / 1e4, y: Math.round(y * 1e4) / 1e4, seen: ack }),
  })
    .then((response) => {
      // the server lost this tab (say it restarted): join again
      if (response.status === 404 && events !== null) {
        events.close();
        connect();
      }
    })
    .catch(() => undefined)
    .finally(() => {
      posting = false;
    });
};
