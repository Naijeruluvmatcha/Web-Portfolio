/* =====================================================================
   gfx.js: the graphics system behind the pagoda.
   Everything here is made in the browser from maths: no image downloads,
   no paid service. Loaded before pagoda.js, which calls it through NKGFX.

   What lives where
     1  quality levels, with automatic step down on slow devices
     2  procedural noise -> colour, normal, roughness and AO maps
     3  PBR materials, plus one plugin for weathering, gravel, snow and
        light that glows through paper
     4  soft shadows and image based light
     5  sky, mountains and time of day
     6  shape grammar (temple joinery) and instanced roof tiles
     7  space colonisation trees with instanced blossoms
     8  pond: refraction, planar reflection, caustics, swimming koi
     9  air: ground mist, sunbeams and lantern glow, all drawn without a screen filter,
        so the picture stays sharp and the frame stays cheap
   If anything is missing (old device, WebGL 1) create() returns null and
   pagoda.js draws the older, simpler scene.
   ===================================================================== */
(function () {
'use strict';
window.NKGFX = { create:function (o) { try { return create(o); } catch (e) { if (window.console) console.warn('gfx off:', e); return null; } } };

/* noise shared by every shader */
var NOISE = [
  'float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  'vec2 h22(vec2 p){ vec3 q = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }',
  'float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }',
  'float fbm(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 5; i++){ s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 9.2); a *= .5; } return s; }',
  'float vn3(vec3 p){ vec3 f = fract(p); float z = floor(p.z); f = f*f*(3.-2.*f); vec2 a = p.xy + z * vec2(37., 17.), b = a + vec2(37., 17.); return mix(vnoise(a), vnoise(b), f.z); }'
].join('\n');
var CAUSTIC = 'float caustic(vec2 p, float t){ mat2 m = mat2(.8, -.6, .6, .8); float a = 0., b = 0.; vec2 q = p; for (int i = 0; i < 3; i++){ q = m * q * 1.35; a += abs(sin(q.x + 1.3 * sin(q.y * .9 + t * .9 + float(i))) + sin(q.y * 1.1 + 1.1 * sin(q.x * .8 - t * .7))) ; } a = 1. - a / 6.; return pow(clamp(a, 0., 1.), 5.) * 2.6; }';
var ACES = [
  'vec3 aces(vec3 c){ c = vec3(dot(c, vec3(.59719, .35458, .04823)), dot(c, vec3(.07600, .90834, .01566)), dot(c, vec3(.02840, .13383, .83777)));',
  ' vec3 a = c * (c + .0245786) - .000090537, b = c * (.983729 * c + .4329510) + .238081; c = a / b;',
  ' return clamp(vec3(dot(c, vec3(1.60475, -.53108, -.07367)), dot(c, vec3(-.10208, 1.10813, -.00605)), dot(c, vec3(-.00327, -.07276, 1.07602))), 0., 1.); }',
  'vec3 toG(vec3 c){ return pow(max(c, vec3(0.)), vec3(1. / 2.2)); }'
].join('\n');

function create(o){
  var BAB = o.BAB, engine = o.engine, scene = o.scene, cam = o.cam, hemi = o.hemi, sun = o.sun, IPC = o.IPC, reduce = o.reduce;
  var caps = engine.getCaps(), Store = BAB.Effect.ShadersStore, V3 = BAB.Vector3, C3 = BAB.Color3, Mx = BAB.Matrix;
  if (engine.webGLVersion < 2 || !BAB.PBRMaterial || !BAB.MaterialPluginBase) return null;

  /* ---------- 1 quality ----------
     The first level comes from the graphics chip. If frames still take too long, it steps down. */
  var phone = Math.min(screen.width, screen.height) < 620 || (window.matchMedia && matchMedia('(pointer:coarse)').matches && Math.min(innerWidth, innerHeight) < 820);
  var ask = /[?&]gfx=([0-3])/.exec(location.search), KEY = 'nk-gfx3';
  var CHIP = (function () { try { var gl = engine._gl, x = gl.getExtension('WEBGL_debug_renderer_info'); return String(gl.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : gl.RENDERER)); } catch (e) { return ''; } })();
  var Q = phone ? 1 : /swiftshader|llvmpipe|basic render|software/i.test(CHIP) ? 0 : /nvidia|geforce|quadro|radeon (rx|pro)|apple m\d|arc\b/i.test(CHIP) ? 3 : /hd graphics|uhd graphics 6|mali|adreno|powervr/i.test(CHIP) ? 1 : 2;
  try { var sv = JSON.parse(localStorage.getItem(KEY) || 'null'); if (sv && sv.q >= 0 && sv.q < Q) Q = sv.q; } catch (e) {}
  if (ask) Q = +ask[1];
  var Q0 = Q, HI = Q0 >= 2, TOP = Q0 === 3; /* geometry and shadow type are chosen once; the settings below can step down later */
  /* dpr: sharpness. mp: most pixels to draw, in millions, so a big window does not overload a small chip. mir: size of the pond mirror. every: how often the mirror is redrawn. thin: share of the blossoms drawn */
  var QS = [
    { dpr:phone ? 1.5 : 1, mp:.95, mir:256,  every:4, thin:.6 },
    { dpr:2,               mp:phone ? 1.7 : 1.25, mir:320,  every:3, thin:1 },
    { dpr:1.5,             mp:1.45, mir:512,  every:2, thin:1 },
    { dpr:2.5,             mp:7, mir:1024, every:1, thin:1 }
  ];
  var G = { on:true, phone:phone, hi:HI, chip:CHIP }, MATS = [], TIME = 0, NGT = 0, SNOW = 0, snowT = 0;
  var UILAYER = 0x10000000;
  function c3(h){ return C3.FromHexString(h); }
  function lin(h){ return c3(h).toLinearSpace(); }
  function rng(seed){ var s = seed; return function () { s = (s * 16807) % 2147483647; return s / 2147483647; }; }
  function mixA(a, b, k){ return a.map(function (v, i) { return v + (b[i] - v) * k; }); }

  /* ---------- 2 procedural maps ----------
     one shader draws a height field for each surface; the normal, roughness and
     cavity (AO) maps are all read off that same height, so they always agree. */
  var SURF = [ /* height, then roughness and colour, then how strong the bumps are */
    ['float w = tf(u, vec2(2., 5.)); float g = tf(u + vec2(0., w * .05), vec2(3., 46.)); float r = abs(fract(u.y * 7. + w * 1.7) - .5) * 2.; float ck = smoothstep(.63, .74, tf(u, vec2(2., 30.))); return .52 * g + .38 * r * (.6 + .4 * g) - .42 * ck;', 'rough = .62 + .3 * (1. - h); col = mix(vec3(.56, .5, .46), vec3(1.16, 1.06, .96), smoothstep(.1, .75, h));', '2.2'] /* 0 wood */,
    ['float f = tf(u, vec2(24.)); float b = tf(u, vec2(3., 9.)); float chip = smoothstep(.74, .8, tf(u, vec2(26.))); return .5 + .1 * f + .12 * b - .12 * chip;', 'float wear = tf(u, vec2(7.)); rough = .27 + .34 * wear; col = vec3(.86 + .28 * tf(u, vec2(4., 12.))); col *= mix(.86, 1., smoothstep(.3, .55, h));', '1.2'] /* 1 lacquer */,
    ['float f = tf(u, vec2(5.)); vec3 v = vor(u * 30., vec2(30.)); float pit = 1. - smoothstep(.0, .42, v.x); pit *= step(.72, v.z); return .75 * f + .16 * tf(u, vec2(40.)) - .34 * pit;', 'rough = .78 + .2 * (1. - h); float m = tf(u + .3, vec2(3.)); col = mix(vec3(.74, .73, .7), vec3(1.08, 1.05, 1.), h + .25 * m);', '2.6'] /* 2 stone */,
    ['return .5 + .24 * tf(u, vec2(9.)) + .1 * tf(u, vec2(60.));', 'float k = tf(u, vec2(5.)); rough = .36 + .36 * k; col = mix(vec3(.7, .74, .8), vec3(1.2, 1.16, 1.1), k);', '1.8'] /* 3 fired clay tile */,
    ['vec3 v = vor(u * 12., vec2(12.)); return .5 + .34 * smoothstep(0., .8, v.x) + .06 * tf(u, vec2(30.));', 'rough = .26 + .2 * tf(u, vec2(16.)); metal = 1.; col = vec3(.84 + .3 * tf(u, vec2(9.)));', '2.2'] /* 4 hammered gold */,
    ['float s = 0.; for (int i = 0; i < 5; i++){ float a = float(i) * 1.3 + .4; vec2 q = u + .02 * vec2(tf(u + .1 * float(i), vec2(6.)), tf(u.yx, vec2(6.))); float l = tf(q, i == 0 ? vec2(4., 70.) : i == 1 ? vec2(70., 4.) : i == 2 ? vec2(9., 50.) : i == 3 ? vec2(50., 9.) : vec2(28.)); s += smoothstep(.6, .78, l); } return .4 + .28 * s + .16 * tf(u, vec2(7.));', 'rough = .9; col = mix(vec3(.9, .87, .82), vec3(1.05), h);', '1.5'] /* 5 washi paper */,
    ['vec3 v = vor(u * 22., vec2(22.)); float d = v.y - v.x; return smoothstep(.0, .42, d) * (.55 + .45 * v.z) + .08 * tf(u, vec2(30.));', 'vec3 v = vor(u * 22., vec2(22.)); rough = .55; col = mix(vec3(.4, .42, .42), mix(vec3(.72, .68, .6), vec3(1.05, 1., .92), v.z), smoothstep(.0, .5, h));', '3.4'] /* 6 pebbles */,
    ['float r = fract(u.y * 34.), c = fract(u.x * 60. + step(.5, fract(u.y * 17.)) * .5); return .35 + .45 * sin(3.14159 * r) + .12 * sin(3.14159 * c) + .12 * tf(u, vec2(8., 90.));', 'rough = .86; col = mix(vec3(.66, .64, .5), vec3(1.12, 1.1, .96), h);', '2.0'] /* 7 tatami weave */,
    ['float w = tf(u, vec2(4., 3.)); float g = tf(u + vec2(w * .12, 0.), vec2(16., 4.)); float bands = smoothstep(.45, .7, tf(u, vec2(3., 26.))); return .8 * abs(g - .5) * 2. + .3 * bands;', 'rough = .88; col = mix(vec3(.4, .36, .36), vec3(1.2, 1.1, 1.05), h);', '3.0'] /* 8 cherry bark */,
    ['return .5 + .3 * tf(u, vec2(6.)) + .12 * tf(u, vec2(48.));', 'rough = .92; col = vec3(.93 + .14 * h);', '1.6'] /* 9 plaster */,
    ['vec3 v = vor(u * 9., vec2(9.)); return .7 + .05 * tf(u, vec2(5.)) - .3 * (1. - smoothstep(.0, .035, v.y - v.x));', 'rough = .14 + .5 * (1. - smoothstep(.45, .68, h)); col = mix(vec3(.72, .66, .58), vec3(1.05), smoothstep(.42, .66, h));', '1.6'] /* 10 crackle glaze */,
    ['float cx = fract(u.x * 60.), cy = fract(u.y * 60.), o = step(.5, fract((floor(u.x * 60.) + floor(u.y * 60.)) * .5)); return .3 + .5 * (o > .5 ? sin(3.14159 * cx) : sin(3.14159 * cy)) + .14 * tf(u, vec2(12.));', 'rough = .9; col = mix(vec3(.72), vec3(1.14), h);', '1.6'] /* 11 woven cloth */
  ];
  function mapShader(i){ var n = 'nkmap' + i; if (!Store[n + 'PixelShader']) Store[n + 'PixelShader'] = [ /* each surface gets its own short program. One long program for all of them took a Windows graphics driver more than 20 seconds to prepare */
    'precision highp float; varying vec2 vUV; uniform float outp; uniform float px;',
    NOISE,
    'float tn(vec2 p, vec2 n){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); vec2 a = mod(i, n), b = mod(i + 1., n); return mix(mix(h21(a), h21(vec2(b.x, a.y)), f.x), mix(h21(vec2(a.x, b.y)), h21(b), f.x), f.y); }',
    'float tf(vec2 p, vec2 n){ float a = .5, s = 0.; for (int i = 0; i < 5; i++){ s += a * tn(p * n + float(i) * 0., n); n *= 2.; a *= .5; } return s; }',
    'vec3 vor(vec2 p, vec2 n){ vec2 i = floor(p), f = fract(p); float d1 = 9., d2 = 9., id = 0.; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){ vec2 g = vec2(float(x), float(y)); vec2 c = mod(i + g, n); vec2 r = g + h22(c) - f; float d = dot(r, r); if (d < d1){ d2 = d1; d1 = d; id = h21(c + 5.); } else if (d < d2) d2 = d; } return vec3(sqrt(d1), sqrt(d2), id); }',
    'float H(vec2 u){ ' + SURF[i][0] + ' }',
    'void main(void){ vec2 u = vUV; float e = px; float h = H(u);',
    ' float hx = H(fract(u + vec2(e, 0.))) - H(fract(u - vec2(e, 0.))), hy = H(fract(u + vec2(0., e))) - H(fract(u - vec2(0., e)));',
    ' float bump = ' + SURF[i][2] + ';',
    ' if (outp > 1.5 && outp < 2.5){ vec3 n = normalize(vec3(-hx * bump, -hy * bump, 1.)); gl_FragColor = vec4(n * .5 + .5, 1.); return; }',
    ' float s = 0.; for (int i = 0; i < 8; i++){ float a = float(i) * .7854; s += H(fract(u + e * 5. * vec2(cos(a), sin(a)))); } float ao = clamp(1. - (s / 8. - h) * 2.4, .25, 1.);',
    ' float rough = .8, metal = 0.; vec3 col = vec3(1.);',
    ' ' + SURF[i][1],
    ' if (outp < 1.5) gl_FragColor = vec4(toG(col * .8), 1.); else gl_FragColor = vec4(ao, clamp(rough, .05, 1.), metal, 1.); }'
  ].join('\n').replace(NOISE, NOISE + '\n' + ACES); return n; }
  var MAPS = {}, KIND = { wood:0, lacq:1, stone:2, tile:3, gold:4, paper:5, pebble:6, tatami:7, bark:8, plaster:9, glaze:10, cloth:11 };
  function map(kind, which){ /* which: 1 colour, 2 normal, 3 AO + roughness + metal */
    var k = kind + which; if (MAPS[k]) return MAPS[k];
    var size = HI ? 1024 : 512, p = drawMap(k, size);
    return (MAPS[k] = p);
  }
  function drawMap(k, size) {
    var which = +k.slice(-1), kind = KIND[k.slice(0, -1)], p = new BAB.ProceduralTexture('nk' + k, size, mapShader(kind), scene, null, true);
    p.setFloat('outp', which); p.setFloat('px', 1 / size); p.refreshRate = 0; p.anisotropicFilteringLevel = TOP ? 8 : 2; /* 8 costs a small laptop chip a third of its frame inside the rooms */
    p.wrapU = p.wrapV = BAB.Texture.WRAP_ADDRESSMODE; p.gammaSpace = which === 1; return p;
  }

  /* one small tile of ready made noise. Reading it costs one lookup; working noise out for every pixel of every frame costs hundreds of steps.
     r: soft clouds of noise (8 units across)  g: fine noise  b, a: slope of the fine noise */
  Store.nknoisePixelShader = ['precision highp float; varying vec2 vUV;', NOISE,
    'float tn(vec2 p, vec2 n){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); vec2 a = mod(i, n), b = mod(i + 1., n); return mix(mix(h21(a), h21(vec2(b.x, a.y)), f.x), mix(h21(vec2(a.x, b.y)), h21(b), f.x), f.y); }',
    'float tf(vec2 p, vec2 n){ float a = .5, s = 0.; for (int i = 0; i < 5; i++){ s += a * tn(p * n, n); n *= 2.; a *= .5; } return s; }',
    'float F(vec2 u){ return .64 * tn(u * 64., vec2(64.)) + .36 * tn(u * 128., vec2(128.)); }',
    'void main(void){ vec2 u = vUV; float e = 1. / 512.; vec2 g = vec2(F(u + vec2(e, 0.)) - F(u - vec2(e, 0.)), F(u + vec2(0., e)) - F(u - vec2(0., e))) * 2.2; gl_FragColor = vec4(tf(u, vec2(8.)), F(u), clamp(g * .5 + .5, 0., 1.)); }'].join('\n');
  var NT = new BAB.ProceduralTexture('nknoise', 512, 'nknoise', scene, null, true); NT.refreshRate = 0; NT.wrapU = NT.wrapV = BAB.Texture.WRAP_ADDRESSMODE; NT.gammaSpace = false; NT.anisotropicFilteringLevel = TOP ? 4 : 1;

  /* ---------- 3 materials ---------- */
  var U = { a:[0, 0, 0, 0], b:[0, 0, 0, 0], c:[0, 0, 0, 1], h:[0, 0, 0, 0], m:[0, 0, 0, 0], l:[[0, -90, 0, 0], [0, -90, 0, 0], [0, -90, 0, 0]], r0:[0, -90, 0, 1], r1:[0, .82, .8, 0], o:[[0, -90, 0, .01], [0, -90, 0, .01], [0, -90, 0, .01]] }, SIL = null; /* a: time, snow, night, water level  b: warm colour + power  c: sun direction, linear flag */
  class Weather extends BAB.MaterialPluginBase {
    constructor(m, kind, k){ super(m, 'NkWeather', 220, { NK_ON:false, NK_GROUND:false, NK_LAMP:false, NK_PAPER:false, NK_OUT:false, NK_LEAF:false, NK_ROOM:false, NK_SHOJI:false }); this.kind = kind; this.k = k == null ? 1 : k; this._enable(true); }
    getClassName(){ return 'NkWeather'; }
    prepareDefines(d){ d.NK_ON = true; d.NK_GROUND = this.kind === 'ground'; d.NK_LAMP = this.kind === 'lamp'; d.NK_PAPER = this.kind === 'paper'; d.NK_SHOJI = this.kind === 'shoji'; d.NK_ROOM = !!this.room; d.NK_LEAF = this.kind === 'leaf'; d.NK_OUT = this.kind === 'out'; }
    getSamplers(list){ list.push('nkN'); if (this.kind === 'shoji') list.push('nkS'); }
    getUniforms(){ var n = ['nkA', 'nkB', 'nkC', 'nkK', 'nkH', 'nkM', 'nkL0', 'nkL1', 'nkL2', 'nkR0', 'nkR1', 'nkO0', 'nkO1', 'nkO2']; return { ubo:n.map(function (x) { return { name:x, size:4, type:'vec4' }; }), fragment:n.map(function (x) { return 'uniform vec4 ' + x + ';'; }).join(' ') }; }
    bindForSubMesh(u){
      function v(n, a){ u.updateFloat4(n, a[0], a[1], a[2], a[3]); } v('nkA', U.a); v('nkB', U.b); v('nkC', U.c); v('nkH', U.h); v('nkM', U.m); v('nkL0', U.l[0]); v('nkL1', U.l[1]); v('nkL2', U.l[2]); v('nkR0', U.r0); v('nkR1', U.r1); v('nkO0', U.o[0]); v('nkO1', U.o[1]); v('nkO2', U.o[2]); if (this.kind === 'shoji' && SIL) u.setTexture('nkS', SIL); u.updateFloat4('nkK', this.k, this.k2 || 0, 0, 0); u.setTexture('nkN', NT);
    }
    getCustomCode(t){
      if (t !== 'fragment') return null;
      return {
        CUSTOM_FRAGMENT_DEFINITIONS:['#ifdef NK_ON', 'uniform sampler2D nkN;', '#define FB(p) texture2D(nkN, (p) * .125).r', CAUSTIC,
          /* lantern light: soft, warm and without highlights, so three lanterns cost less than one full light */
          'float nkLamp(vec4 L, vec3 p, vec3 n){ vec3 d = L.xyz - p; float q = dot(d, d); return abs(L.w) * (.35 + .65 * max(0., dot(n, d) * inversesqrt(q + 1e-4))) / (1. + (L.w < 0. ? 7. : 1.5) * q) * smoothstep(14., 0., q); }',
          '#ifdef NK_ROOM', '#ifdef NK_SHOJI', 'uniform sampler2D nkS;', '#endif',
          /* soft shadows and corner darkness indoors: the objects stand in as round shapes, so the shadow edge can be worked out exactly instead of being drawn into a map */
          'float nkBall(vec3 p, vec3 rd, float far, vec4 s){ vec3 oc = p - s.xyz; float b = dot(oc, rd), c = dot(oc, oc) - s.w * s.w, h = b * b - c; if (c < 0.) return 1.; float d = sqrt(max(0., s.w * s.w - h)) - s.w, t = -b - sqrt(max(h, 0.)); return (t < 0. || t > far) ? 1. : smoothstep(0., 1., 1. + 7. * d / max(t, .02)); }',
          'float nkNear(vec3 p, vec3 n, vec4 s){ vec3 d = s.xyz - p; float l = length(d); return l < s.w * 1.02 ? 1. : 1. - .85 * clamp(dot(n, d / l), 0., 1.) * s.w * s.w / (l * l); }',
          'float nkWall(float d, float along){ return mix(1., .42 + .58 * smoothstep(0., .17, d), 1. - along); }', '#endif', '#endif'].join('\n'),
        CUSTOM_FRAGMENT_BEFORE_LIGHTS:['#ifdef NK_ON', '{ vec3 wp = vPositionW; float big = FB(wp.xz * .9 + wp.y * vec2(.7, .4));',
          '#ifdef NK_GROUND', /* raked rings (worked out exactly) and gravel (from the noise tile) */
          ' vec2 p = wp.xz; float r = length(p), f = clamp(1. - length(vEyePosition.xyz - wp) / 26., 0., 1.), w = smoothstep(8.8, 9.6, r) * (.75 + .5 * big); vec4 n4 = texture2D(nkN, p * .53); vec2 g = (n4.ba * 2. - 1.) * 11. + p / max(r, .1) * cos(r * 21.) * 10.5 * w; normalW = normalize(normalW - vec3(g.x, 0., g.y) * .03 * f); float h = .5 * w * sin(r * 21.) + .6 * n4.g; surfaceAlbedo *= .78 + .3 * h + .3 * (big - .5);', '#endif',
          ' float up = clamp(normalW.y, 0., 1.);',
          '#ifdef NK_OUT', /* corner darkness: under every eave and along every floor, worked out from the height inside the storey */ ' { float ty = fract((wp.y + 3.85) / 1.36); float q = max(abs(wp.x), abs(wp.z)); if (wp.y > -3.86 && wp.y < 2.9 && q < 2.9) surfaceAlbedo *= 1. - .5 * smoothstep(.52, .72, ty) * (1. - smoothstep(.74, .8, ty)) - .3 * smoothstep(.14, .0, ty); }', ' surfaceAlbedo *= .8 + .42 * big; float damp = 1. - smoothstep(nkA.w, nkA.w + .5, wp.y); surfaceAlbedo *= 1. - .42 * damp; float moss = smoothstep(.52, .72, FB(wp.xz * 2.3 + 4.)) * up * nkK.x * (.4 + .6 * damp); surfaceAlbedo = mix(surfaceAlbedo, vec3(.075, .095, .032), clamp(moss, 0., .75));', '#endif',
          '#ifndef NK_LAMP', '#ifndef NK_PAPER', ' float sn = nkA.y * smoothstep(.35, .75, up + (big - .5) * .5) * nkK.y; surfaceAlbedo = mix(surfaceAlbedo, vec3(.50, .55, .63), clamp(sn, 0., 1.));', '#endif', '#endif', '}', '#endif'].join('\n'),
        CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION:['#ifdef NK_ON', '{ float e0 = nkLamp(nkL0, vPositionW, normalW), e = nkLamp(nkL1, vPositionW, normalW) + nkLamp(nkL2, vPositionW, normalW);',
          '#ifdef NK_ROOM', ' vec3 lp = vPositionW - nkR0.xyz; float inside = nkR1.x * step(abs(lp.x), nkR0.w + .02) * step(-.03, lp.y) * step(lp.y, nkR1.z + .03) * step(-.02, lp.z); if (inside > .01){ vec3 an = abs(normalW);',
          '  float ao = nkWall(nkR0.w - abs(lp.x), an.x) * nkWall(lp.y, an.y) * nkWall(nkR1.z - lp.y, an.y) * nkWall(nkR1.y - lp.z, an.z) * nkNear(vPositionW, normalW, nkO0) * nkNear(vPositionW, normalW, nkO1) * nkNear(vPositionW, normalW, nkO2); finalDiffuse *= mix(1., ao, inside); finalEmissive *= mix(1., .35 + .65 * ao, inside);',
          '#ifdef REFLECTION', '  finalIrradiance *= mix(1., ao, inside);', '#endif',
          '  vec3 ld = nkL0.xyz - vPositionW; float ll = length(ld); ld /= ll; e0 *= mix(1., nkBall(vPositionW, ld, ll, nkO0) * nkBall(vPositionW, ld, ll, nkO1) * nkBall(vPositionW, ld, ll, nkO2), .82 * inside); e *= mix(1., .45 + .55 * ao, inside);',
          /* daylight that came through the paper screen: follow the sun's line back to the wall and see which pane it passed */
          '  float gone = (nkR0.w - lp.x) / max(.05, -nkC.x); vec3 h = lp - nkC.xyz * gone; float pane = smoothstep(.16, .24, h.y) * smoothstep(.78, .70, h.y) * smoothstep(-.02, .05, h.z) * smoothstep(nkR1.y + .02, nkR1.y - .05, h.z); if (pane > .01 && lp.x < nkR0.w - .03){ vec2 cell = abs(fract(vec2(h.z * 12.2, (h.y - .2) * 10.9)) - .5) * 2.; float soft = .22 + gone * .5; float grid = smoothstep(1., 1. - soft, cell.x) * smoothstep(1., 1. - soft, cell.y); float shade = nkBall(vPositionW, -nkC.xyz, gone, nkO0) * nkBall(vPositionW, -nkC.xyz, gone, nkO1) * nkBall(vPositionW, -nkC.xyz, gone, nkO2); finalEmissive += surfaceAlbedo * mix(vec3(1.05, .66, .34), vec3(.16, .23, .42), nkA.z) * max(0., dot(normalW, -nkC.xyz)) * pane * (.35 + .65 * grid) * shade * inside * 1.15; }',
          /* wavy light thrown up from the water */
          '  float wv = smoothstep(.46, .06, abs(lp.z - .34)) * (normalW.y < -.4 ? 1. : an.y < .5 ? smoothstep(.5, .02, lp.y) : 0.); if (wv > .02) finalEmissive += surfaceAlbedo * caustic((an.y > .5 ? lp.xz : an.x > .5 ? lp.zy : lp.xy) * 9., nkA.x * 1.1) * wv * inside * mix(vec3(.62, .46, .30), vec3(.30, .34, .44), nkA.z) * .55;',
          /* haze: light that hangs in the air around the lamp, and thin mist resting on the water */
          '  vec3 rd = vPositionW - vEyePosition.xyz; float rl = length(rd); rd /= rl; vec3 q = vEyePosition.xyz - nkL0.xyz; float b = dot(rd, q), sc = 1. / sqrt(max(dot(q, q) - b * b, 4e-4)); finalEmissive += vec3(1., .52, .22) * abs(nkL0.w) * sc * (atan((rl + b) * sc) - atan(b * sc)) * .0062;',
          '  finalEmissive += mix(vec3(.80, .60, .44), vec3(.20, .25, .38), nkA.z) * inside * exp(-max(0., lp.y) * 17.) * smoothstep(.27, .09, abs(lp.z - .34)) * (.12 + .5 * texture2D(nkN, vec2(lp.x * .34 + nkA.x * .012, lp.z * .5 - nkA.x * .004)).r) * .42; }', '#endif',
          ' e += e0; finalEmissive += surfaceAlbedo * vec3(1., .44, .15) * e;',
          ' vec3 vv = vEyePosition.xyz - vPositionW; float md = length(vv), mh = max(0., vPositionW.y - nkA.w); float mist = (1. - exp(-md * .05)) * exp(-mh * 1.5) * (.25 + 1.3 * texture2D(nkN, vPositionW.xz * .045 + vec2(nkA.x * .008, 0.)).r); finalEmissive += nkM.rgb * mist * nkM.w; }',
          '#ifdef NK_LAMP', '{ float nv = clamp(abs(dot(normalW, viewDirectionW)), 0., 1.); float bulb = .32 + .95 * pow(nv, 2.2); float rib = .84 + .16 * sin(vPositionW.y * 170.); finalEmissive += surfaceAlbedo * nkB.rgb * nkB.w * bulb * rib * nkK.x; }', '#endif',
          '#ifdef NK_PAPER', '{ float fib = .8 + .4 * FB(vPositionW.xy * 7. + vPositionW.z * 7.); finalEmissive += surfaceAlbedo * nkB.rgb * nkB.w * fib * nkK.x; }', '#endif',
          /* paper screens: the garden's trees stand between the sun and the paper, and move a little in the wind */
          '#ifdef NK_SHOJI', '{ vec3 lq = vPositionW - nkR0.xyz; float sway = .010 * sin(nkA.x * .8 + lq.y * 5.) + .005 * sin(nkA.x * 1.9 + lq.y * 11.); vec2 su = vec2(lq.x > 0. ? lq.z / nkR1.y : 1. - lq.z / nkR1.y, lq.y / nkR1.z) + vec2(sway * lq.y * 1.6, 0.); float sil = texture2D(nkS, clamp(su, .004, .996)).r; float fib = .82 + .36 * FB(vPositionW.zy * 7.); vec3 day = mix(vec3(1.30, .78, .36), vec3(.20, .28, .54), nkA.z); float dim = .30 * mix(1., .35, sil); finalDiffuse *= dim;',
          '#ifdef REFLECTION', '  finalIrradiance *= dim;', '#endif', ' finalEmissive += surfaceAlbedo * day * fib * mix(1., .10, sil) * (lq.x > 0. ? .92 : .46) * (.55 + .45 * smoothstep(.0, .75, lq.y)); }', '#endif',
          '#ifdef NK_OUT', '{ float near = 1. - smoothstep(0., 1.15, vPositionW.y - nkA.w); if (near > 0.) finalEmissive += surfaceAlbedo * near * near * caustic(vPositionW.xz * 1.6 + vPositionW.y * .8, nkA.x) * (1. - .75 * nkA.z) * .22; }', '#endif', '#endif'].join('\n'),
        CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR:['#ifdef NK_GROUND', ' finalColor.rgb = mix(finalColor.rgb, nkH.rgb, smoothstep(15., 31., length(vPositionW.xz)));', '#endif'].join('\n')
      };
    }
  }
  function alias(m){ /* lets the older code keep saying diffuseColor and diffuseTexture */
    Object.defineProperty(m, 'diffuseColor', { get:function () { return m.albedoColor; }, set:function (v) { m.albedoColor = v.toLinearSpace(); } });
    Object.defineProperty(m, 'diffuseTexture', { get:function () { return m.albedoTexture; }, set:function (v) { m.albedoTexture = v; } });
    m.specularColor = null; return m;
  }
  function pbr(name, kind, opt){
    opt = opt || {}; var m = new BAB.PBRMaterial(name, scene);
    m.metallic = kind === 'gold' ? 1 : 0; m.roughness = opt.rough == null ? 1 : opt.rough; m.environmentIntensity = 1; m.maxSimultaneousLights = 1; m.useRadianceOverAlpha = m.useSpecularOverAlpha = false;
    if (kind) {
      if (!opt.noColor) m.albedoTexture = map(kind, 1); m.bumpTexture = map(kind, 2); m.bumpTexture.level = opt.bump == null ? 1 : opt.bump;
      m.metallicTexture = map(kind, 3); m.useAmbientOcclusionFromMetallicTextureRed = true; m.useRoughnessFromMetallicTextureGreen = true; m.useMetallnessFromMetallicTextureBlue = true; m.useRoughnessFromMetallicTextureAlpha = false;
      m.metallic = 1;
    }
    m.transparencyMode = 0; /* always solid: see-through copies would double the number of shaders to prepare */
    m.nkw = new Weather(m, opt.wx || 'in', opt.k); m.nkw.room = !!opt.room; m.nkw.k2 = opt.snow || 0; MATS.push(m); return alias(m);
  }
  var SPEC = { pwood:['wood', { wx:'out', k:.25, snow:.5 }], placq:['lacq', { wx:'out', k:.0, snow:.35 }], pgold:['gold', { snow:.3 }], pstone:['stone', { wx:'out', k:1, snow:1 }], proof:['tile', { wx:'out', k:.55, snow:1, bump:.8 }], pgreen:['plaster', {}], pwhite:['plaster', { rough:.5 }],
    pathStone:['stone', { wx:'out', k:.9, snow:1 }], pathStone2:['stone', { wx:'out', k:1, snow:1 }], torRed:['lacq', { wx:'out', k:0, snow:.8 }], torBlk:['lacq', { wx:'out', k:0, snow:1 }], torGld:['gold', {}] };
  G.mat = function (name, hex) {
    if (name === 'plant') { var l = pbr(name, 'paper', { wx:'lamp', k:1, bump:.7 }); l.albedoColor = lin(hex); translucent(l, .55, '#FFB37A'); return l; }
    var sp = SPEC[name]; if (!sp) return null; var m = pbr(name, sp[0], sp[1]); m.albedoColor = lin(hex); return m;
  };
  G.gravel = function () { var m = pbr('gravelM', null, { wx:'ground', snow:1 }); m.metallic = 0; m.roughness = .95; m.albedoColor = lin('#DDCCA6').scale(.62); return m; };
  function translucent(m, k, tint){ /* subsurface scattering: sunlight that enters on one side comes out softly on the other */
    m.subSurface.isTranslucencyEnabled = true; m.subSurface.translucencyIntensity = k; m.subSurface.tintColor = lin(tint); m.subSurface.maximumThickness = 1.1; m.subSurface.minimumThickness = .2; m.subSurface.diffusionDistance = new C3(1, .45, .25);
  }
  /* painted things (doors, screens, floors, inner walls): lit paint on real paper, with lantern light coming through */
  G.paper = function (name, tex, glow, kind) {
    var inner = /^p(bk|sd)\d/.test(name), m = pbr(name, kind || 'paper', { noColor:true, wx:/^psd\d/.test(name) ? 'shoji' : 'paper', k:glow, bump:.55, room:inner }); if (tex) m.albedoTexture = tex; m.albedoColor = new C3(.86, .86, .86); m.backFaceCulling = false; m.twoSidedLighting = true;
    if (/^(plf|platm)/.test(name) && HI) translucent(m, .3, '#FFD9A0'); return m;
  };
  /* wood grain, chips and stone should keep one real size however long a beam is: map every part by its true size, grain along its length */
  G.fitUV = function (m) {
    var p = m.getVerticesData('position'), n = m.getVerticesData('normal'), uv = [], s = m.scaling, i; if (!p || !n) return;
    var lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (i = 0; i < p.length; i++) { lo[i % 3] = Math.min(lo[i % 3], p[i]); hi[i % 3] = Math.max(hi[i % 3], p[i]); }
    var d = [(hi[0] - lo[0]) * s.x, (hi[1] - lo[1]) * s.y, (hi[2] - lo[2]) * s.z], L = d[0] >= d[1] && d[0] >= d[2] ? 0 : d[1] >= d[2] ? 1 : 2, sc = [s.x, s.y, s.z], K = 1.15 * (m.nkRep || 1); /* nkRep: how many times finer the pattern should be */
    var ox = (m.position.x * 3.17 + m.position.y * 1.71 + m.position.z * .77) % 1, oy = (m.position.x * .37 + m.position.y * 2.9 + m.position.z * 1.93) % 1;
    for (i = 0; i < p.length; i += 3) {
      var a = [Math.abs(n[i]), Math.abs(n[i + 1]), Math.abs(n[i + 2])], N = a[0] >= a[1] && a[0] >= a[2] ? 0 : a[1] >= a[2] ? 1 : 2, ax = L === N ? (L + 1) % 3 : L, bx = 3 - ax - N; if (L === N) bx = 3 - ax - N;
      uv.push(p[i + ax] * sc[ax] * K + ox, p[i + bx] * sc[bx] * K + oy);
    }
    m.setVerticesData('uv', uv);
  };

  /* ---------- 4 light: soft shadows, plus sky light from a tiny cube made in code ---------- */
  sun.direction = new V3(-.74, -.6, .46).normalize(); sun.position = new V3(0, -1, -5).subtract(sun.direction.scale(30)); sun.shadowFrustumSize = 31; sun.autoCalcShadowZBounds = false; sun.shadowMinZ = 2; sun.shadowMaxZ = 60;
  var SG = new BAB.ShadowGenerator(TOP ? 2048 : HI ? 1536 : 1024, sun), SM = SG.getShadowMap(); SG.bias = .0022; SG.normalBias = .012; SG.darkness = 0;
  if (TOP) { SG.useContactHardeningShadow = true; SG.contactHardeningLightSizeUVRatio = .035; SG.filteringQuality = BAB.ShadowGenerator.QUALITY_MEDIUM; } else { SG.usePercentageCloserFiltering = true; SG.filteringQuality = BAB.ShadowGenerator.QUALITY_MEDIUM; }
  SM.refreshRate = 0; SM.renderList = [];
  function cast(m, rec){ if (m && SM.renderList.indexOf(m) < 0) SM.renderList.push(m); if (m && rec !== false) m.receiveShadows = true; }
  G.cast = cast; G.receive = function (m) { if (m) m.receiveShadows = true; };
  function skyCol(d, night){ /* direction -> linear colour, the same idea as the sky shader but coarse */
    var y = d[1], k = Math.max(0, y), top = night ? [.012, .02, .055] : [.27, .30, .46], hor = night ? [.05, .06, .12] : [1.0, .60, .38], gnd = night ? [.012, .014, .022] : [.3, .235, .16];
    if (y < 0) return mixA(mixA(hor, gnd, Math.min(1, -y * 3.5)), gnd, .35); return mixA(hor, top, Math.pow(k, .55)).map(function (v, i) { return v + (night ? 0 : [1.5, .95, .5][i] * Math.pow(Math.max(0, d[0] * .74 + y * .6 - d[2] * .46), 24)); });
  }
  function envCube(night){
    var S = 16, faces = [], dirs = [function (u, v) { return [1, -v, -u]; }, function (u, v) { return [-1, -v, u]; }, function (u, v) { return [u, 1, v]; }, function (u, v) { return [u, -1, -v]; }, function (u, v) { return [u, -v, 1]; }, function (u, v) { return [-u, -v, -1]; }];
    var sh = new BAB.SphericalHarmonics(), tw = 0;
    dirs.forEach(function (f) { var a = new Uint8Array(S * S * 4); for (var y = 0; y < S; y++) for (var x = 0; x < S; x++) { var d = f((x + .5) / S * 2 - 1, (y + .5) / S * 2 - 1), l = Math.hypot(d[0], d[1], d[2]), w = 1 / (l * l * l); d = d.map(function (v) { return v / l; }); var c = skyCol(d, night), i = (y * S + x) * 4; sh.addLight(new V3(d[0], d[1], d[2]), new C3(c[0], c[1], c[2]), w * 4 / (S * S)); tw += w * 4 / (S * S); for (var k = 0; k < 3; k++) a[i + k] = Math.round(255 * Math.pow(Math.min(1, c[k] / 2.5), 1 / 2.2)); a[i + 3] = 255; } faces.push(a); });
    var t = new BAB.RawCubeTexture(scene, faces, S, BAB.Constants.TEXTUREFORMAT_RGBA, BAB.Constants.TEXTURETYPE_UNSIGNED_BYTE, true, false, BAB.Texture.TRILINEAR_SAMPLINGMODE); t.gammaSpace = true; t.level = 2.5;
    sh.scaleInPlace(4 * Math.PI / tw); sh.convertIncidentRadianceToIrradiance(); sh.convertIrradianceToLambertianRadiance(); t.nkSH = sh; t.sphericalPolynomial = BAB.SphericalPolynomial.FromHarmonics(sh); return t;
  }
  var ENVD = envCube(false), ENVN = envCube(true); scene.environmentTexture = ENVD; scene.environmentIntensity = 1;
  /* soft sky light, mixed between the two scenes so it never jumps while the sky changes */
  var envAt = -1, SHK = ['l00', 'l1_1', 'l10', 'l11', 'l2_2', 'l2_1', 'l20', 'l21', 'l22'];
  function blendSH(a, b){ var o2 = new BAB.SphericalHarmonics(); SHK.forEach(function (k) { o2[k] = ENVD.nkSH[k].scale(a).add(ENVN.nkSH[k].scale(b)); }); return BAB.SphericalPolynomial.FromHarmonics(o2); }
  hemi.setEnabled(false); /* the sky cube already gives soft light from above; one real light keeps every pixel cheap */

  /* ---------- 5 sky, mountains, time of day ---------- */
  /* two scenes, sunset and night, with a dusk in between that is only seen while the sky changes */
  var DAY = [ /* zenith, middle, horizon, haze, sun disc, light, strength, sky light */
    { at:0,   z:[.13, .17, .36], m:[.66, .34, .33], h:[1.22, .52, .19], f:[.66, .37, .26], d:[2.1, .40, .09], s:[1, .66, .38], k:6.2, e:.72 },
    { at:.5,  z:[.05, .06, .17], m:[.25, .13, .22], h:[.55, .20, .16], f:[.24, .15, .18], d:[1.5, .20, .06], s:[.80, .50, .55], k:2.6, e:.75 },
    { at:1,   z:[.007, .012, .040], m:[.022, .034, .088], h:[.062, .076, .150], f:[.034, .043, .090], d:[1, .3, .1], s:[.46, .58, 1], k:1.9, e:1 }];
  function dayAt(p){ var i = 0; while (i < DAY.length - 2 && p > DAY[i + 1].at) i++; var a = DAY[i], b = DAY[i + 1], k = Math.max(0, Math.min(1, (p - a.at) / (b.at - a.at))), r = {}; ['z', 'm', 'h', 'f', 'd', 's'].forEach(function (n) { r[n] = mixA(a[n], b[n], k); }); r.k = a.k + (b.k - a.k) * k; r.e = a.e + (b.e - a.e) * k; return r; }
  var TOD = dayAt(0);
  Store.nkskyVertexShader = 'precision highp float; attribute vec3 position; uniform mat4 world; uniform mat4 viewProjection; varying vec3 vD; void main(void){ vD = position; vec4 p = viewProjection * world * vec4(position, 1.); gl_Position = p.xyww; }';
  /* the shapes of the sky (mountain, three ranges, clouds) are worked out once into two pictures; only their colours change with the time of day */
  Store.nkskymPixelShader = ['precision highp float; varying vec2 vUV; uniform float part;', NOISE,
    'float ridge(float a, float s, float seed){ return fbm(vec2(a * s + seed, seed)); }',
    'void main(void){ float a = (vUV.x - .5) * 3.6, y = vUV.y * vUV.y * 1.02 - .04; vec4 o = vec4(0., 0., 0., 1.);',
    ' if (part < .5){ float ma = a - .37; float mr = .222 * exp(-pow(abs(ma) * 3.4, 1.12)) + .018; mr = min(mr, .172 + .006 * vnoise(vec2(a * 60., 2.))); mr += .010 * (fbm(vec2(a * 16., 3.)) - .5); o.r = (mr - y) / .06; o.g = fbm(vec2(ma * 34. / max(.03, .24 - y), y * 7.)); float cy = sqrt(max(0., 1. - y * y)); vec2 q = vec2(sin(a), cos(a)) * cy / max(y + .14, .06); float cl = fbm(q * vec2(.55, 1.15)); o.b = smoothstep(.5, .86, cl + .16 * fbm(q * 3.1)); }',
    ' else for (int i = 0; i < 3; i++){ float fi = float(i); float r = .066 - fi * .021 + (.05 - .010 * fi) * (ridge(a, 3.2 + fi * 2.6, 11. + fi * 7.) - .42); r += (.0016 + .0018 * fi) * vnoise(vec2(a * (90. + 80. * fi), fi)); float v = (r - y) / .06; if (i == 0) o.r = v; else if (i == 1) o.g = v; else o.b = v; }',
    ' gl_FragColor = clamp(o, 0., 1.); }'].join('\n');
  var skyT = [0, 1].map(function (k) { var t = new BAB.ProceduralTexture('nkskym' + k, HI ? { width:2048, height:1024 } : { width:1024, height:512 }, 'nkskym', scene, null, false); t.setFloat('part', k); t.refreshRate = 0; t.wrapU = t.wrapV = BAB.Texture.CLAMP_ADDRESSMODE; t.gammaSpace = false; return t; });
  Store.nkskyFragmentShader = ['precision highp float; varying vec3 vD; uniform vec3 cz, cm, ch, cf, cd, sdir, mdir; uniform float time, ngt; uniform sampler2D skA; uniform sampler2D skB;', NOISE, ACES,
    'void main(void){ vec3 d = normalize(vD); float y = d.y, a = atan(d.x, d.z); vec2 uv = vec2(a / 3.6 + .5, sqrt(clamp((y + .04) / 1.02, 0., 1.))); vec4 A = texture2D(skA, uv), B = texture2D(skB, uv);',
    ' vec3 c = mix(ch, cm, smoothstep(0., .2, y)); c = mix(c, cz, smoothstep(.12, .72, y)); vec3 sd = normalize(sdir);',
    ' float ang = acos(clamp(dot(d, sd), -1., 1.)), disc = 1. - smoothstep(.150, .154, ang); c += cd * .34 * exp(-ang * 3.2) * (1. - ngt); c = mix(c, cd * (.78 + .3 * smoothstep(-.15, .15, y - sd.y)), disc * .94 * (1. - smoothstep(.6, .9, ngt)));',
    /* the moon: a bright crescent, with the rest of the full disc glowing faintly in earth light */
    ' float moon = 0.; if (ngt > .01){ vec3 md = normalize(mdir), mr = normalize(cross(vec3(0., 1., 0.), md)), mu = cross(md, mr); vec2 q = vec2(dot(d, mr), dot(d, mu)) / .056; float r = length(q), front = step(0., dot(d, md)), show = smoothstep(.35, .8, ngt) * front; moon = (1. - smoothstep(.97, 1.01, r)) * show; float lit = smoothstep(.93, 1.0, length(q - vec2(-.40, .20))); float sea = .82 + .18 * texture2D(skB, vec2(.5, .02)).r - .30 * smoothstep(.45, .75, vnoise(q * 2.1 + 7.)) ; c += vec3(.55, .62, .80) * (.20 * exp(-r * .62) + .30 * exp(-r * 2.)) * show; c = mix(c, mix(vec3(.105, .125, .195) * sea, vec3(1.5, 1.42, 1.22) * (.86 + .14 * sea), lit), moon); }',
    ' float cl = texture2D(skA, uv + vec2(time * .0006, 0.)).b * smoothstep(.02, .2, y); c = mix(c, mix(ch * 1.12, vec3(1.), .16) * mix(1., .16, ngt), cl * .5 * (1. - .8 * ngt));',
    ' if (ngt > .01 && y > .05){ vec2 g = vec2(a * 40., y * 46.); vec2 id = floor(g); float s = step(.955, h21(id)); vec2 o = h22(id + 7.) * .6 + .2; float tw = .6 + .4 * sin(time * 1.6 + h21(id + 3.) * 40.); c += s * smoothstep(.10, .0, length(fract(g) - o)) * tw * ngt * smoothstep(.05, .3, y) * vec3(.9, .95, 1.1) * (1. - moon); }',
    ' float mk = smoothstep(.0, .045, A.r), rib = A.g, snow = smoothstep(.0, .022, y - .108 - .062 * (rib - .5)); vec3 mc = mix(cz * .62 + cf * .22, cf, .34 + .5 * smoothstep(.13, .0, y)); mc *= .84 + .32 * rib; mc = mix(mc, mix(vec3(.92, .9, .92) * (cf + .22), cf, .1), snow * .9 * (1. - .65 * ngt)); c = mix(c, mc, mk);',
    ' for (int i = 0; i < 3; i++){ float fi = float(i), v = i == 0 ? B.r : i == 1 ? B.g : B.b; vec3 l = mix(cf, mix(vec3(.10, .155, .10), cz, .38) * (1. - .86 * ngt), .20 + .22 * fi); l = mix(l, cf * 1.03, smoothstep(.067, .917, v) * .75); c = mix(c, l, smoothstep(0., .055, v)); }',
    ' c = mix(c, cf, smoothstep(.012, -.03, y)); gl_FragColor = vec4(toG(aces(c * 1.05)), 1.); }'].join('\n');
  var skyM = new BAB.ShaderMaterial('nksky', scene, { vertex:'nksky', fragment:'nksky' }, { attributes:['position'], uniforms:['world', 'viewProjection', 'cz', 'cm', 'ch', 'cf', 'cd', 'sdir', 'mdir', 'time', 'ngt'], samplers:['skA', 'skB'] }); skyM.setTexture('skA', skyT[0]); skyM.setTexture('skB', skyT[1]);
  var sky = BAB.MeshBuilder.CreateSphere('nkskyd', { diameter:104, segments:12, sideOrientation:BAB.Mesh.BACKSIDE }, scene); sky.material = skyM; skyM.backFaceCulling = false; skyM.disableDepthWrite = true; sky.isPickable = false; sky.applyFog = false; sky.alwaysSelectAsActiveMesh = true;
  var SUNDIR = new V3(0, .17, 1), MOONDIR = new V3(.2, .27, 1);

  /* ---------- small helpers for instancing ---------- */
  function Buf(){ this.m = []; this.c = []; }
  Buf.prototype.add = function (X, Y, Z, P, col) { this.m.push(X[0], X[1], X[2], 0, Y[0], Y[1], Y[2], 0, Z[0], Z[1], Z[2], 0, P[0], P[1], P[2], 1); if (col) this.c.push(col[0], col[1], col[2], 1); };
  Buf.prototype.box = function (sx, sy, sz, P, rot) { var c = Math.cos(rot || 0), s = Math.sin(rot || 0); this.add([sx * c, 0, -sx * s], [0, sy, 0], [sz * s, 0, sz * c], P); };
  function plant(mesh, buf, mat, parent){
    if (!buf.m.length) { mesh.dispose(); return null; }
    mesh.material = mat; mesh.parent = parent || null; mesh.isPickable = false; mesh.thinInstanceSetBuffer('matrix', new Float32Array(buf.m), 16, true); if (buf.c.length) mesh.thinInstanceSetBuffer('color', new Float32Array(buf.c), 4, true); mesh.thinInstanceRefreshBoundingInfo(false); return mesh;
  }
  function sub(a, b){ return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; } function mul(a, k){ return [a[0] * k, a[1] * k, a[2] * k]; } function addv(a, b){ return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function cross(a, b){ return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; } function len(a){ return Math.hypot(a[0], a[1], a[2]); } function nrm(a){ var l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
  function raw(name, pos, ind, nor, uv, col){ var m = new BAB.Mesh(name, scene), v = new BAB.VertexData(); v.positions = pos; v.indices = ind; if (!nor) { nor = []; BAB.VertexData.ComputeNormals(pos, ind, nor); } v.normals = nor; if (uv) v.uvs = uv; if (col) v.colors = col; v.applyToMesh(m); m.isPickable = false; return m; }

  /* ---------- 6 shape grammar ----------
     a storey is a word that rules keep rewriting until only plain timbers are left:
       storey -> 4 sides;  side -> tie beam, bracket row, railing caps
       brackets -> many bracket;  bracket -> block, two crossed arms, three small blocks
       eave -> two layers of rafters, fascia;  every result is one instance of a unit box */
  function rot(v, k){ for (var i = 0; i < k; i++) v = [v[2], v[1], -v[0]]; return v; }
  function derive(start, RULES){ var st = [start], out = [], guard = 0; while (st.length && guard++ < 60000) { var s = st.pop(), r = RULES[s.t]; if (!r) { out.push(s); continue; } var kids = r(s); for (var i = 0; i < kids.length; i++) { if (kids[i].side == null) kids[i].side = s.side; st.push(kids[i]); } } return out; }
  function roofY(x, z, hw){ var ax = Math.abs(x) / hw, az = Math.abs(z) / hw, r = Math.max(ax, az); return .5 * Math.pow(Math.max(0, 1 - r), 1.55) + .7 * Math.pow(ax * az, 2.4) - .07 * Math.sin(Math.PI * Math.min(ax, az)) * r * r; }
  G.temple = function (t, W, BH, root, roof, MR, upperW) { /* one storey; returns the meshes so the build animation can move them */
    var hw = W + .7, wood = new Buf(), lac = new Buf(), gold = new Buf(), raf = new Buf(), RY = BH - .02, sp = HI ? .21 : .3;
    var RULES = {
      storey:function () { return [0, 1, 2, 3].map(function (k) { return { t:'side', side:k }; }); },
      side:function (s) { return [{ t:'brackets', y:.945, z:W + .115 }, { t:'beam', m:'w', p:[0, .925, W + .125], s:[2 * W + .34, .036, .05] }, { t:'beam', m:'w', p:[0, 1.034, W + .27], s:[2 * W + .62, .026, .03] }, { t:'nails', z:W + .152 }, { t:'caps', z:W + .2 }, { t:'bands' }].concat(s.side === 0 ? [{ t:'beam', m:'w', p:[0, .5, W + .012], s:[2 * W - .1, .05, .03] }] : []); },
      brackets:function (s) { var n = Math.round((2 * W + .1) / sp), out = []; for (var i = 0; i <= n; i++) out.push({ t:'bracket', x:-W - .05 + i * (2 * W + .1) / n, y:s.y, z:s.z }); return out; },
      bracket:function (s) { var x = s.x, y = s.y, z = s.z; return [ { t:'part', m:'w', p:[x, y + .011, z], s:[.06, .022, .06] }, { t:'part', m:'r', p:[x, y + .032, z + .005], s:[.15, .02, .026] }, { t:'part', m:'r', p:[x, y + .032, z + .06], s:[.026, .02, .17] }, { t:'blocks', x:x, y:y + .052, z:z } ]; },
      blocks:function (s) { return [[-.062, .005], [.062, .005], [0, .125], [0, .005]].map(function (q) { return { t:'part', m:'w', p:[s.x + q[0], s.y, s.z + q[1]], s:[.034, .02, .034] }; }).concat([{ t:'part', m:'r', p:[s.x, s.y + .02, s.z + .125], s:[.13, .018, .024] }]); },
      nails:function (s) { var out = [], n = Math.max(3, Math.round(W * 2 / .8)); for (var i = 0; i <= n; i++) out.push({ t:'part', m:'g', p:[-W + i * 2 * W / n, .925, s.z], s:[.034, .034, .008] }); return out; },
      caps:function (s) { return [-1, 1].map(function (k) { return { t:'part', m:'g', p:[k * s.z, .232, s.z], s:[.05, .03, .05] }; }); },
      bands:function () { return [[.03, .05], [.88, .04]].map(function (q) { return { t:'part', m:'g', p:[W - .06, q[0] + .02, W - .06], s:[.212, q[1], .212] }; }); }
    };
    derive({ t:'storey' }, RULES).forEach(function (s) { var P = rot(s.p, s.side); (s.m === 'w' ? wood : s.m === 'r' ? lac : gold).box(s.s[0], s.s[1], s.s[2], P, s.side * Math.PI / 2); });
    /* eave: rafters follow the curve of the roof, so they are placed between two points read off it */
    var ER = { eave:function () { return [0, 1, 2, 3].map(function (k) { return { t:'rafters', side:k }; }); }, rafters:function (s) { var o = [], n = Math.round(2 * hw / (HI ? .125 : .2)); for (var i = 1; i < n; i++) { var x = -hw + i * 2 * hw / n; o.push({ t:'raf', x:x, a:Math.max(W + .02, Math.abs(x)), b:hw - .16, d:-.05, w:.03 }, { t:'raf', x:x, a:Math.max(W + .28, Math.abs(x)), b:hw - .03, d:-.026, w:.024 }); } for (var j = 0; j < 16; j++) o.push({ t:'edge', a:-hw + j * hw / 8, b:-hw + (j + 1) * hw / 8 }); return o; } };
    derive({ t:'eave' }, ER).forEach(function (s) {
      var A, B, w = s.w, h = s.w;
      if (s.t === 'raf') { if (s.b - s.a < .05) return; A = [s.x, roofY(s.x, s.a, hw) + s.d, s.a]; B = [s.x, roofY(s.x, s.b, hw) + s.d, s.b]; } else { A = [s.a, roofY(s.a, hw, hw) - .016, hw - .012]; B = [s.b, roofY(s.b, hw, hw) - .016, hw - .012]; w = .02; h = .044; }
      A = rot(A, s.side); B = rot(B, s.side); var Z = sub(B, A), X = mul(nrm(cross([0, 1, 0], Z)), w), Y = mul(nrm(cross(Z, X)), h); raf.add(X, Y, mul(Z, 1.01), mul(addv(A, B), .5));
    });
    function ubox(n){ return BAB.MeshBuilder.CreateBox(n, { size:1 }, scene); }
    var a = plant(ubox('gw'), wood, MR.wood, root), b = plant(ubox('gl'), lac, MR.lacq, root), g = plant(ubox('gg'), gold, MR.gold, root), r = plant(ubox('gr'), raf, MR.wood, roof);
    /* boards under the eaves, so the underside is timber and not the back of the tiles */
    var S = 14, pos = [], ind = [], uv = []; for (var i = 0; i <= S; i++) for (var j = 0; j <= S; j++) { var x = (i / S - .5) * 2 * (hw - .01), z = (j / S - .5) * 2 * (hw - .01); pos.push(x, roofY(x, z, hw) - .012, z); uv.push(x * 1.1, z * 1.1); }
    for (i = 0; i < S; i++) for (j = 0; j < S; j++) { var q = i * (S + 1) + j; ind.push(q, q + S + 1, q + 1, q + 1, q + S + 1, q + S + 2); }
    var sof = raw('soffit', pos, ind, null, uv); sof.material = MR.wood; sof.parent = roof;
    /* fired clay tiles: every round cover tile is a real instance, with its own kiln colour */
    var tb = new Buf(), rb = new Buf(), R = rng(311 + t * 17), step = HI ? .098 : .15, ln = HI ? .165 : .24, nC = Math.floor(hw / step), inner = Math.max(.12, (upperW || 0) - .12);
    function P3(u, v){ return [u, roofY(u, v, hw), v]; }
    for (var sd = 0; sd < 4; sd++) for (var c = -nC; c <= nC; c++) { var u = c * step; for (var v = hw + .012 - ln / 2; v - ln * .5 > Math.max(Math.abs(u) - .02, inner); v -= ln) {
      var p0 = P3(u, Math.max(0, v - ln / 2)), p1 = P3(u, Math.min(hw, v + ln / 2)), Zt = nrm(sub(p1, p0)), e0 = P3(u - .03, v), e1 = P3(u + .03, v), Xt = nrm(sub(e1, e0)), Yt = nrm(cross(Zt, Xt)); Xt = nrm(cross(Yt, Zt));
      var kc = .72 + R() * .5, warm = R() < .06 ? 1.25 : 1; tb.add(rot(mul(Xt, step * .36), sd), rot(mul(Yt, step * .4), sd), rot(mul(Zt, ln * 1.14), sd), rot(addv(mul(addv(p0, p1), .5), mul(Yt, .004)), sd), [kc * warm, kc, kc / warm]); } }
    for (sd = 0; sd < 4; sd++) { var last = null; for (var k = 0; k <= 12; k++) { var w0 = inner * .9 + (hw + .02 - inner * .9) * k / 12, pp = [w0, roofY(Math.min(w0, hw), Math.min(w0, hw), hw) + .03, w0]; if (last) { var Zr = sub(pp, last), Xr = mul(nrm(cross([0, 1, 0], Zr)), .062), Yr = mul(nrm(cross(Zr, Xr)), .075); var kr = .75 + R() * .3; rb.add(rot(Xr, sd), rot(Yr, sd), rot(mul(Zr, 1.12), sd), rot(mul(addv(pp, last), .5), sd), [kr, kr, kr]); } last = pp; } }
    var tile = plant(tileMesh('gt'), tb, MR.roof, roof), ridge = plant(tileMesh('gk'), rb, MR.roof, roof);
    [a, b, g, r, sof, tile, ridge].forEach(function (m) { cast(m); }); cast(roof);
    return { wood:[a], frame:[b], gold:[g], roof:[r, sof, tile, ridge] };
  };
  function tileMesh(n){ /* half round clay tile with a closed, slightly larger front lip */
    var pos = [], nor = [], uv = [], ind = [], S = HI ? 7 : 5, rows = [[-.5, .84], [.5, 1]], i, k;
    rows.forEach(function (r) { for (i = 0; i <= S; i++) { var a = Math.PI * i / S, x = Math.cos(a), y = Math.sin(a); pos.push(x * r[1], y * r[1], r[0]); nor.push(x, y, 0); uv.push(i / S * .22, r[0] * .3); } });
    for (i = 0; i < S; i++) ind.push(i, i + 1, S + 1 + i, i + 1, S + 2 + i, S + 1 + i);
    var c = pos.length / 3; pos.push(0, 0, .5); nor.push(0, 0, 1); uv.push(.1, .1); for (i = 0; i <= S; i++) { var b = Math.PI * i / S; pos.push(Math.cos(b), Math.sin(b), .5); nor.push(0, 0, 1); uv.push(.1 + Math.cos(b) * .1, .1 + Math.sin(b) * .1); } for (i = 0; i < S; i++) ind.push(c, c + 1 + i, c + 2 + i);
    return raw(n, pos, ind, nor, uv);
  }

  /* ---------- the rooms: the same idea, indoors ----------
     room -> coffered ceiling, shoji walls, tatami floor, alcove;  alcove -> posts, shelves, floor lamp, things on the shelves */
  var IN = {}, ROOMS = {};
  function inMats(){
    if (IN.cedar) return IN; function P(n, k, hex, o2){ o2 = o2 || {}; o2.room = true; var m = pbr(n, k, o2); m.albedoColor = lin(hex); return m; }
    IN.cedar = P('ncedar', 'wood', '#8D6647'); IN.dark = P('ndark', 'wood', '#4A2E1E'); IN.mat = P('nmat', 'tatami', '#B7BC7C', { bump:.9 }); IN.heri = P('nheri', 'cloth', '#1E2B45', { bump:.9 });
    IN.glaze = P('nglaze', 'glaze', '#EDE7DA', { bump:.6 }); IN.sea = P('nsea', 'glaze', '#86B0A0', { bump:.6 }); IN.red = P('nred', 'lacq', '#A52A1C'); IN.gold = P('ngold', 'gold', '#D9A95A'); IN.gold.metallic = .55; IN.gold.emissiveColor = new C3(.05, .028, .008); /* so lamp light still catches it at night */
    IN.shade = pbr('nshade', 'paper', { wx:'lamp', k:.62, bump:.6, room:true }); IN.shade.albedoColor = lin('#F2CFA0'); translucent(IN.shade, .5, '#FFB37A'); IN.leaf = P('nleaf', null, '#4E6B3A'); IN.leaf.metallic = 0; IN.leaf.roughness = .8; IN.leaf.backFaceCulling = false; IN.leaf.twoSidedLighting = true; IN.petal = P('npetal', null, '#F7A9BF'); IN.petal.metallic = 0; IN.petal.roughness = .7; IN.petal.backFaceCulling = false; IN.petal.twoSidedLighting = true; translucent(IN.petal, .6, '#FFD0DA'); translucent(IN.leaf, .4, '#CFE59A'); IN.water = new BAB.StandardMaterial('nwat', scene); IN.water.disableLighting = true; IN.water.emissiveColor = new C3(.60, .62, .58); IN.water.alpha = .32; IN.stone = P('nstone', 'stone', '#9A968A'); IN.peb = P('npeb', 'pebble', '#8B8470'); IN.tile = P('ntile', 'tile', '#59677C'); IN.bam = P('nbam', 'bark', '#A9A45C', { bump:.35 }); IN.moss = P('nmoss', 'plaster', '#5C7038', { bump:1.4 });
    IN.ink = P('nink', null, '#1B2236'); IN.ink.metallic = 0; IN.ink.roughness = .5; return IN;
  }
  function lathe(shape, mat, x, y, z, parent, ts){ var m = BAB.MeshBuilder.CreateLathe('nin', { shape:shape.map(function (q) { return new V3(q[0], q[1], 0); }), tessellation:ts || 22, sideOrientation:BAB.Mesh.DOUBLESIDE }, scene); m.position.set(x, y, z); m.material = mat; m.parent = parent; m.isPickable = false; return m; }
  G.vessel = lathe; G.inMats = inMats;
  /* a small living thing for the shelves: the tree grower again, at the size of a hand */
  G.sprig = function (kind, x, y, z, parent) {
    var M = inMats(), pine = kind === 'pine', big = kind === 'tree', T = growTree(pine ? 37 : big ? 91 : 53, big ? { points:150, crown:[[.01, .40, -.02, .115, .10], [-.06, .31, .0, .07, .05], [.07, .33, -.03, .07, .055]], step:.017, reach:.4, kill:.034, trunk:8, lean:[.12, 1, -.05], tip:.0011 } : pine ? { points:120, crown:[[.012, .135, 0, .062, .022], [.07, .095, .005, .042, .016], [-.055, .11, -.005, .042, .016]], step:.0095, reach:.16, kill:.017, trunk:5, lean:[.55, 1, 0], tip:.0009 } : { points:46, crown:[[.03, .17, 0, .06, .07], [-.05, .12, .01, .035, .04]], step:.0105, reach:.2, kill:.02, trunk:4, lean:[.25, 1, 0], tip:.0008 });
    var b = raw('nin', T.pos, T.ind, T.nor, T.uv); b.material = M.dark; b.parent = parent; b.position.set(x, y, z);
    var bf = new Buf(), R = rng(kind.length * 31), n = pine ? 150 : big ? 190 : 46; for (var k = 0; k < n; k++) { var tp = T.tips[Math.floor(R() * T.tips.length)].p, r = pine ? .0075 + R() * .004 : big ? .0095 + R() * .006 : .008 + R() * .004, a = R() * 6.283, g = .75 + R() * .45, j = pine ? .008 : big ? .012 : .004; bf.add([Math.cos(a) * r, 0, -Math.sin(a) * r], [0, r * (pine ? .7 : 1), 0], [Math.sin(a) * r, 0, Math.cos(a) * r], [tp[0] + (R() - .5) * j, tp[1] + (R() - .5) * j, tp[2] + (R() - .5) * j], [g, g, g]); }
    var l = plant(blossomMesh('nin', big), bf, pine ? M.leaf : M.petal, parent); if (l) l.position.set(x, y, z); return [b, l];
  };
  /* the things on the floor: each room gets two that fit its subject. Turned shapes (lathe) for pots and cups, joined boxes for the rest */
  function screenMat(){
    if (IN.screen) return IN.screen; var t = new BAB.DynamicTexture('nscr', { width:256, height:160 }, scene, true), c = t.getContext(), R = rng(5); c.fillStyle = '#182238'; c.fillRect(0, 0, 256, 160); c.fillStyle = '#26324e'; c.fillRect(0, 0, 256, 18); ['#E2694B', '#E9B44C', '#7FB08A'].forEach(function (k, i) { c.fillStyle = k; c.beginPath(); c.arc(12 + i * 13, 9, 4, 0, 7); c.fill(); });
    for (var y = 0; y < 9; y++) { var x = 14 + (y % 3) * 14; for (var k = 0; k < 4; k++) { var w = 14 + R() * 38; c.fillStyle = ['#8FC7D9', '#E9B44C', '#D9DEE8', '#E2917B'][Math.floor(R() * 4)]; c.fillRect(x, 32 + y * 13, w, 5); x += w + 8; } } t.update(true);
    var m = new BAB.StandardMaterial('nscrm', scene); m.disableLighting = true; m.emissiveTexture = t; m.diffuseColor = new C3(0, 0, 0); m.specularColor = new C3(0, 0, 0); return (IN.screen = m);
  }
  function blobMat(){ if (IN.blob) return IN.blob; var t = new BAB.DynamicTexture('nblob', { width:64, height:64 }, scene, false), c = t.getContext(), g = c.createRadialGradient(32, 32, 4, 32, 32, 31); g.addColorStop(0, 'rgba(18,10,4,.62)'); g.addColorStop(.55, 'rgba(18,10,4,.30)'); g.addColorStop(1, 'rgba(18,10,4,0)'); c.fillStyle = g; c.fillRect(0, 0, 64, 64); t.hasAlpha = true; t.update(true); var m = new BAB.StandardMaterial('nblobm', scene); m.disableLighting = true; m.diffuseTexture = t; m.useAlphaFromDiffuseTexture = true; m.diffuseColor = new C3(0, 0, 0); m.specularColor = new C3(0, 0, 0); m.emissiveColor = new C3(0, 0, 0); m.disableDepthWrite = true; return (IN.blob = m); }
  G.props = function (id, pk, xl, xr, z, F, root) {
    var M = inMats(), P = {}, out = []; F += .014; /* on top of the mats */
    function put(mat, m, x, y, zz, rx, ry, rz){ m.position.set(x, F + y, z + zz); m.rotation.set(rx || 0, ry || 0, rz || 0); (P[mat] = P[mat] || []).push(m); return m; }
    function box(mat, w, h, d, x, y, zz, rx, ry, rz){ var b = BAB.MeshBuilder.CreateBox('b', { width:w, height:h, depth:d }, scene); b.nkRep = 3; return put(mat, b, x, y, zz, rx, ry, rz); }
    function turn(mat, sh, x, y, zz, ts, rx, rz){ return put(mat, BAB.MeshBuilder.CreateLathe('l', { shape:sh.map(function (q) { return new V3(q[0], q[1], 0); }), tessellation:ts || 24, sideOrientation:BAB.Mesh.DOUBLESIDE }, scene), x, y, zz, rx, 0, rz); }
    function ring(mat, d, th, x, y, zz, rx, ry, rz){ return put(mat, BAB.MeshBuilder.CreateTorus('t', { diameter:d, thickness:th, tessellation:28 }, scene), x, y, zz, rx, ry, rz); }
    function blob(x, zz, r){ var p = BAB.MeshBuilder.CreatePlane('p', { size:2 * r }, scene); return put('blob', p, x, .0015, zz, Math.PI / 2, 0, 0); }
    function cushion(x, zz, mat){ turn(mat, [[0, 0], [.06, 0], [.082, .008], [.086, .018], [.078, .028], [.045, .032], [0, .029]], x, 0, zz, 4).rotation.y = Math.PI / 4; }
    function laptop(x, ry){ box('ink', .158, .007, .108, x, .0045, 0, 0, ry); box('glaze', .138, .0012, .046, x, .0086, .016, 0, ry); box('ink', .044, .0012, .026, x, .0086, -.034, 0, ry); var h = -.30, cy = Math.cos(ry), sy = Math.sin(ry), o = .058; box('ink', .158, .104, .005, x + sy * o, .056, cy * o + .012, h * -1, ry); var sc = BAB.MeshBuilder.CreatePlane('p', { width:.146, height:.091 }, scene); put('screen', sc, x + sy * (o - .0045), .057, cy * (o - .0045) + .011, h * -1, ry); blob(x, .01, .115); }
    function vase(x, mat){ turn(mat, [[0, 0], [.022, 0], [.040, .022], [.047, .050], [.040, .082], [.019, .108], [.0135, .124], [.018, .138], [.0145, .138], [.010, .124], [.012, .112]], x, 0, 0, 28); ring('gold', .029, .003, x, .118, 0); blob(x, 0, .075); G.sprig('plum', x, F + .125, z, root).forEach(function (m) { if (m) { m.scaling.setAll(1.15); out.push(m); } }); }
    function ball(x, y, d, a, b){ put(a, BAB.MeshBuilder.CreateSphere('s', { diameter:d, segments:16 }, scene), x, y, 0); [[0, 0], [Math.PI / 2, 0], [Math.PI / 2, Math.PI / 3], [Math.PI / 2, -Math.PI / 3]].forEach(function (q) { ring(b, d * .985, d * .035, x, y, 0, q[0], q[1], 0); }); blob(x, 0, d * .75); }
    if (pk === 1) { box('dark', .15, .012, .10, xl, .020, 0); [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (q) { box('dark', .012, .018, .012, xl + q[0] * .06, .009, q[1] * .037); }); box('sea', .118, .026, .072, xl, .039, 0); box('dark', .106, .003, .060, xl, .0515, 0); blob(xl, 0, .11); G.sprig('pine', xl - .02, F + .052, z, root).forEach(function (m) { if (m) out.push(m); }); vase(xr, 'glaze'); }
    else if (pk === 2) { turn('ink', [[0, 0], [.044, 0], [.044, .018], [.036, .022], [0, .022]], xl, 0, 0, 24); turn('gold', [[0, .022], [.026, .022], [.010, .034], [.009, .056], [.016, .064], [.040, .090], [.047, .132], [.049, .134], [.044, .134], [.037, .094], [.013, .070], [0, .068]], xl, 0, 0, 30); [-1, 1].forEach(function (q) { ring('gold', .042, .0055, xl + q * .054, .108, 0, Math.PI / 2, 0, 0); }); blob(xl, 0, .085); ball(xr, .052, .104, 'glaze', 'red'); }
    else if (pk === 3) { [xl, xr].forEach(function (x) { box('ink', .096, .205, .098, x, .1025, 0); for (var q = 0; q < 8; q++) { box('dark', .082, .017, .004, x, .026 + q * .022, -.050); box(q % 3 ? 'sea' : 'gold', .005, .005, .003, x + .030, .026 + q * .022, -.053); box('gold', .003, .012, .003, x - .036, .026 + q * .022, -.053); } blob(x, 0, .095); }); }
    else if (pk === 4) { turn('gold', [[.080, 0], [.082, .005], [.064, .009], [.062, .028], [.050, .055], [.026, .071], [0, .075]], xl, 0, 0, 30); box('glaze', .011, .008, .105, xl, .072, 0, 0, 0, 0); blob(xl, 0, .11); ['red', 'heri', 'glaze', 'sea', 'cedar'].forEach(function (k, q) { box(k, .118, .012, .082, xr + (q % 2) * .004, .007 + q * .0128, 0, 0, q * .09 - .15); }); blob(xr, 0, .1); }
    else if (pk === 5) { box('red', .066, .066, .066, xl - .037, .033, 0, 0, .10); box('sea', .066, .066, .066, xl + .037, .033, .004, 0, -.14); box('gold', .066, .066, .066, xl + .002, .099, .002, 0, .48); [[xl - .037, .033, .10], [xl + .037, .033, -.14], [xl + .002, .099, .48]].forEach(function (q, k) { ring('glaze', .034, .005, q[0] - Math.sin(q[2]) * .034, q[1], -Math.cos(q[2]) * .034 + .002, Math.PI / 2, q[2], 0); }); blob(xl, 0, .11); turn('red', [[0, 0], [.026, 0], [.029, .006], [.024, .040], [.019, .066], [0, .068]], xr - .035, 0, 0, 24); ring('gold', .050, .004, xr - .035, .034, 0); put('glaze', BAB.MeshBuilder.CreateSphere('s', { diameter:.050, segments:16 }, scene), xr - .035, .088, 0); turn('ink', [[.0258, .0], [.022, .014], [.012, .024], [0, .027]], xr - .035, .092, .002, 20); blob(xr - .035, 0, .055); ball(xr + .045, .034, .068, 'heri', 'gold'); }
    else if (pk === 6) { for (var q3 = 0; q3 < 7; q3++) box('glaze', .118, .005, .152, xl, .003 + q3 * .0056, 0, 0, q3 % 2 ? .10 : -.05); box('red', .122, .004, .018, xl, .043, .03, 0, .02); blob(xl, 0, .12); turn('red', [[0, 0], [.015, 0], [.016, .02], [.011, .052], [.015, .066], [.011, .078], [0, .080]], xr, .012, 0, 22); box('ink', .085, .012, .06, xr, .006, 0); blob(xr, 0, .07); }
    else if (pk === 7) { vase(xl, 'sea'); laptop(xr, .28); }
    else if (pk === 8) { var gy = .066; put('gold', BAB.MeshBuilder.CreateCylinder('c', { diameter:.088, height:.018, tessellation:36 }, scene), xl, gy, 0, Math.PI / 2 - .12, 0, 0); for (var q8 = 0; q8 < 12; q8++) { var ga = q8 * Math.PI / 6; box('gold', .013, .022, .018, xl + Math.cos(ga) * .050, gy + Math.sin(ga) * .050, Math.sin(ga) * .006, .12, 0, ga - Math.PI / 2); } ring('dark', .044, .008, xl, gy, -.010, Math.PI / 2 - .12, 0, 0); put('dark', BAB.MeshBuilder.CreateCylinder('c', { diameter:.020, height:.030, tessellation:20 }, scene), xl, gy, -.002, Math.PI / 2 - .12, 0, 0); box('dark', .085, .012, .05, xl, .006, .004); blob(xl, 0, .08); laptop(xr, -.28); }
    else if (pk === 9) { [-1, 1].forEach(function (q) { box('dark', .010, .030, .05, xl + q * .055, .015, 0); }); put('glaze', BAB.MeshBuilder.CreateCylinder('c', { diameter:.046, height:.150, tessellation:26 }, scene), xl, .050, 0, 0, 0, Math.PI / 2); [-1, 1].forEach(function (q) { turn('gold', [[0, 0], [.017, 0], [.019, .008], [.010, .016], [.012, .024], [0, .028]], xl + q * .075, .050, 0, 20, 0, q > 0 ? -Math.PI / 2 : Math.PI / 2); }); ring('red', .049, .007, xl, .050, 0, 0, 0, Math.PI / 2); blob(xl, 0, .11); put('gold', BAB.MeshBuilder.CreateCylinder('c', { diameter:.084, height:.010, tessellation:36 }, scene), xr, .112, 0, Math.PI / 2 - .1, 0, 0); ring('gold', .084, .008, xr, .112, -.004, Math.PI / 2 - .1, 0, 0); ring('red', .046, .005, xr, .112, -.007, Math.PI / 2 - .1, 0, 0); box('red', .024, .062, .004, xr - .014, .050, .006, .1, 0, -.18); box('red', .024, .062, .004, xr + .014, .050, .006, .1, 0, .18); box('dark', .10, .014, .05, xr, .007, .006); box('dark', .012, .10, .010, xr, .058, .016); blob(xr, 0, .085); }
    else if (pk === 10) { box('glaze', .150, .095, .006, xl, .054, .01, .28, .1); box('red', .150, .004, .004, xl, .098, .021, .28, .1); put('red', BAB.MeshBuilder.CreateCylinder('c', { diameter:.026, height:.006, tessellation:22 }, scene), xl, .054, .003, Math.PI / 2 + .28, 0, 0); blob(xl, .01, .1); turn('ink', [[0, 0], [.036, 0], [.038, .012], [.030, .014], [.026, .007], [0, .006]], xr, 0, 0, 24); box('cedar', .007, .105, .007, xr + .012, .050, .004, 0, 0, -.42); turn('sea', [[0, 0], [.018, 0], [.020, .050], [.016, .050], [.014, .004]], xr - .055, 0, .01, 22); blob(xr - .01, 0, .09); }
    ROOMS[id].occ.unshift([xl, F + .055, z, .056], [xr, F + (pk === 1 ? .06 : .045), z, .052]); 
    if (pk !== 3) cushion(xr + (pk === 9 ? .16 : .15) * (xr > xl ? -1 : 1), .09, pk % 2 ? 'heri' : 'red');
    Object.keys(P).forEach(function (k) { if (k !== 'blob' && k !== 'screen') P[k].forEach(function (m) { if (!/^[lst]$/.test(m.name)) G.fitUV(m); }); var m = P[k].length > 1 ? BAB.Mesh.MergeMeshes(P[k], true, true) : P[k][0]; m.name = 'nin'; m.material = k === 'blob' ? blobMat() : k === 'screen' ? screenMat() : M[k]; m.parent = root; m.isPickable = false; if (k !== 'blob' && k !== 'screen') m.receiveShadows = true; out.push(m); });
    out.forEach(function (m) { m.nkIn = m.nkFine = 1; }); ROOMS[id].list = ROOMS[id].list.concat(out);
  };
  G.room = function (id, cx, w, zf, root, D, H, F, board) {
    var occ = [], M = inMats(), out = [], big = [], bigD = [], mats = [], B = { cedar:new Buf(), dark:new Buf(), heri:new Buf(), gold:new Buf(), red:new Buf(), ink:new Buf(), glaze:new Buf() }, top = F + H, R = rng(17 + id * 29), side = id % 2 ? 1 : -1;
    function bar(k, sx, sy, sz, x, y, z, ry){ B[k].box(sx, sy, sz, [cx + x, y, zf + z], ry || 0); }
    function slab(list, sx, sy, sz, x, y, z, rep){ var b = BAB.MeshBuilder.CreateBox('s', { width:sx, height:sy, depth:sz }, scene); b.position.set(cx + x, y, zf + z); b.nkRep = rep || 2.2; list.push(b); return b; }
    function tier(list, mat){ if (!list.length) return; list.forEach(G.fitUV); var m = list.length > 1 ? BAB.Mesh.MergeMeshes(list, true) : list[0]; m.name = 'nin'; m.material = mat; m.parent = root; m.isPickable = false; out.push(m); }
    /* floor: separate mats with cloth borders, laid between timber sills */
    var nM = Math.max(3, Math.round(w / .43)), mw = (w - .03) / nM, d0 = .474, d1 = D - .012;
    for (var i = 0; i < nM; i++) { var x = -w / 2 + .015 + mw * (i + .5); slab(mats, mw - .004, .014, d1 - d0, x, F + .007, (d0 + d1) / 2, i % 2 ? 3 : 3.4); [-1, 1].forEach(function (s) { bar('heri', .017, .0156, d1 - d0 - .002, x + s * (mw / 2 - .0105), F + .0076, (d0 + d1) / 2); }); }
    /* a narrow garden pool between the sill and the mats: stone rim, pebble bed, a row of real roof tiles as edging, moss, a bamboo spout */
    var st = [], P0 = .236, P1 = .448, zc = (P0 + P1) / 2, pk0 = []; for (var q1 = 0; q1 < 4; q1++) slab(pk0, w, .020, .0555, 0, F - .001, .034 + q1 * .0570 + .008); tier(pk0, M.cedar); /* old floorboards to stand on, in front of the water */ slab(st, w, .018, .016, 0, F + .006, P0 - .001, 2.4); slab(st, w, .062, .010, 0, F - .024, P0 + .003, 2.4); slab(st, w, .062, .012, 0, F - .024, P1 + .002, 2.4); [-1, 1].forEach(function (q) { slab(st, .020, .070, P1 - P0, q * (w / 2 - .011), F - .022, zc, 2.4); });
    var pb = []; slab(pb, w, .006, P1 - P0, 0, F - .052, zc, 2.6); tier(pb, M.peb); out[out.length - 1].nkBed = 1;
    var tl = new Buf(), nT = Math.round(w / .0245); for (var q0 = 0; q0 < nT; q0++) { var kc = .74 + R() * .45; tl.add([.0112, 0, 0], [0, .0118, 0], [0, 0, .030], [cx - w / 2 + (q0 + .5) * w / nT, F + .006, zf + P1 + .010], [kc, kc, kc * 1.04]); } var tr = plant(tileMesh('nin'), tl, M.tile, root); if (tr) out.push(tr);
    var rk = []; [[-.46, .012, .030], [-.40, -.006, .019], [.455, .008, .027], [.40, -.012, .016], [.485, -.03, .020]].forEach(function (q, k) { var m = BAB.MeshBuilder.CreateIcoSphere('s', { radius:1, subdivisions:5, flat:false }, scene), v = m.getVerticesData('position'); for (var z9 = 0; z9 < v.length; z9 += 3) { var f9 = 1 + .16 * Math.sin(v[z9] * 3.1 + k) * Math.cos(v[z9 + 2] * 2.7 + k * 2) + .07 * Math.sin(v[z9 + 1] * 7 + k); v[z9] *= q[2] * f9 * 1.25; v[z9 + 1] *= q[2] * f9 * .72; v[z9 + 2] *= q[2] * f9; } m.setVerticesData('position', v); var nn = []; BAB.VertexData.ComputeNormals(v, m.getIndices(), nn); m.setVerticesData('normal', nn); m.position.set(cx + q[0] * w, F - .006, zf + zc + q[1]); m.nkRep = 4; (k % 2 ? rk : st).push(m); }); tier(st, M.stone); tier(rk, M.moss); out[out.length - 1].nkBed = 1;
    var bs = -side, bxp = cx + bs * (w * .5 - .055), bam = [[0, .072, 0, .0085, .150, 0], [-bs * .036, .118, -.004, .0062, .098, bs * 1.75]].map(function (q) { var c = BAB.MeshBuilder.CreateCylinder('c', { diameter:q[3] * 2, height:q[4], tessellation:14 }, scene); c.position.set(bxp + q[0], F + q[1], zf + zc + .02 + q[2]); c.rotation.z = q[5]; c.nkRep = 3; return c; }); [[0, .03], [0, .085], [0, .146]].forEach(function (q) { var c = BAB.MeshBuilder.CreateTorus('t', { diameter:.0175, thickness:.0028, tessellation:16 }, scene); c.position.set(bxp, F + q[1], zf + zc + .02); bam.push(c); }); tier(bam, M.bam); var fall = BAB.MeshBuilder.CreateCylinder('c', { diameterTop:.0036, diameterBottom:.0020, height:.108, tessellation:8 }, scene), dropX = bxp - bs * .0865; fall.position.set(dropX, F + .053, zf + zc + .016); fall.nkRep = 2; tier([fall], M.water);
    var fp = new Buf(); for (q0 = 0; q0 < Math.round(26 * w); q0++) { var wet = q0 % 5 < 2, a9 = R() * 6.283, s9 = .0062 + R() * .0036; fp.add([Math.cos(a9) * s9, 0, -Math.sin(a9) * s9], [0, s9, 0], [Math.sin(a9) * s9, 0, Math.cos(a9) * s9], [cx + (R() - .5) * (w - .08), wet ? F + .0015 : F + .0162, zf + (wet ? P0 + .02 + R() * (P1 - P0 - .04) : P1 + .05 + R() * (D - P1 - .1))]); } var fpm = plant(raw('nin', [0, 0, -1, -.62, .12, .1, 0, .02, .9, .62, .12, .1], [0, 1, 2, 0, 2, 3], [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), fp, M.petal, root); if (fpm) out.push(fpm);
    slab(big, w, .02, .07, 0, F + .008, .037); bar('dark', w, .003, .007, 0, F + .0185, .028); bar('dark', w, .003, .007, 0, F + .0185, .05);
    /* ceiling: a grid of beams with boards set back inside it */
    var nx = Math.max(6, Math.round(w / .17)), nz = 5; for (i = 0; i <= nx; i++) bar('dark', .013, .022, D, -w / 2 + i * w / nx, top - .010, D / 2); for (i = 0; i <= nz; i++) bar('dark', w, .017, .013, 0, top - .008, .01 + i * (D - .02) / nz);
    slab(bigD, w, .04, .03, 0, top - .03, D - .012); [-1, 1].forEach(function (s) { slab(bigD, .02, .04, D, s * (w / 2 - .012), top - .03, D / 2); });
    /* side walls: paper screens in a timber frame, solid boards below */
    [-1, 1].forEach(function (s) {
      var X = s * (w / 2 - .014), yb = F + .2, yt = top - .05; slab(big, .012, .2, D - .05, X, F + .1, D / 2, 2.6); bar('dark', .02, .018, D - .03, X - s * .003, yb, D / 2); bar('dark', .02, .014, D - .03, X - s * .003, F + .024, D / 2);
      [.02, D * .5, D - .02].forEach(function (z) { bar('dark', .022, H - .03, .022, X - s * .002, F + H / 2 - .01, z); });
      for (i = 1; i < 10; i++) if (i !== 5) bar('cedar', .007, yt - yb, .0058, X - s * .002, (yb + yt) / 2, .02 + i * (D - .04) / 10); for (i = 1; i < 6; i++) bar('cedar', .006, .0058, D - .04, X - s * .002, yb + i * (yt - yb) / 6, D / 2);
      for (i = 1; i < 6; i++) bar('dark', .005, .17, .004, X - s * .008, F + .11, i * D / 6); /* battens on the boards */
      bar('gold', .006, .03, .012, X - s * .012, F + .36, D * .5 - .02); bar('gold', .006, .03, .012, X - s * .012, F + .36, D * .5 + .02);
    });
    /* back wall: posts beside the board, a rail, then shelves on one side and a floor lamp on the other */
    var bx = board / 2 + .035, mx = w / 2 - bx, zb = D - .03; [-1, 1].forEach(function (s) { slab(bigD, .028, H, .028, s * bx, F + H / 2, zb); if (mx > .7) slab(bigD, .024, H, .024, s * (bx + mx * .52), F + H / 2, zb); });
    bar('dark', w, .02, .016, 0, F + .035, D - .008); [-1, 1].forEach(function (s) { bar('dark', mx, .024, .018, s * (bx + mx / 2), top - .13, D - .009); for (i = 0; i < Math.round(mx / .045); i++) bar('cedar', .006, .075, .008, s * (bx + .02 + i * .045), top - .085, D - .007); });
    var sw = Math.min(.34, mx - .05), lamp;
    if (sw > .12) {
      var sx = side * (bx + mx - sw / 2 - .02), dz = .13, sz = D - dz / 2 - .012; slab(bigD, sw, .012, dz, sx, F + .27, sz, 3); slab(bigD, sw * .56, .012, dz, sx - side * sw * .2, F + .41, sz, 3); bar('dark', .010, .14, dz * .9, sx + side * sw * .06, F + .34, sz); slab(big, sw, .1, dz, sx, F + .06, sz, 3); bar('dark', .004, .09, .004, sx, F + .06, sz - dz / 2 - .002); [-1, 1].forEach(function (q) { bar('gold', .010, .010, .006, sx + q * .02, F + .065, sz - dz / 2 - .003); });
      var col = ['red', 'ink', 'cedar', 'heri', 'glaze'], x0 = sx - side * sw * .42; for (i = 0; i < 6; i++) { var bh = .055 + R() * .035, bwid = .010 + R() * .008; bar(col[Math.floor(R() * 5)], bwid, bh, .06, x0 + side * i * .0175, F + .276 + bh / 2, sz + .01); }
      out.push(lathe([[0, 0], [.022, 0], [.03, .012], [.034, .03], [.030, .03], [.024, .012], [0, .006]], M.sea, cx + sx + side * sw * .3, F + .276, zf + sz, root)); out.push(lathe([[0, 0], [.018, 0], [.02, .004], [.02, .036], [.022, .038], [.022, .046], [.006, .052], [0, .054]], M.red, cx + sx - side * sw * .28, F + .416, zf + sz, root));
      var vx = cx + sx - side * sw * .06, vy = F + .11, vz = zf + sz - .005; out.push(lathe([[0, 0], [.02, 0], [.034, .022], [.037, .045], [.026, .078], [.011, .095], [.014, .108], [.010, .108], [.007, .095], [0, .09]], id % 3 ? M.glaze : M.sea, vx + side * sw * .16, vy, vz, root));
    }
    if (!(sw > .12)) { var tx9 = cx + side * (w / 2 - .095), tz9 = zf + D - .088; out.push(lathe([[0, 0], [.040, 0], [.052, .020], [.056, .058], [.062, .064], [.060, .070], [.052, .066], [.049, .054], [0, .054]], M.sea, tx9, F + .014, tz9, root, 28)); out.push(lathe([[0, .056], [.049, .055]], M.moss, tx9, F + .016, tz9, root, 18)); G.sprig('tree', tx9, F + .068, tz9, root).forEach(function (m) { if (m) out.push(m); }); occ.push([tx9, F + .05, tz9, .055]); }
    /* floor lamp: a paper shade in a small timber frame */
    var lx = -side * (w / 2 - Math.max(.085, Math.min(.16, mx * .5))), lz = D - .15, lh = .23, r = .043; lamp = [cx + lx, F + .15, zf + lz]; [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (q) { bar('dark', .007, lh + .035, .007, lx + q[0] * r, F + .014 + (lh + .035) / 2, lz + q[1] * r); }); [.05, .13, .215, .255].forEach(function (y) { bar('dark', 2 * r, .006, .006, lx, F + y, lz - r); bar('dark', 2 * r, .006, .006, lx, F + y, lz + r); bar('dark', .006, .006, 2 * r, lx - r, F + y, lz); bar('dark', .006, .006, 2 * r, lx + r, F + y, lz); }); bar('dark', 2 * r + .02, .01, 2 * r + .02, lx, F + .019, lz);
    var sh = BAB.MeshBuilder.CreateBox('nin', { width:2 * r - .006, height:.16, depth:2 * r - .006 }, scene); sh.position.set(cx + lx, F + .135, zf + lz); sh.material = M.shade; sh.parent = root; sh.isPickable = false; out.push(sh);
    tier(big, M.cedar); tier(bigD, M.dark); tier(mats, M.mat);
    Object.keys(B).forEach(function (k) { if (!B[k].m.length) return; var m = plant(BAB.MeshBuilder.CreateBox('nin', { size:1 }, scene), B[k], M[k], root); if (m) out.push(m); });
    out.forEach(function (m) { m.nkIn = 1; m.receiveShadows = true; if (m !== sh && m.material !== M.cedar && m.material !== M.dark && m.material !== M.mat) m.nkFine = 1; }); ROOMS[id] = { list:out, occ:occ, w:w }; lamp.pool = [cx, F, zf + zc, w - .042, P1 - P0 - .012, dropX, zf + zc + .016]; return lamp;
  };

  /* ---------- 7 trees by space colonisation ----------
     points are scattered where the crown should be; each one pulls the nearest twig
     toward it and vanishes when reached. The branches that result are the tree. */
  function growTree(seed, spec){
    var R = rng(seed), pts = [], N = [], i, k;
    while (pts.length < spec.points) { var c = spec.crown[Math.floor(R() * spec.crown.length)], a = R() * 6.283, z = R() * 2 - 1, r = Math.pow(R(), .42), q = Math.sqrt(1 - z * z); pts.push({ p:[c[0] + Math.cos(a) * q * r * c[3], c[1] + z * r * c[4], c[2] + Math.sin(a) * q * r * c[3]], n:-1, d:1e9 }); }
    function node(p, par){ N.push({ p:p, par:par, kids:0, r:0, g:[0, 0, 0], c:0 }); if (par >= 0) N[par].kids++; var id = N.length - 1; for (var m = 0; m < pts.length; m++) { var d = len(sub(pts[m].p, p)); if (d < pts[m].d) { pts[m].d = d; pts[m].n = id; } } return id; }
    var D = spec.step, id = -1, p = [0, 0, 0], dir = nrm(spec.lean); for (i = 0; i < spec.trunk; i++) { id = node(p.slice(), id); dir = nrm([dir[0] + (R() - .5) * .5, dir[1] + .12, dir[2] + (R() - .5) * .5]); p = addv(p, mul(dir, D)); }
    for (var it = 0; it < 120 && pts.length; it++) {
      var act = [], m; for (k = 0; k < pts.length; k++) if (pts[k].d < spec.reach) { m = N[pts[k].n]; if (!m.c) act.push(pts[k].n); m.g = addv(m.g, nrm(sub(pts[k].p, m.p))); m.c++; }
      if (!act.length) { if (it > 40) break; dir = nrm([dir[0], dir[1] + .2, dir[2]]); p = addv(N[id].p, mul(dir, D)); id = node(p, id); continue; }
      act.forEach(function (q2) { var m2 = N[q2], g = nrm(addv(nrm(m2.g), [(R() - .5) * .35, (R() - .5) * .35 - .02, (R() - .5) * .35])); m2.g = [0, 0, 0]; m2.c = 0; if (m2.kids < 4) node(addv(m2.p, mul(g, D)), q2); });
      pts = pts.filter(function (s) { return s.d > spec.kill; });
    }
    for (i = N.length - 1; i >= 0; i--) { var n = N[i]; if (!n.kids) n.r = Math.pow(spec.tip, 2.35); else n.r += 0; if (n.par >= 0) N[n.par].r += n.r; } N.forEach(function (n2) { n2.r = Math.pow(n2.r, 1 / 2.35); });
    /* tapered tubes: a twig that continues its parent shares the parent's ring, so there are no gaps at the bends */
    var pos = [], ind = [], nor = [], uv = [];
    N.forEach(function (n4, q4) { n4.main = -1; if (n4.par >= 0) { var pr = N[n4.par]; if (pr.main < 0 || N[pr.main].r < n4.r) pr.main = q4; } });
    N.forEach(function (n5) { var a5 = n5.par >= 0 ? nrm(sub(n5.p, N[n5.par].p)) : [0, 1, 0], b5 = n5.main >= 0 ? nrm(sub(N[n5.main].p, n5.p)) : a5, Z = nrm(addv(a5, b5)), X = n5.par >= 0 ? N[n5.par].X : [1, 0, 0]; var dt = X[0] * Z[0] + X[1] * Z[1] + X[2] * Z[2]; n5.X = nrm(sub(X, mul(Z, dt))); n5.Y = cross(Z, n5.X); });
    for (i = 1; i < N.length; i++) { var B = N[i], A = N[B.par]; if (B.r < spec.tip * 1.02 && !HI && i % 2) continue; var S = B.r > .09 ? 9 : B.r > .035 ? 6 : 4, base = pos.length / 3, ra = A.main === i ? A.r : Math.min(A.r, B.r * 1.25);
      for (var e = 0; e < 2; e++) for (k = 0; k <= S; k++) { var an = k / S * 6.283, src = e ? B : A, nn = addv(mul(src.X, Math.cos(an)), mul(src.Y, Math.sin(an))), rr = e ? B.r : ra; if ((e ? i : B.par) < 2) rr *= 1.45 - .2 * (e ? i : B.par); pos.push(src.p[0] + nn[0] * rr, src.p[1] + nn[1] * rr, src.p[2] + nn[2] * rr); nor.push(nn[0], nn[1], nn[2]); uv.push(k / S, (i + e) * .35); }
      for (k = 0; k < S; k++) { var b0 = base + k; ind.push(b0, b0 + 1, b0 + S + 1, b0 + 1, b0 + S + 2, b0 + S + 1); } }
    var tips = N.filter(function (n3) { return n3.r < spec.tip * 2.3 && n3.p[1] > spec.crown[0][1] * .45; });
    return { pos:pos, ind:ind, nor:nor, uv:uv, tips:tips, R:R, seg:N.filter(function (n6) { return n6.par >= 0; }).map(function (n6) { var a6 = N[n6.par].p; return [a6[0], a6[1], n6.p[0], n6.p[1], n6.r]; }) };
  }
  function blossomMesh(n, far){ /* a sprig: five petalled flowers turned different ways, trees that stand far away use simpler petals */
    var pos = [], ind = [], nor = [], col = [], R = rng(9), F = far || !HI ? 5 : 7;
    for (var f = 0; f < F; f++) { var th = R() * 6.283, z = R() * 1.7 - .7, q = Math.sqrt(Math.max(0, 1 - z * z)), Z = nrm([Math.cos(th) * q, z, Math.sin(th) * q]), C = mul(Z, .5 + R() * .45), X = nrm(cross(Math.abs(Z[1]) > .9 ? [1, 0, 0] : [0, 1, 0], Z)), Y = cross(Z, X), s = .42 + R() * .16;
      for (var k = 0; k < 5; k++) { var a = k * 1.2566 + f, w = .56, b = pos.length / 3; function pt(an, r, up, sh){ var v = addv(C, addv(addv(mul(X, Math.cos(an) * r * s), mul(Y, Math.sin(an) * r * s)), mul(Z, up * s))); pos.push(v[0], v[1], v[2]); var N2 = nrm(addv(mul(Z, .75), mul(nrm(v), .7))); nor.push(N2[0], N2[1], N2[2]); col.push(sh, sh * (sh < .9 ? .62 : 1), sh * (sh < .9 ? .72 : 1), 1); }
        if (far) { pt(a, .0, 0, .8); pt(a - w * .86, .95, .18, 1.02); pt(a + w * .86, .95, .18, 1); ind.push(b, b + 1, b + 2); } else { pt(a, .02, 0, .72); pt(a - w, .72, .16, 1); pt(a, .98, .2, 1.04); pt(a + w, .72, .16, 1); ind.push(b, b + 1, b + 2, b, b + 2, b + 3); } } }
    return raw(n, pos, ind, nor, null, col);
  }
  var LEAFC = { spring:[lin('#FFC2D1'), lin('#F48FB1')], autumn:[lin('#E2622A'), lin('#C2281E')], winter:[lin('#F4F7FC'), lin('#DCE6F2')] };
  var leafM = [], leafGoal = LEAFC.spring, treesFar, treesPath = new BAB.TransformNode('nkpathtrees', scene), fallen = [], sprigs = [], WATERY = 0;
  G.plantTrees = function (GY, waterY) {
    WATERY = waterY; var bark = pbr('nkbark', 'bark', { wx:'out', k:.7, snow:.9 }); bark.albedoColor = lin('#5B4640'); G.bark = bark;
    [0, 1].forEach(function (i) { var m = pbr('nkleaf' + i, null, { wx:'leaf', rough:.72 }); m.albedoColor = leafGoal[i].clone(); m.backFaceCulling = false; m.twoSidedLighting = true; m.metallic = 0; m.roughness = .7; m.specularIntensity = .4; translucent(m, .62, '#FFD0DA'); leafM.push(m); });
    var K = HI ? 1 : .62, specs = [
      { points:Math.round(430 * K), crown:[[.5, 3.9, .1, 2.3, 1.25], [-1.5, 3.3, .6, 1.5, .9], [1.9, 3.1, -.7, 1.5, .8]], step:.17, reach:1.9, kill:.36, trunk:7, lean:[.25, 1, .1], tip:.0115 },
      { points:Math.round(360 * K), crown:[[-.4, 4.4, 0, 1.9, 1.3], [1.2, 3.5, .5, 1.5, .8], [-1.7, 3.2, -.4, 1.3, .7]], step:.17, reach:1.9, kill:.36, trunk:8, lean:[-.22, 1, .12], tip:.0115 }];
    /* where they stand: [x, z, turn, size, along the path only] */
    var spots = [[[-9.9, 3.2, .3, 1.05], [10.6, 6.5, 2.2, 1.12], [-15.5, 10.5, 4, 1.25], [4.9, -19.4, 1.2, .98, 1], [-4.7, -26.5, 4.4, 1.02, 1]], [[9.7, .6, 1.4, .98], [-12.6, -3.2, 5.2, .9], [15.8, 13, 3.3, 1.3], [-4.5, -17.6, .6, .96, 1], [4.8, -28.5, 3.1, 1.04, 1]]];
    if (phone) { spots[0][0] = [-4.6, 8.6, .3, 1.15]; spots[1][0] = [4.9, 9.6, 1.4, 1.1]; spots[0][3][0] = 3.5; spots[1][3][0] = -3.4; } /* a tall narrow screen sees less to the sides */
    specs.forEach(function (sp, i) {
      var T = growTree(71 + i * 40, sp), PER = HI ? [TOP ? 1500 : 1150, TOP ? 1500 : 1000] : [560, 420];
      [0, 1].forEach(function (path) {
        var per = PER[path], tb = new Buf(), bb = new Buf(), use = spots[i].filter(function (s) { return !!s[4] === !!path; }); if (!HI) use = use.slice(0, 2);
        use.forEach(function (s) { var c = Math.cos(s[2]) * s[3], q = Math.sin(s[2]) * s[3]; tb.add([c, 0, -q], [0, s[3], 0], [q, 0, c], [s[0], GY - .06, s[1]]); });
        var R = rng(5 + i * 9), nT = T.tips.length; for (var k = 0; k < per; k++) use.forEach(function (s) { var c = Math.cos(s[2]) * s[3], q = Math.sin(s[2]) * s[3]; /* tree by tree in turn, so drawing fewer thins every tree evenly */
          var tp = T.tips[Math.floor(R() * nT)].p, j = .16, x = tp[0] + (R() - .5) * j, y = tp[1] + (R() - .5) * j, z = tp[2] + (R() - .5) * j, r = (.085 + R() * .075) * s[3] * (TOP ? 1 : HI ? 1.16 : 1.5), a = R() * 6.283, b = R() * 1.4 - .7, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), g = .84 + R() * .26; bb.add([ca * r, 0, -sa * r], [sa * sb * r, cb * r, ca * sb * r], [sa * cb * r, -sb * r, ca * cb * r], [s[0] + (x * c + z * q), GY - .06 + y * s[3], s[1] + (-x * q + z * c)], [g, g, g]); });
        var tm = plant(raw('nktrunk', T.pos, T.ind, T.nor, T.uv), tb, bark, path ? treesPath : null), bm = plant(blossomMesh('nkbl' + i + path, !path), bb, leafM[i], path ? treesPath : null); cast(tm); cast(bm);
        if (bm) sprigs.push([bm, bm.thinInstanceCount]);
      });
    });
    treesPath.setEnabled(false);
    /* petals that already landed: some on the ground, some riding on the pond */
    var pm = pbr('nkpet', null, { wx:'leaf' }); pm.albedoColor = leafGoal[0].clone(); pm.metallic = 0; pm.roughness = .8; pm.backFaceCulling = false; leafM.push(pm);
    function petal(n){ return raw(n, [0, 0, -1, -.62, .12, .1, 0, .02, .9, .62, .12, .1], [0, 1, 2, 0, 2, 3], [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]); }
    var gr = new Buf(), wa = new Buf(), R2 = rng(44); function lay(b, x, y, z, s){ var a = R2() * 6.283, g = .85 + R2() * .3; b.add([Math.cos(a) * s, 0, -Math.sin(a) * s], [0, s, 0], [Math.sin(a) * s, 0, Math.cos(a) * s], [x, y, z], [g, g, g]); }
    spots[0].concat(spots[1]).forEach(function (s) { for (var k = 0; k < (HI ? 170 : 60); k++) { var a = R2() * 6.283, r = Math.pow(R2(), .7) * 3.9, x = s[0] + Math.cos(a) * r, z = s[1] + Math.sin(a) * r; if (Math.hypot(x, z) < PR + .35) continue; lay(gr, x, GY - .012, z, .035 + R2() * .02); } });
    for (var k = 0; k < (HI ? 260 : 90); k++) { var a = R2() * 6.283, r = 4.6 + Math.pow(R2(), .6) * (PR - 5); lay(wa, Math.cos(a) * r, 0, Math.sin(a) * r, .04 + R2() * .025); }
    fallen.push(plant(petal('nkpg'), gr, pm)); G.receive(fallen[0]); var fw = plant(petal('nkpw'), wa, pm); fw.position.y = waterY + .012; fallen.push(fw);
  };

  /* ---------- 8 pond ---------- */
  var PR = 8.3, water, waterM, mirror, refr, koi = [], bed, DEEP = .62;
  G.PR = PR;
  Store.nkwaterVertexShader = 'precision highp float; attribute vec3 position; uniform mat4 world; uniform mat4 viewProjection; varying vec3 vP; varying vec4 vC; void main(void){ vec4 w = world * vec4(position, 1.); vP = w.xyz; vC = viewProjection * w; gl_Position = vC; }';
  Store.nkwaterFragmentShader = ['precision highp float; varying vec3 vP; varying vec4 vC; uniform vec3 eye, sunD, sunC, cf, cz, ch; uniform float time, ngt, deep, R, amb; uniform sampler2D refrS; uniform sampler2D mirS; uniform sampler2D nkN;', CAUSTIC, ACES,
    'void main(void){ vec2 p = vP.xz; float t = time, dist = length(eye - vP); vec2 g = (texture2D(nkN, p * .021 + vec2(t * .0046, t * .0027)).ba * 2. - 1.) + .7 * (texture2D(nkN, p * .049 - vec2(t * .0060, -t * .0039)).ba * 2. - 1.) + .35 * (texture2D(nkN, p * .115 + vec2(-t * .009, t * .008)).ba * 2. - 1.); float calm = 1. / (1. + dist * .06); vec3 n = normalize(vec3(-g.x * .13 * calm, 1., -g.y * .13 * calm));',
    ' vec3 v = normalize(eye - vP); float nv = clamp(dot(n, v), 0.02, 1.); float fr = .02 + .98 * pow(1. - nv, 5.); vec2 uv = vC.xy / vC.w * .5 + .5;',
    /* look down through the surface: bend the ray (Snell, 1.33), find where it lands on the bed */
    ' vec3 rd = refract(-v, n, 1. / 1.33); float path = deep / max(.18, -rd.y); vec3 hit = vP + rd * path; vec2 ruv = clamp(uv + n.xz * vec2(.24, .24) * (.5 + .5 * min(1., deep)), .002, .998); vec3 under = pow(texture2D(refrS, ruv).rgb, vec3(2.2));',
    ' float ca = caustic(hit.xz * 1.7, time) ; under *= 1. + ca * .7 * (1. - .85 * ngt); vec3 absb = exp(-path * vec3(.62, .20, .22)); vec3 deepC = mix(vec3(.012, .082, .084), vec3(.012, .030, .060), ngt); vec3 body = under * 1.35 * absb + deepC * (1. - absb.g) * (1.2 + amb);',
    ' vec3 r = reflect(-v, n); vec3 ref; { vec2 muv = clamp(vec2(uv.x, uv.y) + n.xz * vec2(.16, .3), .002, .998); vec3 m = pow(texture2D(mirS, muv).rgb, vec3(2.2)); ref = m; }',
    ' vec3 c = mix(body, ref, clamp(fr * 1.1 + .085 + .16 * ngt, 0., 1.)); vec3 hv = normalize(v + sunD); float sp = pow(max(dot(n, hv), 0.), 420.); c += sunC * sp * 1.6;',
    ' float edge = smoothstep(R, R - .55, length(p)); c = mix(c * vec3(.62, .6, .52), c, edge);',
    ' gl_FragColor = vec4(toG(aces(c * 1.05)), 1.); }'].join('\n');
  function koiMesh(i){ /* a lofted body with fins; the spine is bent every frame so it really swims */
    var S = 15, K = 8, pos = [], uv = [], ind = [], s, k; function wid(t){ return .098 * Math.pow(Math.sin(Math.PI * Math.min(1, .10 + t * .93)), .8) * (1 - .55 * t) + .006; }
    for (s = 0; s <= S; s++) for (k = 0; k <= K; k++) { var t = s / S, a = k / K * 6.283, w = wid(t); pos.push(.42 - t * .74, Math.cos(a) * w * 1.05, Math.sin(a) * w); uv.push(t, Math.abs(Math.cos(a / 2))); }
    for (s = 0; s < S; s++) for (k = 0; k < K; k++) { var b = s * (K + 1) + k; ind.push(b, b + 1, b + K + 1, b + 1, b + K + 2, b + K + 1); }
    function fin(p){ var b2 = pos.length / 3; p.forEach(function (q) { pos.push(q[0], q[1], q[2]); uv.push(.97, .5); }); for (var q3 = 1; q3 < p.length - 1; q3++) ind.push(b2, b2 + q3, b2 + q3 + 1, b2, b2 + q3 + 1, b2 + q3); }
    fin([[-.30, 0, 0], [-.42, .015, .10], [-.56, 0, .13], [-.47, 0, 0], [-.56, 0, -.13], [-.42, .015, -.10]]); fin([[.18, -.01, .07], [.10, -.03, .21], [.0, -.03, .20], [.08, 0, .07]]); fin([[.18, -.01, -.07], [.10, -.03, -.21], [.0, -.03, -.20], [.08, 0, -.07]]); fin([[.12, .09, 0], [.02, .16, 0], [-.12, .13, 0], [-.10, .06, 0]]);
    var m = new BAB.Mesh('koi' + i, scene), v = new BAB.VertexData(), nor = []; BAB.VertexData.ComputeNormals(pos, ind, nor); v.positions = pos; v.indices = ind; v.normals = nor; v.uvs = uv; v.applyToMesh(m, true);
    var tx = new BAB.DynamicTexture('koit' + i, { width:256, height:128 }, scene, true), c = tx.getContext(), R = rng(21 + i * 13), pal = [['#F6F0E6', '#D8431F'], ['#F6F0E6', '#D8431F', '#1D1B20'], ['#E9A23B', '#F3C766'], ['#F6F0E6', '#1D1B20'], ['#D8431F', '#F6F0E6']][i % 5];
    c.fillStyle = pal[0]; c.fillRect(0, 0, 256, 128); for (var q = 0; q < 15; q++) { c.fillStyle = pal[1 + (q % (pal.length - 1))]; c.beginPath(); var x = 14 + R() * 205, y = 44 + R() * 90, r = 9 + R() * 23; for (var a2 = 0; a2 < 6.4; a2 += .5) c.lineTo(x + Math.cos(a2) * r * (1 + (R() - .5) * .7), y + Math.sin(a2) * r * .8 * (1 + (R() - .5) * .7)); c.fill(); }
    c.fillStyle = '#15141A'; c.beginPath(); c.arc(17, 74, 4, 0, 7); c.fill(); c.globalAlpha = .13; c.strokeStyle = '#000'; for (x = 26; x < 230; x += 6) for (y = 4; y < 128; y += 7) { c.beginPath(); c.arc(x + (y / 7 % 2) * 3, y, 4, -1.2, 1.2); c.stroke(); } tx.update(true);
    var mt = pbr('koim' + i, null, {}); mt.albedoTexture = tx; mt.metallic = 0; mt.roughness = .32; mt.backFaceCulling = false; m.material = mt; m.metadata = { base:pos.slice(), r:5.0 + i * .52, sp:(i % 2 ? -1 : 1) * (.115 + .02 * (i % 3)), ph:i * 1.9, wr:.35 + .1 * i, buf:new Float32Array(pos.length) }; m.isPickable = false; m.alwaysSelectAsActiveMesh = true; m.receiveShadows = true; return m;
  }
  G.makePond = function (waterY, GY, PAGROOT, platHalf) {
    U.a[3] = waterY; WATERY = waterY;
    var bm = pbr('nkbed', 'pebble', { wx:'in' }); bm.albedoColor = lin('#7C7463'); bed = BAB.MeshBuilder.CreateDisc('nkbedm', { radius:PR + .5, tessellation:48 }, scene); bed.rotation.x = Math.PI / 2; bed.position.y = waterY - DEEP; bed.material = bm; bed.isPickable = false; bed.receiveShadows = true;
    var u = bed.getVerticesData('position'), uv = []; for (var i = 0; i < u.length; i += 3) uv.push(u[i] * .42, u[i + 1] * .42); bed.setVerticesData('uv', uv);
    var foot = BAB.MeshBuilder.CreateBox('nkfoot', { width:platHalf * 2, height:DEEP + .1, depth:platHalf * 2 }, scene); foot.position.y = waterY - DEEP / 2 - .02; foot.material = G.stoneM; G.fitUV(foot); foot.isPickable = false;
    for (i = 0; i < (HI ? 7 : 5); i++) koi.push(koiMesh(i));
    /* boulders around the bank: two displaced stones, each used many times */
    var rk = [0, 1, 2].map(function (k) { var m = BAB.MeshBuilder.CreateIcoSphere('nkrock' + k, { radius:1, subdivisions:HI ? 5 : 3, flat:false }, scene), p = m.getVerticesData('position'), R = rng(3 + k * 5), pl = []; for (var q = 0; q < 9; q++) { var a = R() * 6.283, z = R() * 1.6 - .6, s = Math.sqrt(Math.max(0, 1 - z * z)); pl.push([Math.cos(a) * s, z, Math.sin(a) * s, .62 + R() * .3]); } for (var i2 = 0; i2 < p.length; i2 += 3) { var v = [p[i2], p[i2 + 1], p[i2 + 2]], f = 1; pl.forEach(function (c) { var d = v[0] * c[0] + v[1] * c[1] + v[2] * c[2]; if (d > c[3]) f = Math.min(f, c[3] / d + .04); }); f *= 1 + .05 * Math.sin(v[0] * 7 + k) * Math.sin(v[2] * 6 + v[1] * 5); p[i2] *= f; p[i2 + 1] *= f; p[i2 + 2] *= f; } var n = []; BAB.VertexData.ComputeNormals(p, m.getIndices(), n); m.setVerticesData('position', p); m.setVerticesData('normal', n); G.fitUV(m); return m; });
    var rb = [new Buf(), new Buf(), new Buf()], R3 = rng(808), ang = 0; while (ang < 6.283) { var sz = .16 + Math.pow(R3(), 2.4) * .4, x = Math.sin(ang), z = -Math.cos(ang); if (!(z < 0 && Math.abs(x * PR) < 1.25)) { var rr = PR + .12 + (R3() - .5) * .22, a = R3() * 6.283, h = sz * (.5 + R3() * .35), kc = .42 + R3() * .4; rb[Math.floor(R3() * 3)].add([Math.cos(a) * sz, 0, -Math.sin(a) * sz], [0, h, 0], [Math.sin(a) * sz * .85, 0, Math.cos(a) * sz * .85], [x * rr, waterY + h * .12, z * rr], [kc, kc, kc * .97]); } ang += (sz * 1.55) / PR; }
    var rocks = []; rk.forEach(function (m, k) { var r = plant(m, rb[k], G.stoneM); if (r) { cast(r); rocks.push(r); } });
    refr = new BAB.RenderTargetTexture('nkrefr', TOP ? 768 : HI ? 512 : 320, scene, false, true, 0, false, BAB.Texture.BILINEAR_SAMPLINGMODE, true); refr.renderList = [bed, foot].concat(koi, rocks); refr.renderParticles = false; refr.activeCamera = cam; refr.clearColor = new BAB.Color4(.05, .1, .1, 1); refr.ignoreCameraViewport = true;
    waterM = new BAB.ShaderMaterial('nkwater', scene, { vertex:'nkwater', fragment:'nkwater' }, { attributes:['position'], uniforms:['world', 'viewProjection', 'eye', 'sunD', 'sunC', 'cf', 'cz', 'ch', 'time', 'ngt', 'deep', 'R', 'amb'], samplers:['refrS', 'mirS', 'nkN'] }); waterM.setTexture('nkN', NT);
    water = BAB.MeshBuilder.CreateDisc('pond', { radius:PR, tessellation:72 }, scene); water.rotation.x = Math.PI / 2; water.position.y = waterY; water.material = waterM; water.isPickable = false; waterM.backFaceCulling = false; waterM.setTexture('refrS', refr); waterM.setFloat('deep', DEEP); waterM.setFloat('R', PR); setMirror();
    return water;
  };
  var MIRLIST = [sky]; G.reflect = function (m) { if (m) { MIRLIST.push(m); if (mirror) mirror.renderList = MIRLIST; } };
  function setMirror(){
    if (mirror) { if (mirror.getSize().width !== QS[Q].mir) mirror.resize(QS[Q].mir); return; }
    mirror = new BAB.MirrorTexture('nkmir', QS[Q].mir, scene, false, 0, BAB.Texture.BILINEAR_SAMPLINGMODE, true); mirror.mirrorPlane = new BAB.Plane(0, -1, 0, WATERY); mirror.renderList = MIRLIST; mirror.renderParticles = false; mirror.activeCamera = cam; mirror.clearColor = new BAB.Color4(.5, .4, .3, 1); waterM.setTexture('mirS', mirror);
  }
  /* ---------- the pool indoors: one sheet of water that moves to whichever room is open, with its own mirror and its own view of the bed ---------- */
  var pool = null, poolM, pRefr, pMir, small = [], shaft = null, shaftM, wasRoom = null;
  Store.nkpoolVertexShader = Store.nkwaterVertexShader;
  Store.nkpoolFragmentShader = ['precision highp float; varying vec3 vP; varying vec4 vC; uniform vec3 eye, sunD, sunC; uniform float time, ngt; uniform vec4 lamp; uniform vec2 drop; uniform sampler2D refrS; uniform sampler2D mirS; uniform sampler2D nkN;', CAUSTIC, ACES,
    'void main(void){ vec2 p = vP.xz * 7.; float t = time; vec2 g = (texture2D(nkN, p * .026 + vec2(t * .0050, t * .0031)).ba * 2. - 1.) + .7 * (texture2D(nkN, p * .061 - vec2(t * .0066, -t * .0043)).ba * 2. - 1.); vec2 dd = vP.xz - drop; float dl = length(dd) + 1e-4; g += dd / dl * sin(dl * 380. - t * 10.) * exp(-dl * 26.) * smoothstep(.0, .006, dl) * 1.6; vec3 n = normalize(vec3(-g.x * .10, 1., -g.y * .10)), v = normalize(eye - vP); float nv = clamp(dot(n, v), .02, 1.), fr = .02 + .98 * pow(1. - nv, 5.); vec2 uv = vC.xy / vC.w * .5 + .5;',
    ' vec3 rd = refract(-v, n, 1. / 1.33); float path = .34 / max(.25, -rd.y); vec2 hit = p + rd.xz * path; vec3 under = pow(texture2D(refrS, clamp(uv + n.xz * .055, .002, .998)).rgb, vec3(2.2)) * 1.25; under *= .8 + caustic(hit * 1.25, time) * mix(.95, .4, ngt); vec3 ab = exp(-path * vec3(.95, .30, .34)); vec3 body = under * ab + vec3(.010, .058, .056) * (1. - ab.g);',
    ' vec3 ref = pow(texture2D(mirS, clamp(uv + n.xz * vec2(.05, .09), .002, .998)).rgb, vec3(2.2)); vec3 c = mix(body, ref, clamp(fr * .75 + .12 + .06 * ngt, 0., .56)); vec3 ld = normalize(lamp.xyz - vP); c += vec3(1., .55, .24) * pow(max(0., dot(n, normalize(v + ld))), 260.) * lamp.w * 1.4; gl_FragColor = vec4(toG(aces(c * 1.05)), 1.); }'].join('\n');
  function silhouettes(){ /* the garden trees again, seen as shadows on the paper */
    var S = 512, t = new BAB.DynamicTexture('nksil', { width:S, height:S }, scene, true), c = t.getContext(); c.fillStyle = '#000'; c.fillRect(0, 0, S, S); c.lineCap = 'round';
    [[131, 150, .92, 1, 3], [177, 420, .72, .62, 7]].forEach(function (q) { var T = growTree(q[0], { points:150, crown:[[.2, 2.5, 0, 1.25, .75], [-1, 1.9, .2, .8, .5], [1.1, 1.8, 0, .8, .5]], step:.13, reach:1.6, kill:.27, trunk:7, lean:[.2, 1, 0], tip:.010 }), k = 165 * q[2]; c.filter = 'blur(' + q[4] * .5 + 'px)'; c.strokeStyle = c.fillStyle = 'rgba(255,255,255,' + q[3] + ')'; for (var i = 0; i < T.seg.length; i++) { var e = T.seg[i]; c.lineWidth = Math.max(1.2, e[4] * k * 2.1); c.beginPath(); c.moveTo(q[1] + e[0] * k, S - e[1] * k); c.lineTo(q[1] + e[2] * k, S - e[3] * k); c.stroke(); } c.filter = 'blur(' + q[4] + 'px)'; for (i = 0; i < 210; i++) { var tp = T.tips[Math.floor(T.R() * T.tips.length)].p; c.globalAlpha = .55; c.beginPath(); c.ellipse(q[1] + tp[0] * k + (T.R() - .5) * 14, S - tp[1] * k + (T.R() - .5) * 14, 4 + T.R() * 8, 3 + T.R() * 5, T.R() * 3, 0, 7); c.fill(); } c.globalAlpha = 1; });
    c.filter = 'none'; t.update(true); t.wrapU = t.wrapV = BAB.Texture.CLAMP_ADDRESSMODE; return t;
  }
  G.makeIndoors = function () {
    SIL = silhouettes();
    pRefr = new BAB.RenderTargetTexture('nkprefr', { width:HI ? 896 : 384, height:HI ? 504 : 384 }, scene, false, true, 0, false, BAB.Texture.BILINEAR_SAMPLINGMODE, true); pMir = new BAB.MirrorTexture('nkpmir', { width:HI ? 768 : 320, height:HI ? 432 : 320 }, scene, false, 0, BAB.Texture.BILINEAR_SAMPLINGMODE, true);
    [pRefr, pMir].forEach(function (t) { t.renderParticles = false; t.activeCamera = cam; t.ignoreCameraViewport = true; t.refreshRate = 0; t.renderList = []; t.clearColor = new BAB.Color4(.09, .07, .05, 1); cam.customRenderTargets.push(t); }); pMir.mirrorPlane = new BAB.Plane(0, -1, 0, 0);
    poolM = new BAB.ShaderMaterial('nkpool', scene, { vertex:'nkpool', fragment:'nkpool' }, { attributes:['position'], uniforms:['world', 'viewProjection', 'eye', 'sunD', 'sunC', 'time', 'ngt', 'lamp', 'drop'], samplers:['refrS', 'mirS', 'nkN'] }); poolM.setTexture('refrS', pRefr); poolM.setTexture('mirS', pMir); poolM.setTexture('nkN', NT); poolM.backFaceCulling = false;
    pool = BAB.MeshBuilder.CreatePlane('npool', { size:1 }, scene); pool.rotation.x = Math.PI / 2; pool.material = poolM; pool.isPickable = false; pool.setEnabled(false);
    for (var i = 0; i < (HI ? 4 : 3); i++) { var m = koiMesh(20 + i); m.name = 'nkoi'; m.scaling.setAll(.135); m.alwaysSelectAsActiveMesh = false; m.setEnabled(false); m.material.nkw.room = false; small.push(m); }
    /* sunbeams through the right hand screen, in four layers from front to back */
    Store.nkshaftVertexShader = Store.nkbeamVertexShader; Store.nkshaftFragmentShader = 'precision highp float; varying vec2 vU; varying vec3 vP; uniform vec4 col; uniform float time; uniform sampler2D nkN; void main(void){ float pane = abs(fract(vU.x * 5.5) - .5) * 2.; float e = smoothstep(1., .35 - .25 * vU.y, pane) * smoothstep(0., .06, vU.x) * smoothstep(1., .94, vU.x); float n = texture2D(nkN, vec2(vP.x * .45 - time * .010, vP.y * .45 + vP.z * 1.7 + time * .006)).r; gl_FragColor = vec4(col.rgb * col.a * e * (1. - .72 * vU.y) * smoothstep(.22, .72, n), 1.); }';
    shaftM = new BAB.ShaderMaterial('nkshaft', scene, { vertex:'nkshaft', fragment:'nkshaft' }, { attributes:['position', 'uv'], uniforms:['world', 'viewProjection', 'col', 'time'], samplers:['nkN'], needAlphaBlending:true }); shaftM.setTexture('nkN', NT); shaftM.alphaMode = BAB.Constants.ALPHA_ADD; shaftM.backFaceCulling = false; shaftM.disableDepthWrite = true;
    var pos = [], uv = [], ind = []; [.14, .34, .54, .74].forEach(function (z, k) { [[-.02, .74, 0, 0], [-.02, .22, 1, 0], [-.31, 0, 1, 1], [-.93, .02, 0, 1]].forEach(function (q) { pos.push(q[0], q[1], z + (q[3] ? .10 : 0)); uv.push(q[2], q[3]); }); ind.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3); });
    shaft = new BAB.Mesh('nshaft', scene); var v = new BAB.VertexData(); v.positions = pos; v.uvs = uv; v.indices = ind; v.applyToMesh(shaft); shaft.material = shaftM; shaft.isPickable = false; shaft.setEnabled(false);
    /* move the water, the light and the reflections into the room that is opening. A copy is prepared for the first room so nothing has to be set up later */
  };
  function liveRoom(rm, open, tt){
    var on = !!rm && open > .01 && !!pool; if (pool.isEnabled(false) !== on) { pool.setEnabled(on); small.forEach(function (m) { m.setEnabled(on); }); }
    var rate = on && cam.isInFrustum(pool) ? 1 : 0; /* on a tall phone the board hides the pool, so it costs nothing there */ if (pRefr.refreshRate !== rate) { pRefr.refreshRate = rate; pMir.refreshRate = rate ? (Q >= 3 ? 1 : 2) : 0; } var beam = on && NGT < .98; if (shaft.isEnabled(false) !== beam) shaft.setEnabled(beam);
    if (!on) { U.r1[0] = 0; return; }
    if (wasRoom !== rm.id) { wasRoom = rm.id; var R0 = ROOMS[rm.id]; pool.position.set(rm.pool[0], rm.y + .001, rm.pool[2]); pool.scaling.set(rm.pool[3], rm.pool[4], 1); shaft.position.set(rm.x + rm.w / 2, rm.y + .016, rm.z);
      pMir.mirrorPlane = new BAB.Plane(0, -1, 0, rm.y + .001); pMir.renderList = R0.list.filter(function (m) { return !m.nkBed; }).concat(rm.walls); pRefr.renderList = R0.list.filter(function (m) { return m.nkBed || m.material === IN.stone; }).concat(small);
      for (var i = 0; i < 3; i++) { var o3 = R0.occ[i]; U.o[i] = o3 ? [o3[0], rm.y - .1 + o3[1], o3[2], o3[3]] : [0, -90, 0, .01]; } }
    U.r0 = [rm.x, rm.y, rm.z, rm.w / 2]; U.r1 = [Math.min(1, open * 1.4), .82, .8, 0];
    poolM.setVector3('eye', cam.position); poolM.setFloat('time', tt); poolM.setFloat('ngt', NGT); poolM.setVector2('drop', { x:rm.pool[5], y:rm.pool[6] }); poolM.setVector4('lamp', new BAB.Vector4(U.l[0][0], U.l[0][1], U.l[0][2], Math.abs(U.l[0][3]))); shaftM.setFloat('time', tt); shaftM.setColor4('col', new BAB.Color4(1.0, .62, .30, .20 * open * (1 - NGT)));
    small.forEach(function (m, i) { var d = m.metadata, dirn = i % 2 ? -1 : 1, a = i * 1.7 + tt * dirn * (.16 + .03 * i), rx = rm.pool[3] / 2 - .10 - .03 * i, rz = rm.pool[4] / 2 - .028, x = Math.sin(a) * rx, z = Math.cos(a) * rz, dx = Math.cos(a) * rx * dirn, dz = -Math.sin(a) * rz * dirn; m.position.set(rm.pool[0] + x, rm.y - .021 - .006 * Math.sin(tt * .5 + i), rm.pool[2] + z); m.rotation.y = Math.atan2(-dz, dx); bend(m, tt * 4.6 + i); });
  }
  function bend(m, w){ var b = m.metadata.base, o2 = m.metadata.buf; for (var k = 0; k < b.length; k += 3) { var t = (.42 - b[k]) / .98; o2[k] = b[k]; o2[k + 1] = b[k + 1]; o2[k + 2] = b[k + 2] + (.012 + .085 * t * t) * Math.sin(w - t * 4.6); } m.updateVerticesData('position', o2, false, false); }
  function drop(a, x){ var i = a.indexOf(x); if (i >= 0) a.splice(i, 1); }
  function swim(tt, y){
    koi.forEach(function (m, i) { var d = m.metadata, a = d.ph + tt * d.sp, r = d.r + d.wr * Math.sin(tt * .17 + i * 2.1), a2 = a + d.sp * .2, r2 = d.r + d.wr * Math.sin((tt + .2) * .17 + i * 2.1), x = Math.sin(a) * r, z = -Math.cos(a) * r, dx = Math.sin(a2) * r2 - x, dz = -Math.cos(a2) * r2 - z;
      m.position.set(x, y - .20 - .07 * Math.sin(tt * .4 + i), z); m.rotation.y = Math.atan2(-dz, dx); var b = d.base, o2 = d.buf, w = tt * (4.2 + .5 * (i % 3)) + i; for (var k = 0; k < b.length; k += 3) { var t = (.42 - b[k]) / .98; o2[k] = b[k]; o2[k + 1] = b[k + 1]; o2[k + 2] = b[k + 2] + (.012 + .085 * t * t) * Math.sin(w - t * 4.6); } m.updateVerticesData('position', o2, false, false); });
  }

  /* ---------- 9 air ----------
     glow: one soft sprite per light, all in a single draw. beams: a few slanted sheets of light with moving noise */
  G.ui = function (m) { m.layerMask = UILAYER | 0x0FFFFFFF; }; cam.customRenderTargets = cam.customRenderTargets || [];
  IPC.exposure = 1.05; IPC.contrast = 1; scene.fogMode = BAB.Scene.FOGMODE_EXP2;
  Store.nkglowVertexShader = 'precision highp float; attribute vec3 position; attribute vec4 at; uniform mat4 view; uniform mat4 projection; varying vec2 vU; void main(void){ vU = position.xy; vec4 v = view * vec4(at.xyz, 1.); v.xy += position.xy * at.w; v.z -= min(.25, at.w * .55); gl_Position = projection * v; }';
  Store.nkglowFragmentShader = 'precision highp float; varying vec2 vU; uniform vec4 col; void main(void){ float d = length(vU); float g = pow(max(0., 1. - d), 2.4); gl_FragColor = vec4(col.rgb * g * col.a, 1.); }';
  var glowM = new BAB.ShaderMaterial('nkglow', scene, { vertex:'nkglow', fragment:'nkglow' }, { attributes:['position', 'at'], uniforms:['view', 'projection', 'col'], needAlphaBlending:true }), glowMesh = null;
  glowM.alphaMode = BAB.Constants.ALPHA_ADD; glowM.backFaceCulling = false; glowM.disableDepthWrite = true;
  G.glows = function (list) { /* list of [x, y, z, size] */
    var pos = [], at = [], ind = []; list.forEach(function (g, i) { [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(function (q) { pos.push(q[0], q[1], 0); at.push(g[0], g[1], g[2], g[3]); }); ind.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3); });
    glowMesh = new BAB.Mesh('nkglowm', scene); var v = new BAB.VertexData(); v.positions = pos; v.indices = ind; v.applyToMesh(glowMesh); glowMesh.setVerticesData('at', at, false, 4); glowMesh.material = glowM; glowMesh.isPickable = false; glowMesh.alwaysSelectAsActiveMesh = true; glowMesh.applyFog = false;
  };
  Store.nkbeamVertexShader = 'precision highp float; attribute vec3 position; attribute vec2 uv; uniform mat4 world; uniform mat4 viewProjection; varying vec2 vU; varying vec3 vP; void main(void){ vU = uv; vec4 w = world * vec4(position, 1.); vP = w.xyz; gl_Position = viewProjection * w; }';
  Store.nkbeamFragmentShader = 'precision highp float; varying vec2 vU; varying vec3 vP; uniform vec4 col; uniform float time; uniform sampler2D nkN; void main(void){ float e = sin(3.14159 * vU.x); e *= e; float f = smoothstep(0., .22, vU.y) * smoothstep(1., .55, vU.y); float n = texture2D(nkN, vec2(vU.x * .16 + vP.z * .03, vU.y * .05 - time * .004)).r; gl_FragColor = vec4(col.rgb * col.a * e * f * smoothstep(.3, .75, n), 1.); }';
  var beamM = new BAB.ShaderMaterial('nkbeam', scene, { vertex:'nkbeam', fragment:'nkbeam' }, { attributes:['position', 'uv'], uniforms:['world', 'viewProjection', 'col', 'time'], samplers:['nkN'], needAlphaBlending:true }), beams = null;
  beamM.setTexture('nkN', NT); beamM.alphaMode = BAB.Constants.ALPHA_ADD; beamM.backFaceCulling = false; beamM.disableDepthWrite = true;
  (function () { /* sheets that lie along the sun's direction, between the trees and the pagoda */
    var pos = [], uv = [], ind = [], d = sun.direction, L = 17; [[4.6, 3.4, 2.6], [7.4, 5.2, 2.1], [-5.6, 4.6, 2.3], [-9.2, 7.5, 3], [10.8, 9, 3.2], [1.8, 6.8, 2.4]].forEach(function (b, i) { var gx = b[0], gz = b[1], w = b[2] / 2; [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(function (q) { var t = q[1] * L; pos.push(gx + (q[0] - .5) * 2 * w - d.x * t, WATERY - d.y * t, gz - d.z * t); uv.push(q[0], q[1]); }); ind.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3); });
    beams = new BAB.Mesh('nkbeams', scene); var v = new BAB.VertexData(); v.positions = pos; v.uvs = uv; v.indices = ind; v.applyToMesh(beams); beams.material = beamM; beams.isPickable = false; beams.applyFog = false; beams.alwaysSelectAsActiveMesh = true; beams.position.y = -4.28;
  })();

  /* ---------- per frame ---------- */
  G.dpr = function () { return Math.min(window.devicePixelRatio || 1, QS[Q].dpr, Math.sqrt(QS[Q].mp * 1e6 / Math.max(1, innerWidth * innerHeight))); };
  var shadowDirty = 30, tick = 0, tPrev = 0, settled = 0, acc = [], before = 0, capped = false, leafK = 1, asleep = false, stage = null, wasIn = false, garden = null;
  function thin(){ sprigs.forEach(function (b) { b[0].thinInstanceCount = Math.round(b[1] * QS[Q].thin); }); }
  G.season = function (name) { leafGoal = LEAFC[name] || LEAFC.spring; leafK = 0; snowT = name === 'winter' ? 1 : 0; leafM.forEach(function (m) { m.subSurface.translucencyIntensity = snowT ? .2 : .62; m.subSurface.tintColor = snowT ? new C3(.9, .95, 1) : lin('#FFD0DA'); }); };
  G.dirty = function (n) { shadowDirty = Math.max(shadowDirty, n || 2); };
  /* an unseen sheet right where the information board hangs. It only marks "covered", so the wall behind the board is never worked out */
  var coverM = new BAB.StandardMaterial('nkcover', scene); coverM.disableLighting = true; coverM.disableColorWrite = true; var cover = BAB.MeshBuilder.CreatePlane('nkcoverp', { size:1 }, scene); cover.material = coverM; cover.isPickable = false; cover.setEnabled(false);
  G.cover = function (p) { var on = !!p && p.isEnabled() && p.visibility > .99; if (cover.isEnabled(false) !== on) cover.setEnabled(on); if (on) { cover.position.copyFrom(p.position); cover.position.z += .004; cover.scaling.set(p.scaling.x * .94, p.scaling.y * .93, 1); } };
  /* draw what is near first and the sky last: whatever ends up hidden is then skipped instead of painted over */
  function rank(m){ var n = m.name; return n === 'nkcoverp' ? 0 : /^(nin|sd|bk|npool)/.test(n) ? 1 : /^nkskyd/.test(n) ? 6 : /^ground$/.test(n) ? 5 : /^(pond|nk)/.test(n) ? 4 : 2; }
  G.start = function () { G.makeIndoors(); var ord = scene.meshes.map(function (m, i) { return [rank(m), i, m]; }).sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; }); for (var oi = 0; oi < ord.length; oi++) scene.meshes[oi] = ord[oi][2]; thin(); scene.skipPointerMovePicking = true; scene.meshes.forEach(function (m) { if (/^nk(trunk|bl|rock|bed|foot|pg|beam)|^(ground|ps|pe)/.test(m.name)) m.freezeWorldMatrix(); }); [refr, mirror].forEach(function (t) { if (t) cam.customRenderTargets.push(t); }); G.dirty(40); G.season(document.documentElement.getAttribute('data-season') || 'spring'); };
  G.showPath = function (on) { if (treesPath.isEnabled() !== on) { treesPath.setEnabled(on); G.dirty(3); } };
  G.frame = function (f) { /* f: dt, time, progress 0..1 (day to night), night 0..1, moving, building, door {x,y,z,open}, focus */
    var dt = f.dt; TIME = f.time; NGT = f.night; TOD = dayAt(f.night);
    SNOW += (snowT - SNOW) * (1 - Math.exp(-dt / 700)); if (leafK < 1) { leafK = Math.min(1, leafK + dt / 1600); leafM.forEach(function (m, i) { var g = leafGoal[i % 2]; m.albedoColor.r += (g.r - m.albedoColor.r) * .08; m.albedoColor.g += (g.g - m.albedoColor.g) * .08; m.albedoColor.b += (g.b - m.albedoColor.b) * .08; if (leafK >= 1) m.albedoColor.copyFrom(g); }); }
    var flick = reduce ? 1 : 1 + .05 * Math.sin(TIME * 7.3) * Math.sin(TIME * 3.1); /* lantern flame */
    U.a[0] = TIME; U.a[1] = SNOW; U.a[2] = NGT; U.b = [1, .52, .2, (1.0 + 2.9 * NGT) * flick];
    U.h = [Math.pow(TOD.f[0], .4545), Math.pow(TOD.f[1], .4545), Math.pow(TOD.f[2], .4545), 0]; var hz = aces1(TOD.f); U.h[0] = hz[0]; U.h[1] = hz[1]; U.h[2] = hz[2]; U.m = [TOD.h[0], TOD.h[1], TOD.h[2], .16 + .16 * NGT];
    sun.diffuse.set(TOD.s[0], TOD.s[1], TOD.s[2]); sun.specular.set(TOD.s[0], TOD.s[1], TOD.s[2]); sun.intensity = TOD.k;
    if (NGT !== envAt) { envAt = NGT; var env = NGT > .5 ? ENVN : ENVD; env.sphericalPolynomial = blendSH(TOD.e * 1.3 * (1 - NGT), 2.2 * NGT); env.level = 2.5 * (NGT > .5 ? 2.2 * NGT : TOD.e * 1.3 * (1 - NGT)); if (scene.environmentTexture !== env) scene.environmentTexture = env; }
    scene.fogColor.set(Math.pow(TOD.f[0], .4545), Math.pow(TOD.f[1], .4545), Math.pow(TOD.f[2], .4545)); scene.fogDensity = .013 * Math.min(1, 15 / Math.max(1, f.focus || 1));
    /* lantern light: one lamp in the open room, two that follow the visitor from floor to floor */
    var dr = f.door, open = dr ? dr.open : 0, ly = f.lampY == null ? 0 : f.lampY; var la = dr && dr.lamp; U.l[0] = la ? [la[0], la[1], la[2], -open * (1.15 + 1.0 * NGT) * flick] : [0, -90, 0, 0]; U.l[1] = open > .02 && dr ? [dr.x, dr.y + .22, dr.z - .05, -open * (.5 + .75 * NGT)] : [2.3, ly, -2.7, 1.1 * NGT * flick]; U.l[2] = [-2.3, ly, -2.7, 1.1 * NGT * flick];
    glowM.setColor4('col', new BAB.Color4(1, .46, .16, (.24 + .48 * NGT) * flick * (f.lit == null ? 1 : f.lit))); beamM.setColor4('col', new BAB.Color4(TOD.s[0], TOD.s[1], TOD.s[2], .17 * (1 - NGT) + .03 * NGT)); beamM.setFloat('time', TIME);
    /* start page: the clouds cover everything, so the world behind them is not drawn at all */
    if (!!f.covered !== asleep) { asleep = !!f.covered; cam.layerMask = asleep ? UILAYER : 0x0FFFFFFF; if (!asleep) { G.dirty(4); settled = performance.now(); acc = []; } }
    var see = !asleep && f.water !== false, rr = see ? 1 : 0, mr = see ? QS[Q].every : 0; if (refr && refr.refreshRate !== rr) refr.refreshRate = rr; if (mirror && mirror.refreshRate !== mr) mirror.refreshRate = mr;
    if (asleep) return;
    liveRoom(dr && dr.room, open, TIME);
    var cx = cam.position.x, cz = cam.position.z, cl = Math.hypot(cx, cz) || 1; if (cl > 5) SUNDIR.set(-cx / cl, .17 - .5 * NGT, -cz / cl); /* the sun stays behind the pagoda and sinks behind the hills when night is chosen */
    var tall = innerWidth < innerHeight * .9, fw = cam.getDirection(V3.Forward()), ma = tall ? Math.atan2(fw.x, fw.z) - .092 : .36; MOONDIR.set(Math.sin(ma), (tall ? .25 : .232) - .22 * (1 - NGT), Math.cos(ma)); /* the moon climbs as the sun goes */
    [skyM, waterM].forEach(function (m) { if (!m) return; m.setColor3('cz', col(CZ, TOD.z)); m.setColor3('ch', col(CH, TOD.h)); m.setColor3('cf', col(CF, TOD.f)); m.setFloat('time', TIME); m.setFloat('ngt', NGT); });
    skyM.setColor3('cm', col(CM, TOD.m)); skyM.setColor3('cd', col(CD, TOD.d)); skyM.setVector3('sdir', SUNDIR); skyM.setVector3('mdir', MOONDIR); sky.position.copyFrom(cam.position);
    if (waterM) { waterM.setVector3('eye', cam.position); waterM.setVector3('sunD', SUNV); waterM.setColor3('sunC', new C3(TOD.s[0] * TOD.k, TOD.s[1] * TOD.k, TOD.s[2] * TOD.k)); waterM.setFloat('amb', TOD.e); }
    /* standing inside a room, the walls hide the garden: leave it out and give that time to the room */
    var indoors = !!f.close && !f.moving && open > .6 && !stage; if (indoors !== wasIn) { wasIn = indoors; if (!garden) garden = scene.meshes.filter(function (m) { return /^nk(bl|trunk|pg|pw|rock|bed|foot)|^(pond|ps|pe)$/.test(m.name) || (m.material && /^pathStone/.test(m.material.name)); }); garden.forEach(function (m) { m.isVisible = !indoors; }); }
    if (beams.isVisible !== see) beams.isVisible = see; if (see) swim(TIME, WATERY); if (fallen[1]) fallen[1].rotation.y = TIME * .006;
    /* shadows only change when something moves: while building, and while a door slides */
    tick++; if (f.building || Math.abs(open - (G._o || 0)) > .002) shadowDirty = Math.max(shadowDirty, 3); G._o = open; if (shadowDirty > 0) { shadowDirty--; if (tick % (f.building ? 5 : 3) === 0 || shadowDirty === 0) SM.resetRefreshCounter(); }
    /* watch the real frame time. Under about 45 frames a second for a while: go one level down (and remember it) */
    var now = performance.now(), d = now - tPrev; tPrev = now; if (ask || document.hidden || d > 1200) { acc = []; settled = now; return; }
    if (now - settled < 1500 || capped) return; acc.push(d); if (acc.length < (d > 60 ? 15 : 50)) return;
    acc.sort(function (a, b) { return a - b; }); var md = acc[acc.length >> 1]; acc = []; settled = now - 700;
    if (before && md > before * .85) { capped = true; G.setQ(Q + 1); before = 0; return; } /* going down did not help: the screen itself is limited (battery saver), so go back up and stop checking */
    if (before) { try { localStorage.setItem(KEY, JSON.stringify({ q:Q })); } catch (e) {} before = 0; }
    if (md > 22 && Q > 0) { before = md; G.setQ(Q - 1); }
  };
  var CZ = new C3(), CH = new C3(), CF = new C3(), CM = new C3(), CD = new C3(), SUNV = sun.direction.scale(-1); function col(c, a){ c.r = a[0]; c.g = a[1]; c.b = a[2]; return c; }
  function aces1(c){ var x = c.map(function (v) { return v * 1.05; }), m = [.59719 * x[0] + .35458 * x[1] + .04823 * x[2], .076 * x[0] + .90834 * x[1] + .01566 * x[2], .0284 * x[0] + .13383 * x[1] + .83777 * x[2]].map(function (v) { return (v * (v + .0245786) - .000090537) / (v * (.983729 * v + .432951) + .238081); }); return [1.60475 * m[0] - .53108 * m[1] - .07367 * m[2], -.10208 * m[0] + 1.10813 * m[1] - .00605 * m[2], -.00327 * m[0] - .07276 * m[1] + 1.07602 * m[2]].map(function (v) { return Math.pow(Math.max(0, Math.min(1, v)), 1 / 2.2); }); }
  G.setQ = function (q) { Q = q; setMirror(); thin(); G.dirty(4); if (G.onQ) G.onQ(); };
  /* get everything compiled while the clouds still hide the scene, so nothing stutters or appears late when the doors open */
  G.warm = function (extra) {
    var n = 0; extra.forEach(function (e) { e.setEnabled(true); });
    function ready(){ try { return scene.meshes.every(function (m) { return !m.material || !m.isEnabled() || m.isReady(true); }); } catch (e) { return true; } }
    return new Promise(function (res) { (function go(){ if (ready() || n++ > 400) res(); else setTimeout(go, 30); })(); });
  };
  /* the first time a part is drawn the graphics chip has to set it up. Spread that over many frames instead of one long freeze */
  G.stage = function (k) {
    if (!stage) stage = scene.meshes.filter(function (m) { return m.material && m !== cover && !(m.layerMask & UILAYER) && m.isVisible; });
    stage.forEach(function (m, i) { m.isVisible = k <= 0 || i % 16 === k % 16; }); if (k <= 0) stage = null;
  };
  G.q = function () { return Q; }; G.sm = SM;
  return G;
}
})();
