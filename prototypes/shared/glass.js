// Liquid-glass renderer: pass 1 draws a procedural scene into a mipmapped
// low-res texture; pass 2 composites it to screen and renders every
// [data-glass] element as a refracting, dispersive, frosted glass slab whose
// SDFs merge like liquid when they get close.

const MAXP = 24;

const HELPERS = /* glsl */ `
#define TAU 6.28318530718
uniform vec2 u_res;
uniform float u_time;
uniform vec2 u_mouse;
uniform float u_scroll;
uniform vec4 u_burst[8]; // xy: where it started in scene (world) px, z: start time, w: on
uniform float u_cam;     // px the scene has scrolled (see the camera option)

float hash11(float p){ p=fract(p*.1031); p*=p+33.33; p*=p+p; return fract(p); }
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
`;

const SCENE_FS = (scene) => /* glsl */ `#version 300 es
precision highp float;
uniform vec2 u_sceneRes;
uniform vec2 u_cell;    // css px covered by one scene pixel
uniform float u_levels; // ordered-dither levels per channel; 0 = off
uniform sampler2D u_sprites; // script-drawn sprite layer, one texel per scene pixel
uniform float u_spritesOn;
out vec4 o;
${HELPERS}
${scene}
// Recursive Bayer matrix: threshold in [0, 1) that tiles every 8 px.
float bayer2(vec2 a){ a = floor(a); return fract(a.x*.5 + a.y*a.y*.75); }
float bayer4(vec2 a){ return bayer2(a*.5)*.25 + bayer2(a); }
float bayer8(vec2 a){ return bayer4(a*.5)*.25 + bayer2(a); }
void main(){
  vec2 p = vec2(gl_FragCoord.x, u_sceneRes.y-gl_FragCoord.y)*u_cell;
  vec3 c = max(scene(p), 0.);
  if(u_spritesOn > .5){
    vec4 s = texelFetch(u_sprites, ivec2(gl_FragCoord.x, u_sceneRes.y - gl_FragCoord.y), 0);
    c = mix(c, s.rgb, s.a);
  }
  if(u_levels > 0.){
    float n = u_levels - 1.;
    c = floor(min(c, 1.)*n + bayer8(gl_FragCoord.xy)) / n;
  }
  o = vec4(c, 1.);
}
`;

