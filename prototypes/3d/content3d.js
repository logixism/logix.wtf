// Site content as objects in the underwater world.
import { THREE, glass, canvasPanel } from "./world.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { NAMES, MONKEYTYPE, AVATAR, PROJECTS, SOCIALS, VIEWS, BRAND, fmt, getActivity } from "./data.js";

export const THEMES = {
  lagoon: {
    ink: "#05385b", soft: "#2a6c90", halo: "rgba(255,255,255,0.85)", name: ["#00c6ff", "#0077d6", "#2fb34a"],
    frost: "rgba(255,255,255,0.32)", frostEdge: "rgba(255,255,255,0.7)", bead: ["#ffffff", "#c8eefc"], accent: "#0098d6", tube: ["#93f24f", "#36a915"],
    glass: {}, tablet: { roughness: 0.32, thickness: 0.6, dispersion: 0.6, iridescence: 0.25, attenuationColor: new THREE.Color(0xe8fdff) },
  },
  abyss: {
    ink: "#d4ecf4", soft: "#8fbace", halo: "rgba(40,150,230,0.8)", name: ["#5fd8e6", "#9a8ae0", "#e07ccb"],
    frost: "rgba(8,24,52,0.45)", frostEdge: "rgba(120,230,255,0.55)", bead: ["#24507c", "#0a2440"], accent: "#6ff3ff", tube: ["#6ff3ff", "#ff8be6"],
    glass: { attenuationColor: new THREE.Color(0x9fe8ff), iridescence: 1 }, tablet: { roughness: 0.4, thickness: 0.6, dispersion: 0.8, iridescence: 0.6, color: 0xa8cfff, attenuationColor: new THREE.Color(0x6aa8ff) },
  },
};

const FONT = '"Nunito", system-ui, sans-serif';
const ICON_FONT = '"Material Symbols Rounded"';

function glow(ctx, T, blur = 14) { ctx.shadowColor = T.halo; ctx.shadowBlur = blur; }
function noGlow(ctx) { ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; }

function bead(ctx, x, y, r, c1, c2) {
  const g = ctx.createRadialGradient(x, y - r * 0.2, r * 0.1, x, y, r);
  g.addColorStop(0, c1); g.addColorStop(1, c2);
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
  const h = ctx.createLinearGradient(0, y - r, 0, y);
  h.addColorStop(0, "rgba(255,255,255,0.85)"); h.addColorStop(1, "rgba(255,255,255,0.05)");
  ctx.beginPath(); ctx.ellipse(x, y - r * 0.42, r * 0.7, r * 0.45, 0, 0, Math.PI * 2); ctx.fillStyle = h; ctx.fill();
  ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(255,255,255,0.6)"; ctx.beginPath(); ctx.arc(x, y, r - 0.75, 0, Math.PI * 2); ctx.stroke();
}
function icon(ctx, name, x, y, size, color) {
  ctx.font = `${size}px ${ICON_FONT}`; ctx.fillStyle = color; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(name, x, y);
}
function brand(ctx, key, x, y, size, color) {
  ctx.save(); ctx.translate(x - size / 2, y - size / 2); ctx.scale(size / 24, size / 24);
  ctx.fillStyle = color; ctx.fill(new Path2D(BRAND[key])); ctx.restore();
}
function frostCard(ctx, T, x, y, w, h, r) {
  ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fillStyle = T.frost; ctx.fill();
  const g = ctx.createLinearGradient(0, y, 0, y + h * 0.5);
  g.addColorStop(0, "rgba(255,255,255,0.28)"); g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = T.frostEdge; ctx.stroke();
}
function ellipsize(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  while (text.length && ctx.measureText(text + "…").width > max) text = text.slice(0, -1);
  return text + "…";
}

const bobbers = [];
export function bob(obj, amp = 0.08, speed = 0.8) {
  obj.userData.baseY = obj.position.y;
  bobbers.push({ obj, amp, speed, ph: Math.random() * 10 });
}
export function tickBobbers(t) {
  for (const b of bobbers) b.obj.position.y = b.obj.userData.baseY + Math.sin(t * b.speed + b.ph) * b.amp;
}
export function rebase(obj, y) { obj.userData.baseY = y; obj.position.y = y; }

const billboards = [];
export function tickBillboards(camera) { for (const m of billboards) m.quaternion.copy(camera.quaternion); }

