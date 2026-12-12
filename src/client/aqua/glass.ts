// Pixel-art scene renderer: the scene pass draws a procedural scene (plus a script-drawn sprite layer) into a
// low-res texture; the bloom pass blurs its bright parts; the finish pass adds that glow back and finishes the
// pixels with the filter (ordered dither by default; see FILTERS), so the bloom is dithered with everything
// else; the composite pass draws it crisp to the screen with a touch of film grain (and the screen-level
// filters). Also runs a pointer-driven ripple simulation and click-spawned bubble clouds the scene can read.
import { BLUE_N, blueNoise } from "./bluenoise";

const HELPERS = /* glsl */ `
#define TAU 6.28318530718
uniform vec2 u_res;
uniform float u_time;
uniform vec2 u_mouse;
uniform vec4 u_burst[8]; // xy: where it started in scene (world) px, z: start time, w: on
uniform float u_cam;     // px the scene has scrolled (see the camera option)

float hash21(vec2 p){ vec3 p3=fract(vec3(p.xyx)*.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
vec2 hash22(vec2 p){ vec3 p3=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973)); p3+=dot(p3,p3.yzx+33.33); return fract((p3.xx+p3.yz)*p3.zy); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash21(i),hash21(i+vec2(1,0)),u.x), mix(hash21(i+vec2(0,1)),hash21(i+vec2(1,1)),u.x), u.y); }
float fbm(vec2 p){ float a=.5, s=0.; mat2 m=mat2(1.6,1.2,-1.2,1.6);
  for(int i=0;i<5;i++){ s+=a*vnoise(p); p=m*p; a*=.5; } return s; }

// Tileable water caustic (after joltz0r / Dave Hoskins).
float caustic(vec2 uv, float t){
  vec2 p = mod(uv*TAU, TAU) - 250.;
  vec2 i = p; float c = 1.; float inten = .005;
  for(int n=0;n<5;n++){
    float tt = t*(1.-(3.5/float(n+1)));
    i = p + vec2(cos(tt-i.x)+sin(tt+i.y), sin(tt-i.y)+cos(tt+i.x));
    c += 1./length(vec2(p.x/(sin(i.x+tt)/inten), p.y/(cos(i.y+tt)/inten)));
  }
  c /= 5.; c = 1.17 - pow(c, 1.4);
  return pow(abs(c), 8.);
}

// Angular light shafts radiating from src (top-down px space).
float rays(vec2 p, vec2 src, float t, float spread){
  vec2 d = p - src; float a = atan(d.x, d.y);
  return vnoise(vec2(a*spread, t*.22)) * vnoise(vec2(a*spread*2.3+5., -t*.15+3.));
}

// x: rim+fill, y: specular. v is the offset from the bubble centre in radii,
// px the size of one pixel in radii.
vec2 bubbleShade(vec2 v, float px){
  float dist = length(v);
  float ring = smoothstep(1.+px, 1.-px, dist) * smoothstep(.45, 1., dist);
  float fill = smoothstep(1.+px, 1.-px, dist) * .06;
  float spec = smoothstep(.34, .0, length(v-vec2(-.36,-.4)));
  spec += smoothstep(.2, .0, length(v-vec2(.42,.5))) * .35;
  return vec2(ring*.75+fill, spec);
}

// Rising bubble field; returns (rim, spec). cell in px.
vec2 bubbles(vec2 p, float t, float cell, float speed, float density, float rmin, float rmax, float seed){
  vec2 q = p/cell; q.y += t*speed;
  vec2 id = floor(q);
  vec2 acc = vec2(0);
  for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){
    vec2 cid = id+vec2(i,j);
    vec2 h = hash22(cid+seed);
    if(h.x > density) continue;
    float h2 = hash21(cid*1.7+seed);
    float r = mix(rmin, rmax, h2*h2);
    vec2 c = cid + .5 + (h-.5)*.5;
    c.x += sin(t*(1.2+h.y)+h2*40.)*.12;
    vec2 v = (q-c)/r;
    acc += bubbleShade(v, 1.4/(cell*r));
  }
  return acc;
}

// Click-spawned bubble bursts; they live in the scene, so they scroll with it.
vec2 bursts(vec2 p){
  vec2 acc = vec2(0);
  for(int k=0;k<8;k++){
    vec4 b = u_burst[k];
    float age = u_time - b.z;
    if(b.w <= 0. || age < 0. || age > 4.) continue;
    float fade = 1.-smoothstep(2.5, 4., age);
    for(int j=0;j<14;j++){
      float fj = float(j);
      vec2 h = hash22(vec2(fj, b.z*7.13));
      float r = 3.+h.y*h.y*12.;
      vec2 c = b.xy - vec2(0., u_cam) + vec2((h.x-.5)*90.*sqrt(age) + sin(age*4.+fj)*4., -age*(50.+h.y*110.) - 10.*fj/14.);
      vec2 v = (p-c)/r;
      if(dot(v,v) > 4.) continue;
      acc += bubbleShade(v, 1.4/r) * fade;
    }
  }
  return acc;
}

// Interactive ripple height field (see the ripples option of createAquaGlass).
// Returns the top-down screen-space height gradient at p; zero when ripples are off.
uniform sampler2D u_ripple;
uniform float u_rippleOn;
vec2 rippleGrad(vec2 p){
  if(u_rippleOn < .5) return vec2(0.);
  vec2 uv = vec2(p.x/u_res.x, 1.-p.y/u_res.y);
  vec2 e = 1./vec2(textureSize(u_ripple, 0));
  return vec2(texture(u_ripple, uv+vec2(e.x,0.)).r - texture(u_ripple, uv-vec2(e.x,0.)).r,
              texture(u_ripple, uv-vec2(0.,e.y)).r - texture(u_ripple, uv+vec2(0.,e.y)).r);
}
// The field's height at p (screen px): negative where a drop has pushed the water down; zero when off.
float rippleHeight(vec2 p){
  if(u_rippleOn < .5) return 0.;
  return texture(u_ripple, vec2(p.x/u_res.x, 1.-p.y/u_res.y)).r;
}
`;

