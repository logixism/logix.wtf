// Shared underwater world for the 3D prototypes (three.js, WebGL2).
import * as THREE from "three";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { ImprovedNoise } from "three/addons/math/ImprovedNoise.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

export { THREE };

export const U = {
  time: { value: 0 },
  surfaceY: { value: 14 },
};

export const MOODS = {
  lagoon: {
    top: 0xe6ffff, horizon: 0x1fb2cc, bottom: 0x0a5876, fog: 0x22aac4, fogDensity: 0.03,
    hemiSky: 0xd4fcff, hemiGround: 0x3b8b88, hemi: 1.0, sun: 0xfff2d8, sunI: 1.6,
    sand: 0xd8c592, caustic: 0.8, rays: 0.45, bloom: [0.16, 0.4, 0.97], exposure: 1.0,
    snow: 0xffffff, plankton: false,
  },
  abyss: {
    top: 0x1a5b8c, horizon: 0x061f3c, bottom: 0x01040c, fog: 0x04172d, fogDensity: 0.05,
    hemiSky: 0x3c79c8, hemiGround: 0x0a0f2a, hemi: 0.55, sun: 0x9fd8ff, sunI: 0.5,
    sand: 0x4a5c80, caustic: 0.25, rays: 0.25, bloom: [0.75, 0.55, 0.8], exposure: 1.0,
    snow: 0x9feaff, plankton: true,
  },
};

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export function rng(seed = 1) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

const perlin = new ImprovedNoise();
export function terrainHeight(x, z) {
  const r = Math.hypot(x, z * 1.15);
  let h = perlin.noise(x * 0.06, z * 0.06, 1.3) * 1.3 + perlin.noise(x * 0.18, z * 0.18, 7.1) * 0.35 + perlin.noise(x * 0.6, z * 0.6, 3.3) * 0.07;
  h *= 0.35 + 0.65 * smooth(7, 22, r);
  h += Math.pow(smooth(16, 70, r), 1.4) * 16;
  return h - 0.2;
}

export const CAUSTIC = /* glsl */ `
float caustic(vec2 uv, float t){
  vec2 p = mod(uv*6.28318, 6.28318) - 250.;
  vec2 i = p; float c = 1.; float inten = .005;
  for(int n=0;n<5;n++){
    float tt = t*(1.-(3.5/float(n+1)));
    i = p + vec2(cos(tt-i.x)+sin(tt+i.y), sin(tt-i.y)+cos(tt+i.x));
    c += 1./length(vec2(p.x/(sin(i.x+tt)/inten), p.y/(cos(i.y+tt)/inten)));
  }
  c /= 5.; c = 1.17 - pow(c, 1.4);
  return pow(abs(c), 8.);
}`;

