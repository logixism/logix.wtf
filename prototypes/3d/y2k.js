// Y2K / Frutiger Aero collage as a 3D place: chrome logo, glossy desktop icons,
// Luna-era windows and a media player floating over Bliss hills, with the camera
// sitting on the waterline so the lower part of the view is underwater.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { TTFLoader } from "three/addons/loaders/TTFLoader.js";
import { Font } from "three/addons/loaders/FontLoader.js";
import { TextGeometry } from "three/addons/geometries/TextGeometry.js";
import { SVGLoader } from "three/addons/loaders/SVGLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { ImprovedNoise } from "three/addons/math/ImprovedNoise.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { U, rng, canvasPanel, createPicker, addRays } from "./world.js";
import { NAMES, MONKEYTYPE, AVATAR, PROJECTS, SOCIALS, VIEWS, BRAND, fmt, getActivity, loadFonts } from "./data.js";

const OUT = "#include <tonemapping_fragment>\n#include <colorspace_fragment>";
const UI = 'Tahoma, Verdana, "Segoe UI", sans-serif';
const TITLE = '"Trebuchet MS", Tahoma, sans-serif';
const ICONS = '"Material Symbols Rounded"';
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Fog splits at the waterline: atmospheric haze above, turquoise water below.
THREE.ShaderChunk.fog_pars_vertex = "#ifdef USE_FOG\nvarying float vFogDepth;\nvarying vec3 vFogWorld;\n#endif";
THREE.ShaderChunk.fog_vertex = "#ifdef USE_FOG\nvFogDepth = - mvPosition.z;\nvFogWorld = (inverse(viewMatrix) * mvPosition).xyz;\n#endif";
THREE.ShaderChunk.fog_pars_fragment = `#ifdef USE_FOG
uniform vec3 fogColor; varying float vFogDepth; varying vec3 vFogWorld;
#ifdef FOG_EXP2
uniform float fogDensity;
#else
uniform float fogNear; uniform float fogFar;
#endif
#endif`;
THREE.ShaderChunk.fog_fragment = `#ifdef USE_FOG
if (vFogWorld.y < 0.) {
  float uf = 1. - exp(-vFogDepth * .11);
  vec3 uc = mix(vec3(.0,.62,.92), vec3(.0,.3,.7), clamp(-vFogWorld.y / 7., 0., 1.));
  gl_FragColor.rgb = mix(gl_FragColor.rgb * vec3(.72,.95,1.08), uc, uf);
} else {
  #ifdef FOG_EXP2
  float af = 1. - exp(- fogDensity * fogDensity * vFogDepth * vFogDepth);
  #else
  float af = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, af);
}
#endif`;

const SKY_LIB = /* glsl */ `
float h21(vec2 p){ vec3 p3=fract(vec3(p.xyx)*.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
float vn(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.-2.*f); return mix(mix(h21(i),h21(i+vec2(1,0)),u.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),u.x), u.y); }
const vec3 SUN = vec3(.5345, .4859, -.6917);
vec3 skyCol(vec3 d, float t){
  float h = max(d.y, 0.);
  vec3 c = mix(vec3(.5,.84,1.), vec3(.12,.56,1.), smoothstep(0., .2, h));
  c = mix(c, vec3(.03,.32,.92), smoothstep(.18, .62, h));
  c = mix(c, vec3(.01,.15,.6), smoothstep(.6, 1., h));
  float az = atan(d.x, -d.z);
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float ctr = .2 + .11*fi + .26*sin(az*(.75 + .2*fi) + fi*2.1 + .6 + t*.012);
    float w = .01 + .008*fi;
    float dd = abs(h - ctr);
    float along = smoothstep(-.5, .6, sin(az*1.15 + fi*1.4 + 1.));
    c += vec3(.82,.95,1.) * (exp(-dd/(w*6.))*.13 + exp(-dd/w)*.32) * along;
  }
  float s = max(dot(d, SUN), 0.);
  c += vec3(1.,.97,.9) * (pow(s, 900.)*5. + pow(s, 40.)*.45 + pow(s, 5.)*.12);
  vec2 cp = d.xz / max(d.y + .06, .04);
  float cl = vn(cp*1.1 + vec2(t*.01, 0.))*.6 + vn(cp*2.6 + 3.)*.4;
  c = mix(c, vec3(1.), smoothstep(.6, .85, cl) * smoothstep(0., .04, d.y) * (1. - smoothstep(.06, .26, d.y)) * .85);
  return c;
}
vec3 underCol(vec3 d, float t){
  float k = clamp(-d.y, 0., 1.);
  vec3 c = mix(vec3(.12,.7,1.), vec3(.0,.42,.9), smoothstep(0., .25, k));
  c = mix(c, vec3(.0,.14,.48), smoothstep(.3, .9, k));
  float az = atan(d.x, -d.z);
  c += vec3(.7,1.,1.) * pow(vn(vec2(az*12., t*.12)), 3.) * (1. - smoothstep(.05, .7, k)) * .35;
  return c;
}`;

const BUBBLE_VS = `varying vec3 vN; varying vec3 vW;
void main(){ vec4 w = modelMatrix * instanceMatrix * vec4(position,1.); vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`;
const BUBBLE_FS = `varying vec3 vN; varying vec3 vW;
void main(){
  vec3 V = normalize(cameraPosition - vW); vec3 N = normalize(vN);
  float f = pow(1. - abs(dot(N, V)), 2.2);
  float s = pow(max(dot(N, normalize(vec3(.4,1.,.4) + V)), 0.), 80.);
  float s2 = pow(max(dot(N, normalize(vec3(-.4,-1.,.3) + V)), 0.), 24.) * .35;
  vec3 ir = .5 + .5*cos(6.2831*(f*1.4 + vec3(0.,.33,.67)));
  vec3 col = mix(vec3(.85,1.,1.), ir, .45) * f * 1.4 + vec3(1.)*(s*2.2 + s2);
  gl_FragColor = vec4(col, clamp(f*.8 + s + s2, 0., 1.));
  ${OUT}
}`;

// ---------------------------------------------------------------- materials
const chrome = (color = 0xcfe6ff, o = {}) => new THREE.MeshPhysicalMaterial({
  color, metalness: 1, roughness: 0.07, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.5, iridescence: 0.25, iridescenceIOR: 1.4, ...o,
});
const plastic = (color, o = {}) => new THREE.MeshPhysicalMaterial({
  color, roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.03, specularIntensity: 1, envMapIntensity: 1.2, ...o,
});
const waterGlass = (o = {}) => new THREE.MeshPhysicalMaterial({
  color: 0xe4fbff, transmission: 1, roughness: 0.03, thickness: 0.4, ior: 1.33, clearcoat: 1, envMapIntensity: 1.3,
  attenuationColor: new THREE.Color(0x9cecff), attenuationDistance: 3, ...o,
});