// The filters (dither.mode): how the scene's pixels are finished, all over the bloom. 0: ordered (Bayer)
// dither to u_levels per channel; 1: the same with a blue-noise threshold (fine grain, no crosshatch);
// 2: clean pixels, full colour; 3: a fixed 16-colour palette, lightly dithered; 4: CRT (scanlines, an RGB
// phosphor mask, a curved screen and vignette); 5: halftone (each pair of scene pixels a round dot, bigger the
// brighter).
export const FILTERS = ["Bayer dither (classic)", "Blue-noise dither", "Clean pixels", "Retro palette", "CRT", "Halftone"];

const SCENE_FS = (scene: string) => /* glsl */ `#version 300 es
precision highp float;
uniform vec2 u_sceneRes;
uniform vec2 u_cell;    // css px covered by one scene pixel
uniform sampler2D u_sprites; // script-drawn sprite layer, one texel per scene pixel
uniform sampler2D u_matte;   // where sprites that shouldn't glow are (its alpha), the same size
uniform float u_spritesOn;
out vec4 o;
${HELPERS}
${scene}
void main(){
  vec2 p = vec2(gl_FragCoord.x, u_sceneRes.y-gl_FragCoord.y)*u_cell;
  vec3 c = max(scene(p), 0.);
  // (alpha: how much the pixel may glow, for the bloom pass)
  float glows = 1.;
  if(u_spritesOn > .5){
    ivec2 at = ivec2(gl_FragCoord.x, u_sceneRes.y - gl_FragCoord.y);
    vec4 s = texelFetch(u_sprites, at, 0);
    c = mix(c, s.rgb, s.a);
    glows = 1. - texelFetch(u_matte, at, 0).a;
  }
  o = vec4(min(c, 1.), glows);
}
`;