export function avatarOrb(world, picker, T, radius = 1.7) {
  const group = new THREE.Group();
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(radius, 96, 64), glass({ thickness: radius * 0.6, ...T.glass }));
  const tex = new THREE.TextureLoader().load(AVATAR);
  tex.colorSpace = THREE.SRGBColorSpace;
  const face = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.66, 64), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, fog: false }));
  billboards.push(face);
  group.add(sphere, face);
  const it = picker.add(sphere, { onClick: () => world.burst?.(group.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, radius, 0))) });
  it.onHover = (h) => { sphere.material.iridescence = (T.glass.iridescence ?? 0.55) + h * 0.45; group.scale.setScalar(1 + h * 0.04); };
  bob(group, 0.12, 0.6);
  return group;
}

export function nameSign(world, picker, T, { width = 9 } = {}) {
  const group = new THREE.Group();
  let idx = 0;
  const title = canvasPanel(width, 1.45, (ctx, W, H) => {
    ctx.textBaseline = "alphabetic"; ctx.textAlign = "left";
    ctx.font = `900 108px ${FONT}`;
    const a = "hi! i'm ", b = NAMES[idx];
    const wa = ctx.measureText(a).width, wb = ctx.measureText(b).width;
    const x0 = (W - wa - wb) / 2, y = H * 0.74;
    glow(ctx, T, 18); ctx.fillStyle = T.ink; ctx.fillText(a, x0, y);
    const g = ctx.createLinearGradient(x0 + wa, 0, x0 + wa + wb, 0);
    T.name.forEach((c, i) => g.addColorStop(i / (T.name.length - 1), c));
    ctx.fillStyle = g; ctx.fillText(b, x0 + wa, y);
    noGlow(ctx);
    ctx.lineWidth = 2.5; ctx.strokeStyle = "rgba(255,255,255,0.55)"; ctx.strokeText(b, x0 + wa, y);
  });
  const blurb = canvasPanel(width, 0.6, (ctx, W, H) => {
    ctx.font = `700 40px ${FONT}`; ctx.textBaseline = "middle"; ctx.textAlign = "left";
    const a = "Certified", b = " professional keyboard user";
    const wa = ctx.measureText(a).width, wb = ctx.measureText(b).width;
    const x0 = (W - wa - wb) / 2;
    glow(ctx, T, 10);
    ctx.fillStyle = T.ink; ctx.fillText(a, x0, H / 2);
    ctx.font = `600 40px ${FONT}`; ctx.fillStyle = T.soft; ctx.fillText(b, x0 + wa, H / 2);
    noGlow(ctx);
    ctx.fillStyle = T.accent; ctx.fillRect(x0, H / 2 + 22, wa, 4);
  });
  blurb.position.y = -1.05;
  group.add(title, blurb);
  const it = picker.add(blurb, { href: MONKEYTYPE });
  it.onHover = (h) => blurb.scale.setScalar(1 + h * 0.03);
  setInterval(async () => {
    const m = title.material;
    for (let k = 0; k <= 6; k++) { m.opacity = 1 - k / 6; title.scale.setScalar(1 - k * 0.01); await new Promise((r) => setTimeout(r, 22)); }
    idx = (idx + 1) % NAMES.length;
    title.userData.redraw();
    for (let k = 0; k <= 10; k++) { m.opacity = k / 10; title.scale.setScalar(0.94 + k * 0.006); await new Promise((r) => setTimeout(r, 30)); }
  }, 2800);
  return group;
}