// ---------------------------------------------------------------- canvas helpers
function fitFont(ctx, text, weight, family, max, size) {
  ctx.font = `${weight} ${size}px ${family}`;
  while (size > 6 && ctx.measureText(text).width > max) { size -= 1; ctx.font = `${weight} ${size}px ${family}`; }
  return size;
}
function ellipsize(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  while (text.length && ctx.measureText(text + "…").width > max) text = text.slice(0, -1);
  return text + "…";
}
function wrapLines(ctx, text, max, maxLines = 3) {
  const out = []; let line = "";
  for (const w of text.split(" ")) {
    const t = line ? `${line} ${w}` : w;
    if (ctx.measureText(t).width > max && line) { out.push(line); line = w; } else line = t;
  }
  if (line) out.push(line);
  if (out.length > maxLines) { out.length = maxLines; out[maxLines - 1] = ellipsize(ctx, out[maxLines - 1] + "…", max); }
  return out;
}
function icon(ctx, name, x, y, size, color) {
  ctx.font = `${size}px ${ICONS}`; ctx.fillStyle = color; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(name, x, y);
}
function brand(ctx, key, x, y, size, color) {
  ctx.save(); ctx.translate(x - size / 2, y - size / 2); ctx.scale(size / 24, size / 24); ctx.fillStyle = color; ctx.fill(new Path2D(BRAND[key])); ctx.restore();
}
function glossOrb(ctx, x, y, r, c1, c2) {
  let g = ctx.createRadialGradient(x, y + r * 0.35, r * 0.1, x, y, r);
  g.addColorStop(0, c1); g.addColorStop(1, c2);
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
  g = ctx.createLinearGradient(0, y - r, 0, y);
  g.addColorStop(0, "rgba(255,255,255,.9)"); g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.beginPath(); ctx.ellipse(x, y - r * 0.45, r * 0.72, r * 0.48, 0, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
  ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(0,40,110,.35)"; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
}

// ---------------------------------------------------------------- world
export async function createY2K({ canvas, layouts }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x9fd6ff, 0.0042);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 1500);
  const ticks = [];
  const world = { renderer, scene, camera, onTick: (f) => ticks.push(f) };
  U.surfaceY.value = 0;

  // Sky / underwater dome and the reflection environment for chrome.
  const bgUniforms = { uTime: U.time, uEnv: { value: 0 } };
  const bgMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, uniforms: bgUniforms,
    vertexShader: "varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }",
    fragmentShader: `varying vec3 vDir; uniform float uTime, uEnv; ${SKY_LIB}
      void main(){
        vec3 d = normalize(vDir); vec3 c;
        if (uEnv > .5) {
          c = d.y >= 0. ? skyCol(d, 0.) : mix(vec3(.02,.16,.5), vec3(.55,.85,1.), smoothstep(.0, .7, -d.y)) + vec3(.35,.7,.2) * exp(-abs(d.y + .05) * 40.) * .6;
          c += vec3(3.) * (1. - smoothstep(.0, .025, abs(d.y - .42) - .03)) * (1. - smoothstep(.0, .2, abs(d.x + .45) - .25));
          c += vec3(2.) * (1. - smoothstep(.0, .02, abs(d.y - .18) - .02)) * (1. - smoothstep(.0, .2, abs(d.x - .55) - .3));
          c += vec3(1.5) * (1. - smoothstep(.0, .3, abs(d.z - .9))) * (1. - smoothstep(.0, .1, abs(d.y - .6) - .1));
        } else if (d.y < 0.) {
          c = underCol(d, uTime);
        } else {
          c = skyCol(d, uTime);
          float az = atan(d.x, -d.z);
          vec2 g = vec2(az*90., d.y*90.); vec2 id = floor(g); vec2 f = fract(g) - .5;
          float r = h21(id);
          if (r > .992 && d.y < .45) {
            float tw = .5 + .5*sin(uTime*(2. + r*5.) + r*90.);
            float st = max(1. - smoothstep(0., .06, abs(f.x)) * 1., 0.) * (1. - smoothstep(0., .45, abs(f.y)))
                     + (1. - smoothstep(0., .06, abs(f.y))) * (1. - smoothstep(0., .45, abs(f.x)));
            c += vec3(1.,.98,.85) * st * tw * .9;
          }
        }
        gl_FragColor = vec4(c, 1.);
        ${OUT}
      }`,
  });
  const bg = new THREE.Mesh(new THREE.SphereGeometry(900, 64, 32), bgMat);
  bg.frustumCulled = false;
  scene.add(bg);
  {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    bgUniforms.uEnv.value = 1;
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 64, 32), bgMat));
    scene.environment = pmrem.fromScene(envScene, 0, 0.1, 100).texture;
    bgUniforms.uEnv.value = 0;
  }

  scene.add(new THREE.HemisphereLight(0xcdeeff, 0x4c9a34, 1.1));
  const sun = new THREE.DirectionalLight(0xfff4e0, 2.3);
  sun.position.set(0.53, 0.49, -0.69).multiplyScalar(50);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xbfe6ff, 0.9);
  fill.position.set(-3, 4, 10);
  scene.add(fill);

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.35, 0.4, 1.05);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  addWater(world);
  addSeafloor(world);
  addHills(world);
  addIsland(world);
  addFilmStrip(world);
  addSparkles(world);
  addBubbles(world);
  addTropicalFish(world);
  addRays(world, { count: 7, spread: 16, centerX: 0, centerZ: 6, length: 9, intensity: 0.42 });

  // ---- content
  await loadFonts();
  const font = new Font(await new TTFLoader().loadAsync(new URL("./fonts/TitanOne-Regular.ttf", import.meta.url).href));
  const picker = createPicker(world, canvas);
  const items = {
    hello: helloText(font),
    logo: chromeLogo(world, font),
    cert: certifiedPill(picker),
    socials: SOCIALS.map((s) => desktopIcon(world, picker, s)),
    windows: PROJECTS.map((p, i) => ieWindow(picker, p, i)),
    player: await mediaPlayer(world, picker),
    globe: avatarGlobe(world, picker),
    monitor: counterMonitor(),
  };
  for (const v of Object.values(items)) for (const o of [v].flat()) scene.add(o);

  // ---- layout + camera rig
  const base = { pos: new THREE.Vector3(0, 0.45, 14), pitch: 0, quat: new THREE.Quaternion() };
  let L;
  const anchor = (nx, ny, d) => {
    const th = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    return new THREE.Vector3(nx * th * camera.aspect * d, ny * th * d, -d).applyQuaternion(base.quat).add(base.pos);
  };
  const visW = (d) => 2 * d * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect;
  const place = (obj, a, nx = a.nx, ny = a.ny, d = a.d) => {
    const p = anchor(nx, ny, d);
    if (a.float !== undefined) { const h = anchor(nx, L.horizon, d); p.set(h.x, a.float, h.z); }
    obj.position.copy(p);
    obj.userData.base = p.clone();
    obj.lookAt(base.pos.x, obj.position.y + (base.pos.y - obj.position.y) * 0.4, base.pos.z);
    if (a.tilt) { obj.rotateY(a.tilt[0]); obj.rotateX(a.tilt[1] ?? 0); obj.rotateZ(a.tilt[2] ?? 0); }
    obj.scale.setScalar((a.w * visW(d)) / obj.userData.naturalW);
  };
  function layout() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    L = camera.aspect < 0.8 ? layouts.portrait : layouts.landscape;
    camera.fov = L.fov;
    camera.updateProjectionMatrix();
    base.pitch = Math.atan(-L.horizon * Math.tan(THREE.MathUtils.degToRad(L.fov / 2)));
    base.quat.setFromEuler(new THREE.Euler(base.pitch, 0, 0, "YXZ"));
    const I = L.items;
    place(items.hello, I.hello);
    place(items.logo, I.logo);
    place(items.cert, I.cert);
    items.socials.forEach((o, i) => place(o, { ...I.socials, ...I.socials.at[i] }));
    items.windows.forEach((o, i) => {
      const a = I.windows;
      place(o, a, a.nx + a.step[0] * i, a.ny + a.step[1] * i, a.d - a.step[2] * i);
    });
    place(items.player, I.player);
    place(items.globe, I.globe);
    place(items.monitor, I.monitor);
  }
  addEventListener("resize", layout);
  layout();

  const rig = { yaw: 0, pitch: 0, tYaw: 0, tPitch: 0, dolly: 0, tDolly: 0, px: 0, py: 0 };
  let drag = null;
  canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, yaw: rig.tYaw, pitch: rig.tPitch }; });
  addEventListener("pointerup", () => { drag = null; });
  canvas.addEventListener("pointermove", (e) => {
    rig.px = (e.clientX / innerWidth) * 2 - 1; rig.py = (e.clientY / innerHeight) * 2 - 1;
    if (!drag) return;
    rig.tYaw = THREE.MathUtils.clamp(drag.yaw + ((e.clientX - drag.x) / innerWidth) * 1.4, -0.55, 0.55);
    rig.tPitch = THREE.MathUtils.clamp(drag.pitch + ((e.clientY - drag.y) / innerHeight) * 0.8, -0.18, 0.3);
  });
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); rig.tDolly = THREE.MathUtils.clamp(rig.tDolly - e.deltaY * 0.006, -2, 5); }, { passive: false });

  world.onTick((dt, t) => {
    const k = Math.min(1, dt * 3.5);
    rig.yaw += (rig.tYaw - rig.yaw) * k; rig.pitch += (rig.tPitch - rig.pitch) * k; rig.dolly += (rig.tDolly - rig.dolly) * k;
    camera.position.copy(base.pos);
    camera.position.x += rig.px * 0.35 + Math.sin(t * 0.21) * 0.12;
    camera.position.y = Math.max(0.18, base.pos.y - rig.py * 0.12 + Math.sin(t * 0.6) * 0.05);
    camera.position.z -= rig.dolly;
    camera.rotation.set(base.pitch + rig.pitch - rig.py * 0.02, rig.yaw - rig.px * 0.035, Math.sin(t * 0.3) * 0.006, "YXZ");
    bg.position.copy(camera.position);
  });

  // Clicking empty space releases a burst of bubbles (createPicker calls world.burst).
  world.burst = (p) => world.spawnBurst?.(p);

  const clock = new THREE.Clock();
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.05) * (reduced.matches ? 0.3 : 1);
    U.time.value += dt;
    for (const f of ticks) f(dt, U.time.value);
    composer.render();
  });
  return world;
}

// ---------------------------------------------------------------- scenery
function addWater(world) {
  const g = new THREE.PlaneGeometry(3000, 3000, 1, 1);
  g.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: { uTime: U.time },
    vertexShader: "varying vec3 vW; void main(){ vec4 w = modelMatrix*vec4(position,1.); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }",
    fragmentShader: `varying vec3 vW; uniform float uTime; ${SKY_LIB}
      void main(){
        vec3 V = normalize(vW - cameraPosition);
        float dist = length(vW - cameraPosition);
        vec2 q = vW.xz; vec2 gr = vec2(0.); float t = uTime;
        gr += vec2(.35, 0.) * cos(q.x*.35 + t*1.1);
        gr += vec2(0., .27) * cos(q.y*.27 - t*.9);
        gr += vec2(.6, .6) * .5 * cos((q.x + q.y)*.6 + t*1.7);
        gr += vec2(1.3, -1.3) * .25 * cos((q.x - q.y)*1.3 - t*2.3);
        gr += vec2(2.9, 4.2) * .09 * cos(q.x*2.9 + q.y*4.2 + t*3.4);
        gr += vec2(-5.1, 3.3) * .05 * cos(-q.x*5.1 + q.y*3.3 + t*4.1);
        float amp = .2 * exp(-dist*.015);
        vec3 n = normalize(vec3(-gr.x*amp, 1., -gr.y*amp));
        float c = max(dot(-V, n), 0.);
        float F = .02 + .98*pow(1. - c, 5.);
        F = mix(F, 1., smoothstep(160., 800., dist)) * .82;
        vec3 R = reflect(V, n); R.y = abs(R.y);
        vec3 refl = skyCol(R, t) * vec3(.34, .66, .98);
        float glint = pow(max(dot(R, SUN), 0.), 260.) * 5.;
        float ripple = .6 + .4*sin(dot(gr, vec2(3.)) + t);
        float body = (1. - F) * .22 * ripple;
        vec3 col = refl*F + vec3(.0,.5,.85)*body + glint;
        col = mix(col, vec3(.5,.8,1.)*F, smoothstep(300., 900., dist));
        gl_FragColor = vec4(col, clamp(F + body + glint, 0., 1.));
        ${OUT}
      }`,
  });
  const m = new THREE.Mesh(g, mat);
  m.renderOrder = 2;
  world.onTick(() => { m.position.x = world.camera.position.x; m.position.z = world.camera.position.z; });
  world.scene.add(m);
}