const COMP_FS = /* glsl */ `#version 300 es
precision highp float;
#define MAXP ${MAXP}
uniform sampler2D u_scene;
uniform vec2 u_res;
uniform vec2 u_span;   // css size the scene texture covers (>= u_res when cells overhang)
uniform float u_crisp; // 1 = draw scene pixels nearest-neighbour
uniform vec2 u_px;
uniform float u_dpr;
uniform float u_time;
uniform vec2 u_mouse;
uniform vec4 u_rect[MAXP];
uniform vec4 u_a[MAXP]; // radius, bevel, frostLod, layer
uniform vec4 u_b[MAXP]; // tintAmt, glossStyle, hover, press
uniform int u_count;
uniform vec3 u_tint;
uniform vec3 u_tint2;
uniform vec3 u_rimCol;
uniform vec3 u_edgeCol;
uniform vec3 u_shadowCol;
uniform float u_refract, u_disp, u_rim, u_spec, u_gloss, u_iri, u_shadow, u_shadowBlur, u_shadowOff, u_merge, u_bright, u_mouseLight;
out vec4 o;

float hash21(vec2 p){ vec3 p3=fract(vec3(p.xyx)*.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
float sdRR(vec2 p, vec2 b, float r){ vec2 q=abs(p)-b+r; return length(max(q,0.))+min(max(q.x,q.y),0.)-r; }
float smin(float a, float b, float k){ float h=max(k-abs(a-b),0.)/k; return min(a,b)-h*h*k*.25; }

vec3 S(vec2 p, float lod){ return textureLod(u_scene, vec2(p.x/u_span.x, 1.-p.y/u_span.y), lod).rgb; }
vec3 base(vec2 p){
  if(u_crisp < .5) return S(p, 0.);
  ivec2 sz = textureSize(u_scene, 0);
  ivec2 t = ivec2(floor(vec2(p.x/u_span.x, 1.-p.y/u_span.y)*vec2(sz)));
  return texelFetch(u_scene, clamp(t, ivec2(0), sz-1), 0).rgb;
}
vec3 frost(vec2 p, float lod){
  float s = exp2(lod)*.9;
  return (S(p+vec2(s,s*.4),lod)+S(p+vec2(-s*.4,s),lod)+S(p+vec2(-s,-s*.4),lod)+S(p+vec2(s*.4,-s),lod))*.25;
}

float panelD(int i, vec2 p){
  vec4 R = u_rect[i];
  float grow = u_b[i].z*2.5 - u_b[i].w*2.5;
  vec2 hs = R.zw*.5 + grow;
  float r = min(u_a[i].x + grow, min(hs.x, hs.y));
  return sdRR(p-(R.xy+R.zw*.5), hs, r);
}
float fieldL(vec2 p, float L){
  float d = 1e5;
  for(int i=0;i<MAXP;i++){
    if(i>=u_count) break;
    if(abs(u_a[i].w-L) > .5) continue;
    d = smin(d, panelD(i,p), u_merge);
  }
  return d;
}

vec3 layer(vec3 under, vec2 p, float L){
  float d=1e5, bd=1e5, ws=0.; vec4 A=vec4(0), B=vec4(0); int best=-1;
  for(int i=0;i<MAXP;i++){
    if(i>=u_count) break;
    if(abs(u_a[i].w-L) > .5) continue;
    float di = panelD(i,p);
    d = smin(d, di, u_merge);
    float w = exp(-clamp(di,-24.,80.)*.25);
    ws += w; A += u_a[i]*w; B += u_b[i]*w;
    if(di < bd){ bd = di; best = i; }
  }
  if(best < 0) return under;
  A /= ws; B /= ws;

  if(d > -2. && u_shadow > 0.){
    float ds = fieldL(p-vec2(0., u_shadowOff), L);
    float sh = exp(-max(ds,0.)/u_shadowBlur) * smoothstep(-2., 3., d);
    under = mix(under, u_shadowCol, u_shadow*sh*(L>.5?.5:1.));
  }
  float aa = .5/u_dpr + .35;
  float m = smoothstep(aa, -aa, d);
  if(m <= 0.) return under;

  float gx = fieldL(p+vec2(1,0),L)-d, gy = fieldL(p+vec2(0,1),L)-d;
  vec2 g = normalize(vec2(gx,gy)+1e-5);
  float bev = max(A.y, 1.);
  float t = clamp(-d/bev, 0., 1.);
  float z = sqrt(max(1.-(1.-t)*(1.-t), 0.));
  vec3 n = normalize(vec3(g*(1.-t), z+1e-3));

  vec2 off = -g*(1.-z)*u_refract*bev;
  float lod = A.z;
  vec3 refr;
  refr.r = frost(p+off*(1.+u_disp), lod).r;
  refr.g = frost(p+off, lod).g;
  refr.b = frost(p+off*(1.-u_disp), lod).b;
  vec3 base = L > .5 ? mix(under, refr, .4) : refr;

  vec3 c = mix(base, u_tint, B.x) * u_bright * (1.+B.z*.07);

  vec3 Ld = normalize(vec3(-.45,-.8,.6));
  float diff = max(dot(n, Ld), 0.);
  float rimF = pow(1.-z, 2.5);
  float spec = pow(max(dot(n, normalize(Ld+vec3(0,0,1))),0.), 70.);
  vec2 md = u_mouse - p;
  float specP = pow(max(dot(n, normalize(normalize(vec3(md/380., .7))+vec3(0,0,1))),0.), 80.) * exp(-length(md)/420.) * u_mouseLight * smoothstep(.995, .5, z);

  vec3 rimCol = u_rimCol;
  if(u_iri > 0.){
    float ang = atan(g.y, g.x)/TAU_C;
    vec3 ir = .5+.5*cos(6.28318*(ang + u_time*.04 + p.y*.0008 + vec3(0.,.33,.67)));
    rimCol = mix(rimCol, ir*1.3, u_iri);
  }
  c += rimCol * rimF * u_rim * (.45 + diff*.9);
  c += vec3(1.)*(spec*u_spec + specP);

  float edge = smoothstep(-2.4, -.7, d) * (1.-smoothstep(-.7, .3, d));
  float edgeLight = .25 + .75*max(dot(g, normalize(vec2(-.5,-.85))), 0.) + .35*max(dot(g, normalize(vec2(.5,.85))),0.);
  c += u_edgeCol * edge * edgeLight;

  vec4 R = u_rect[best];
  float style = u_b[best].y;
  float gloss = 0.;
  vec2 lp = (p-R.xy)/R.zw;
  if(style > 1.5){
    vec2 c0 = R.xy + R.zw*vec2(.5,.27); vec2 e = R.zw*vec2(.34,.2);
    float ed = length((p-c0)/e);
    gloss = smoothstep(1., .55, ed) * mix(.85, .1, clamp((p.y-(c0.y-e.y))/(2.*e.y), 0., 1.));
    c += u_tint2 * smoothstep(.5, 1., lp.y) * smoothstep(0., .6, z) * .55;
  } else if(style > .5){
    float hh = R.w*.5;
    vec2 gc = R.xy + vec2(R.z*.5, 1.5 + (hh-1.5)*.5);
    vec2 gh = vec2(R.z*.5-2.5, (hh-1.5)*.5);
    float gd = sdRR(p-gc, gh, clamp(u_a[best].x-2.5, 0., gh.y));
    gloss = smoothstep(.8, -.8, gd) * mix(.6, .1, clamp((p.y-R.y)/hh, 0., 1.));
    c += u_tint2 * smoothstep(.55, 1., lp.y) * .25;
  } else {
    gloss = smoothstep(.42, 0., lp.y) * .1;
    float s = (p.x-R.x) - (p.y-R.y)*.9 - mod(u_time*110., R.z*9. + 900.) + R.z*.5;
    gloss += smoothstep(-40., 0., s)*smoothstep(18., 0., s)*.045;
    float s2 = s - 38.;
    gloss += smoothstep(-8., 0., s2)*smoothstep(6., 0., s2)*.035;
  }
  c = mix(c, vec3(1.), clamp(gloss*u_gloss, 0., 1.));
  return mix(under, c, m);
}

void main(){
  vec2 p = vec2(gl_FragCoord.x, u_px.y-gl_FragCoord.y)/u_dpr;
  vec3 col = base(p);
  col = layer(col, p, 0.);
  col = layer(col, p, 1.);
  col += (hash21(gl_FragCoord.xy + fract(u_time)*91.) - .5)/200.;
  o = vec4(col, 1.);
}
`.replace("TAU_C", "6.28318");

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

