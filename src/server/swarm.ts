import { SWARM_X, SWARM_Y, isToken, visitorName } from "../shared/swarm";
import type { SwarmVisitor } from "../shared/swarm";

// The homepage's visitors, in memory: each open tab joins with a secret token (its key here, so only that
// tab can move it) and is shown to the others under a random public id. A tab is only shown once it has
// reported where it is. It leaves when its event stream closes, or once it has gone STALE_MS without
// reporting (tabs report at least every 20 s; a closed tab's stream can go unnoticed), which also ends its
// stream so a tab that's still there joins again.
const MAX_MEMBERS = 60;
const MAX_PER_ADDRESS = 6;
const TICK_MS = 125;
const MOVE_GAP_MS = 60;
const STALE_MS = 45_000;

type Member = {
  pub: string;
  name: string;
  address: string;
  x: number;
  y: number;
  placed: boolean;
  movedAt: number;
  seenAt: number;
  send: (chunk: string) => void;
  close: () => void;
};

const members = new Map<string, Member>();
const perAddress = new Map<string, number>();
let dirty = false;
let timer: ReturnType<typeof setInterval> | undefined;

// everyone placed, as an event
const snapshot = (): string => {
  const placed: SwarmVisitor[] = [];
  for (const m of members.values()) {
    if (m.placed) placed.push([m.pub, m.name, Math.round(m.x * 1e4) / 1e4, Math.round(m.y * 1e4) / 1e4]);
  }
  return `data: ${JSON.stringify(placed)}\n\n`;
};
// it goes out to everyone at most every TICK_MS, and only when something changed
const tick = (): void => {
  const now = Date.now();
  for (const [tab, m] of members) {
    if (now - m.seenAt > STALE_MS) {
      leave(tab);
      m.close();
    }
  }
  if (!dirty) return;
  dirty = false;
  const chunk = snapshot();
  for (const m of members.values()) m.send(chunk);
};

// attach starts sending to the tab, beginning with where everyone is now (others may be holding still);
// close ends its stream
export type Joined = { pub: string; name: string; attach(send: (chunk: string) => void, close: () => void): void };

// null when the tab or device token is malformed, the tab is already here, or there's no room
export function join(tab: string, device: string, address: string): Joined | null {
  if (!isToken(tab) || !isToken(device) || members.has(tab)) return null;
  if (members.size >= MAX_MEMBERS || (perAddress.get(address) ?? 0) >= MAX_PER_ADDRESS) return null;
  const member: Member = {
    pub: crypto.randomUUID().replaceAll("-", "").slice(0, 12),
    name: visitorName(device),
    address,
    x: 0,
    y: 0,
    placed: false,
    movedAt: 0,
    seenAt: Date.now(),
    send: () => undefined,
    close: () => undefined,
  };
  members.set(tab, member);
  perAddress.set(address, (perAddress.get(address) ?? 0) + 1);
  timer ??= setInterval(tick, TICK_MS);
  return {
    pub: member.pub,
    name: member.name,
    attach(send, close) {
      member.send = send;
      member.close = close;
      send(snapshot());
    },
  };
}

export function leave(tab: string): void {
  const member = members.get(tab);
  if (!member) return;
  members.delete(tab);
  const left = (perAddress.get(member.address) ?? 1) - 1;
  if (left > 0) perAddress.set(member.address, left);
  else perAddress.delete(member.address);
  if (member.placed) dirty = true;
  if (members.size === 0 && timer !== undefined) {
    clearInterval(timer);
    timer = undefined;
  }
}

const clamp = (value: number, [lo, hi]: readonly [number, number]): number => Math.min(hi, Math.max(lo, value));

// false for a tab that isn't here (its stream closed); moves closer together than MOVE_GAP_MS are dropped
export function move(tab: string, x: number, y: number): boolean {
  const member = members.get(tab);
  if (!member) return false;
  const now = Date.now();
  member.seenAt = now;
  if (now - member.movedAt < MOVE_GAP_MS) return true;
  member.x = clamp(x, SWARM_X);
  member.y = clamp(y, SWARM_Y);
  member.placed = true;
  member.movedAt = now;
  dirty = true;
  return true;
}