function addSeafloor(world) {
  const perlin = new ImprovedNoise();
  const g = new THREE.PlaneGeometry(220, 160, 140, 100);
  g.rotateX(-Math.PI / 2);
  const p = g.attributes.position;
  const col = new Float32Array(p.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    p.setY(i, -9 + perlin.noise(x * 0.08, 0, z * 0.08) * 1.2 + Math.sin(x * 0.6 + perlin.noise(x * 0.1, 1, z * 0.1) * 4) * 0.12);
    c.set(0xb9e6d2).lerp(new THREE.Color(0x5fc8d8), smooth(0.2, 0.8, perlin.noise(x * 0.05, 2, z * 0.05) + 0.5) * 0.6);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
  m.position.z = -10;
  world.scene.add(m);
}

function addHills(world) {
  const perlin = new ImprovedNoise();
  const gauss = (x, z, cx, cz, rx, rz) => Math.exp(-(((x - cx) / rx) ** 2) - (((z - cz) / rz) ** 2));
  const g = new THREE.PlaneGeometry(1100, 600, 300, 170);
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0, -30 - 300);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    const d = -z - 30;
    const ramp = smooth(0, 38, d);
    const big = gauss(x, z, -42, -68, 38, 26) * 15 + gauss(x, z, 34, -62, 32, 22) * 10 + gauss(x, z, -4, -120, 75, 42) * 19
      + gauss(x, z, 95, -150, 70, 45) * 22 + gauss(x, z, -110, -160, 80, 45) * 24 + gauss(x, z, 10, -230, 160, 60) * 30;
    const roll = perlin.noise(x * 0.011, 0.5, z * 0.013) * 0.5 + 0.5;
    p.setY(i, -4 + ramp * (5 + roll * 11 + big + perlin.noise(x * 0.04, 3, z * 0.04) * 1.6));
  }
  g.computeVertexNormals();
  const n = g.attributes.normal;
  const col = new Float32Array(p.count * 3);
  const lime = new THREE.Color(0x9fe03c), mid = new THREE.Color(0x52b52a), deep = new THREE.Color(0x24801c), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), up = n.getY(i);
    const mow = Math.sin((x + z * 0.4) * 0.5 + perlin.noise(x * 0.05, 7, z * 0.05) * 3) * 0.04;
    c.copy(deep).lerp(mid, smooth(0.75, 0.93, up)).lerp(lime, smooth(0.93, 1, up) * 0.8);
    c.offsetHSL(0, 0, mow + perlin.noise(x * 0.02, 9, z * 0.02) * 0.05);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  world.scene.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5 })));
}

function addIsland(world) {
  const perlin = new ImprovedNoise();
  const group = new THREE.Group();
  const rock = new THREE.ConeGeometry(4.2, 5.5, 48, 10);
  rock.rotateX(Math.PI);
  rock.translate(0, -2.75, 0);
  const rp = rock.attributes.position;
  for (let i = 0; i < rp.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(rp, i);
    const k = 1 + perlin.noise(v.x * 0.7, v.y * 0.7, v.z * 0.7) * 0.25;
    rp.setXYZ(i, v.x * k, v.y, v.z * k);
  }
  rock.computeVertexNormals();
  group.add(new THREE.Mesh(rock, new THREE.MeshStandardMaterial({ color: 0x9a8a78, roughness: 0.85 })));
  const top = new THREE.CylinderGeometry(4.35, 4.25, 0.7, 64, 1);
  top.translate(0, 0.1, 0);
  group.add(new THREE.Mesh(top, plastic(0x5cc22d, { roughness: 0.45 })));
  // tree
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 2.2, 12), new THREE.MeshStandardMaterial({ color: 0x6b4a2b, roughness: 0.8 }));
  trunk.position.set(1.2, 1.5, 0.6);
  const r = rng(31);
  const blobs = [];
  for (let i = 0; i < 11; i++) {
    const s = new THREE.SphereGeometry(0.7 + r() * 0.5, 24, 16);
    s.translate((r() - 0.5) * 1.8, 3 + r() * 1.4, (r() - 0.5) * 1.6);
    blobs.push(s);
  }
  const crown = new THREE.Mesh(mergeGeometries(blobs), plastic(0x2f9b2a, { roughness: 0.4, clearcoat: 0.6 }));
  crown.position.set(1.2, 0, 0.6);
  group.add(trunk, crown);
  // glass city
  const glassTower = chrome(0x8fc4ff, { roughness: 0.05, iridescence: 0.1 });
  for (let i = 0; i < 10; i++) {
    const h = 2 + r() * 4.5, w = 0.5 + r() * 0.5;
    const b = new THREE.Mesh(new RoundedBoxGeometry(w, h, w, 2, 0.06), glassTower);
    b.position.set(-1.6 + (r() - 0.5) * 2.6, h / 2 + 0.4, -1 + (r() - 0.5) * 2.2);
    group.add(b);
  }
  group.position.set(-7.5, 7, -21);
  group.rotation.y = 0.4;
  world.scene.add(group);
  world.island = group;
  world.onTick((dt, t) => { group.position.y = 7 + Math.sin(t * 0.4) * 0.25; });
}

function filmTexture() {
  const W = 256, FH = 300, N = 6;
  const c = document.createElement("canvas");
  c.width = W; c.height = FH * N;
  const x = c.getContext("2d");
  x.fillStyle = "#0b2c78"; x.fillRect(0, 0, W, c.height);
  const g = x.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, "rgba(255,255,255,.25)"); g.addColorStop(0.5, "rgba(255,255,255,0)"); g.addColorStop(1, "rgba(255,255,255,.25)");
  x.fillStyle = g; x.fillRect(0, 0, W, c.height);
  for (let y = 6; y < c.height; y += 34) {
    x.fillStyle = "#eaf6ff";
    x.beginPath(); x.roundRect(8, y, 16, 20, 4); x.fill();
    x.beginPath(); x.roundRect(W - 24, y, 16, 20, 4); x.fill();
  }
  const scenes = [
    (fx, fy, w, h) => { let s = x.createLinearGradient(0, fy, 0, fy + h); s.addColorStop(0, "#1d6fe8"); s.addColorStop(0.6, "#9fd8ff"); x.fillStyle = s; x.fillRect(fx, fy, w, h); x.fillStyle = "#5ec52e"; x.beginPath(); x.moveTo(fx, fy + h * 0.7); x.quadraticCurveTo(fx + w * 0.5, fy + h * 0.45, fx + w, fy + h * 0.68); x.lineTo(fx + w, fy + h); x.lineTo(fx, fy + h); x.fill(); x.fillStyle = "rgba(255,255,255,.9)"; x.beginPath(); x.ellipse(fx + w * 0.3, fy + h * 0.25, 30, 12, 0, 0, 7); x.fill(); },
    (fx, fy, w, h) => { let s = x.createLinearGradient(0, fy, 0, fy + h); s.addColorStop(0, "#ffb347"); s.addColorStop(0.5, "#ff6fa8"); s.addColorStop(0.52, "#1a5fd0"); s.addColorStop(1, "#06307a"); x.fillStyle = s; x.fillRect(fx, fy, w, h); x.fillStyle = "#fff6c0"; x.beginPath(); x.arc(fx + w / 2, fy + h * 0.5, 28, Math.PI, 0); x.fill(); },
    (fx, fy, w, h) => { let s = x.createRadialGradient(fx + w * 0.6, fy + h * 0.4, 5, fx + w / 2, fy + h / 2, w); s.addColorStop(0, "#ff9be9"); s.addColorStop(0.3, "#6a4cff"); s.addColorStop(1, "#060a2a"); x.fillStyle = s; x.fillRect(fx, fy, w, h); x.fillStyle = "#fff"; for (let i = 0; i < 40; i++) x.fillRect(fx + Math.random() * w, fy + Math.random() * h, 2, 2); },
    (fx, fy, w, h) => { let s = x.createLinearGradient(0, fy, 0, fy + h); s.addColorStop(0, "#3fd0ff"); s.addColorStop(1, "#0a50c8"); x.fillStyle = s; x.fillRect(fx, fy, w, h); for (let i = 0; i < 12; i++) { const r = 4 + Math.random() * 16; glossOrb(x, fx + Math.random() * w, fy + Math.random() * h, r, "rgba(255,255,255,.15)", "rgba(200,250,255,.45)"); } },
    (fx, fy, w, h) => { let s = x.createLinearGradient(0, fy, 0, fy + h); s.addColorStop(0, "#9fdcff"); s.addColorStop(1, "#e8f7ff"); x.fillStyle = s; x.fillRect(fx, fy, w, h); for (let i = 0; i < 7; i++) { const bh = 40 + Math.random() * 110; const bg = x.createLinearGradient(0, fy + h - bh, 0, fy + h); bg.addColorStop(0, "#c8e6ff"); bg.addColorStop(1, "#3c7fd8"); x.fillStyle = bg; x.fillRect(fx + 10 + i * 26, fy + h - bh, 20, bh); } },
    (fx, fy, w, h) => { let s = x.createLinearGradient(0, fy, 0, fy + h); s.addColorStop(0, "#2ac7ff"); s.addColorStop(1, "#7fe08a"); x.fillStyle = s; x.fillRect(fx, fy, w, h); icon(x, "public", fx + w / 2, fy + h / 2, 120, "rgba(255,255,255,.85)"); },
  ];
  scenes.forEach((draw, i) => {
    const fx = 34, fy = i * FH + 22, w = W - 68, h = FH - 44;
    x.save(); x.beginPath(); x.roundRect(fx, fy, w, h, 8); x.clip(); draw(fx, fy, w, h);
    const gl = x.createLinearGradient(0, fy, 0, fy + h); gl.addColorStop(0, "rgba(255,255,255,.35)"); gl.addColorStop(0.45, "rgba(255,255,255,.05)"); gl.addColorStop(0.46, "rgba(255,255,255,0)");
    x.fillStyle = gl; x.fillRect(fx, fy, w, h); x.restore();
    x.strokeStyle = "rgba(255,255,255,.8)"; x.lineWidth = 3; x.beginPath(); x.roundRect(fx, fy, w, h, 8); x.stroke();
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return { tex, aspect: c.height / W };
}

function addFilmStrip(world) {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-8.6, 7.4, -20.5), new THREE.Vector3(-6.6, 4.6, -14), new THREE.Vector3(-8.2, 2.4, -7),
    new THREE.Vector3(-5.2, 0.9, -1), new THREE.Vector3(-3.6, -0.3, 4), new THREE.Vector3(-1.8, -1.6, 8),
  ]);
  const N = 260, width = 1.5;
  const pos = new Float32Array((N + 1) * 2 * 3), uv = new Float32Array((N + 1) * 2 * 2), idx = [];
  const { tex, aspect } = filmTexture();
  const cam = new THREE.Vector3(0, 0.5, 14);
  const len = curve.getLength();
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    const p = curve.getPointAt(u), T = curve.getTangentAt(u);
    const toCam = cam.clone().sub(p).normalize();
    const nrm = new THREE.Vector3(0, 1, 0).lerp(toCam, 0.65).normalize();
    const side = new THREE.Vector3().crossVectors(T, nrm).normalize().multiplyScalar(width / 2);
    const twist = Math.sin(u * Math.PI * 2) * 0.25;
    side.applyAxisAngle(T, twist);
    pos.set([p.x - side.x, p.y - side.y, p.z - side.z, p.x + side.x, p.y + side.y, p.z + side.z], i * 6);
    const v = (u * len) / (width * aspect);
    uv.set([0, v, 1, v], i * 4);
    if (i < N) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  tex.repeat.set(1, 1);
  const m = new THREE.Mesh(g, new THREE.MeshPhysicalMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.05, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.35 }));
  world.scene.add(m);
  world.onTick((dt) => { tex.offset.y -= dt * 0.05; });
}