export async function activityTablet(world, picker, T, { w = 4.4, h = 2.8 } = {}) {
  const group = new THREE.Group();
  const slab = new THREE.Mesh(new RoundedBoxGeometry(w, h, 0.22, 6, 0.2), glass(T.tablet));
  const act = await getActivity();
  let art = null;
  if (act.art) {
    const img = new Image(); img.crossOrigin = "anonymous"; img.src = act.art;
    img.onload = () => { art = img; face.userData.redraw(); };
  }
  const face = canvasPanel(w, h, (ctx, W, H) => {
    frostCard(ctx, T, 6, 6, W - 12, H - 12, 34);
    const pad = 30;
    // label chip
    ctx.font = `800 26px ${FONT}`;
    const label = act.active ? act.label.toUpperCase() : "RIGHT NOW";
    const lw = ctx.measureText(label).width + 74;
    ctx.beginPath(); ctx.roundRect(pad, pad, lw, 50, 25); ctx.fillStyle = "rgba(255,255,255,0.4)"; ctx.fill();
    icon(ctx, act.active ? act.icon : "coffee", pad + 28, pad + 26, 30, T.accent);
    ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillStyle = T.ink; ctx.font = `800 24px ${FONT}`; ctx.fillText(label, pad + 52, pad + 26);
    if (act.href) { bead(ctx, W - pad - 26, pad + 25, 26, "#6fe0ff", "#0081c6"); icon(ctx, "arrow_outward", W - pad - 26, pad + 26, 30, "#fff"); }
    if (!act.active) {
      glow(ctx, T, 10);
      ctx.fillStyle = T.ink; ctx.font = `900 52px ${FONT}`; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      ctx.fillText("taking a breather", pad, H * 0.62);
      ctx.fillStyle = T.soft; ctx.font = `600 30px ${FONT}`; ctx.fillText("not doing anything right now :p", pad, H * 0.62 + 46);
      noGlow(ctx);
      return;
    }
    const artS = 132, ay = 104;
    if (art) {
      ctx.save(); ctx.beginPath(); ctx.roundRect(pad, ay, artS, artS, 22); ctx.clip(); ctx.drawImage(art, pad, ay, artS, artS);
      const g = ctx.createLinearGradient(0, ay, 0, ay + artS); g.addColorStop(0, "rgba(255,255,255,0.5)"); g.addColorStop(0.48, "rgba(255,255,255,0.08)"); g.addColorStop(0.5, "rgba(255,255,255,0)");
      ctx.fillStyle = g; ctx.fillRect(pad, ay, artS, artS); ctx.restore();
    }
    const tx = art || act.art ? pad + artS + 24 : pad;
    glow(ctx, T, 10);
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.fillStyle = T.ink; ctx.font = `900 46px ${FONT}`; ctx.fillText(ellipsize(ctx, act.name, W - tx - pad), tx, ay + 58);
    ctx.fillStyle = T.soft; ctx.font = `700 30px ${FONT}`; ctx.fillText(ellipsize(ctx, act.details ?? "", W - tx - pad), tx, ay + 100);
    const now = Date.now();
    const el = now - act.start;
    const by = H - pad - 64;
    ctx.fillStyle = T.ink; ctx.font = `900 40px ${FONT}`; ctx.fillText(fmt(el), pad, by);
    if (act.end) { ctx.textAlign = "right"; ctx.fillStyle = T.soft; ctx.font = `700 26px ${FONT}`; ctx.fillText(`/ ${fmt(act.end - act.start)}`, W - pad, by); }
    noGlow(ctx);
    const ty = H - pad - 38, tw = W - pad * 2;
    ctx.beginPath(); ctx.roundRect(pad, ty, tw, 22, 11); ctx.fillStyle = "rgba(0,40,70,0.22)"; ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(255,255,255,0.6)"; ctx.stroke();
    const p = act.end ? Math.min(1, el / (act.end - act.start)) : (Math.sin(now / 600) * 0.5 + 0.5);
    const pw = Math.max(22, tw * p);
    const g = ctx.createLinearGradient(0, ty, 0, ty + 22); g.addColorStop(0, T.tube[0]); g.addColorStop(1, T.tube[1]);
    ctx.beginPath(); ctx.roundRect(pad, ty, pw, 22, 11); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); ctx.roundRect(pad + 4, ty + 2, pw - 8, 8, 4); ctx.fillStyle = "rgba(255,255,255,0.6)"; ctx.fill();
  }, { ppu: 240, dpu: 150 });
  face.position.z = 0.125;
  group.add(slab, face);
  if (act.active) setInterval(() => face.userData.redraw(), 1000);
  const it = picker.add(slab, { href: act.href });
  it.onHover = (h) => { group.scale.setScalar(1 + h * 0.03); slab.material.iridescence = (T.tablet.iridescence ?? 0.25) + h * 0.5; };
  bob(group, 0.1, 0.7);
  return group;
}