// The finish pass: the scene with its glow added, then the scene-level filters (dither, palette).
const FINISH_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_raw;   // the scene pass
uniform sampler2D u_bloom; // the bloom pass (sampled smooth)
uniform vec2 u_sceneRes;
uniform float u_glow;   // how much bloom
uniform float u_levels; // dither levels per channel
uniform float u_mode;   // the filter (see FILTERS)
uniform sampler2D u_blue; // blue-noise thresholds (mode 1), BLUE_N square
out vec4 o;
// Recursive Bayer matrix: threshold in [0, 1) that tiles every 8 px.
float bayer2(vec2 a){ a = floor(a); return fract(a.x*.5 + a.y*a.y*.75); }
float bayer4(vec2 a){ return bayer2(a*.5)*.25 + bayer2(a); }
float bayer8(vec2 a){ return bayer4(a*.5)*.25 + bayer2(a); }
// the retro palette: Aero sky and sea blues, whites, grass greens, sand, and warm accents
const vec3 PAL[16] = vec3[16](
  vec3(.039,.184,.525), vec3(.043,.275,.722), vec3(.114,.498,.910), vec3(.353,.682,.961),
  vec3(.749,.902,1.), vec3(1.), vec3(.184,.827,.878), vec3(.051,.561,.604),
  vec3(.024,.165,.361), vec3(.608,.890,.259), vec3(.247,.651,.227), vec3(.110,.369,.165),
  vec3(.945,.875,.627), vec3(1.,.541,.165), vec3(.839,.251,.173), vec3(1.,.847,.290));
void main(){
  vec3 c = texelFetch(u_raw, ivec2(gl_FragCoord.xy), 0).rgb + texture(u_bloom, gl_FragCoord.xy/u_sceneRes).rgb*u_glow;
  if(u_mode < 1.5){
    float t = u_mode < .5 ? bayer8(gl_FragCoord.xy) : texelFetch(u_blue, ivec2(mod(gl_FragCoord.xy, vec2(textureSize(u_blue, 0)))), 0).r;
    float n = u_levels - 1.;
    c = floor(min(c, 1.)*n + t) / n;
  } else if(u_mode > 2.5 && u_mode < 3.5){
    // the nearest palette colour to the pixel nudged by the Bayer threshold
    vec3 d = min(c, 1.) + (bayer8(gl_FragCoord.xy) - .5)*.14;
    float best = 1e9; vec3 pick = PAL[0];
    for(int i = 0; i < 16; i++){
      vec3 e = (d - PAL[i])*vec3(.9,1.2,.8);
      float k = dot(e, e);
      if(k < best){ best = k; pick = PAL[i]; }
    }
    c = pick;
  }
  o = vec4(c, 1.);
}
`;

// The bloom: the bright parts of the scene blurred wide (32 taps on a spiral, at scene resolution, so it stays
// cheap), less where the scene pass's alpha says a matte sprite is.
const BLOOM_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_scene;
uniform vec2 u_res;
out vec4 o;
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec3 acc = vec3(0.); float wsum = 0.;
  for(int i = 0; i < 32; i++){
    float a = float(i)*2.39996, r = sqrt(float(i) + .5)/sqrt(32.)*12.;
    vec4 s = texture(u_scene, uv + vec2(cos(a), sin(a))*r/u_res);
    float w = exp(-r*r/70.);
    acc += s.rgb*smoothstep(.62, 1., dot(s.rgb, vec3(.3,.59,.11)))*s.a*w;
    wsum += w;
  }
  o = vec4(acc/wsum, 1.);
}
`;

// Scene pixels drawn nearest-neighbour, plus a faint per-frame grain; the CRT and halftone filters are finished
// here, at screen resolution.
const COMP_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_scene;
uniform vec2 u_span;  // css size the scene texture covers (>= the screen when cells overhang)
uniform vec2 u_px;    // canvas size in device px
uniform float u_dpr;
uniform float u_time;
uniform float u_mode; // the filter (see FILTERS)
uniform float u_cell; // css px per scene pixel
out vec4 o;