function addSparkles(world) {
  const count = 260, r = rng(17);
  const pos = new Float32Array(count * 3), seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    pos.set([(r() - 0.5) * 50, 0.3 + r() * 16, -34 + r() * 40], i * 3);
    seed[i] = r();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("seed", new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: U.time },
    vertexShader: `attribute float seed; uniform float uTime; varying float vT;
      void main(){ vec3 p = position; p.y += sin(uTime*.3 + seed*30.)*.3;
        vec4 mv = modelViewMatrix*vec4(p,1.); gl_Position = projectionMatrix*mv;
        vT = pow(.5+.5*sin(uTime*(1.5+seed*3.) + seed*70.), 4.);
        gl_PointSize = (14. + seed*22.) * vT * 30. / -mv.z; }`,
    fragmentShader: `varying float vT;
      void main(){ vec2 p = gl_PointCoord - .5;
        float core = pow(max(1. - length(p)*2.4, 0.), 3.);
        float cr = (1. - smoothstep(0., .05, abs(p.x))) * (1. - smoothstep(0., .5, abs(p.y))) + (1. - smoothstep(0., .05, abs(p.y))) * (1. - smoothstep(0., .5, abs(p.x)));
        gl_FragColor = vec4(vec3(1.,.98,.86) * (core + cr*.8) * vT, 1.);
        ${OUT} }`,
  });
  const pts = new THREE.Points(g, mat);
  pts.frustumCulled = false;
  world.scene.add(pts);
}