// Injects world-space caustics and optional swaying into a built-in material.
export function patchMaterial(mat, { caustic = 0, scale = 0.14, sway = 0 } = {}) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = U.time;
    sh.uniforms.uSurfaceY = U.surfaceY;
    sh.uniforms.uCaustic = { value: caustic };
    sh.uniforms.uSway = { value: sway };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vCWorld;\nuniform float uTime, uSway;")
      .replace("#include <begin_vertex>", sway <= 0 ? "#include <begin_vertex>" : `#include <begin_vertex>
        {
          float hh = uv.y;
          #ifdef USE_INSTANCING
            float ph = float(gl_InstanceID) * 1.37;
          #else
            float ph = 0.;
          #endif
          transformed.x += sin(uTime*.9 + ph + hh*2.5) * hh*hh * uSway;
          transformed.z += cos(uTime*.7 + ph*1.3 + hh*2.) * hh*hh * uSway * .6;
        }`)
      .replace("#include <project_vertex>", `#include <project_vertex>
        vec4 cw = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          cw = instanceMatrix * cw;
        #endif
        vCWorld = (modelMatrix * cw).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vCWorld;\nuniform float uTime, uSurfaceY, uCaustic;\n${CAUSTIC}`)
      .replace("#include <opaque_fragment>", `
        if (uCaustic > 0. && vCWorld.y < uSurfaceY) {
          vec3 upV = normalize((viewMatrix * vec4(0.,1.,0.,0.)).xyz);
          float facing = clamp(dot(normal, upV)*.75 + .25, 0., 1.);
          float c = caustic(vCWorld.xz*${scale.toFixed(3)} + vCWorld.y*.02, uTime*.45);
          float fade = exp(-max(uSurfaceY - vCWorld.y, 0.)*.035);
          outgoingLight += vec3(.8,1.,.95) * c * facing * uCaustic * fade * diffuseColor.rgb * 1.8;
        }
        #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => `patch-${scale}-${sway > 0}`;
  return mat;
}

const OUT = "#include <tonemapping_fragment>\n#include <colorspace_fragment>";

export function createWorld({ canvas, mood = "lagoon", surfaceY = 14 }) {
  const M = MOODS[mood];
  U.surfaceY.value = surfaceY;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = M.exposure;

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(M.fog, M.fogDensity);
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 600);

  const sunDir = new THREE.Vector3(0.35, 1, 0.25).normalize();

  // Background dome (also used to bake the environment map)
  const bgUniforms = {
    uTop: { value: new THREE.Color(M.top) }, uHorizon: { value: new THREE.Color(M.horizon) },
    uBottom: { value: new THREE.Color(M.bottom) }, uSunDir: { value: sunDir }, uAbove: { value: 0 },
    uTime: U.time,
  };
  const bgMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, uniforms: bgUniforms,
    vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec3 vDir; uniform vec3 uTop, uHorizon, uBottom, uSunDir; uniform float uAbove, uTime;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
      float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
      void main(){
        vec3 d = normalize(vDir); float y = d.y; vec3 c;
        if (uAbove > .5) {
          c = mix(vec3(.62,.85,1.), vec3(.1,.42,.92), pow(max(y,0.), .55));
          float sd = max(dot(d, uSunDir), 0.);
          c += vec3(1.,.95,.8)*(pow(sd, 900.)*6. + pow(sd, 40.)*.6);
          vec2 cp = d.xz/(max(y,.05))*1.4 + uTime*.01;
          float cl = n(cp)*.5 + n(cp*2.1)*.3 + n(cp*4.3)*.2;
          c = mix(c, vec3(1.), smoothstep(.55,.85,cl)*smoothstep(0.,.25,y)*.9);
          if (y < 0.) c = mix(vec3(.05,.4,.6), vec3(.25,.6,.8), exp(y*8.));
        } else {
          c = y > 0. ? mix(uHorizon, uTop, pow(y, .7)) : mix(uHorizon, uBottom, pow(-y, .55));
          c += vec3(1.,.97,.88) * pow(max(dot(d, uSunDir),0.), 24.) * .55;
        }
        gl_FragColor = vec4(c, 1.);
        ${OUT}
      }`,
  });
  const bg = new THREE.Mesh(new THREE.SphereGeometry(400, 48, 24), bgMat);
  bg.frustumCulled = false;
  bg.renderOrder = -10;
  scene.add(bg);

  const pmrem = new THREE.PMREMGenerator(renderer);
  function bakeEnv(apply = true) {
    const envScene = new THREE.Scene();
    const m = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), bgMat);
    envScene.add(m);
    const rt = pmrem.fromScene(envScene, 0, 0.1, 100);
    if (apply) scene.environment = rt.texture;
    return rt.texture;
  }
  bakeEnv();

  const hemi = new THREE.HemisphereLight(M.hemiSky, M.hemiGround, M.hemi);
  const sun = new THREE.DirectionalLight(M.sun, M.sunI);
  sun.position.copy(sunDir).multiplyScalar(40);
  scene.add(hemi, sun);

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), ...M.bloom);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const tickers = [];
  const world = { renderer, scene, camera, composer, bloom, mood: M, sunDir, bg, bgUniforms, bakeEnv, hemi, sun, tickers, onTick: (f) => tickers.push(f) };

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    world.onResize?.(w, h);
  }
  addEventListener("resize", resize);
  world.resize = resize;

  const clock = new THREE.Clock();
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  world.start = () => {
    resize();
    renderer.setAnimationLoop(() => {
      const dt = Math.min(clock.getDelta(), 0.05) * (reduced.matches ? 0.3 : 1);
      U.time.value += dt;
      for (const f of tickers) f(dt, U.time.value);
      bg.position.copy(camera.position);
      composer.render();
    });
  };
  return world;
}

// ---------- Environment pieces ----------

export function addSeabed(world, { size = 260, seg = 220, sand } = {}) {
  const g = new THREE.PlaneGeometry(size, size, seg, seg);
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const base = new THREE.Color(sand ?? world.mood.sand);
  const wet = base.clone().multiplyScalar(0.72);
  const algae = new THREE.Color(0x7fbf5a);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    pos.setY(i, terrainHeight(x, z));
    const n1 = perlin.noise(x * 0.05, z * 0.05, 9) * 0.5 + 0.5;
    const n2 = perlin.noise(x * 0.12, z * 0.12, 4) * 0.5 + 0.5;
    c.copy(base).lerp(wet, smooth(0.45, 0.8, n1)).lerp(algae, smooth(0.62, 0.85, n2) * 0.35);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  const mat = patchMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }), { caustic: world.mood.caustic, scale: 0.16 });
  const mesh = new THREE.Mesh(g, mat);
  world.scene.add(mesh);
  return mesh;
}