const DEFAULT_KINDS = {
  card: { bevel: 26, frost: 3.2, layer: 0, tint: 0.3, style: 0 },
  chip: { bevel: "half", frost: 2.2, layer: 1, tint: 0.2, style: 1 },
  orb: { bevel: "half", frost: 1.2, layer: 0, tint: 0.12, style: 2 },
};

const DEFAULT_LOOK = {
  tint: [0.94, 0.98, 1.0],
  tint2: [0.6, 0.95, 1.0],
  rimCol: [1, 1, 1],
  edgeCol: [0.9, 0.97, 1.0],
  shadowCol: [0.0, 0.18, 0.3],
  refract: 0.55,
  disp: 0.22,
  rim: 0.6,
  spec: 0.7,
  gloss: 1,
  iri: 0,
  shadow: 0.2,
  shadowBlur: 18,
  shadowOff: 10,
  merge: 14,
  bright: 1.04,
  mouseLight: 0.6,
};

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    console.error(src.split("\n").map((l, i) => `${i + 1}: ${l}`).join("\n"));
    throw new Error(log ?? "shader compile failed");
  }
  return s;
}

function program(gl, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, "a");
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(p) ?? "link failed");
  }
  const loc = new Proxy({}, {
    get: (cache, name) => (cache[name] ??= gl.getUniformLocation(p, name)),
  });
  return { p, loc };
}