function addBubbles(world) {
  const UNDER = 150, AIR = 22, BURST = 70;
  const mat = new THREE.ShaderMaterial({ vertexShader: BUBBLE_VS, fragmentShader: BUBBLE_FS, transparent: true, depthWrite: false });
  const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 28, 18), mat, UNDER + AIR + BURST);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  const r = rng(5);
  const items = [];
  const spawn = (b, initial) => {
    if (b.kind === 0) {
      b.p.set((r() - 0.5) * 18, initial ? -7 + r() * 7 : -7 - r(), -2 + r() * 13);
      b.size = 0.025 + Math.pow(r(), 3) * 0.2; b.v = 0.6 + r() * 1.2;
    } else {
      b.p.set((r() - 0.5) * 30, initial ? r() * 14 : -0.2, -26 + r() * 30);
      b.size = 0.18 + Math.pow(r(), 2) * 0.75; b.v = 0.12 + r() * 0.25;
    }
    b.ph = r() * 50; b.alive = true;
  };
  for (let i = 0; i < UNDER; i++) { const b = { kind: 0, p: new THREE.Vector3() }; spawn(b, true); items.push(b); }
  for (let i = 0; i < AIR; i++) { const b = { kind: 1, p: new THREE.Vector3() }; spawn(b, true); items.push(b); }
  const bursts = [];
  for (let i = 0; i < BURST; i++) { const b = { kind: 2, p: new THREE.Vector3(), vel: new THREE.Vector3(), alive: false }; items.push(b); bursts.push(b); }
  let bi = 0;
  const d = new THREE.Object3D();
  world.onTick((dt, t) => {
    items.forEach((b, i) => {
      if (!b.alive) { d.scale.setScalar(0); d.updateMatrix(); mesh.setMatrixAt(i, d.matrix); return; }
      let s = b.size;
      if (b.kind === 0) { b.p.y += b.v * dt; if (b.p.y > -0.05) spawn(b, false); }
      else if (b.kind === 1) { b.p.y += b.v * dt; b.p.x += Math.sin(t * 0.3 + b.ph) * dt * 0.2; if (b.p.y > 15) spawn(b, false); s *= smooth(-0.2, 0.6, b.p.y) * (1 - smooth(13, 15, b.p.y)); }
      else { b.vel.y += dt * 1.1; b.vel.multiplyScalar(0.985); b.p.addScaledVector(b.vel, dt); b.age += dt; s *= 1 - smooth(3.5, 5, b.age); if (b.age > 5) b.alive = false; }
      d.position.set(b.p.x + Math.sin(t * 2.1 + b.ph) * 0.05, b.p.y, b.p.z + Math.cos(t * 1.7 + b.ph) * 0.05);
      const w = 1 + Math.sin(t * 8 + b.ph) * 0.05;
      d.scale.set(s * w, s / w, s * w);
      d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
  });
  world.spawnBurst = (point) => {
    for (let k = 0; k < 22; k++) {
      const b = bursts[bi++ % BURST];
      b.alive = true; b.age = 0; b.ph = r() * 50;
      b.p.copy(point).add(new THREE.Vector3((r() - 0.5) * 0.4, (r() - 0.5) * 0.4, (r() - 0.5) * 0.4));
      b.vel.set((r() - 0.5) * 2.4, 0.4 + r() * 1.8, (r() - 0.5) * 2.4);
      b.size = 0.04 + Math.pow(r(), 2) * 0.28;
    }
  };
  world.scene.add(mesh);
}

function addTropicalFish(world) {
  const body = new THREE.SphereGeometry(1, 28, 18);
  body.scale(0.22, 0.5, 1);
  const tri = (a) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(a, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute([1, 0, 0, 1, 0, 0, 1, 0, 0], 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 2));
    g.setIndex([0, 1, 2]);
    return g;
  };
  const geo = mergeGeometries([body, tri([0, 0, -0.85, 0, 0.55, -1.5, 0, -0.55, -1.5]), tri([0, 0.42, 0.35, 0, 0.95, -0.45, 0, 0.38, -0.55]), tri([0, -0.4, -0.05, 0, -0.75, -0.6, 0, -0.32, -0.6])]);
  const schools = [
    { species: 0, n: 2, size: 0.42, ys: 1.1, rx: 3.2, rz: 1.4, cx: 2.6, cy: -1.3, cz: 6.5, speed: 0.32 },
    { species: 0, n: 1, size: 0.36, ys: 1.1, rx: 4.5, rz: 2.0, cx: -2.5, cy: -2.6, cz: 5, speed: -0.24 },
    { species: 1, n: 3, size: 0.4, ys: 1.6, rx: 5.5, rz: 2.2, cx: 0, cy: -2.0, cz: 3.5, speed: 0.18 },
    { species: 2, n: 5, size: 0.3, ys: 1.2, rx: 7, rz: 3, cx: 1, cy: -3.4, cz: 1, speed: -0.15 },
  ];
  const total = schools.reduce((a, s) => a + s.n, 0);
  const speciesAttr = new Float32Array(total);
  const fish = [];
  const r = rng(23);
  for (const s of schools) for (let i = 0; i < s.n; i++) { speciesAttr[fish.length] = s.species; fish.push({ s, off: new THREE.Vector3((r() - 0.5) * 1.6, (r() - 0.5) * 0.8, (r() - 0.5) * 1.2), ph: r() * 10, size: s.size * (0.85 + r() * 0.3) }); }
  geo.setAttribute("species", new THREE.InstancedBufferAttribute(speciesAttr, 1));
  const mat = new THREE.MeshPhysicalMaterial({ roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.1, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = U.time;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float species; uniform float uTime; varying float vSp; varying vec3 vLoc;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vSp = species; vLoc = position;
        float wig = sin(uTime*9. + float(gl_InstanceID)*1.7);
        transformed.x += wig * max(-position.z - .1, 0.) * .3 + wig*.02;`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vSp; varying vec3 vLoc;")
      .replace("#include <color_fragment>", `#include <color_fragment>
        float z = vLoc.z; vec3 c; vec3 blk = vec3(.02);
        if (vSp < .5) {
          c = vec3(1., .36, .02);
          for (int i = 0; i < 3; i++) { float zc = i == 0 ? .55 : (i == 1 ? .0 : -.62); float dd = abs(z - zc);
            c = dd < .16 ? blk : c; c = dd < .11 ? vec3(1.) : c; }
          if (z < -1.25 || abs(vLoc.y) > .62) c = mix(c, blk, .7);
        } else if (vSp < 1.5) {
          c = vec3(1., .97, .82);
          if (vLoc.y > .25 || z < -.85) c = vec3(1., .82, .05);
          if ((z > .22 && z < .5) || (z < -.12 && z > -.55)) c = blk;
          if (z > .85) c = vec3(1., .55, .1);
        } else {
          c = vec3(.08, .36, 1.);
          if (z < -.85) c = vec3(1., .85, .08);
          if (abs(vLoc.y - .18 - .12*sin(z*3.)) < .09 && z < .5 && z > -.7) c = vec3(.02, .04, .2);
        }
        diffuseColor.rgb = c;`);
  };
  const mesh = new THREE.InstancedMesh(geo, mat, total);
  mesh.frustumCulled = false;
  const d = new THREE.Object3D(), prev = fish.map(() => null);
  world.onTick((dt, t) => {
    fish.forEach((f, i) => {
      const s = f.s, a = t * s.speed + f.ph * 0.15;
      const p = new THREE.Vector3(s.cx + Math.sin(a) * s.rx, s.cy + Math.sin(a * 1.7 + f.ph) * 0.3, s.cz + Math.cos(a) * s.rz).add(f.off);
      const ahead = new THREE.Vector3(s.cx + Math.sin(a + 0.05 * Math.sign(s.speed)) * s.rx, s.cy + Math.sin((a + 0.05) * 1.7 + f.ph) * 0.3, s.cz + Math.cos(a + 0.05 * Math.sign(s.speed)) * s.rz).add(f.off);
      d.position.copy(p);
      d.lookAt(ahead);
      d.scale.set(f.size, f.size * s.ys, f.size);
      d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
      prev[i] = p;
    });
    mesh.instanceMatrix.needsUpdate = true;
  });
  world.scene.add(mesh);
}

// ---------------------------------------------------------------- content
function textGeo(font, text, size, depth, bevel, grow = 0) {
  const g = new TextGeometry(text, { font, size, depth, curveSegments: 10, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.6 + grow, bevelSegments: 6 });
  g.center();
  g.computeBoundingBox();
  return g;
}

function helloText(font) {
  const g = new THREE.Group();
  const geo = textGeo(font, "hi! i'm", 0.62, 0.22, 0.07);
  const outline = new THREE.Mesh(textGeo(font, "hi! i'm", 0.62, 0.08, 0.03, 0.035), plastic(0x0a3a9a));
  outline.position.z = -0.08;
  g.add(outline, new THREE.Mesh(geo, plastic(0xd8f0ff, { roughness: 0.15, iridescence: 0.5 })));
  g.userData.naturalW = geo.boundingBox.max.x - geo.boundingBox.min.x;
  return g;
}

function chromeLogo(world, font) {
  const g = new THREE.Group();
  const mat = chrome(0xbfdfff);
  const outlineMat = plastic(0x08307e, { roughness: 0.3 });
  let naturalW = 0;
  const words = NAMES.map((name) => {
    const w = new THREE.Group();
    const geo = textGeo(font, name, 1, 0.45, 0.14);
    const ol = new THREE.Mesh(textGeo(font, name, 1, 0.2, 0.06, 0.05), outlineMat);
    ol.position.z = -0.18;
    w.add(ol, new THREE.Mesh(geo, mat));
    naturalW = Math.max(naturalW, geo.boundingBox.max.x - geo.boundingBox.min.x);
    w.visible = false;
    g.add(w);
    return w;
  });
  // swoosh ring behind the logo, like the tube around "2001"
  const swoosh = new THREE.Mesh(new THREE.TorusGeometry(naturalW * 0.55, 0.08, 16, 120, Math.PI * 1.35), chrome(0xa8d6ff));
  swoosh.scale.set(1, 0.32, 1);
  swoosh.rotation.set(0.15, 0, 2.6);
  swoosh.position.z = -0.4;
  g.add(swoosh);
  g.userData.naturalW = naturalW;
  words[0].visible = true;
  let cur = 0, next = -1, phase = 0, last = 0;
  world.onTick((dt, t) => {
    g.children.forEach((c) => { if (c !== swoosh) c.rotation.y = Math.sin(t * 0.7) * 0.12; });
    if (next < 0 && t - last > 2.8) { next = (cur + 1) % words.length; phase = 0; }
    if (next >= 0) {
      phase += dt / 0.6;
      const p = Math.min(phase, 1);
      if (p < 0.5) { words[cur].rotation.x = p * 2 * (Math.PI / 2); words[cur].scale.setScalar(1 - p * 0.3); }
      else {
        words[cur].visible = false; words[next].visible = true;
        words[next].rotation.x = -(1 - (p - 0.5) * 2) * (Math.PI / 2);
        const e = (p - 0.5) * 2; words[next].scale.setScalar(0.85 + 0.15 * (1 + Math.sin(e * Math.PI) * 0.25));
      }
      if (p >= 1) { words[next].rotation.x = 0; words[next].scale.setScalar(1); cur = next; next = -1; last = t; }
    }
  });
  return g;
}

function certifiedPill(picker) {
  const g = new THREE.Group();
  const len = 3.9, rad = 0.36;
  const cap = new THREE.Mesh(new THREE.CapsuleGeometry(rad, len, 12, 32), plastic(0x2a8dff, { roughness: 0.12, iridescence: 0.2, sheen: 0.5, sheenColor: new THREE.Color(0x9ff0ff) }));
  cap.rotation.z = Math.PI / 2;
  cap.scale.z = 0.5;
  const label = canvasPanel(len + 0.4, 0.62, (ctx, W, H) => {
    const text = "✔ Certified professional keyboard user";
    const size = fitFont(ctx, text, "bold", TITLE, W - 40, 28);
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(0,30,110,.8)"; ctx.shadowBlur = 4; ctx.shadowOffsetY = 1.5;
    ctx.fillStyle = "#fff"; ctx.font = `bold ${size}px ${TITLE}`; ctx.fillText(text, W / 2, H / 2 + 1);
  });
  label.position.z = rad * 0.5 + 0.01;
  const inner = new THREE.Group();
  inner.add(cap, label);
  g.add(inner);
  g.userData.naturalW = len + rad * 2;
  picker.add(cap, { href: MONKEYTYPE }).onHover = (h) => inner.scale.setScalar(1 + h * 0.06);
  return g;
}

function brandGeometry(key, size, depth) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g transform="matrix(1 0 0 -1 0 24)"><path fill-rule="evenodd" d="${BRAND[key]}"/></g></svg>`;
  const data = new SVGLoader().parse(svg);
  const shapes = data.paths.flatMap((p) => SVGLoader.createShapes(p));
  const g = new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: true, bevelThickness: depth * 0.35, bevelSize: 0.6, bevelSegments: 5, curveSegments: 18 });
  g.center();
  g.scale(size / 24, size / 24, size / 24);
  return g;
}

function desktopIcon(world, picker, s) {
  const g = new THREE.Group();
  const spin = new THREE.Group();
  if (s.brand === "steam") {
    const disc = new THREE.Shape(); disc.absarc(0, 0, 0.62, 0, Math.PI * 2);
    const hole = new THREE.Path(); hole.absarc(0, 0, 0.1, 0, Math.PI * 2, true); disc.holes.push(hole);
    const cd = new THREE.Mesh(new THREE.ExtrudeGeometry(disc, { depth: 0.03, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.01, curveSegments: 64 }),
      new THREE.MeshPhysicalMaterial({ color: 0xeef4ff, metalness: 1, roughness: 0.1, iridescence: 1, iridescenceIOR: 1.8, iridescenceThicknessRange: [200, 1200], clearcoat: 1, envMapIntensity: 1.6 }));
    cd.position.set(-0.08, 0.06, -0.15);
    cd.rotation.y = -0.35;
    const logo = new THREE.Mesh(brandGeometry("steam", 0.95, 4), plastic(0x1593ff, { iridescence: 0.4 }));
    logo.position.set(0.12, -0.08, 0.1);
    spin.add(cd, logo);
  } else {
    const color = s.brand === "discord" ? 0x5b6cff : 0xe8262d;
    spin.add(new THREE.Mesh(brandGeometry(s.brand, 1.05, 5), plastic(color, { iridescence: 0.35, sheen: 0.4, sheenColor: new THREE.Color(0xffffff) })));
  }
  let selected = false;
  const label = canvasPanel(2.1, 0.62, (ctx, W) => {
    ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
    ctx.font = `bold 21px ${UI}`;
    const tw = Math.max(ctx.measureText(s.label).width, (ctx.font = `15px ${UI}`, ctx.measureText(s.handle).width)) + 16;
    if (selected) { ctx.fillStyle = "#316ac5"; ctx.beginPath(); ctx.roundRect(W / 2 - tw / 2, 2, tw, 56, 4); ctx.fill(); ctx.setLineDash([2, 2]); ctx.strokeStyle = "#fff"; ctx.stroke(); ctx.setLineDash([]); }
    else { ctx.shadowColor = "rgba(0,0,0,.85)"; ctx.shadowOffsetX = 1.5; ctx.shadowOffsetY = 1.5; ctx.shadowBlur = 2; }
    ctx.fillStyle = "#fff"; ctx.font = `bold 21px ${UI}`; ctx.fillText(s.label, W / 2, 26);
    ctx.fillStyle = selected ? "#fff" : "#e6f2ff"; ctx.font = `15px ${UI}`; ctx.fillText(s.handle, W / 2, 50);
  }, { ppu: 200 });
  label.position.y = -0.98;
  const hit = new THREE.Mesh(new THREE.SphereGeometry(0.75, 12, 8), new THREE.MeshBasicMaterial({ visible: false }));
  g.add(spin, label, hit);
  g.userData.naturalW = 1.5;
  const ph = Math.random() * 6;
  let hov = 0;
  world.onTick((dt, t) => {
    spin.rotation.y = Math.sin(t * 0.8 + ph) * 0.45 + hov * t * 3;
    spin.position.y = Math.sin(t * 1.1 + ph) * 0.06;
    spin.scale.setScalar(1 + hov * 0.12);
  });
  const it = picker.add(hit, { href: s.href });
  it.onHover = (h) => { hov = h; const sel = h > 0.5; if (sel !== selected) { selected = sel; label.userData.redraw(); } };
  return g;
}