export function addRocks(world, placements) {
  const group = new THREE.Group();
  const mat = patchMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 }), { caustic: world.mood.caustic * 0.9, scale: 0.18 });
  const r = rng(7);
  for (const [x, z, s, sy = 0.8] of placements) {
    const ico = new THREE.IcosahedronGeometry(1, 5);
    ico.deleteAttribute("normal"); ico.deleteAttribute("uv");
    const g = mergeVertices(ico);
    const p = g.attributes.position;
    const seed = r() * 100;
    for (let i = 0; i < p.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(p, i);
      const d = 1 + perlin.noise(v.x * 1.3 + seed, v.y * 1.3, v.z * 1.3) * 0.35 + perlin.noise(v.x * 4 + seed, v.y * 4, v.z * 4) * 0.07;
      v.multiplyScalar(d);
      p.setXYZ(i, v.x, v.y * sy, v.z);
    }
    g.computeVertexNormals();
    const n = g.attributes.normal;
    const col = new Float32Array(p.count * 3);
    const stone = new THREE.Color(world.mood === MOODS.abyss ? 0x2b3c5e : 0x7d99a3);
    const moss = new THREE.Color(world.mood === MOODS.abyss ? 0x245a6a : 0x79a85a);
    const c = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const up = n.getY(i);
      const nn = perlin.noise(p.getX(i) * 2 + seed, p.getY(i) * 2, p.getZ(i) * 2);
      c.copy(stone).multiplyScalar(0.85 + nn * 0.3).lerp(moss, smooth(0.4, 0.85, up + nn * 0.3) * 0.5);
      col.set([c.r, c.g, c.b], i * 3);
    }
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const m = new THREE.Mesh(g, mat);
    m.scale.setScalar(s);
    m.position.set(x, terrainHeight(x, z) + s * 0.25, z);
    m.rotation.y = r() * 6.28;
    group.add(m);
  }
  world.scene.add(group);
  return group;
}

export function addCoral(world, placements) {
  const group = new THREE.Group();
  const r = rng(42);
  const Y = new THREE.Vector3(0, 1, 0);
  for (const [x, z, color, kind = "branch", s = 1] of placements) {
    const geos = [];
    if (kind === "branch") {
      const branch = (p, dir, len, rad, depth) => {
        const end = p.clone().addScaledVector(dir, len);
        const g = new THREE.CylinderGeometry(rad * 0.75, rad, len, 8, 1);
        g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, dir));
        g.translate((p.x + end.x) / 2, (p.y + end.y) / 2, (p.z + end.z) / 2);
        geos.push(g);
        const tip = new THREE.SphereGeometry(rad * 0.8, 10, 8);
        tip.translate(end.x, end.y, end.z);
        geos.push(tip);
        if (depth > 0) {
          const k = 2 + (r() > 0.5 ? 1 : 0);
          for (let i = 0; i < k; i++) {
            const nd = dir.clone().add(new THREE.Vector3((r() - 0.5) * 1.4, 0.35 + r() * 0.4, (r() - 0.5) * 1.4)).normalize();
            branch(end, nd, len * (0.7 + r() * 0.15), rad * 0.72, depth - 1);
          }
        }
      };
      branch(new THREE.Vector3(), Y.clone(), 0.8, 0.17, 3);
    } else if (kind === "dome") {
      const g = new THREE.SphereGeometry(1, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const v = new THREE.Vector3().fromBufferAttribute(p, i);
        const groove = Math.sin(v.x * 18 + perlin.noise(v.x * 3, v.y * 3, v.z * 3) * 6) * 0.025;
        v.multiplyScalar(1 + groove);
        p.setXYZ(i, v.x, v.y * 0.8, v.z);
      }
      g.computeVertexNormals();
      geos.push(g);
    } else if (kind === "tubes") {
      for (let i = 0; i < 6; i++) {
        const h = 0.6 + r() * 1.3;
        const g = new THREE.CylinderGeometry(0.16, 0.12, h, 14, 1, true);
        g.translate((r() - 0.5) * 0.7, h / 2, (r() - 0.5) * 0.7);
        geos.push(g);
      }
    }
    const merged = mergeGeometries(geos.map((g) => { const n = g.toNonIndexed(); n.deleteAttribute("uv"); return n; }));
    const mat = patchMaterial(new THREE.MeshStandardMaterial({ color, roughness: 0.55, side: THREE.DoubleSide }), { caustic: world.mood.caustic * 0.8, scale: 0.2 });
    if (world.mood === MOODS.abyss) { mat.emissive = new THREE.Color(color); mat.emissiveIntensity = 0.35; }
    const m = new THREE.Mesh(merged, mat);
    m.position.set(x, terrainHeight(x, z) - 0.05, z);
    m.scale.setScalar(s * (0.85 + r() * 0.4));
    m.rotation.y = r() * 6.28;
    group.add(m);
  }
  world.scene.add(group);
  return group;
}