export function projectTiles(world, picker, T, { w = 4.6, h = 1.08, gap = 0.22 } = {}) {
  const group = new THREE.Group();
  const header = canvasPanel(w, 0.7, (ctx, W, H) => {
    bead(ctx, 34, H / 2, 30, "#6fe0ff", "#0081c6"); icon(ctx, "code", 34, H / 2 + 1, 34, "#fff");
    glow(ctx, T, 12); ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillStyle = T.ink; ctx.font = `900 44px ${FONT}`; ctx.fillText("stuff I worked on", 80, H / 2 + 2); noGlow(ctx);
  });
  header.position.y = (h + gap) + 0.55;
  group.add(header);
  PROJECTS.forEach((p, i) => {
    const tile = new THREE.Group();
    const slab = new THREE.Mesh(new RoundedBoxGeometry(w, h, 0.2, 5, 0.1), glass({ ...T.tablet, roughness: 0.25 }));
    const face = canvasPanel(w, h, (ctx, W, H) => {
      frostCard(ctx, T, 4, 4, W - 8, H - 8, 26);
      bead(ctx, 58, H / 2, 32, ...T.bead); icon(ctx, p.icon, 58, H / 2 + 1, 36, T.accent);
      ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      glow(ctx, T, 8);
      ctx.fillStyle = T.ink; ctx.font = `900 36px ${FONT}`; ctx.fillText(p.label, 110, H / 2 - 4);
      ctx.fillStyle = T.soft; ctx.font = `700 22px ${FONT}`; ctx.fillText(ellipsize(ctx, p.description, W - 200), 110, H / 2 + 28);
      noGlow(ctx);
      if (p.trail) brand(ctx, p.trail, W - 50, H / 2, 34, T.soft); else icon(ctx, "arrow_outward", W - 50, H / 2, 36, T.soft);
    });
    face.position.z = 0.105;
    tile.add(slab, face);
    tile.position.y = (1 - i) * (h + gap) - 0.4;
    group.add(tile);
    const it = picker.add(slab, { href: p.href });
    it.onHover = (hv) => { tile.position.z = hv * 0.35; tile.scale.setScalar(1 + hv * 0.03); };
  });
  bob(group, 0.08, 0.65);
  return group;
}

export function socialBubbles(world, picker, T, { spacing = 2.4, radius = 0.72 } = {}) {
  const group = new THREE.Group();
  SOCIALS.forEach((s, i) => {
    const g = new THREE.Group();
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(radius, 64, 48), glass({ thickness: radius, iridescence: 1, ...T.glass }));
    const ic = canvasPanel(radius * 1.1, radius * 1.1, (ctx, W, H) => {
      ctx.shadowColor = s.color; ctx.shadowBlur = 14;
      brand(ctx, s.brand, W / 2, H / 2, W * 0.6, "#ffffff");
    });
    ic.material.transparent = false; ic.material.depthWrite = true; ic.material.alphaTest = 0.5;
    billboards.push(ic);
    const label = canvasPanel(2.2, 0.62, (ctx, W, H) => {
      ctx.textAlign = "center"; glow(ctx, T, 10);
      ctx.fillStyle = T.ink; ctx.font = `900 30px ${FONT}`; ctx.textBaseline = "alphabetic"; ctx.fillText(s.label, W / 2, 28);
      ctx.fillStyle = T.ink; ctx.font = `800 21px ${FONT}`; ctx.fillText(s.handle, W / 2, 54); noGlow(ctx);
    });
    label.position.y = -radius - 0.42;
    g.add(sphere, ic, label);
    g.position.x = (i - 1) * spacing;
    g.position.y = i === 1 ? -0.15 : 0;
    bob(g, 0.12, 0.9 + i * 0.1);
    group.add(g);
    const it = picker.add(sphere, { href: s.href });
    it.onHover = (h) => { sphere.scale.setScalar(1 + h * 0.12); ic.scale.setScalar(1 + h * 0.15); };
  });
  return group;
}

export function viewsSign(T, { text = `${VIEWS.toLocaleString("en-US")} visitors have swum by` } = {}) {
  return canvasPanel(5, 0.45, (ctx, W, H) => {
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; glow(ctx, T, 8);
    ctx.fillStyle = T.ink; ctx.font = `800 24px ${FONT}`; ctx.fillText(text, W / 2, H / 2);
  });
}

export function hint(T, text) {
  return canvasPanel(6, 0.4, (ctx, W, H) => {
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; glow(ctx, T, 8);
    ctx.fillStyle = T.soft; ctx.font = `700 20px ${FONT}`; ctx.fillText(text, W / 2, H / 2);
  });
}