function ieWindow(picker, p, i) {
  const pad = 22, WW = 440, WH = 280;
  const panel = canvasPanel((WW + pad * 2) / 100, (WH + pad * 2) / 100, (ctx) => {
    const x0 = pad, y0 = pad, w = WW, h = WH;
    ctx.save();
    ctx.shadowColor = "rgba(0,30,90,.45)"; ctx.shadowBlur = 18; ctx.shadowOffsetY = 7;
    ctx.fillStyle = "#0842d8"; ctx.beginPath(); ctx.roundRect(x0, y0, w, h, [9, 9, 3, 3]); ctx.fill();
    ctx.restore();
    // title bar
    let g = ctx.createLinearGradient(0, y0, 0, y0 + 30);
    g.addColorStop(0, "#5aa5ff"); g.addColorStop(0.1, "#0a63f4"); g.addColorStop(0.5, "#0056ea"); g.addColorStop(0.88, "#0a60f2"); g.addColorStop(1, "#0349d8");
    ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(x0, y0, w, 30, [9, 9, 0, 0]); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.35)"; ctx.fillRect(x0 + 6, y0 + 1, w - 12, 1);
    icon(ctx, p.icon, x0 + 16, y0 + 15, 17, "#ffffff");
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.font = `bold 14px ${TITLE}`;
    ctx.shadowColor = "#0a1a6e"; ctx.shadowOffsetX = 1; ctx.shadowOffsetY = 1;
    ctx.fillStyle = "#fff"; ctx.fillText(ellipsize(ctx, `${p.label} - Microsoft Internet Explorer`, w - 110), x0 + 30, y0 + 16);
    ctx.shadowColor = "transparent";
    const btn = (bx, close, glyph) => {
      const bg = ctx.createLinearGradient(0, y0 + 5, 0, y0 + 26);
      if (close) { bg.addColorStop(0, "#f08a6e"); bg.addColorStop(1, "#c4360c"); } else { bg.addColorStop(0, "#6aa8ff"); bg.addColorStop(1, "#1450e0"); }
      ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect(bx, y0 + 5, 21, 21, 3); ctx.fill();
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 2.2; ctx.beginPath();
      if (glyph === "x") { ctx.moveTo(bx + 6, y0 + 10); ctx.lineTo(bx + 15, y0 + 21); ctx.moveTo(bx + 15, y0 + 10); ctx.lineTo(bx + 6, y0 + 21); }
      else if (glyph === "_") { ctx.moveTo(bx + 6, y0 + 20); ctx.lineTo(bx + 13, y0 + 20); }
      else { ctx.rect(bx + 6, y0 + 10, 9, 10); }
      ctx.stroke();
    };
    btn(x0 + w - 74, false, "_"); btn(x0 + w - 51, false, "□"); btn(x0 + w - 28, true, "x");
    // body
    const bx = x0 + 4, by = y0 + 30, bw = w - 8, bh = h - 34;
    ctx.fillStyle = "#ece9d8"; ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = "#000"; ctx.font = `12px ${UI}`; ctx.textBaseline = "middle";
    let mx = bx + 8; for (const m of ["File", "Edit", "View", "Favorites", "Tools", "Help"]) { ctx.fillText(m, mx, by + 11); mx += ctx.measureText(m).width + 13; }
    ctx.strokeStyle = "#c5c2b2"; ctx.beginPath(); ctx.moveTo(bx, by + 22); ctx.lineTo(bx + bw, by + 22); ctx.stroke();
    ctx.fillStyle = "#555"; ctx.fillText("Address", bx + 6, by + 37);
    ctx.fillStyle = "#fff"; ctx.fillRect(bx + 56, by + 27, bw - 104, 20); ctx.strokeStyle = "#7f9db9"; ctx.strokeRect(bx + 56.5, by + 27.5, bw - 105, 19);
    icon(ctx, "public", bx + 66, by + 37, 13, "#1c6ce0");
    ctx.fillStyle = "#000"; ctx.textAlign = "left"; ctx.font = `12px ${UI}`; ctx.fillText(ellipsize(ctx, p.href, bw - 130), bx + 76, by + 37);
    g = ctx.createLinearGradient(0, by + 27, 0, by + 47); g.addColorStop(0, "#7ee07a"); g.addColorStop(1, "#1f9c2a");
    ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(bx + bw - 42, by + 28, 18, 18, 3); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.moveTo(bx + bw - 37, by + 32); ctx.lineTo(bx + bw - 28, by + 37); ctx.lineTo(bx + bw - 37, by + 42); ctx.fill();
    ctx.fillStyle = "#000"; ctx.fillText("Go", bx + bw - 21, by + 37);
    // page
    const px = bx + 4, py = by + 52, pw = bw - 8, ph = bh - 76;
    g = ctx.createLinearGradient(0, py, 0, py + ph); g.addColorStop(0, "#ffffff"); g.addColorStop(1, "#e3f1ff");
    ctx.fillStyle = g; ctx.fillRect(px, py, pw, ph); ctx.strokeStyle = "#7f9db9"; ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);
    glossOrb(ctx, px + 52, py + 62, 36, "#8fe3ff", "#0a6fd8");
    icon(ctx, p.icon, px + 52, py + 63, 40, "#fff");
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#0b3a8a"; ctx.font = `bold 28px ${TITLE}`; ctx.fillText(p.label, px + 104, py + 44);
    ctx.fillStyle = "#333"; ctx.font = `14px ${UI}`;
    wrapLines(ctx, p.description, pw - 124, 3).forEach((l, k) => ctx.fillText(l, px + 104, py + 68 + k * 18));
    ctx.fillStyle = "#0645ad"; ctx.font = `bold 13px ${UI}`; const vis = "Visit site »"; ctx.fillText(vis, px + 104, py + ph - 16);
    ctx.fillRect(px + 104, py + ph - 13, ctx.measureText(vis).width, 1);
    if (p.trail) brand(ctx, p.trail, px + pw - 30, py + 30, 26, "#24292e");
    // status bar
    ctx.fillStyle = "#ece9d8"; ctx.fillRect(bx, by + bh - 20, bw, 20);
    ctx.strokeStyle = "#c5c2b2"; ctx.beginPath(); ctx.moveTo(bx, by + bh - 20); ctx.lineTo(bx + bw, by + bh - 20); ctx.stroke();
    ctx.fillStyle = "#000"; ctx.font = `11px ${UI}`; ctx.textBaseline = "middle"; ctx.fillText("Done", bx + 22, by + bh - 10);
    icon(ctx, "description", bx + 11, by + bh - 10, 12, "#1c6ce0");
    ctx.textAlign = "right"; ctx.fillStyle = "#000"; ctx.font = `11px ${UI}`; ctx.fillText("Internet", bx + bw - 8, by + bh - 10);
    icon(ctx, "public", bx + bw - 62, by + bh - 10, 12, "#1c6ce0");
  }, { ppu: 230 });
  const g = new THREE.Group();
  g.add(panel);
  g.userData.naturalW = (WW + pad * 2) / 100;
  const it = picker.add(panel, { href: p.href });
  it.onHover = (h) => { panel.position.z = h * 0.6; panel.scale.setScalar(1 + h * 0.04); panel.renderOrder = h > 0.05 ? 5 : i; };
  panel.renderOrder = i;
  return g;
}

// Media player skin: one outline drives the chrome body, the face mesh and the canvas clip.
const PW = 520, PH = 180, KAPPA = 0.5523;
function playerOutline(p, s = 1, fy = 1) {
  const R = PH / 2, r = 34, P = (x, y) => [x * s, y * s * fy];
  p.moveTo(...P(R, 0)); p.lineTo(...P(PW - r, 0)); p.quadraticCurveTo(...P(PW, 0), ...P(PW, r));
  p.lineTo(...P(PW, PH - r)); p.quadraticCurveTo(...P(PW, PH), ...P(PW - r, PH)); p.lineTo(...P(R, PH));
  p.bezierCurveTo(...P(R - R * KAPPA, PH), ...P(0, R + R * KAPPA), ...P(0, R));
  p.bezierCurveTo(...P(0, R - R * KAPPA), ...P(R - R * KAPPA, 0), ...P(R, 0));
}