// Instanced ribbons (seagrass / kelp) that sway in the current.
export function addBlades(world, { count, area, color, height = [0.6, 1.6], width = [0.08, 0.16], sway = 0.35, avoid = 0, seed = 3, taper = 0.85, filter }) {
  const g = new THREE.PlaneGeometry(1, 1, 1, 14);
  g.translate(0, 0.5, 0);
  const p = g.attributes.position;
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    p.setX(i, p.getX(i) * (1 - y * taper));
    const v = 0.45 + 0.55 * y;
    col.set([v, v, v], i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  const mat = patchMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.6 }), { caustic: world.mood.caustic * 0.5, sway });
  if (world.mood === MOODS.abyss) { mat.emissive = new THREE.Color(color).multiplyScalar(0.25); }
  const mesh = new THREE.InstancedMesh(g, mat, count);
  const r = rng(seed);
  const d = new THREE.Object3D();
  const base = new THREE.Color(color);
  const c = new THREE.Color();
  let n = 0;
  for (let tries = 0; n < count && tries < count * 20; tries++) {
    const x = area[0] + r() * (area[2] - area[0]);
    const z = area[1] + r() * (area[3] - area[1]);
    if (Math.hypot(x, z) < avoid) continue;
    if (filter && !filter(x, z, r)) continue;
    d.position.set(x, terrainHeight(x, z) - 0.05, z);
    d.rotation.set(0, r() * Math.PI, (r() - 0.5) * 0.3);
    const h = height[0] + r() * (height[1] - height[0]);
    d.scale.set(width[0] + r() * (width[1] - width[0]), h, 1);
    d.updateMatrix();
    mesh.setMatrixAt(n, d.matrix);
    c.copy(base).offsetHSL((r() - 0.5) * 0.05, 0, (r() - 0.5) * 0.12);
    mesh.setColorAt(n, c);
    n++;
  }
  mesh.count = n;
  world.scene.add(mesh);
  return mesh;
}

