// ---------- background: Bliss sky, glossy hills, waterline, aquarium ----------
// The scene shader for the aquarium glass (see glass.ts); page.ts drives its uniforms.
export const scene = /* glsl */ `
uniform float u_progress;
uniform float u_night; // 0 = day, 1 = night; the script eases it when the sun or moon is clicked
uniform float u_rain;  // 0 = clear, 1 = storm (see the weather section)
uniform float u_flash; // lightning, 0..~.6
uniform float u_rainbow; // the rainbow after a storm, 0..1

float hillY(float x, float k, float V){
  float base = V*(.5 + k*.1);
  return base - (sin(x*(.0021 + k*.0007) + k*1.7)*V*(.075 - k*.017) + sin(x*(.0047 + k*.0011) + k*4.1)*V*.032 + (vnoise(vec2(x*.004, k*3.)) - .5)*V*.05);
}

vec3 scene(vec2 p){
  float t = u_time, V = u_res.y;
  float cam = u_progress * V * .95;
  vec2 w = vec2(p.x, p.y + cam);
  float N = u_night, R = u_rain, F = u_flash;
  // The water surface (world y): a slow swell of travelling waves with a finer chop on it, rougher in the
  // rain, and riding on the ripple field, so a splash, a landing flake or the pointer dips the surface and
  // sends little waves along it. (The script's waterline() keeps to the flat level, V*.86.)
  float swell = sin(w.x*.006 + t*.7)*6. + sin(w.x*.017 - t*1.1)*3. + sin(w.x*.041 + t*2.3)*1.2;
  float chop = (sin(w.x*.023 - t*1.7) + .6*sin(w.x*.053 + t*2.9)) * (1.5 + 3.5*R);
  float WL0 = V*.86 + swell*(1. + .5*R) + chop;
  // (the field's height averaged across a few px, so a splash makes a soft hollow, not a notch, and capped)
  float sy0 = WL0 - cam + 6., rh = 0.;
  for (int i = -2; i <= 2; i++) rh += rippleHeight(vec2(p.x + float(i)*6., sy0));
  float WL = WL0 + clamp(-rh*.2*9., -8., 12.);
  vec3 col;
  float md = length(p - u_mouse);
  // day -> night: the sun sets behind the hills through a dusk glow, then the moon rises in its place
  // (positions mirrored by skyBody() in the script, which makes them clickable)
  float dusk = exp(-pow((N - .5) / .2, 2.));
  float dark = smoothstep(.3, .85, N);
  if (w.y < WL) {
    float sy = w.y / (V*.86);
    col = mix(vec3(.02,.22,.78), vec3(.16,.56,1.), smoothstep(0., .5, sy));
    col = mix(col, vec3(.62,.89,1.), smoothstep(.45, 1., sy));
    col = mix(col, mix(vec3(.42,.3,.75), vec3(1.,.55,.32), smoothstep(.2, 1., sy)), dusk*.75);
    col = mix(col, mix(vec3(.01,.03,.13), vec3(.1,.13,.36), sy), dark);
    // overcast: the sky greys over as the rain comes in
    col = mix(col, mix(vec3(.5,.58,.68), vec3(.06,.08,.15), dark), R*.65);
    // light streaks; at night they turn into aurora
    for (int i = 0; i < 4; i++) {
      float fi = float(i);
      float yc = V*(.14 + .09*fi) + sin(w.x*(.0017 + .0005*fi) + fi*2. + t*.06)*V*.12 + (w.x - u_res.x*.5)*(.08 - fi*.05);
      float d = abs(w.y - yc);
      float along = smoothstep(-.4, .6, sin(w.x*.0013 + fi*1.4 + t*.03));
      vec3 lc = mix(vec3(.85,.96,1.), mod(fi, 2.) < .5 ? vec3(.3,1.,.65) : vec3(.65,.45,1.), dark);
      col += lc * (exp(-d/(22. + fi*10.))*.14 + exp(-d/(1.8 + fi))*.3) * along * (1. + dark*.4) * (1. - .8*R);
    }
    // the sun: a bright disc (radius 58, bigger than the moon) in a wide glow, with rays
    vec2 sun = vec2(u_res.x*.84, V*(.1 + .55*smoothstep(0., .55, N)));
    float sd = length(w - sun), sunVis = (1. - smoothstep(.5, .62, N)) * (1. - .75*R);
    vec3 sunCol = mix(vec3(1.,.97,.86), vec3(1.,.62,.32), dusk);
    col += sunCol * (exp(-sd/90.)*.85 + exp(-sd/380.)*.35) * sunVis;
    col = mix(col, mix(vec3(1.,.99,.94), sunCol*1.15, dusk), smoothstep(59.5, 56.5, sd) * sunVis);
    col += sunCol * pow(rays(w, sun, t*.5, 9.), 2.) * exp(-sd/700.) * .45 * sunVis;
    // the moon (radius 46): a sphere lit from the upper left, with darker seas and three soft craters, each
    // shadowed on the wall facing the light, lit on the far wall and with a bright lip; all features stay a few
    // scene pixels wide so they survive the pixelation
    vec2 moon = vec2(u_res.x*.84, V*(.65 - .53*smoothstep(.45, 1., N)));
    float mdist = length(w - moon), moonVis = smoothstep(.55, .8, N) * (1. - .7*R);
    col += vec3(.62,.75,1.) * (exp(-mdist/90.)*.3 + exp(-mdist/340.)*.14) * moonVis;
    if (mdist < 50.) {
      vec2 q = (w - moon) / 46.;
      vec3 Lm = normalize(vec3(-.5, -.45, .75));
      vec3 n = vec3(q, sqrt(max(1. - dot(q, q), 0.)));
      float shade = .5 + .5*max(dot(n, Lm), 0.);
      float seas = smoothstep(.42, .62, fbm(q*2.1 + vec2(3.1, 1.7)));
      vec3 mc = mix(vec3(.95,.96,1.), vec3(.62,.68,.82), seas*.8);
      vec3 craters[3] = vec3[3](vec3(-.36,-.2,.22), vec3(.32,.38,.2), vec3(.44,-.32,.14));
      for (int i = 0; i < 3; i++) {
        vec2 cq = q - craters[i].xy;
        float d = length(cq) / craters[i].z;
        if (d > 1.3) continue;
        float toward = dot(normalize(cq + 1e-4), normalize(Lm.xy));
        float inside = smoothstep(1., .7, d);
        shade += inside * (-.13*max(toward, 0.) + .08*max(-toward, 0.) - .02);
        shade += smoothstep(.85, 1., d) * smoothstep(1.3, 1., d) * .1 * max(toward, 0.);
      }
      // darker toward the limb, so it reads as a ball
      shade *= .78 + .22*n.z;
      col = mix(col, mc * shade * 1.08, smoothstep(47.5, 45., mdist) * moonVis);
    }
    // clouds; in rain they thicken, spread up the whole sky and turn to storm grey, darker where denser, and
    // lightning lights them from inside
    float cl = fbm(vec2(w.x*.0035 + t*.012, w.y*.009));
    vec3 cloudCol = mix(mix(vec3(1.), vec3(1.,.75,.7), dusk*.6), vec3(.3,.34,.55), dark);
    cloudCol = mix(cloudCol, mix(vec3(.56,.6,.68), vec3(.13,.15,.23), dark) * (1. - .3*smoothstep(.55, .9, cl)), R*.85);
    float cover = smoothstep(.55 - .22*R, .8 - .22*R, cl) * mix(smoothstep(V*.2, V*.42, w.y), 1., R) * (1. - smoothstep(V*.42, V*.58, w.y));
    col = mix(col, cloudCol, cover * (.85 + .1*R) * (1. - dark*.45));
    col += vec3(.8,.85,1.) * F * (.3 + .5*cover);
    // a rainbow after a storm: an arc about a centre below the hills, on the side away from the sun, red
    // outside to violet inside, the sky a little lighter within it, and a faint second bow outside with its
    // colours the other way round (the hills, drawn after, hide its feet)
    if (u_rainbow > 0.) {
      vec2 rc = vec2(u_res.x*.3, V*.98);
      float rd = length(w - rc), R1 = V*.75, bw = V*.09, R2 = R1*1.25, bw2 = bw*1.4;
      float k1 = (R1 - rd)/bw, k2 = (rd - (R2 - bw2))/bw2;
      vec3 bow1 = clamp(abs(mod(k1*.78*6. + vec3(0.,4.,2.), 6.) - 3.) - 1., 0., 1.);
      vec3 bow2 = clamp(abs(mod(k2*.78*6. + vec3(0.,4.,2.), 6.) - 3.) - 1., 0., 1.);
      float m1 = smoothstep(0., .18, k1) * smoothstep(1., .82, k1), m2 = smoothstep(0., .2, k2) * smoothstep(1., .8, k2);
      col = mix(col, mix(col, bow1, .75), m1 * u_rainbow * .85);
      col = mix(col, mix(col, bow2, .6), m2 * u_rainbow * .32);
      col += vec3(.05,.06,.07) * u_rainbow * smoothstep(R1 - bw*.5, R1*.55, rd) * step(rd, R1 - bw);
    }
    // twinkling stars: a few by day, a sky full by night
    vec2 g = w / 58.; vec2 id = floor(g); vec2 f = (fract(g) - .5) * 58.;
    float r = hash21(id);
    if (r > mix(.93, .72, dark) && w.y < V*mix(.5, .62, dark)) {
      vec2 o = (hash22(id*1.3) - .5) * 30.; vec2 d = f - o;
      float st = exp(-abs(d.x)*1.1)*exp(-abs(d.y)*.13) + exp(-abs(d.y)*1.1)*exp(-abs(d.x)*.13) + exp(-length(d)*.35);
      float tw = .5 + .5*sin(t*(1. + r*3.) + r*60.);
      col += vec3(1.,.98,.88) * st * mix(pow(tw, 4.)*.8, (.35 + .65*tw)*.9, dark) * (1. - R);
    }
    for (int i = 0; i < 3; i++) {
      float k = float(i);
      float hy = hillY(w.x, k, V);
      float d = w.y - hy;
      if (d > -2.) {
        vec3 hc = mix(vec3(.62,.93,.24), vec3(.12,.52,.13), smoothstep(0., V*.24, d));
        float slope = hillY(w.x + 3., k, V) - hy;
        hc *= 1. + clamp(slope*.08, -.25, .3);
        hc *= .96 + .04*sin(w.x*.05 + d*.09);
        hc += vec3(.75,1.,.55) * exp(-max(d, 0.)/2.5) * .45;
        hc = mix(hc, vec3(.56,.8,1.), (2. - k)*.2);
        hc = mix(hc, hc*vec3(1.05,.78,.68), dusk*.5);
        hc = mix(hc, hc*vec3(.2,.28,.5) + vec3(0.,.02,.06), dark);
        hc = mix(hc, vec3(dot(hc, vec3(.33))), .3*R) * (1. - .3*R) + vec3(.6,.65,.8) * F * .2;
        col = mix(col, hc, smoothstep(-1., 1., d));
      }
    }
    col += vec3(1.) * exp(-md/140.) * .08;
  } else {
    vec2 rg = rippleGrad(p);
    w += rg * 22.;
    float dep = w.y - WL;
    col = mix(vec3(.18,.82,1.), vec3(.0,.44,.9), smoothstep(0., V*.35, dep));
    col = mix(col, vec3(.0,.17,.52), smoothstep(V*.3, V*1., dep));
    col += vec3(.75,1.,1.) * caustic(w/360., t*.35) * exp(-dep/(V*.45)) * .22 * (1. - dark*.8) * (1. - .6*R);
    col += vec3(.8,1.,1.) * pow(rays(w, vec2(u_res.x*.62, WL - V*.6), t, 10.), 2.) * exp(-dep/(V*.7)) * .5 * (1. - dark*.8) * (1. - .7*R);
    float floorY = V*1.84 + sin(w.x*.008)*14. + sin(w.x*.03)*4.;
    if (w.y > floorY) {
      vec3 sand = mix(vec3(.95,.88,.62), vec3(.7,.86,.8), .3 + .2*sin(w.x*.05 + fbm(w*.01)*6.));
      sand += vec3(.9,1.,.9) * caustic(w/220., t*.45) * .5;
      col = mix(col, mix(sand, col, .45), smoothstep(0., 2., w.y - floorY));
    }
    col = mix(col, col*vec3(.16,.26,.52), dark*.85);
    // grey light under a rainy sky; lightning glimmers down through the surface
    col *= 1. - .2*R;
    col += vec3(.6,.7,.9) * F * .15 * exp(-dep/(V*.5));
    vec2 B = bubbles(w, t, 140., .35, .3, .06, .18, 2.) + bubbles(w + vec2(37., 0.), t, 64., .6, .24, .05, .18, 8.) * .8 + bubbles(w, t, 30., .9, .12, .06, .2, 14.) * .5;
    col += vec3(.85,1.,1.)*B.x*.55 + vec3(1.)*B.y;
    // drifting specks; glowing plankton by night
    vec2 mq = w/9. + vec2(0., t*.6);
    col += mix(vec3(1.), vec3(.4,1.,.9), dark) * step(.996, hash21(floor(mq))) * smoothstep(.5, .1, length(fract(mq) - .5)) * (.3 + dark*.9);
    float lit = dot(rg, vec2(-.45, -.9));
    col += vec3(.85,1.,1.) * clamp(lit*1.2, 0., .18) - vec3(.0,.03,.05) * clamp(-lit*1.2, 0., .12);
  }
  float lineD = w.y - WL, lineK = 1. - dark*.6;
  col += vec3(1.) * smoothstep(3., 0., abs(lineD)) * .75 * lineK;
  col += vec3(.9,1.,1.) * smoothstep(14., 0., lineD) * step(0., lineD) * (.25 + .25*vnoise(vec2(w.x*.08, t*2.))) * lineK;
  float froth = step(.82, vnoise(vec2(w.x*.12 + t*.8, lineD*.3))) * smoothstep(8., 0., abs(lineD + 2.));
  col += froth * .5 * lineK;
  // bubble clouds rise only in the water and vanish at the surface
  vec2 bb = bursts(p) * step(0., lineD);
  col += vec3(.85,1.,1.)*bb.x*.6 + vec3(1.)*bb.y;
  return col;
}
`;