async function mediaPlayer(world, picker) {
  const act = await getActivity();
  let art = null;
  if (act.art) { const img = new Image(); img.crossOrigin = "anonymous"; img.src = act.art; img.onload = () => { art = img; }; }
  const c = document.createElement("canvas");
  const SC = 2.2;
  c.width = PW * SC; c.height = PH * SC;
  const ctx = c.getContext("2d");
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const spec = new Array(12).fill(0);

  function draw(t) {
    ctx.setTransform(SC, 0, 0, SC, 0, 0);
    ctx.clearRect(0, 0, PW, PH);
    ctx.save(); ctx.beginPath(); playerOutline(ctx); ctx.clip();
    let g = ctx.createLinearGradient(0, 0, 0, PH);
    g.addColorStop(0, "#fbfdff"); g.addColorStop(0.46, "#dce6f1"); g.addColorStop(0.54, "#c4d2e2"); g.addColorStop(1, "#edf2f8");
    ctx.fillStyle = g; ctx.fillRect(0, 0, PW, PH);
    ctx.fillStyle = "rgba(90,120,160,.05)"; for (let y = 0; y < PH; y += 3) ctx.fillRect(0, y, PW, 1);
    // title strip + window buttons
    ctx.font = `bold 11px ${UI}`; ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillStyle = "#3f5f86"; ctx.fillText("♫  logix media player", 186, 11);
    for (let k = 0; k < 3; k++) { ctx.fillStyle = k === 2 ? "#e0633d" : "#7d9cc4"; ctx.beginPath(); ctx.roundRect(PW - 72 + k * 18, 4, 14, 12, 3); ctx.fill(); }
    // LCD
    const lx = 180, ly = 20, lw = 316, lh = 112;
    g = ctx.createLinearGradient(0, ly, 0, ly + lh); g.addColorStop(0, "#0c2f7e"); g.addColorStop(0.5, "#1652c6"); g.addColorStop(1, "#0a2a70");
    ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(lx, ly, lw, lh, 14); ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = "#5f85b8"; ctx.stroke();
    ctx.save(); ctx.beginPath(); ctx.roundRect(lx, ly, lw, lh, 14); ctx.clip();
    const tx = act.active && act.art ? lx + 112 : lx + 98;
    if (act.active && act.art) {
      ctx.save(); ctx.beginPath(); ctx.roundRect(lx + 10, ly + 10, 92, 92, 10); ctx.clip();
      if (art) ctx.drawImage(art, lx + 10, ly + 10, 92, 92); else { ctx.fillStyle = "#2c63c8"; ctx.fillRect(lx + 10, ly + 10, 92, 92); }
      ctx.restore();
      ctx.strokeStyle = "rgba(255,255,255,.55)"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.roundRect(lx + 10, ly + 10, 92, 92, 10); ctx.stroke();
    } else {
      glossOrb(ctx, lx + 48, ly + 56, 36, "#59c8ff", "#0b3a9a");
      icon(ctx, act.active ? act.icon : "coffee", lx + 48, ly + 57, 40, "#fff");
    }
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#86e2ff"; ctx.font = `bold 11px ${UI}`;
    ctx.fillText(act.active ? `▶  ${act.label.toUpperCase()}` : "■  STOPPED", tx, ly + 22);
    ctx.shadowColor = "rgba(120,220,255,.9)"; ctx.shadowBlur = 8;
    ctx.fillStyle = "#eef8ff";
    let marquee;
    if (act.active) {
      const now = Date.now();
      ctx.font = `bold 38px ${UI}`; const el = fmt(now - act.start); ctx.fillText(el, tx, ly + 62);
      if (act.end) { const w = ctx.measureText(el).width; ctx.font = `bold 15px ${UI}`; ctx.fillStyle = "#9ccaff"; ctx.fillText(`/ ${fmt(act.end - act.start)}`, tx + w + 6, ly + 62); }
      marquee = act.details ? `${act.name}  —  ${act.details}` : act.name;
    } else {
      ctx.font = `bold 24px ${UI}`; ctx.fillText("taking a breather", tx, ly + 56);
      marquee = "not doing anything right now :p";
    }
    ctx.shadowBlur = 0;
    ctx.save(); ctx.beginPath(); ctx.rect(tx, ly + 74, lx + lw - tx - 10, 26); ctx.clip();
    ctx.font = `bold 15px ${UI}`; ctx.fillStyle = "#fff";
    const mw = ctx.measureText(marquee).width;
    if (mw <= lx + lw - tx - 12) ctx.fillText(marquee, tx, ly + 93);
    else { const off = (t * 38) % (mw + 50); ctx.fillText(marquee, tx - off, ly + 93); ctx.fillText(marquee, tx - off + mw + 50, ly + 93); }
    ctx.restore();
    // spectrum
    for (let k = 0; k < spec.length; k++) {
      const target = act.active ? (0.25 + 0.75 * Math.abs(Math.sin(t * (2.1 + k * 0.37) + k * 1.3) * Math.sin(t * 1.3 + k))) : 0.06;
      spec[k] += (target - spec[k]) * 0.35;
      const bh = 30 * spec[k], bx = lx + lw - 78 + k * 6;
      const sg = ctx.createLinearGradient(0, ly + 44, 0, ly + 14); sg.addColorStop(0, "#5ff7ff"); sg.addColorStop(1, "#ffffff");
      ctx.fillStyle = sg; ctx.fillRect(bx, ly + 44 - bh, 4, bh);
    }
    g = ctx.createLinearGradient(0, ly, 0, ly + lh * 0.5); g.addColorStop(0, "rgba(255,255,255,.28)"); g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(lx + lw / 2, ly, lw * 0.62, lh * 0.42, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    // seek bar
    const sx = 188, sy = 141, sw = 300;
    ctx.fillStyle = "#6f86a3"; ctx.beginPath(); ctx.roundRect(sx, sy, sw, 11, 6); ctx.fill();
    g = ctx.createLinearGradient(0, sy, 0, sy + 11); g.addColorStop(0, "#2b3c55"); g.addColorStop(1, "#8aa4c4");
    ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(sx + 1, sy + 1, sw - 2, 9, 5); ctx.fill();
    const prog = act.active ? (act.end ? Math.min(1, (Date.now() - act.start) / (act.end - act.start)) : 0.5 + 0.5 * Math.sin(t * 0.8)) : 0;
    if (prog > 0) {
      g = ctx.createLinearGradient(0, sy, 0, sy + 11); g.addColorStop(0, "#b6ff7a"); g.addColorStop(0.5, "#45c21d"); g.addColorStop(1, "#2a9010");
      ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(sx + 1, sy + 1, Math.max(10, (sw - 2) * prog), 9, 5); ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,.6)"; ctx.fillRect(sx + 4, sy + 2, Math.max(4, (sw - 8) * prog), 2);
    }
    glossOrb(ctx, sx + (sw - 2) * prog + 2, sy + 5.5, 9, "#ffffff", "#9fb3cc");
    ctx.font = `10px ${UI}`; ctx.fillStyle = "#56708f"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText("● Stereo   ·   128 kbps   ·   logix.wtf", 190, 166);
    // control disc
    g = ctx.createRadialGradient(80, 70, 10, 90, 90, 80);
    g.addColorStop(0, "#ffffff"); g.addColorStop(0.7, "#d3deea"); g.addColorStop(1, "#8ea7c2");
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(90, 90, 78, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "rgba(60,90,130,.45)"; ctx.lineWidth = 2; ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,.9)"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(90, 90, 60, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
    ctx.strokeStyle = "rgba(60,90,130,.25)"; ctx.beginPath(); ctx.arc(90, 90, 60, 0, Math.PI * 2); ctx.stroke();
    glossOrb(ctx, 90, 90, 36, "#6fc4ff", "#0a46b8");
    ctx.fillStyle = "#fff";
    if (act.active) { ctx.fillRect(78, 74, 8, 32); ctx.fillRect(94, 74, 8, 32); }
    else { ctx.beginPath(); ctx.moveTo(80, 72); ctx.lineTo(106, 90); ctx.lineTo(80, 108); ctx.fill(); }
    ctx.fillStyle = "#4a6890";
    const tri = (x, dir) => { ctx.beginPath(); ctx.moveTo(x, 90); ctx.lineTo(x + dir * 9, 83); ctx.lineTo(x + dir * 9, 97); ctx.fill(); ctx.fillRect(dir < 0 ? x - 2 : x - 1, 83, 3, 14); };
    tri(32, 1); tri(148, -1);
    // body gloss
    g = ctx.createLinearGradient(0, 0, 0, PH * 0.5); g.addColorStop(0, "rgba(255,255,255,.55)"); g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g; ctx.fillRect(0, 0, PW, PH * 0.45);
    ctx.restore();
    tex.needsUpdate = true;
  }

  const shape = new THREE.Shape();
  playerOutline(shape, 0.01, -1);
  const body = new THREE.ExtrudeGeometry(shape, { depth: 0.1, bevelEnabled: true, bevelThickness: 0.07, bevelSize: 0.06, bevelSegments: 6, curveSegments: 32 });
  const face = new THREE.ShapeGeometry(shape, 32);
  const fp = face.attributes.position, fuv = face.attributes.uv;
  for (let i = 0; i < fp.count; i++) fuv.setXY(i, fp.getX(i) / (PW * 0.01), (fp.getY(i) + PH * 0.01) / (PH * 0.01));
  for (const geo of [body, face]) geo.translate(-PW * 0.005, PH * 0.005, 0);
  const g = new THREE.Group();
  const inner = new THREE.Group();
  g.add(inner);
  const bodyMesh = new THREE.Mesh(body, chrome(0xdbe7f5, { roughness: 0.12 }));
  bodyMesh.position.z = -0.17;
  const faceMesh = new THREE.Mesh(face, new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, fog: false }));
  faceMesh.position.z = 0.003;
  inner.add(bodyMesh, faceMesh);
  g.userData.naturalW = PW * 0.01 + 0.12;
  let acc = 0;
  draw(0);
  world.onTick((dt, t) => { acc += dt; if (acc > 0.066) { acc = 0; draw(t); } });
  const hover = (h) => { inner.scale.setScalar(1 + h * 0.03); inner.position.z = h * 0.25; };
  if (act.href) for (const m of [bodyMesh, faceMesh]) picker.add(m, { href: act.href }).onHover = hover;
  return g;
}