export function addFish(world, schools) {
  const body = new THREE.SphereGeometry(1, 16, 12);
  body.scale(0.2, 0.45, 1);
  const tail = new THREE.BufferGeometry();
  tail.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, -0.85, 0, 0.5, -1.55, 0, -0.5, -1.55], 3));
  tail.setAttribute("normal", new THREE.Float32BufferAttribute([1, 0, 0, 1, 0, 0, 1, 0, 0], 3));
  tail.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 2));
  tail.setIndex([0, 1, 2]);
  const geo = mergeGeometries([body, tail]);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.3, metalness: 0.15, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = U.time;
    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nuniform float uTime;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        float wig = sin(uTime*11. + float(gl_InstanceID)*1.7);
        transformed.x += wig * max(-position.z - .1, 0.) * .32 + wig*.03;`);
  };
  const total = schools.reduce((a, s) => a + s.count, 0);
  const mesh = new THREE.InstancedMesh(geo, mat, total);
  mesh.frustumCulled = false;
  const r = rng(11);
  const fish = [];
  const c = new THREE.Color();
  for (const s of schools) {
    for (let i = 0; i < s.count; i++) {
      const off = new THREE.Vector3((r() - 0.5) * 2, (r() - 0.5) * 1, (r() - 0.5) * 2).multiplyScalar(s.spread ?? 2.5);
      c.set(s.colors[Math.floor(r() * s.colors.length)]);
      mesh.setColorAt(fish.length, c);
      fish.push({ s, off, size: s.size * (0.75 + r() * 0.5), ph: r() * 100, prev: new THREE.Vector3() });
    }
  }
  const d = new THREE.Object3D();
  const tmp = new THREE.Vector3();
  world.onTick((dt, t) => {
    fish.forEach((f, i) => {
      const s = f.s;
      const a = t * s.speed + s.phase;
      const center = tmp.set(Math.cos(a) * s.rx + s.cx, s.y + Math.sin(a * 2.1) * 0.8, Math.sin(a) * s.rz + s.cz);
      const heading = Math.atan2(-Math.sin(a) * s.rx * Math.sign(s.speed), Math.cos(a) * s.rz * Math.sign(s.speed));
      const ox = f.off.x * Math.cos(heading) + f.off.z * Math.sin(heading);
      const oz = -f.off.x * Math.sin(heading) + f.off.z * Math.cos(heading);
      d.position.set(center.x + ox + Math.sin(t * 0.7 + f.ph) * 0.3, center.y + f.off.y + Math.sin(t * 0.9 + f.ph) * 0.2, center.z + oz);
      if (f.prev.lengthSq() === 0) f.prev.copy(d.position).x -= 0.01;
      const look = d.position.clone().multiplyScalar(2).sub(f.prev);
      d.lookAt(look);
      f.prev.lerp(d.position, 0.25);
      d.scale.setScalar(f.size);
      d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
  });
  world.scene.add(mesh);
  return mesh;
}

const BUBBLE_VS = `
varying vec3 vN; varying vec3 vW;
void main(){
  vec4 w = modelMatrix * instanceMatrix * vec4(position,1.);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const BUBBLE_FS = `
varying vec3 vN; varying vec3 vW; uniform vec3 uTint;
void main(){
  vec3 V = normalize(cameraPosition - vW);
  vec3 N = normalize(vN);
  float f = pow(1. - abs(dot(N, V)), 2.4);
  vec3 L = normalize(vec3(.35,1.,.3));
  float s = pow(max(dot(N, normalize(L+V)), 0.), 90.);
  float s2 = pow(max(dot(N, normalize(vec3(-.3,-1.,.2)+V)), 0.), 30.)*.3;
  vec3 ir = .5+.5*cos(6.2831*(f*1.3 + vec3(0.,.33,.67)));
  vec3 col = mix(uTint, ir, .35) * f * 1.3 + vec3(1.)*(s*2. + s2);
  gl_FragColor = vec4(col, clamp(f*.85 + s + s2, 0., 1.));
  ${OUT}
}`;

export function addBubbles(world, { vents = [], ambient = 90, area = [-25, -25, 25, 15], burstSlots = 80 } = {}) {
  const perVent = 26;
  const total = vents.length * perVent + ambient + burstSlots;
  const mat = new THREE.ShaderMaterial({ vertexShader: BUBBLE_VS, fragmentShader: BUBBLE_FS, transparent: true, depthWrite: false, uniforms: { uTint: { value: new THREE.Color(0xc8fbff) } } });
  const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 24, 16), mat, total);
  mesh.frustumCulled = false;
  const r = rng(5);
  const top = () => U.surfaceY.value;
  const items = [];
  const spawn = (b, initial) => {
    if (b.vent) {
      b.p.set(b.vent[0] + (r() - 0.5) * 0.3, terrainHeight(b.vent[0], b.vent[1]) + (initial ? r() * (top() - 1) : 0), b.vent[1] + (r() - 0.5) * 0.3);
      b.size = 0.03 + r() * 0.09;
    } else {
      const x = area[0] + r() * (area[2] - area[0]), z = area[1] + r() * (area[3] - area[1]);
      b.p.set(x, initial ? terrainHeight(x, z) + r() * top() : terrainHeight(x, z), z);
      b.size = 0.04 + Math.pow(r(), 3) * 0.3;
    }
    b.v = 0.9 + r() * 1.4;
    b.ph = r() * 50;
    b.alive = true;
  };
  for (const v of vents) for (let i = 0; i < perVent; i++) { const b = { p: new THREE.Vector3(), vent: v }; spawn(b, true); items.push(b); }
  for (let i = 0; i < ambient; i++) { const b = { p: new THREE.Vector3() }; spawn(b, true); items.push(b); }
  const bursts = [];
  for (let i = 0; i < burstSlots; i++) { const b = { p: new THREE.Vector3(), burst: true, alive: false, v: 0, size: 0, vel: new THREE.Vector3() }; items.push(b); bursts.push(b); }
  let bi = 0;
  const d = new THREE.Object3D();
  world.onTick((dt, t) => {
    items.forEach((b, i) => {
      if (!b.alive) { d.scale.setScalar(0); d.updateMatrix(); mesh.setMatrixAt(i, d.matrix); return; }
      if (b.burst) {
        b.vel.y += dt * 1.2; b.vel.x *= 0.98; b.vel.z *= 0.98;
        b.p.addScaledVector(b.vel, dt);
        b.age += dt;
        if (b.age > 5 || b.p.y > top()) b.alive = false;
      } else {
        b.p.y += b.v * dt;
        if (b.p.y > top()) spawn(b, false);
      }
      d.position.set(b.p.x + Math.sin(t * 2.3 + b.ph) * 0.06, b.p.y, b.p.z + Math.cos(t * 1.9 + b.ph) * 0.06);
      const wob = 1 + Math.sin(t * 9 + b.ph) * 0.06;
      d.scale.set(b.size * wob, b.size / wob, b.size * wob);
      d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
  });
  world.scene.add(mesh);
  world.burst = (point) => {
    for (let k = 0; k < 18; k++) {
      const b = bursts[bi++ % bursts.length];
      b.alive = true; b.age = 0;
      b.p.copy(point).add(new THREE.Vector3((r() - 0.5) * 0.3, (r() - 0.5) * 0.3, (r() - 0.5) * 0.3));
      b.vel.set((r() - 0.5) * 2.2, 0.6 + r() * 1.6, (r() - 0.5) * 2.2);
      b.size = 0.03 + Math.pow(r(), 2) * 0.16;
      b.ph = r() * 50;
    }
  };
  return mesh;
}

export function addSnow(world, { count = 2200, box = [70, 26, 70], center = [0, 9, -5], color, size = 2.2, glow = false } = {}) {
  const g = new THREE.BufferGeometry();
  const r = rng(8);
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    pos.set([(r() - 0.5) * box[0] + center[0], (r() - 0.5) * box[1] + center[1], (r() - 0.5) * box[2] + center[2]], i * 3);
    seed[i] = r();
  }
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("seed", new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: U.time, uColor: { value: new THREE.Color(color ?? world.mood.snow) }, uSize: { value: size }, uBox: { value: new THREE.Vector3(...box) }, uCenter: { value: new THREE.Vector3(...center) }, uGlow: { value: glow ? 1 : 0 } },
    vertexShader: `attribute float seed; uniform float uTime, uSize, uGlow; uniform vec3 uBox, uCenter; varying float vSeed; varying float vA;
      void main(){
        vec3 p = position;
        p.y = mod(p.y - uCenter.y + uBox.y*.5 - uTime*(.12 + seed*.1) * (uGlow > .5 ? -.4 : 1.), uBox.y) + uCenter.y - uBox.y*.5;
        p.x += sin(uTime*.3 + seed*40.)*.6; p.z += cos(uTime*.25 + seed*30.)*.6;
        vec4 mv = modelViewMatrix * vec4(p,1.);
        gl_Position = projectionMatrix * mv;
        float tw = uGlow > .5 ? (.4 + .6*pow(.5+.5*sin(uTime*(1.+seed*2.)+seed*80.), 3.)) : 1.;
        gl_PointSize = uSize * (0.6 + seed) * tw * 40. / -mv.z;
        vSeed = seed; vA = exp(-(-mv.z)*.035);
      }`,
    fragmentShader: `uniform vec3 uColor; uniform float uGlow; varying float vSeed; varying float vA;
      void main(){
        float d = length(gl_PointCoord-.5);
        float a = smoothstep(.5, .0, d);
        vec3 c = uColor;
        if (uGlow > .5) c = vSeed > .8 ? vec3(1.,.45,.9) : (vSeed > .55 ? vec3(.6,.6,1.) : uColor);
        gl_FragColor = vec4(c * a * (uGlow > .5 ? 1.4 : .35) * vA, 1.);
        ${OUT}
      }`,
  });
  const pts = new THREE.Points(g, mat);
  pts.frustumCulled = false;
  world.scene.add(pts);
  return pts;
}