float hash21(vec2 p){ vec3 p3=fract(vec3(p.xyx)*.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
vec3 fetch(vec2 p){
  ivec2 sz = textureSize(u_scene, 0);
  ivec2 t = ivec2(floor(vec2(p.x/u_span.x, 1.-p.y/u_span.y)*vec2(sz)));
  return texelFetch(u_scene, clamp(t, ivec2(0), sz-1), 0).rgb;
}

void main(){
  vec2 p = vec2(gl_FragCoord.x, u_px.y-gl_FragCoord.y)/u_dpr, view = u_px/u_dpr;
  vec3 col;
  if(u_mode > 3.5 && u_mode < 4.5){
    // CRT: a gently curved screen (black past its edges), dark between the scanlines (one per scene pixel
    // row), a phosphor mask of RGB stripes, a little brighter overall to make up, and a vignette
    vec2 q = p/view*2. - 1.;
    vec2 w = q*(1. + .045*dot(q, q))/1.09;
    if(abs(w.x) > 1. || abs(w.y) > 1.){ o = vec4(0., 0., 0., 1.); return; }
    p = (w*.5 + .5)*view;
    col = fetch(p);
    col *= mix(.62, 1.12, sin(3.14159*fract(p.y/u_cell)));
    float m = mod(gl_FragCoord.x, 3.);
    col *= (m < 1. ? vec3(1.,.8,.8) : m < 2. ? vec3(.8,1.,.8) : vec3(.8,.8,1.))*1.14;
    col *= 1. - .28*dot(w, w);
  } else if(u_mode > 4.5){
    // halftone: a dot per two scene pixels, in their colour, sized by brightness, on a dark ground
    float cs = u_cell*2.;
    vec2 c0 = (floor(p/cs) + .5)*cs;
    vec3 c = fetch(c0);
    float r = cs*.5*(.3 + .8*sqrt(dot(c, vec3(.3,.59,.11))));
    col = mix(c*.2, c*1.1, smoothstep(r + .7/u_dpr, r - .7/u_dpr, length(p - c0)));
  } else col = fetch(p);
  col += (hash21(gl_FragCoord.xy + fract(u_time)*91.) - .5)/200.;
  o = vec4(col, 1.);
}
`;

// One step of the 2D wave equation; r = height now, g = height last step.
// Drops are stamped along the pointer's path since the previous frame. With u_step 0 (frozen) the field only
// shifts with the camera and keeps its waves as they are.
const RIPPLE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_prev;
uniform vec2 u_simRes, u_res;
uniform vec4 u_seg;
uniform vec2 u_drop;
uniform float u_shift;
uniform float u_step;
out vec4 o;
void main(){
  vec2 e = 1./u_simRes;
  vec2 uv = gl_FragCoord.xy*e + vec2(0., u_shift);
  vec2 c = texture(u_prev, uv).rg;
  float n = texture(u_prev, uv+vec2(e.x,0.)).r + texture(u_prev, uv-vec2(e.x,0.)).r
          + texture(u_prev, uv+vec2(0.,e.y)).r + texture(u_prev, uv-vec2(0.,e.y)).r;
  if(u_step < .5){ o = vec4(c, 0., 1.); return; }
  float h = (n*.5 - c.g) * .975;
  vec2 p = vec2(gl_FragCoord.x, u_simRes.y-gl_FragCoord.y)*e*u_res;
  vec2 pa = p-u_seg.xy, ba = u_seg.zw-u_seg.xy;
  float d = length(pa - ba*clamp(dot(pa,ba)/max(dot(ba,ba),1e-4), 0., 1.));
  h -= u_drop.x * smoothstep(u_drop.y, 0., d);
  o = vec4(h, c.r, 0., 1.);
}
`;

const VS = `#version 300 es
in vec2 a; void main(){ gl_Position = vec4(a,0.,1.); }`;

type Program = { p: WebGLProgram; loc: Record<string, WebGLUniformLocation | null> };

function compile(gl: WebGL2RenderingContext, type: GLenum, src: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    console.error(src.split("\n").map((l, i) => `${i + 1}: ${l}`).join("\n"));
    throw new Error(log ?? "shader compile failed");
  }
  return s;
}

function program(gl: WebGL2RenderingContext, fs: string): Program {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, "a");
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(p) ?? "link failed");
  }
  // uniform locations, looked up on first use
  const loc = new Proxy<Record<string, WebGLUniformLocation | null>>({}, {
    get: (cache, name: string) => (cache[name] ??= gl.getUniformLocation(p, name)),
  });
  return { p, loc };
}

export type AquaGlass = {
  ripple(x: number, y: number, strength?: number): void;
  burst(x: number, y: number): void;
  freeze(on: boolean): void;
  // the scene's clock (u_time, s): it stands still while frozen and runs at a quarter with reduced motion
  time(): number;
};