function avatarGlobe(world, picker) {
  const g = new THREE.Group();
  const R = 1.6;
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(R, 96, 64), new THREE.MeshPhysicalMaterial({
    color: 0xffffff, transmission: 1, roughness: 0.02, thickness: 0.5, ior: 1.2, dispersion: 2, clearcoat: 1, specularIntensity: 1,
    iridescence: 0.5, iridescenceIOR: 1.3, iridescenceThicknessRange: [150, 600], attenuationColor: new THREE.Color(0xc6f6ff), attenuationDistance: 5, envMapIntensity: 1.4,
  }));
  const tex = new THREE.TextureLoader().load(AVATAR);
  tex.colorSpace = THREE.SRGBColorSpace;
  const face = new THREE.Mesh(new THREE.CircleGeometry(R * 0.66, 64), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
  g.add(sphere, face);
  // splash crown
  const prof = [];
  for (let i = 0; i <= 12; i++) { const u = i / 12; prof.push(new THREE.Vector2(R * 1.02 + u * u * 0.9, -0.15 + u * 0.85)); }
  for (let i = 12; i >= 0; i--) { const u = i / 12; prof.push(new THREE.Vector2(R * 1.02 + u * u * 0.9 + 0.07, -0.15 + u * 0.82)); }
  const crownGeo = new THREE.LatheGeometry(prof, 96);
  const cp = crownGeo.attributes.position;
  for (let i = 0; i < cp.count; i++) {
    const x = cp.getX(i), y = cp.getY(i), z = cp.getZ(i);
    const a = Math.atan2(z, x);
    const k = Math.max(0, y + 0.15) / 0.85;
    cp.setY(i, y + k * k * (0.35 * Math.pow(Math.abs(Math.sin(a * 7)), 3) + 0.12 * Math.sin(a * 17)));
  }
  crownGeo.computeVertexNormals();
  const water = new THREE.MeshPhysicalMaterial({ color: 0xe6fbff, roughness: 0.04, clearcoat: 1, transparent: true, opacity: 0.62, envMapIntensity: 1.6, iridescence: 0.3 });
  const crown = new THREE.Mesh(crownGeo, water);
  g.add(crown);
  const drops = [];
  for (let i = 0; i < 16; i++) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.05 + Math.random() * 0.07, 16, 12), water);
    const a = (i / 16) * Math.PI * 2 + Math.random() * 0.2;
    m.userData = { a, ph: Math.random(), sp: 0.5 + Math.random() * 0.5 };
    drops.push(m); g.add(m);
  }
  const rings = [0, 0.5].map((ph) => {
    const m = new THREE.Mesh(new THREE.TorusGeometry(1, 0.025, 8, 96), new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.1, transparent: true, opacity: 0.7, clearcoat: 1 }));
    m.rotation.x = Math.PI / 2; m.userData.ph = ph; g.add(m); return m;
  });
  g.userData.naturalW = R * 2;
  const it = picker.add(sphere, { onClick: () => world.spawnBurst?.(g.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, R * g.scale.y, 0))) });
  let hov = 0;
  it.onHover = (h) => { hov = h; };
  world.onTick((dt, t) => {
    const s = g.scale.x;
    sphere.position.y = face.position.y = Math.sin(t * 0.9) * 0.08 + 0.1;
    sphere.scale.setScalar(1 + hov * 0.05);
    face.quaternion.copy(world.camera.quaternion).premultiply(g.quaternion.clone().invert());
    crown.scale.set(1, 1 + Math.sin(t * 2.2) * 0.08, 1);
    crown.position.y = -g.position.y / s;
    drops.forEach((m) => {
      const u = ((t * m.userData.sp + m.userData.ph) % 1);
      const r = R * 1.05 + 0.9 + u * 0.8;
      m.position.set(Math.cos(m.userData.a) * r, -g.position.y / s + 0.6 + Math.sin(u * Math.PI) * 0.9, Math.sin(m.userData.a) * r);
    });
    rings.forEach((m) => {
      const u = (t * 0.25 + m.userData.ph) % 1;
      const r = R * 1.25 + u * 1.6;
      m.scale.set(r, r, 1);
      m.position.y = -g.position.y / s + 0.01;
      m.material.opacity = 0.6 * (1 - u);
    });
  });
  return g;
}

function counterMonitor() {
  const g = new THREE.Group();
  const silver = new THREE.MeshPhysicalMaterial({ color: 0xdce5ee, metalness: 0.85, roughness: 0.22, clearcoat: 0.8, envMapIntensity: 1.3 });
  const bezel = new THREE.Mesh(new RoundedBoxGeometry(2.7, 2.05, 0.18, 4, 0.12), silver);
  const back = new THREE.Mesh(new RoundedBoxGeometry(1.7, 1.3, 0.5, 4, 0.2), silver);
  back.position.z = -0.25;
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.17, 0.7, 24), silver);
  neck.position.y = -1.3;
  const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.9, 0.1, 48), silver);
  foot.position.y = -1.66;
  const screen = canvasPanel(2.42, 1.74, (ctx, W, H) => {
    let s = ctx.createLinearGradient(0, 0, 0, H * 0.8); s.addColorStop(0, "#1d63e0"); s.addColorStop(1, "#a6dcff");
    ctx.fillStyle = s; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "rgba(255,255,255,.85)";
    for (const [x, y, r] of [[40, 30, 22], [62, 26, 26], [88, 32, 18], [170, 40, 16], [188, 36, 20]]) { ctx.beginPath(); ctx.ellipse(x, y, r, r * 0.55, 0, 0, 7); ctx.fill(); }
    s = ctx.createLinearGradient(0, H * 0.55, 0, H); s.addColorStop(0, "#8fe04a"); s.addColorStop(1, "#2f8f1a");
    ctx.fillStyle = s; ctx.beginPath(); ctx.moveTo(0, H * 0.72); ctx.quadraticCurveTo(W * 0.45, H * 0.42, W, H * 0.66); ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.fill();
    // hit counter
    const digits = String(VIEWS).padStart(7, "0");
    const cw = 22, bx = W / 2 - (cw * 7 + 12) / 2, by = 58;
    ctx.fillStyle = "rgba(255,255,255,.9)"; ctx.font = `bold 11px ${UI}`; ctx.textAlign = "center";
    ctx.shadowColor = "rgba(0,0,0,.7)"; ctx.shadowOffsetY = 1; ctx.shadowBlur = 2;
    ctx.fillText("you are visitor number", W / 2, by - 8); ctx.shadowColor = "transparent";
    ctx.fillStyle = "#101418"; ctx.beginPath(); ctx.roundRect(bx, by, cw * 7 + 12, 36, 5); ctx.fill();
    ctx.strokeStyle = "#b8c4d0"; ctx.lineWidth = 2; ctx.stroke();
    for (let i = 0; i < 7; i++) {
      ctx.fillStyle = "#1d2a1d"; ctx.fillRect(bx + 6 + i * cw, by + 5, cw - 3, 26);
      ctx.fillStyle = "#59ff4a"; ctx.shadowColor = "#59ff4a"; ctx.shadowBlur = 6; ctx.font = `bold 22px "Courier New", monospace`; ctx.textBaseline = "middle";
      ctx.fillText(digits[i], bx + 6 + i * cw + (cw - 3) / 2, by + 19); ctx.shadowBlur = 0;
    }
    ctx.textBaseline = "alphabetic";
    // taskbar
    s = ctx.createLinearGradient(0, H - 16, 0, H); s.addColorStop(0, "#3c8cff"); s.addColorStop(1, "#1450d8");
    ctx.fillStyle = s; ctx.fillRect(0, H - 16, W, 16);
    s = ctx.createLinearGradient(0, H - 16, 0, H); s.addColorStop(0, "#5ed35a"); s.addColorStop(1, "#2a9a22");
    ctx.fillStyle = s; ctx.beginPath(); ctx.roundRect(0, H - 16, 52, 16, [0, 8, 8, 0]); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.font = `italic bold 11px ${TITLE}`; ctx.textAlign = "left"; ctx.fillText("start", 14, H - 4);
    ctx.textAlign = "right"; ctx.font = `10px ${UI}`; ctx.fillText(new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), W - 6, H - 4);
    const gl = ctx.createLinearGradient(0, 0, W, H); gl.addColorStop(0, "rgba(255,255,255,.3)"); gl.addColorStop(0.4, "rgba(255,255,255,0)");
    ctx.fillStyle = gl; ctx.fillRect(0, 0, W, H);
  }, { ppu: 260 });
  screen.position.z = 0.095;
  g.add(back, bezel, neck, foot, screen);
  g.userData.naturalW = 2.7;
  return g;
}