export function addRays(world, { count = 8, spread = 22, centerX = 3, centerZ = -6, length = 20, intensity } = {}) {
  const group = new THREE.Group();
  const r = rng(12);
  const I = intensity ?? world.mood.rays;
  for (let i = 0; i < count; i++) {
    const rt = 0.4 + r() * 1.2;
    const geo = new THREE.CylinderGeometry(rt, rt * (2 + r() * 2), length, 24, 1, true);
    geo.translate(0, -length / 2, 0);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uTime: U.time, uSeed: { value: r() * 100 }, uI: { value: I * (0.5 + r() * 0.7) } },
      vertexShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vW;
        void main(){ vUv = uv; vec4 w = modelMatrix*vec4(position,1.); vW = w.xyz; vN = normalize(mat3(modelMatrix)*normal); gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vW; uniform float uTime, uSeed, uI;
        void main(){
          vec3 V = normalize(cameraPosition - vW);
          float edge = pow(abs(dot(normalize(vN), V)), 2.);
          float flick = .55 + .45*sin(uTime*.6 + uSeed) * sin(uTime*.37 + uSeed*2.);
          float a = pow(vUv.y, 1.8) * edge * uI * flick * smoothstep(0., .15, vUv.y);
          float dist = length(cameraPosition - vW);
          a *= smoothstep(2., 8., dist);
          gl_FragColor = vec4(vec3(.82,1.,.98) * a, 1.);
          ${OUT}
        }`,
    });
    const m = new THREE.Mesh(geo, mat);
    m.position.set(centerX + (r() - 0.5) * spread, U.surfaceY.value - 0.4, centerZ + (r() - 0.5) * spread * 0.7);
    m.rotation.set(-0.18 - r() * 0.1, 0, 0.28 + (r() - 0.5) * 0.1);
    m.userData.base = m.rotation.z;
    m.userData.ph = r() * 10;
    group.add(m);
  }
  world.onTick((dt, t) => group.children.forEach((m) => { m.rotation.z = m.userData.base + Math.sin(t * 0.15 + m.userData.ph) * 0.04; }));
  world.scene.add(group);
  return group;
}

// Water surface: from below shows Snell's window and total internal reflection,
// from above a sky-reflecting ocean.
export function addSurface(world, { size = 600 } = {}) {
  const g = new THREE.PlaneGeometry(size, size, 1, 1);
  g.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, transparent: false, fog: false,
    uniforms: { uTime: U.time, uSunDir: { value: world.sunDir }, uFog: { value: world.scene.fog.color }, uDensity: { value: world.scene.fog.density }, uDeep: { value: new THREE.Color(world.mood.horizon) } },
    vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix*vec4(position,1.); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `varying vec3 vW; uniform float uTime, uDensity; uniform vec3 uSunDir, uFog, uDeep;
      ${CAUSTIC}
      void main(){
        vec3 V = normalize(vW - cameraPosition);
        float dist = length(vW - cameraPosition);
        float c = caustic(vW.xz*.035, uTime*.25);
        float c2 = caustic(vW.xz*.09 + 3., uTime*.35);
        vec3 col;
        if (cameraPosition.y < vW.y) {
          float up = V.y;
          float window = smoothstep(.6, .72, up);
          vec3 tir = mix(uDeep, uFog*1.4, .5) + vec3(.6,1.,1.) * (c*.35 + c2*.2);
          vec3 sky = vec3(.85,1.,1.)*1.1 + vec3(1.)*(c*.6 + c2*.3);
          sky += vec3(1.,.95,.8) * pow(max(dot(refract(V, vec3(0.,-1.,0.), 1.33), uSunDir), 0.), 20.) * 2.;
          col = mix(tir, sky, window);
          col = mix(uFog, col, exp(-pow(dist*uDensity*.8, 2.)));
        } else {
          vec2 q = vW.xz; vec2 gr = vec2(0.);
          gr.x += .35*cos(q.x*.35 + uTime*1.1);
          gr.y += .27*cos(q.y*.27 - uTime*.9);
          gr += vec2(.6,.6)*.5*cos((q.x+q.y)*.6 + uTime*1.7);
          gr += vec2(1.3,-1.3)*.25*cos((q.x-q.y)*1.3 - uTime*2.3);
          gr += vec2(1.76,4.18)*.08*cos(q.x*1.76 + q.y*4.18 + uTime*3.1);
          gr += vec2(-3.9,2.2)*.05*cos(-q.x*3.9 + q.y*2.2 + uTime*3.7);
          float amp = .32*exp(-dist*.012);
          vec3 n = normalize(vec3(-gr.x*amp, 1., -gr.y*amp));
          vec3 R = reflect(V, n);
          float fres = .02 + .98*pow(1. - max(dot(-V, n), 0.), 5.);
          vec3 skyc = mix(vec3(.72,.88,1.), vec3(.12,.42,.9), pow(max(R.y,0.), .5));
          vec3 water = mix(vec3(.0,.2,.38), vec3(.02,.5,.6), pow(max(dot(-V, n), 0.), 2.)) + vec3(.1,.4,.35)*c*.08;
          col = mix(water, skyc, fres*.85);
          float gl = max(dot(R, uSunDir), 0.);
          col += vec3(1.,.95,.85) * (pow(gl, 400.)*10. + pow(gl, 40.)*.25);
          col = mix(col, vec3(.66,.86,1.), smoothstep(60., 380., dist));
        }
        gl_FragColor = vec4(col, 1.);
        ${OUT}
      }`,
  });
  const m = new THREE.Mesh(g, mat);
  m.position.y = U.surfaceY.value;
  world.onTick(() => { m.position.x = world.camera.position.x; m.position.z = world.camera.position.z; });
  world.scene.add(m);
  return m;
}

export function addJellies(world, list) {
  const group = new THREE.Group();
  const bellGeo = new THREE.SphereGeometry(1, 40, 20, 0, Math.PI * 2, 0, Math.PI * 0.56);
  const tentGeo = new THREE.PlaneGeometry(0.06, 1, 1, 30);
  tentGeo.translate(0, -0.5, 0);
  const jellies = [];
  for (const j of list) {
    const color = new THREE.Color(j.color);
    const bell = new THREE.Mesh(bellGeo, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uTime: U.time, uColor: { value: color }, uPh: { value: j.phase ?? 0 } },
      vertexShader: `uniform float uTime, uPh; varying vec3 vN; varying vec3 vW; varying float vY;
        void main(){
          float pulse = sin(uTime*1.7 + uPh)*.5+.5;
          vec3 p = position; p.xz *= 1. + pulse*.16 - (1.-p.y)*.1*pulse; p.y *= 1. - pulse*.15;
          p.y += sin(atan(p.z,p.x)*10. + uTime*2.)*.03*(1.-p.y);
          vY = position.y;
          vec4 w = modelMatrix*vec4(p,1.); vW = w.xyz; vN = normalize(mat3(modelMatrix)*normal);
          gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: `uniform vec3 uColor; varying vec3 vN; varying vec3 vW; varying float vY;
        void main(){
          float f = pow(1. - abs(dot(normalize(vN), normalize(cameraPosition - vW))), 2.);
          float rim = smoothstep(.25, .0, vY) * .8;
          float stripes = pow(.5+.5*sin(atan(vN.z, vN.x)*8.), 6.)*.25;
          gl_FragColor = vec4(uColor * (f*1.4 + rim + stripes + .08), 1.);
          ${OUT}
        }`,
    }));
    const g = new THREE.Group();
    g.add(bell);
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2;
      const t = new THREE.Mesh(tentGeo, new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        uniforms: { uTime: U.time, uColor: { value: color }, uPh: { value: k * 1.3 + (j.phase ?? 0) }, uLen: { value: (k % 3 === 0 ? 4.5 : 2.8) } },
        vertexShader: `uniform float uTime, uPh, uLen; varying float vY;
          void main(){ vec3 p = position; float y = -p.y; p.y *= uLen;
            p.x += sin(y*4. - uTime*2.2 + uPh)*.25*y; p.z += cos(y*3. - uTime*1.7 + uPh)*.2*y;
            vY = y; gl_Position = projectionMatrix*modelViewMatrix*vec4(p,1.); }`,
        fragmentShader: `uniform vec3 uColor; varying float vY;
          void main(){ gl_FragColor = vec4(mix(uColor, vec3(1.), .3) * (1.-vY)*.9, 1.);
          ${OUT}
          }`,
      }));
      t.position.set(Math.cos(a) * 0.7, 0.05, Math.sin(a) * 0.7);
      t.rotation.y = -a;
      g.add(t);
    }
    const light = new THREE.PointLight(color, 1.2, 8, 1.5);
    light.position.y = 0.3;
    g.add(light);
    g.scale.setScalar(j.size);
    group.add(g);
    jellies.push({ g, j });
  }
  world.onTick((dt, t) => {
    for (const { g, j } of jellies) {
      const span = j.span ?? 18;
      const y = ((t * (j.rise ?? 0.35) + (j.phase ?? 0) * 3) % span) + j.y0;
      g.position.set(j.x + Math.sin(t * 0.2 + (j.phase ?? 0)) * 1.2, y, j.z + Math.cos(t * 0.17 + (j.phase ?? 0)) * 0.8);
      g.rotation.z = Math.sin(t * 0.3 + (j.phase ?? 0)) * 0.15;
    }
  });
  world.scene.add(group);
  return group;
}

