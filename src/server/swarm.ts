import { SWARM_X, SWARM_Y, isToken, visitorName } from "../shared/swarm";
import type { SwarmVisitor } from "../shared/swarm";

// The homepage's visitors, in memory: each open tab joins with a secret token (its key here, so only that
// tab can move it) and is shown to the others under a random public id. A tab is only shown once it has
// reported where it is. It leaves when its event stream closes, or once it has gone STALE_MS without
// reporting (tabs report at least every 20 s; a closed tab's stream can go unnoticed); its next report then
// finds it gone and it joins again.
// A slot (MAX_STREAMS in all, MAX_PER_ADDRESS from one address) is held for as long as the tab's stream is
// open, even once the tab has left: the server can't see whether a stream is being read (what it sends just
// piles up in memory if not), so a stream nobody reads mustn't be swappable for a fresh one. For the same
// reason a tab only gets where everyone is while it shows it's reading: every ACK_EVERY_MS it's sent a fresh
// random token, which its reports echo; a tab that hasn't echoed one for READ_MS gets just those tokens until
// it does.
const MAX_STREAMS = 60;
const MAX_PER_ADDRESS = 6;
const TICK_MS = 125;
const MOVE_GAP_MS = 60;
const STALE_MS = 45_000;
const ACK_EVERY_MS = 5_000;
const READ_MS = 30_000;

type Member = {
  pub: string;
  name: string;
  address: string;
  x: number;
  y: number;
  placed: boolean;
  movedAt: number;
  seenAt: number;
  // the token it was last sent and the one before (a report can cross a new one), when it was sent, and when
  // the tab last echoed one
  ack: string;
  ackWas: string;
  ackAt: number;
  readAt: number;
  send: (chunk: string) => void;
};

const members = new Map<string, Member>();
// open streams, from each address and in all
const perAddress = new Map<string, number>();
let open = 0;
let dirty = false;
let timer: ReturnType<typeof setInterval> | undefined;
const token = (): string => crypto.randomUUID().replaceAll("-", "");
const sendAck = (m: Member, now: number): void => {
  m.ackWas = m.ack;
  m.ack = token();
  m.ackAt = now;
  m.send(`event: ack\ndata: ${m.ack}\n\n`);
};

// everyone placed, as an event
const snapshot = (): string => {
  const placed: SwarmVisitor[] = [];
  for (const m of members.values()) {
    if (m.placed) placed.push([m.pub, m.name, Math.round(m.x * 1e4) / 1e4, Math.round(m.y * 1e4) / 1e4]);
  }
  return `data: ${JSON.stringify(placed)}\n\n`;
};
// it goes out at most every TICK_MS, only when something changed, and only to tabs reading it
const tick = (): void => {
  const now = Date.now();
  for (const [tab, m] of members) {
    if (now - m.seenAt > STALE_MS) {
      members.delete(tab);
      if (m.placed) dirty = true;
    } else if (now - m.ackAt >= ACK_EVERY_MS) sendAck(m, now);
  }
  if (!dirty) return;
  dirty = false;
  const chunk = snapshot();
  for (const m of members.values()) if (now - m.readAt <= READ_MS) m.send(chunk);
};

// attach starts sending to the tab, beginning with where everyone is now (others may be holding still) and
// its first token; release, when its stream has closed, lets go of the tab and its slot
export type Joined = { pub: string; name: string; attach(send: (chunk: string) => void): void; release(): void };

// null when the tab or device token is malformed, the tab is already here, or there's no room
export function join(tab: string, device: string, address: string): Joined | null {
  if (!isToken(tab) || !isToken(device) || members.has(tab)) return null;
  if (open >= MAX_STREAMS || (perAddress.get(address) ?? 0) >= MAX_PER_ADDRESS) return null;
  const now = Date.now();
  const member: Member = {
    pub: crypto.randomUUID().replaceAll("-", "").slice(0, 12),
    name: visitorName(device),
    address,
    x: 0,
    y: 0,
    placed: false,
    movedAt: 0,
    seenAt: now,
    ack: "",
    ackWas: "",
    ackAt: now,
    readAt: now,
    send: () => undefined,
  };
  members.set(tab, member);
  perAddress.set(address, (perAddress.get(address) ?? 0) + 1);
  open++;
  timer ??= setInterval(tick, TICK_MS);
  let released = false;
  return {
    pub: member.pub,
    name: member.name,
    attach(send) {
      member.send = send;
      send(snapshot());
      sendAck(member, Date.now());
    },
    release() {
      if (released) return;
      released = true;
      if (members.get(tab) === member) {
        members.delete(tab);
        if (member.placed) dirty = true;
      }
      const left = (perAddress.get(address) ?? 1) - 1;
      if (left > 0) perAddress.set(address, left);
      else perAddress.delete(address);
      open--;
      if (open === 0 && timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    },
  };
}

const clamp = (value: number, [lo, hi]: readonly [number, number]): number => Math.min(hi, Math.max(lo, value));

// false for a tab that isn't here (its stream closed, or it went stale); seen is the last token it got, which
// shows it's reading; moves closer together than MOVE_GAP_MS are dropped
export function move(tab: string, x: number, y: number, seen?: string): boolean {
  const member = members.get(tab);
  if (!member) return false;
  const now = Date.now();
  member.seenAt = now;
  if (seen !== undefined && seen !== "" && (seen === member.ack || seen === member.ackWas)) member.readAt = now;
  if (now - member.movedAt < MOVE_GAP_MS) return true;
  member.x = clamp(x, SWARM_X);
  member.y = clamp(y, SWARM_Y);
  member.placed = true;
  member.movedAt = now;
  dirty = true;
  return true;
}