export type AquaGlassOptions = {
  canvas: HTMLCanvasElement;
  scene: string;
  // mode: the filter now (an index into FILTERS), glow: how much bloom (1 is the usual; 0 none); both read
  // every frame, so they can change live
  dither: { size: number; levels: number; mode?: () => number; glow?: () => number };
  uniforms?: Record<string, () => number>;
  camera?: () => number;
  ripples?: { active?: (x: number, y: number) => boolean } | null;
  sprites?: ((ctx: CanvasRenderingContext2D, matte: () => CanvasRenderingContext2D) => void) | null;
  clickBubbles?: ((x: number, y: number) => boolean) | null;
};

// `uniforms` maps extra float uniform names (declared by `scene`) to per-frame getters.
// `camera()` returns the px the scene has scrolled; ripples and bubble clouds follow it (default: they stay put
// on screen).
// `ripples` enables a pointer-driven wave simulation the scene reads via rippleGrad(p):
// { active?: (x, y) => boolean }.
// `dither` makes the scene pixel art: { size: css px per scene pixel (snapped to whole device px), levels:
// colours per channel, mode: the filter (see FILTERS), glow: the bloom's strength }. Scene pixels glow a
// little and are drawn crisp and, by default, ordered-dithered.
// `sprites(ctx, matte)` draws over the scene every frame, before dithering, into a 2D canvas at scene
// resolution whose transform maps css px (so sprites pixelate and dither with the scene). `matte()` gives a
// second such canvas (cleared the first time it's asked for in a frame, and only uploaded then) where sprites
// that shouldn't glow draw their silhouettes: its alpha holds the bloom back there.
// `clickBubbles(x, y)` decides whether a click there releases bubbles (default: everywhere).
// Returns { ripple(x, y, strength?), burst(x, y), freeze(on) }: kick the ripple field (a no-op without
// ripples), release a cloud of rising bubbles as a click does, or stop / restart the scene's clock and ripples
// (a frozen scene still scrolls); returns undefined without WebGL2.
export function createAquaGlass({ canvas, scene, dither, uniforms = {}, camera = () => 0, ripples = null, sprites = null, clickBubbles = null }: AquaGlassOptions): AquaGlass | undefined {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
  if (!gl) return;

  const sceneProg = program(gl, SCENE_FS(scene));
  const finishProg = program(gl, FINISH_FS);
  const bloomProg = program(gl, BLOOM_FS);
  const compProg = program(gl, COMP_FS);
  // the scene pass draws into raw, the bloom pass into bloom; the blue-noise thresholds are made the first
  // time that filter is used
  let blueTex: WebGLTexture | null = null;
  const rawTex = gl.createTexture(), rawFbo = gl.createFramebuffer();
  const bloomTex = gl.createTexture(), bloomFbo = gl.createFramebuffer();

  const rip = ripples && gl.getExtension("EXT_color_buffer_float") ? ripples : null;
  const simProg = rip && program(gl, RIPPLE_FS);
  const simTex = rip ? [gl.createTexture(), gl.createTexture()] : [];
  const simFbo = rip ? [gl.createFramebuffer(), gl.createFramebuffer()] : [];
  let simW = 0, simH = 0, simIdx = 0, lastCam = 0;
  let dropFrom: [number, number] | null = null, kick: [number, number, number] | null = null;

  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();

  const spriteCanvas = sprites && document.createElement("canvas");
  // CPU-backed: the canvas is tiny and uploaded every frame; a GPU canvas would need a readback per upload.
  const spriteCtx = spriteCanvas?.getContext("2d", { willReadFrequently: true });
  const spriteTex = sprites && gl.createTexture();
  const matteCanvas = sprites && document.createElement("canvas");
  const matteCtx = matteCanvas?.getContext("2d", { willReadFrequently: true });
  const matteTex = sprites && gl.createTexture();
  // whether the matte was drawn on this frame and the last (an unused one is cleared once, then left alone)
  let matteNow = false, matteThen = false;
  const matte = () => {
    if (!matteNow) {
      matteNow = true;
      matteCtx!.setTransform(1, 0, 0, 1, 0, 0);
      matteCtx!.clearRect(0, 0, sw, sh);
      matteCtx!.setTransform(1 / cellX, 0, 0, 1 / cellY, 0, 0);
    }
    return matteCtx!;
  };
  for (const t of sprites ? [spriteTex, matteTex] : []) {
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  let sw = 0, sh = 0, W = 0, H = 0, cssW = 0, cssH = 0, dpr = 1, cellX = 1, cellY = 1;

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cssW = canvas.clientWidth;
    cssH = canvas.clientHeight;
    const w = Math.round(cssW * dpr), h = Math.round(cssH * dpr);
    if (w === W && h === H) return;
    W = canvas.width = w;
    H = canvas.height = h;
    cellX = cellY = Math.max(1, Math.round(dither.size * dpr)) / dpr;
    sw = Math.max(2, Math.ceil(cssW / cellX));
    sh = Math.max(2, Math.ceil(cssH / cellY));
    if (sprites) {
      spriteCanvas!.width = matteCanvas!.width = sw;
      spriteCanvas!.height = matteCanvas!.height = sh;
      spriteCtx!.imageSmoothingQuality = matteCtx!.imageSmoothingQuality = "high";
      // (an empty matte until something draws in it)
      gl.bindTexture(gl.TEXTURE_2D, matteTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sw, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      matteThen = false;
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sw, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindTexture(gl.TEXTURE_2D, rawTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sw, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, rawFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rawTex, 0);
    gl.bindTexture(gl.TEXTURE_2D, bloomTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sw, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, bloomFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, bloomTex, 0);
    if (rip) {
      simW = Math.ceil(cssW / 4);
      simH = Math.ceil(cssH / 4);
      for (let i = 0; i < 2; i++) {
        gl.bindTexture(gl.TEXTURE_2D, simTex[i]);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, simW, simH, 0, gl.RGBA, gl.HALF_FLOAT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, simFbo[i]);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, simTex[i], 0);
      }
    }
  };

  // Pointer + bursts
  let mx = -9999, my = -9999, tmx = -9999, tmy = -9999;
  window.addEventListener("pointermove", (e) => { tmx = e.clientX; tmy = e.clientY; if (mx < -999) { mx = tmx; my = tmy; } }, { passive: true });
  window.addEventListener("pointerleave", () => { tmx = tmy = -9999; });
  const burstData = new Float32Array(32);
  let burstIdx = 0;
  let time = 0;
  // bursts are stored in scene coordinates (screen y + camera) so they scroll with the scene
  const addBurst = (x: number, y: number) => burstData.set([x, y + camera(), time, 1], (burstIdx++ % 8) * 4);
  window.addEventListener("pointerdown", (e) => {
    if (!clickBubbles || clickBubbles(e.clientX, e.clientY)) addBurst(e.clientX, e.clientY);
    // a click stirs the water gently (script ripples, e.g. splashes, pass their own strength)
    if (rip && (!rip.active || rip.active(e.clientX, e.clientY))) kick = [e.clientX, e.clientY, 0.45];
  });

  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let last = performance.now(), frozen = false;

  const frame = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!frozen) time += dt * (reduced.matches ? 0.25 : 1);
    resize();

    mx += (tmx - mx) * Math.min(1, dt * 10);
    my += (tmy - my) * Math.min(1, dt * 10);

    // Ripple pass: drops follow the raw pointer; the field shifts with the scene camera.
    const cam = camera();
    if (rip && simProg) {
      const shift = -(cam - lastCam) / cssH;
      lastCam = cam;
      let seg = [-1e4, -1e4, -1e4, -1e4], strength = 0, radius = 10;
      if (frozen) {
        // still water: no drops while frozen, and no long trail when it thaws
        dropFrom = null;
        kick = null;
      } else if (tmx > -999 && (!rip.active || rip.active(tmx, tmy))) {
        if (dropFrom) {
          seg = [dropFrom[0], dropFrom[1], tmx, tmy];
          // the pointer's wake: barely there
          strength = Math.min(Math.hypot(tmx - dropFrom[0], tmy - dropFrom[1]) / 40, 1) * 0.025;
        }
        dropFrom = [tmx, tmy];
      } else dropFrom = null;
      if (kick) {
        seg = [kick[0], kick[1], kick[0], kick[1]];
        strength = kick[2];
        radius = 22;
        kick = null;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, simFbo[1 - simIdx]);
      gl.viewport(0, 0, simW, simH);
      gl.useProgram(simProg.p);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, simTex[simIdx]);
      const rl = simProg.loc;
      gl.uniform1i(rl.u_prev, 1);
      gl.uniform2f(rl.u_simRes, simW, simH);
      gl.uniform2f(rl.u_res, cssW, cssH);
      gl.uniform4fv(rl.u_seg, seg);
      gl.uniform2f(rl.u_drop, strength, radius);
      gl.uniform1f(rl.u_shift, shift);
      gl.uniform1f(rl.u_step, frozen ? 0 : 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      simIdx = 1 - simIdx;
      gl.bindTexture(gl.TEXTURE_2D, simTex[simIdx]);
      gl.activeTexture(gl.TEXTURE0);
    }

    if (sprites) {
      spriteCtx!.setTransform(1, 0, 0, 1, 0, 0);
      spriteCtx!.clearRect(0, 0, sw, sh);
      spriteCtx!.setTransform(1 / cellX, 0, 0, 1 / cellY, 0, 0);
      matteNow = false;
      sprites(spriteCtx!, matte);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, spriteTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, spriteCanvas!);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, matteTex);
      if (matteNow || matteThen) {
        if (!matteNow) matte();
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, matteCanvas!);
      }
      matteThen = matteNow;
      gl.activeTexture(gl.TEXTURE0);
    }

    const mode = dither.mode?.() ?? 0, glow = dither.glow?.() ?? 1;
    if (mode === 1 && !blueTex) {
      blueTex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, blueTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, BLUE_N, BLUE_N, 0, gl.RED, gl.UNSIGNED_BYTE, blueNoise());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.activeTexture(gl.TEXTURE0);
    }

    // Scene pass
    gl.bindFramebuffer(gl.FRAMEBUFFER, rawFbo);
    gl.viewport(0, 0, sw, sh);
    gl.useProgram(sceneProg.p);
    const sl = sceneProg.loc;
    gl.uniform2f(sl.u_sceneRes, sw, sh);
    gl.uniform2f(sl.u_cell, cellX, cellY);
    gl.uniform1i(sl.u_sprites, 2);
    gl.uniform1i(sl.u_matte, 5);
    gl.uniform1f(sl.u_spritesOn, sprites ? 1 : 0);
    gl.uniform2f(sl.u_res, cssW, cssH);
    gl.uniform1f(sl.u_time, time);
    gl.uniform2f(sl.u_mouse, mx, my);
    gl.uniform4fv(sl.u_burst, burstData);
    gl.uniform1f(sl.u_cam, cam);
    for (const name in uniforms) gl.uniform1f(sl[name], uniforms[name]());
    gl.uniform1i(sl.u_ripple, 1);
    gl.uniform1f(sl.u_rippleOn, rip ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, rawTex);

    // Bloom pass (skipped when there's no glow), into texture unit 4
    if (glow > 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, bloomFbo);
      gl.useProgram(bloomProg.p);
      gl.uniform1i(bloomProg.loc.u_scene, 0);
      gl.uniform2f(bloomProg.loc.u_res, sw, sh);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, bloomTex);
    gl.activeTexture(gl.TEXTURE0);

    // Finish pass: the glow added under the filter, into the scene texture
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.useProgram(finishProg.p);
    const fl = finishProg.loc;
    gl.uniform1i(fl.u_raw, 0);
    gl.uniform1i(fl.u_bloom, 4);
    gl.uniform1i(fl.u_blue, 3);
    if (blueTex) {
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, blueTex);
      gl.activeTexture(gl.TEXTURE0);
    }
    gl.uniform2f(fl.u_sceneRes, sw, sh);
    gl.uniform1f(fl.u_glow, 0.6 * glow);
    gl.uniform1f(fl.u_levels, dither.levels);
    gl.uniform1f(fl.u_mode, mode);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, tex);

    // Composite pass
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(compProg.p);
    const cl = compProg.loc;
    gl.uniform1i(cl.u_scene, 0);
    gl.uniform1f(cl.u_mode, mode);
    gl.uniform1f(cl.u_cell, cellX);
    gl.uniform2f(cl.u_span, sw * cellX, sh * cellY);
    gl.uniform2f(cl.u_px, W, H);
    gl.uniform1f(cl.u_dpr, W / cssW);
    gl.uniform1f(cl.u_time, time);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  return {
    ripple(x, y, strength = 1.4) {
      if (rip) kick = [x, y, strength];
    },
    burst: addBurst,
    freeze(on) {
      frozen = on;
    },
    time: () => time,
  };
}