// `uniforms` maps extra float uniform names (declared by `scene`) to per-frame getters.
// `camera()` returns the px the scene has scrolled; ripples and bubble clouds follow it (default: they stay put
// on screen).
// `ripples` enables a pointer-driven wave simulation the scene reads via rippleGrad(p):
// { active?: (x, y) => bool }.
// `dither` turns the low-res scene into deliberate pixel art: { size: css px per scene pixel (snapped to whole
// device px), levels: colours per channel }. Scene pixels are drawn crisp and ordered-dithered; glass still
// frosts the scene smoothly. It replaces sceneScale.
// `sprites(ctx)` draws over the scene every frame, before dithering, into a 2D canvas at scene resolution
// whose transform maps css px (so sprites pixelate and dither with the scene).
// `clickBubbles(x, y)` decides whether a click there releases bubbles (default: everywhere).
// Returns { ripple(x, y, strength?), burst(x, y), freeze(on) }: kick the ripple field (a no-op without
// ripples), release a cloud of rising bubbles as a click does, or stop / restart the scene's clock and ripples
// (a frozen scene still scrolls); returns undefined without WebGL2.
export function createAquaGlass({ canvas, scene, look = {}, kinds = {}, sceneScale = 0.5, uniforms = {}, camera = () => 0, ripples = null, dither = null, sprites = null, clickBubbles = null }) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
  if (!gl) {
    document.documentElement.classList.add("no-webgl");
    return;
  }
  document.documentElement.classList.add("webgl");
  const L = { ...DEFAULT_LOOK, ...look };
  const K = Object.fromEntries(
    Object.entries({ ...DEFAULT_KINDS, ...kinds }).map(([k, v]) => [k, { ...DEFAULT_KINDS[k], ...v }]),
  );

  const sceneProg = program(gl, SCENE_FS(scene));
  const compProg = program(gl, COMP_FS);

  const rip = ripples && gl.getExtension("EXT_color_buffer_float") ? ripples : null;
  const simProg = rip && program(gl, RIPPLE_FS);
  const simTex = rip ? [gl.createTexture(), gl.createTexture()] : [];
  const simFbo = rip ? [gl.createFramebuffer(), gl.createFramebuffer()] : [];
  let simW = 0, simH = 0, simIdx = 0, lastCam = 0, dropFrom = null, kick = null;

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
  if (sprites) {
    gl.bindTexture(gl.TEXTURE_2D, spriteTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  let sw = 0, sh = 0, W = 0, H = 0, cssW = 0, cssH = 0, dpr = 1, cellX = 1, cellY = 1;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cssW = canvas.clientWidth;
    cssH = canvas.clientHeight;
    const w = Math.round(cssW * dpr), h = Math.round(cssH * dpr);
    if (w === W && h === H) return;
    W = canvas.width = w;
    H = canvas.height = h;
    if (dither) {
      cellX = cellY = Math.max(1, Math.round((dither.size ?? 3) * dpr)) / dpr;
      sw = Math.max(2, Math.ceil(cssW / cellX));
      sh = Math.max(2, Math.ceil(cssH / cellY));
    } else {
      sw = Math.max(2, Math.round(cssW * sceneScale));
      sh = Math.max(2, Math.round(cssH * sceneScale));
      cellX = cssW / sw;
      cellY = cssH / sh;
    }
    if (sprites) {
      spriteCanvas.width = sw;
      spriteCanvas.height = sh;
      spriteCtx.imageSmoothingQuality = "high";
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sw, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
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
  }

  // Panels
  let panels = [];
  function collect() {
    panels = [...document.querySelectorAll("[data-glass]")].slice(0, MAXP).map((el) => {
      const kind = K[el.dataset.glass] ?? K.card;
      return { el, kind, hover: 0, press: 0 };
    });
  }
  collect();
  new MutationObserver(collect).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-glass", "hidden"] });

  const rects = new Float32Array(MAXP * 4);
  const A = new Float32Array(MAXP * 4);
  const B = new Float32Array(MAXP * 4);

  // Pointer + bursts
  let mx = -9999, my = -9999, tmx = -9999, tmy = -9999;
  window.addEventListener("pointermove", (e) => { tmx = e.clientX; tmy = e.clientY; if (mx < -999) { mx = tmx; my = tmy; } }, { passive: true });
  window.addEventListener("pointerleave", () => { tmx = tmy = -9999; });
  const burstData = new Float32Array(32);
  let burstIdx = 0;
  let time = 0;
  // bursts are stored in scene coordinates (screen y + camera) so they scroll with the scene
  const addBurst = (x, y) => burstData.set([x, y + camera(), time, 1], (burstIdx++ % 8) * 4);
  window.addEventListener("pointerdown", (e) => {
    if (!clickBubbles || clickBubbles(e.clientX, e.clientY)) addBurst(e.clientX, e.clientY);
    // a click stirs the water gently (script ripples, e.g. splashes, pass their own strength)
    if (rip && (!rip.active || rip.active(e.clientX, e.clientY))) kick = [e.clientX, e.clientY, 0.45];
  });

  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let last = performance.now(), frozen = false;

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!frozen) time += dt * (reduced.matches ? 0.25 : 1);
    resize();

    mx += (tmx - mx) * Math.min(1, dt * 10);
    my += (tmy - my) * Math.min(1, dt * 10);

    let count = 0;
    for (const pn of panels) {
      const r = pn.el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || r.bottom < -100 || r.top > cssH + 100) continue;
      const hov = pn.el.matches(":hover") ? 1 : 0;
      const prs = pn.el.matches(":active") ? 1 : 0;
      pn.hover += (hov - pn.hover) * Math.min(1, dt * 12);
      pn.press += (prs - pn.press) * Math.min(1, dt * 20);
      const cs = getComputedStyle(pn.el);
      const ds = pn.el.dataset;
      const half = Math.min(r.width, r.height) / 2;
      const radius = pn.el.dataset.glass === "orb" ? half : Math.min(parseFloat(cs.borderTopLeftRadius) || 0, half);
      const bevelRaw = ds.glassBevel ? parseFloat(ds.glassBevel) : pn.kind.bevel;
      const bevel = bevelRaw === "half" ? half : Math.min(bevelRaw, half);
      rects.set([r.left, r.top, r.width, r.height], count * 4);
      A.set([radius, bevel, ds.glassFrost ? parseFloat(ds.glassFrost) : pn.kind.frost, ds.glassLayer ? parseFloat(ds.glassLayer) : pn.kind.layer], count * 4);
      B.set([ds.glassTint ? parseFloat(ds.glassTint) : pn.kind.tint, ds.glassStyle ? parseFloat(ds.glassStyle) : pn.kind.style, pn.hover, pn.press], count * 4);
      if (++count >= MAXP) break;
    }

    // Ripple pass: drops follow the raw pointer; the field shifts with the scene camera.
    const cam = camera();
    if (rip) {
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
      spriteCtx.setTransform(1, 0, 0, 1, 0, 0);
      spriteCtx.clearRect(0, 0, sw, sh);
      spriteCtx.setTransform(1 / cellX, 0, 0, 1 / cellY, 0, 0);
      sprites(spriteCtx);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, spriteTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, spriteCanvas);
      gl.activeTexture(gl.TEXTURE0);
    }

    // Scene pass
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, sw, sh);
    gl.useProgram(sceneProg.p);
    const sl = sceneProg.loc;
    gl.uniform2f(sl.u_sceneRes, sw, sh);
    gl.uniform2f(sl.u_cell, cellX, cellY);
    gl.uniform1f(sl.u_levels, dither ? (dither.levels ?? 6) : 0);
    gl.uniform1i(sl.u_sprites, 2);
    gl.uniform1f(sl.u_spritesOn, sprites ? 1 : 0);
    gl.uniform2f(sl.u_res, cssW, cssH);
    gl.uniform1f(sl.u_time, time);
    gl.uniform2f(sl.u_mouse, mx, my);
    gl.uniform1f(sl.u_scroll, window.scrollY);
    gl.uniform4fv(sl.u_burst, burstData);
    gl.uniform1f(sl.u_cam, cam);
    for (const name in uniforms) gl.uniform1f(sl[name], uniforms[name]());
    gl.uniform1i(sl.u_ripple, 1);
    gl.uniform1f(sl.u_rippleOn, rip ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.generateMipmap(gl.TEXTURE_2D);

    // Composite pass
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(compProg.p);
    const cl = compProg.loc;
    gl.uniform1i(cl.u_scene, 0);
    gl.uniform2f(cl.u_res, cssW, cssH);
    gl.uniform2f(cl.u_span, sw * cellX, sh * cellY);
    gl.uniform1f(cl.u_crisp, dither ? 1 : 0);
    gl.uniform2f(cl.u_px, W, H);
    gl.uniform1f(cl.u_dpr, W / cssW);
    gl.uniform1f(cl.u_time, time);
    gl.uniform2f(cl.u_mouse, mx, my);
    gl.uniform4fv(cl.u_rect, rects);
    gl.uniform4fv(cl.u_a, A);
    gl.uniform4fv(cl.u_b, B);
    gl.uniform1i(cl.u_count, count);
    gl.uniform3fv(cl.u_tint, L.tint);
    gl.uniform3fv(cl.u_tint2, L.tint2);
    gl.uniform3fv(cl.u_rimCol, L.rimCol);
    gl.uniform3fv(cl.u_edgeCol, L.edgeCol);
    gl.uniform3fv(cl.u_shadowCol, L.shadowCol);
    for (const k of ["refract", "disp", "rim", "spec", "gloss", "iri", "shadow", "shadowBlur", "shadowOff", "merge", "bright", "mouseLight"]) {
      gl.uniform1f(cl["u_" + k], L[k]);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  return {
    ripple(x, y, strength = 1.4) {
      if (rip) kick = [x, y, strength];
    },
    burst: addBurst,
    freeze(on) {
      frozen = on;
    },
  };
}