// ---------- Glass + content helpers ----------

export function glass(opts = {}) {
  return new THREE.MeshPhysicalMaterial({
    color: 0xffffff, metalness: 0, roughness: 0.03, transmission: 1, thickness: 1.2, ior: 1.38,
    dispersion: 2.5, iridescence: 0.55, iridescenceIOR: 1.28, iridescenceThicknessRange: [120, 520],
    clearcoat: 1, clearcoatRoughness: 0.03, specularIntensity: 1, envMapIntensity: 1.35,
    attenuationColor: new THREE.Color(0xd8fbff), attenuationDistance: 7, ...opts,
  });
}

// Canvas-drawn plane. draw(ctx, W, H) works in design units (dpu per world unit).
export function canvasPanel(w, h, draw, { ppu = 260, dpu = 100, opacity = 1 } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * ppu);
  canvas.height = Math.round(h * ppu);
  const ctx = canvas.getContext("2d");
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity, toneMapped: false, fog: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  const redraw = () => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(ppu / dpu, ppu / dpu);
    draw(ctx, w * dpu, h * dpu);
    tex.needsUpdate = true;
  };
  redraw();
  mesh.userData.redraw = redraw;
  return mesh;
}

// Raycast hover/click for content objects.
export function createPicker(world, canvas) {
  const ray = new THREE.Raycaster();
  const ptr = new THREE.Vector2(9, 9);
  const items = [];
  let hovered = null;
  let down = null;
  const pick = () => {
    ray.setFromCamera(ptr, world.camera);
    const hits = ray.intersectObjects(items.map((i) => i.hit), true);
    if (!hits.length) return null;
    return items.find((i) => { let o = hits[0].object; while (o) { if (o === i.hit) return true; o = o.parent; } return false; }) ?? null;
  };
  canvas.addEventListener("pointermove", (e) => {
    ptr.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  });
  canvas.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener("pointerup", (e) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
    ptr.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    const it = pick();
    if (it?.href) window.open(it.href, "_blank", "noopener");
    else if (it?.onClick) it.onClick();
    else if (world.burst) { ray.setFromCamera(ptr, world.camera); world.burst(ray.ray.at(9, new THREE.Vector3())); }
  });
  world.onTick((dt) => {
    hovered = pick();
    canvas.style.cursor = hovered ? "pointer" : "grab";
    for (const it of items) {
      const target = it === hovered ? 1 : 0;
      it.h += (target - it.h) * Math.min(1, dt * 10);
      it.onHover?.(it.h, dt);
    }
  });
  return {
    add(hit, opts) { const it = { hit, h: 0, ...opts }; items.push(it); return it; },
  };
}
