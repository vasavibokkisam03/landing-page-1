/* ══════════════════════════════════════════════════════════════════
   Alsa Office — WebGL stage
   A stylised glass corridor lit from the far end, populated with the
   teammates who are currently present. Cross-fades between the
   immersive 3D walk-through and the top-down 2D floor plan.
   ══════════════════════════════════════════════════════════════════ */

import * as THREE from 'three';
import { EffectComposer }  from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass }      from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass }      from 'three/addons/postprocessing/OutputPass.js';

/* ── world ─────────────────────────────────────────────────────── */

const CORRIDOR = { w: 9, h: 5.4, len: 78, near: 12 };
const FAR_Z    = CORRIDOR.near - CORRIDOR.len;      // -66 · the end of the hall
const PLAN_C   = new THREE.Vector2(0, -26);         // centre of the floor plan

/* The glazed opening sits partway down the hall so it reads as a broad
   wash of light rather than a distant pinprick. LIT is that same point
   expressed along the surface UVs, so every shader ramps up to it. */
const LIT   = 0.66;
const SUN_Z = CORRIDOR.near - CORRIDOR.len * LIT;   // ≈ -39

const COLOR = {
  warm:   new THREE.Color('#ffb057'),
  gold:   new THREE.Color('#ffd7a4'),
  ember:  new THREE.Color('#ff7a2f'),
  cyan:   new THREE.Color('#63d9ff'),
  violet: new THREE.Color('#a86bff'),
  rose:   new THREE.Color('#ff5c9b'),
  mint:   new THREE.Color('#7fe6c0'),
};

const VIEW = {
  '3d': { pos: new THREE.Vector3(-1.0, 1.58, 10), look: new THREE.Vector3(0.7, 1.60, -24) },
  '2d': { pos: new THREE.Vector3( 0,  40,    8),  look: new THREE.Vector3(0,   0,   -28) },
};

const ROOMS = [
  { x: -7.0, z:   2, w: 4.0, d:  7, name: 'FOCUS'  },
  { x:  7.2, z:  -2, w: 4.2, d:  9, name: 'STUDIO' },
  { x: -7.4, z: -18, w: 4.8, d: 11, name: 'TEAM'   },
  { x:  7.4, z: -22, w: 4.4, d:  8, name: 'QUIET'  },
  { x:  0.0, z: -42, w: 8.6, d: 12, name: 'ATRIUM' },
  { x: -7.2, z: -48, w: 4.2, d:  7, name: 'LOUNGE' },
];

/* ── helpers ───────────────────────────────────────────────────── */

const damp = (a, b, lambda, dt) => THREE.MathUtils.damp(a, b, lambda, dt);
const rand = (a, b) => a + Math.random() * (b - a);

/** Soft radial sprite, used for presence glows and dust. */
function radialTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0,   'rgba(255,255,255,1)');
  g.addColorStop(0.3, 'rgba(255,255,255,.34)');
  g.addColorStop(1,   'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Letter-spaced room label baked to a texture for the floor plan. */
function labelTexture(text) {
  const pad = 20, fs = 44;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const spaced = text.split('').join('  ');
  ctx.font = `500 ${fs}px Inter, system-ui, sans-serif`;
  c.width  = Math.ceil(ctx.measureText(spaced).width) + pad * 2;
  c.height = fs + pad * 2;
  ctx.font = `500 ${fs}px Inter, system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#a9e6ff';
  ctx.fillText(spaced, pad, c.height / 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return { texture: t, aspect: c.width / c.height };
}

/* ── shaders ───────────────────────────────────────────────────── */

const VERT = /* glsl */`
  varying vec2 vUv;
  varying vec3 vWorld;
  void main() {
    vUv = uv;
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

/* A world-space blueprint grid, shared by every plan surface so the
   corridor floor and the wider plan ground line up exactly. */
const GRID_GLSL = /* glsl */`
  float gridLine(vec2 p, float cell) {
    vec2 g  = p / cell;
    vec2 w  = fwidth(g);
    vec2 l  = abs(fract(g - 0.5) - 0.5) / max(w, vec2(1e-5));
    return 1.0 - min(min(l.x, l.y), 1.0);
  }
`;

/* Mirror-polished stone floor: it carries the sun, the window wall and
   the chromatic spill of the hologram glass. */
const FLOOR_FRAG = /* glsl */`
  varying vec2 vUv;
  varying vec3 vWorld;
  uniform float uTime;
  uniform float uPlan;
  uniform vec3  uWarm;
  uniform vec3  uCool;
  uniform vec3  uViolet;
  uniform vec3  uRose;
  ${GRID_GLSL}

  void main() {
    float d  = clamp(vUv.y / ${LIT}, 0.0, 1.0);   // 0 near → 1 at the light
    float xm = (vUv.x - 0.5) * 9.0;               // metres from the centre line
    float cx = 1.0 - abs(vUv.x - 0.5) * 2.0;

    vec3 col = mix(vec3(0.048, 0.038, 0.036), uWarm * 0.62, pow(d, 1.7));

    /* the sun, smeared down the polished centre */
    col += uWarm * pow(cx, 5.0) * pow(d, 1.9) * 1.65;
    col += vec3(1.0, 0.90, 0.72) * pow(cx, 20.0) * pow(d, 3.0) * 1.45;

    /* warm wash off the window wall, cool wash off the glass */
    col += uWarm * smoothstep(0.10, 1.0, 1.0 - vUv.x) * 0.26 * (0.35 + d);

    float right = smoothstep(0.10, 1.0, vUv.x);
    vec3  spill = mix(uCool, mix(uViolet, uRose, 0.5 + 0.5 * sin(vUv.y * 8.0 + uTime * 0.18)), 0.55);
    float pulse = 0.35 + 0.65 * pow(abs(sin(vUv.y * 12.0 - uTime * 0.05)), 5.0);
    col += spill * right * 0.17 * pulse * (0.25 + d * 0.85);

    /* inlaid light lines running the length of the hall */
    float lane = pow(abs(sin(xm * 2.15)), 64.0);
    col += mix(uCool, uWarm, cx) * lane * 0.55 * (0.22 + pow(d, 1.2));

    /* fine wet-look vertical smear */
    float streak = pow(abs(sin(vUv.x * 27.0)), 42.0);
    col += mix(uCool, uWarm, cx) * streak * 0.26 * pow(d, 1.3);

    /* slab seams */
    float seam = smoothstep(0.988, 1.0, fract(vUv.y * 34.0 - uTime * 0.010));
    col += uCool * seam * 0.09 * (0.15 + d);

    vec3 plan = vec3(0.024, 0.038, 0.052)
              + uCool * (gridLine(vWorld.xz, 1.0) * 0.10 + gridLine(vWorld.xz, 5.0) * 0.26);

    gl_FragColor = vec4(mix(col, plan, uPlan), 1.0);
  }
`;

/* Warm slatted timber ceiling with recessed light coves. */
const CEILING_FRAG = /* glsl */`
  varying vec2 vUv;
  varying vec3 vWorld;
  uniform float uFade;
  uniform vec3  uWarm;

  void main() {
    float d = clamp((1.0 - vUv.y) / ${LIT}, 0.0, 1.0);     // 0 near → 1 at the light

    vec3 wood = mix(vec3(0.105, 0.072, 0.048), vec3(0.62, 0.40, 0.21), pow(d, 1.5));
    wood *= 0.70 + 0.30 * pow(abs(sin(vUv.y * 300.0)), 2.5);     // timber battens

    float cove = exp(-pow((abs(vUv.x - 0.5) - 0.345) * 54.0, 2.0));
    vec3 col = wood + uWarm * cove * (0.70 + 1.50 * pow(d, 1.3));
    col += uWarm * pow(d, 5.0) * 1.05;                           // glow at the opening

    gl_FragColor = vec4(col, (0.90 + 0.10 * d) * uFade);
  }
`;

/* Everything outside the corridor, revealed only in plan view. */
const PLAN_FRAG = /* glsl */`
  varying vec3 vWorld;
  uniform float uOpacity;
  uniform vec3  uCool;
  ${GRID_GLSL}

  void main() {
    vec3 col = vec3(0.013, 0.020, 0.030)
             + uCool * (gridLine(vWorld.xz, 1.0) * 0.07 + gridLine(vWorld.xz, 5.0) * 0.18);
    float fade = smoothstep(58.0, 16.0, distance(vWorld.xz, vec2(${PLAN_C.x.toFixed(1)}, ${PLAN_C.y.toFixed(1)})));
    gl_FragColor = vec4(col, uOpacity * fade);
  }
`;

/* Glass walls that catch the light, brighter toward the far end. */
const WALL_FRAG = /* glsl */`
  varying vec2 vUv;
  varying vec3 vWorld;
  uniform float uFade;
  uniform float uFlip;      // 1.0 when the far end sits at uv.x = 0
  uniform float uSlats;     // 1.0 = louvred window wall
  uniform vec3  uWarm;
  uniform vec3  uCool;

  void main() {
    float d = clamp(mix(vUv.x, 1.0 - vUv.x, uFlip) / ${LIT}, 0.0, 1.0);
    float y = vUv.y;

    vec3 col = mix(vec3(0.055, 0.044, 0.042), uWarm * 0.52, pow(d, 1.9));
    col += uWarm * pow(d, 5.0) * 1.05;

    float mullion = smoothstep(0.90, 1.0, abs(sin(d * 68.0)));
    col += mix(uCool, uWarm, d) * mullion * 0.14;

    float slat = pow(abs(sin(d * 44.0)), 8.0) * smoothstep(0.12, 0.85, y);
    col += uWarm * slat * 0.85 * uSlats * (0.30 + pow(d, 1.4));

    // the glass wall carries a faint cool luminance of its own
    col += uCool * (1.0 - uSlats) * (0.030 + 0.075 * pow(d, 1.4)) * smoothstep(0.02, 0.45, y);

    col *= smoothstep(0.0, 0.10, y) * smoothstep(1.0, 0.88, y) * 0.9 + 0.1;

    gl_FragColor = vec4(col, (0.42 + 0.55 * pow(d, 1.8)) * uFade);
  }
`;

/* Holographic display panel — the colourful screens on the glass. */
const HOLO_FRAG = /* glsl */`
  varying vec2 vUv;
  varying vec3 vWorld;
  uniform float uTime;
  uniform float uFade;
  uniform float uSeed;
  uniform float uMirror;    // 1 = the panel itself, <1 = its floor reflection
  uniform vec3  uA;
  uniform vec3  uB;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7)) + uSeed) * 43758.5453); }

  void main() {
    vec2 uv = vUv;

    /* tinted glass, brighter toward the top */
    vec3  col = mix(uA, uB, uv.y) * 0.20;
    float a   = 0.11;

    /* stacked content rows of varying width, a few of them lit */
    float rows = 8.0;
    float ry = floor(uv.y * rows);
    float rf = fract(uv.y * rows);
    float h  = hash(vec2(ry, 3.0));
    float wide = 0.20 + 0.62 * h;
    float bar  = step(0.09, uv.x) * step(uv.x, 0.09 + wide)
               * smoothstep(0.0, 0.16, rf) * smoothstep(1.0, 0.58, rf);
    float on   = 0.35 + 0.65 * step(0.42, fract(h * 5.3 + uTime * 0.05 * step(0.72, h)));
    col += mix(uA, uB, h) * bar * on * 0.50;
    a   += bar * on * 0.30;

    /* a bright media tile */
    vec2  tp   = (uv - vec2(0.615, 0.700)) / vec2(0.285, 0.205);
    float tile = step(max(abs(tp.x), abs(tp.y)), 1.0);
    float tgrad = 1.0 - clamp(length(tp) * 0.45, 0.0, 1.0);
    col += mix(uB, uA, uv.x) * tile * tgrad * 0.72;
    a   += tile * (0.24 + tgrad * 0.26);

    /* a circular readout */
    float ring = smoothstep(0.014, 0.0, abs(length(uv - vec2(0.215, 0.235)) - 0.095));
    col += uB * ring * 1.15;
    a   += ring * 0.7;

    /* slow scan sweep */
    float sweep = exp(-pow((fract(uv.y * 0.5 - uTime * 0.045) - 0.5) * 7.0, 2.0));
    col += uB * sweep * 0.22;
    a   += sweep * 0.14;

    /* glass frame */
    float edge = smoothstep(0.0, 0.012, uv.x) * smoothstep(1.0, 0.988, uv.x)
               * smoothstep(0.0, 0.012, uv.y) * smoothstep(1.0, 0.988, uv.y);
    col += mix(uA, uB, 0.7) * (1.0 - edge) * 0.85;
    a   += (1.0 - edge) * 0.45;

    gl_FragColor = vec4(col, a * uFade * uMirror);
  }
`;

/* The featured remote colleague, projected life-size against the glass. */
const FIGURE_FRAG = /* glsl */`
  varying vec2 vUv;
  varying vec3 vWorld;
  uniform float uTime;
  uniform float uFade;
  uniform float uMirror;
  uniform float uBase;      // world y the figure stands on
  uniform vec3  uA;
  uniform vec3  uB;

  void main() {
    float h = clamp(abs(vWorld.y - uBase) / 2.9, 0.0, 1.0);
    vec3 col = mix(uA, uB, h);

    float scan  = 0.40 + 0.60 * pow(abs(sin((vWorld.y - uBase) * 30.0 - uTime * 1.1)), 2.0);
    float band  = exp(-pow(fract((vWorld.y - uBase) * 0.26 - uTime * 0.13) - 0.5, 2.0) * 46.0);
    float rim   = smoothstep(0.0, 0.06, vUv.x) * smoothstep(1.0, 0.94, vUv.x);

    float a = (0.20 + scan * 0.34 + band * 0.55) * (1.0 - h * 0.30)
            * (1.0 - rim * 0.35 + 0.35) * uFade * uMirror;
    gl_FragColor = vec4(col * (0.65 + scan * 0.55 + band * 1.1), a);
  }
`;

/* Volumetric-ish light shaft (additive card). */
const SHAFT_FRAG = /* glsl */`
  varying vec2 vUv;
  varying vec3 vWorld;
  uniform float uTime;
  uniform float uFade;
  uniform float uPhase;
  uniform vec3  uColor;

  void main() {
    float across = 1.0 - abs(vUv.y - 0.5) * 2.0;
    float body   = pow(smoothstep(0.0, 1.0, across), 2.6);
    float ends   = smoothstep(0.0, 0.34, vUv.x) * smoothstep(1.0, 0.58, vUv.x);
    float flick  = 0.85 + 0.15 * sin(uTime * 0.6 + uPhase);
    gl_FragColor = vec4(uColor, body * ends * 0.085 * flick * uFade);
  }
`;

/* The warm opening at the end of the corridor. */
const SUN_FRAG = /* glsl */`
  varying vec2 vUv;
  varying vec3 vWorld;
  uniform float uFade;
  uniform float uMirror;
  uniform vec3  uWarm;
  uniform vec3  uCore;

  void main() {
    /* a broad glazed opening, not a point light */
    float vert  = exp(-pow((vUv.y - 0.40) * 2.15, 2.0));
    float horiz = exp(-pow((vUv.x - 0.50) * 1.85, 2.0));
    float wash  = vert * horiz;
    float core  = pow(wash, 2.6);
    float bars  = pow(abs(sin(vUv.x * 17.0)), 10.0) * vert * 0.30;   // window mullions

    vec3 col = uCore * core * 1.15 + uWarm * wash * 0.90 + uWarm * bars;
    float a = min(1.0, core * 0.95 + wash * 0.80 + bars);
    gl_FragColor = vec4(col, a * uFade * uMirror);
  }
`;

/* ══════════════════════════════════════════════════════════════════
   createScene
   ══════════════════════════════════════════════════════════════════ */

export function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: true, alpha: false, powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.85));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.94;
  renderer.setClearColor(0x07060a, 1);

  const scene  = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(44, 1, 0.1, 260);
  camera.position.copy(VIEW['3d'].pos);

  const uTime = { value: 0 };
  const uFade = { value: 1 };     // corridor volume — fades out in plan view
  const uPlan = { value: 0 };     // floor cross-fade
  const uWarm   = { value: COLOR.warm };
  const uCool   = { value: COLOR.cyan };
  const uViolet = { value: COLOR.violet };
  const uRose   = { value: COLOR.rose };
  const base    = () => ({ uTime, uWarm, uCool });

  const shader = (fragmentShader, uniforms, opts = {}) => new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader, uniforms,
    transparent: true, depthWrite: false, ...opts,
  });

  /* The floor is opaque, so anything mirrored below y=0 would be hidden by
     it. Reflections are instead composited additively straight over the
     floor, first in the transparent queue — the classic cheap mirror. */
  const REFLECTION_ORDER = -10;
  function asReflection(object, blending = THREE.AdditiveBlending) {
    object.renderOrder = REFLECTION_ORDER;
    object.traverse(o => {
      if (!o.isMesh) return;
      o.renderOrder = REFLECTION_ORDER;
      o.material.depthTest = false;
      o.material.blending = blending;
      o.material.transparent = true;
    });
    return object;
  }

  /* ── ground ──────────────────────────────────────────────────── */

  const floorGeo = new THREE.PlaneGeometry(CORRIDOR.w, CORRIDOR.len);
  floorGeo.rotateX(-Math.PI / 2);
  const floor = new THREE.Mesh(floorGeo, new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FLOOR_FRAG,
    uniforms: { ...base(), uPlan, uViolet, uRose },
  }));
  floor.position.z = CORRIDOR.near - CORRIDOR.len / 2;
  scene.add(floor);

  const planGroundGeo = new THREE.PlaneGeometry(44, 96);
  planGroundGeo.rotateX(-Math.PI / 2);
  const planGroundMat = shader(PLAN_FRAG, { uCool, uOpacity: { value: 0 } });
  const planGround = new THREE.Mesh(planGroundGeo, planGroundMat);
  planGround.position.set(0, -0.02, PLAN_C.y);
  scene.add(planGround);

  /* ── shell ───────────────────────────────────────────────────── */

  const ceilGeo = new THREE.PlaneGeometry(CORRIDOR.w, CORRIDOR.len);
  ceilGeo.rotateX(Math.PI / 2);
  const ceiling = new THREE.Mesh(ceilGeo, shader(
    CEILING_FRAG, { uFade, uWarm }, { side: THREE.DoubleSide }
  ));
  ceiling.position.set(0, CORRIDOR.h, floor.position.z);
  scene.add(ceiling);

  const wallGeo = new THREE.PlaneGeometry(CORRIDOR.len, CORRIDOR.h);

  const leftWall = new THREE.Mesh(wallGeo, shader(
    WALL_FRAG, { ...base(), uFade, uFlip: { value: 0 }, uSlats: { value: 1 } }
  ));
  leftWall.rotation.y = Math.PI / 2;
  leftWall.position.set(-CORRIDOR.w / 2, CORRIDOR.h / 2, floor.position.z);
  scene.add(leftWall);

  const rightWall = new THREE.Mesh(wallGeo, shader(
    WALL_FRAG, { ...base(), uFade, uFlip: { value: 1 }, uSlats: { value: 0 } }
  ));
  rightWall.rotation.y = -Math.PI / 2;
  rightWall.position.set(CORRIDOR.w / 2, CORRIDOR.h / 2, floor.position.z);
  scene.add(rightWall);

  const sunGeo = new THREE.PlaneGeometry(CORRIDOR.w * 1.45, CORRIDOR.h * 1.25);
  const sunUniforms = { uFade, uWarm, uCore: { value: COLOR.gold } };
  const sun = new THREE.Mesh(sunGeo, shader(
    SUN_FRAG, { ...sunUniforms, uMirror: { value: 1 } }, { blending: THREE.AdditiveBlending }
  ));
  sun.position.set(0, CORRIDOR.h / 2, SUN_Z);
  scene.add(sun);

  // its reflection in the polished floor
  const sunEcho = new THREE.Mesh(sunGeo, shader(
    SUN_FRAG, { ...sunUniforms, uMirror: { value: 0.30 } }, { blending: THREE.AdditiveBlending }
  ));
  sunEcho.position.set(0, -CORRIDOR.h / 2, SUN_Z);
  sunEcho.scale.y = -1;
  scene.add(asReflection(sunEcho));

  /* ── holographic glass wall ──────────────────────────────────── */

  const PAIRS = [
    [COLOR.cyan, COLOR.violet], [COLOR.violet, COLOR.rose],
    [COLOR.cyan, COLOR.mint],   [COLOR.rose, COLOR.warm],
    [COLOR.violet, COLOR.cyan],
  ];
  const holos   = new THREE.Group();   // the panels
  const echoes  = new THREE.Group();   // their floor reflections
  const holoPairs = [];

  for (let i = 0; i < 16; i++) {
    const [a, b] = PAIRS[i % PAIRS.length];
    const geo = new THREE.PlaneGeometry(rand(1.6, 3.4), rand(1.1, 2.4));
    const shared = {
      uTime, uFade, uSeed: { value: i * 13.7 },
      uA: { value: a }, uB: { value: b },
    };

    const panel = new THREE.Mesh(geo, shader(
      HOLO_FRAG, { ...shared, uMirror: { value: 1 } }, { blending: THREE.AdditiveBlending }
    ));
    panel.rotation.y = -Math.PI / 2;
    panel.position.set(
      CORRIDOR.w / 2 - rand(0.05, 0.55),
      rand(1.0, CORRIDOR.h - 1.0),
      CORRIDOR.near - 3 - i * rand(1.9, 2.9)
    );
    panel.userData.drift = rand(0.10, 0.30) * (Math.random() < 0.5 ? -1 : 1);

    const echo = new THREE.Mesh(geo, shader(
      HOLO_FRAG, { ...shared, uMirror: { value: 0.26 } }, { blending: THREE.AdditiveBlending }
    ));
    echo.rotation.y = -Math.PI / 2;
    echo.scale.y = -1;
    echo.position.set(panel.position.x, -panel.position.y, panel.position.z);

    holos.add(panel);
    echoes.add(asReflection(echo));
    holoPairs.push([panel, echo]);
  }
  scene.add(holos, echoes);

  /* ── teammates ───────────────────────────────────────────────── */

  const bodyShape = (() => {
    const s = new THREE.Shape();
    s.moveTo(-0.11, 0);
    s.lineTo(-0.135, 0.62);
    s.quadraticCurveTo(-0.20, 1.08, -0.19, 1.33);
    s.quadraticCurveTo(-0.19, 1.45, -0.09, 1.47);
    s.lineTo(-0.05, 1.52);
    s.lineTo(0.05, 1.52);
    s.lineTo(0.09, 1.47);
    s.quadraticCurveTo(0.19, 1.45, 0.19, 1.33);
    s.quadraticCurveTo(0.20, 1.08, 0.135, 0.62);
    s.lineTo(0.11, 0);
    s.lineTo(0.025, 0);
    s.lineTo(0.025, 0.60);
    s.lineTo(-0.025, 0.60);
    s.lineTo(-0.025, 0);
    s.closePath();
    return s;
  })();

  const bodyGeo = new THREE.ShapeGeometry(bodyShape);
  const headGeo = new THREE.CircleGeometry(0.105, 20);
  const glowTex = radialTexture();

  /** Silhouette + floor reflection + presence glow.
   *  Present-in-person teammates read as dark cut-outs with a warm rim;
   *  remote ones are luminous projections. */
  function makeTeammate(color, holo) {
    const group = new THREE.Group();

    const skin = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: holo ? 0.70 : 0.90,
      depthWrite: false, side: THREE.DoubleSide,
      blending: holo ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    const mirrorSkin = skin.clone();
    mirrorSkin.opacity = holo ? 0.20 : 0.30;

    const upright = new THREE.Group();
    upright.add(new THREE.Mesh(bodyGeo, skin));
    const head = new THREE.Mesh(headGeo, skin);
    head.position.y = 1.63;
    upright.add(head);

    const mirror = upright.clone();
    mirror.traverse(o => { if (o.isMesh) o.material = mirrorSkin; });
    mirror.scale.y = -1;
    mirror.position.y = -0.012;
    // a dark body reflects dark — additive would erase it
    asReflection(mirror, holo ? THREE.AdditiveBlending : THREE.NormalBlending);

    const glowMat = new THREE.SpriteMaterial({
      map: glowTex, color: holo ? color : COLOR.warm, transparent: true,
      opacity: holo ? 0.48 : 0.38,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const glow = new THREE.Sprite(glowMat);
    glow.scale.set(holo ? 1.5 : 1.15, holo ? 2.1 : 2.0, 1);
    glow.position.y = 0.95;

    group.add(glow, mirror, upright);
    group.userData.upright = upright;
    group.userData.fade = [skin, mirrorSkin, glowMat].map(m => ({ m, base: m.opacity }));
    return group;
  }

  const DARK = new THREE.Color('#20130a');
  const TINTS = [
    [DARK, false], [COLOR.cyan,   true ], [DARK, false],
    [DARK, false], [COLOR.violet, true ], [DARK, false],
    [DARK, false], [COLOR.rose,   true ], [DARK, false],
    [COLOR.mint, true],
  ];

  const people   = new THREE.Group();
  const planDots = new THREE.Group();
  const dotGeo   = new THREE.CircleGeometry(0.26, 18);
  const ringGeo  = new THREE.RingGeometry(0.40, 0.45, 26);
  const roster   = [];
  const WALK_FAR = SUN_Z + 4;      // people stay this side of the light

  for (let i = 0; i < 16; i++) {
    const [color, holo] = TINTS[i % TINTS.length];
    const mesh = makeTeammate(color, holo);
    mesh.scale.setScalar(rand(0.92, 1.08));

    const dotMat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0,
      depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const dot  = new THREE.Mesh(dotGeo,  dotMat);
    const ring = new THREE.Mesh(ringGeo, dotMat);
    dot.rotation.x = ring.rotation.x = -Math.PI / 2;
    dot.position.y = ring.position.y = 0.05;

    roster.push({
      mesh, dot, ring, dotMat,
      lane:  rand(-CORRIDOR.w / 2 + 1.0, CORRIDOR.w / 2 - 1.0),
      z:     rand(WALK_FAR, CORRIDOR.near - 1),
      speed: rand(0.35, 0.95) * (Math.random() < 0.72 ? 1 : -1),
      phase: rand(0, Math.PI * 2),
      sway:  rand(0.15, 0.5),
    });
    people.add(mesh);
    planDots.add(dot, ring);
  }

  /* the featured remote colleague — projected large against the glass */
  const figure = new THREE.Group();
  {
    const FIG_Y = 1.15, FIG_SCALE = 1.85, FIG_Z = -12.5, FIG_X = 2.55;
    const shared = {
      uTime, uFade,
      uA: { value: COLOR.cyan }, uB: { value: COLOR.violet },
    };
    // uBase is the world height the scanlines are measured from, so the
    // reflection reads as a true mirror of the floating projection
    const build = (mirrorValue, baseY) => {
      const mat = shader(FIGURE_FRAG,
                         { ...shared, uMirror: { value: mirrorValue }, uBase: { value: baseY } },
                         { blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
      const g = new THREE.Group();
      g.add(new THREE.Mesh(bodyGeo, mat));
      const head = new THREE.Mesh(headGeo, mat);
      head.position.y = 1.63;
      g.add(head);
      return g;
    };

    const upright = build(1, FIG_Y);
    upright.scale.setScalar(FIG_SCALE);
    upright.position.set(FIG_X, FIG_Y, FIG_Z);

    const echo = build(0.24, -FIG_Y);
    echo.scale.set(FIG_SCALE, -FIG_SCALE, FIG_SCALE);
    echo.position.set(FIG_X, -FIG_Y, FIG_Z);
    asReflection(echo);

    // the projector pad it stands on
    const padMat = new THREE.MeshBasicMaterial({
      color: COLOR.cyan, transparent: true, opacity: 0.5,
      depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const pad = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.78, 40), padMat);
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(FIG_X, 0.03, FIG_Z);

    figure.add(upright, echo, pad);
    // the silhouettes ride the shared uFade uniform; only the pad needs manual fading
    figure.userData.pad = padMat;
  }
  scene.add(figure);

  /* seated teammates along the window wall */
  const seatShape = (() => {
    const s = new THREE.Shape();
    s.moveTo(-0.18, 0.55);
    s.lineTo(-0.22, 1.15);
    s.lineTo(-0.17, 1.33);
    s.lineTo(-0.04, 1.41);
    s.lineTo(0.06, 1.36);
    s.lineTo(0.09, 1.05);
    s.lineTo(0.07, 0.78);
    s.lineTo(0.44, 0.71);
    s.lineTo(0.51, 0.66);
    s.lineTo(0.55, 0.30);
    s.lineTo(0.57, 0.02);
    s.lineTo(0.31, 0.02);
    s.lineTo(0.34, 0.30);
    s.lineTo(0.36, 0.60);
    s.lineTo(0.07, 0.56);
    s.closePath();
    return s;
  })();
  const seatGeo = new THREE.ShapeGeometry(seatShape);
  const seated = new THREE.Group();
  const seatedFade = [];

  const BENCH_Z = [-3.2, -9.4, -17.0];
  BENCH_Z.forEach((bz, i) => {
    const bench = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 0.07, 2.4),
      new THREE.MeshBasicMaterial({ color: 0x2a1c12, transparent: true, opacity: 0.95 })
    );
    bench.position.set(-CORRIDOR.w / 2 + 0.62, 0.52, bz);
    seated.add(bench);
    seatedFade.push({ m: bench.material, base: 0.95 });

    const glowStrip = new THREE.Mesh(
      new THREE.PlaneGeometry(2.4, 0.04),
      new THREE.MeshBasicMaterial({
        color: COLOR.warm, transparent: true, opacity: 0.7,
        depthWrite: false, blending: THREE.AdditiveBlending,
      })
    );
    glowStrip.rotation.y = Math.PI / 2;
    glowStrip.position.set(-CORRIDOR.w / 2 + 0.36, 0.50, bz);
    seated.add(glowStrip);
    seatedFade.push({ m: glowStrip.material, base: 0.7 });

    const mat = new THREE.MeshBasicMaterial({
      color: i === 1 ? COLOR.rose : DARK, transparent: true, opacity: 0.90,
      depthWrite: false, side: THREE.DoubleSide,
    });
    // the shape already sits: hips at bench height, feet on the floor
    const person = new THREE.Group();
    person.add(new THREE.Mesh(seatGeo, mat));
    const head = new THREE.Mesh(headGeo, mat);
    head.position.set(-0.05, 1.51, 0);
    person.add(head);
    person.position.set(-CORRIDOR.w / 2 + 0.72, 0, bz + rand(-0.4, 0.4));
    person.scale.setScalar(rand(0.94, 1.04));
    seated.add(person);
    seatedFade.push({ m: mat, base: 0.92 });
  });
  scene.add(seated);

  scene.add(people, planDots);

  /* ── light shafts ────────────────────────────────────────────── */

  const shafts = new THREE.Group();
  for (let i = 0; i < 6; i++) {
    const shaft = new THREE.Mesh(
      new THREE.PlaneGeometry(CORRIDOR.w * 1.22, rand(0.45, 0.9)),
      shader(SHAFT_FRAG, {
        uTime, uFade, uPhase: { value: i * 1.7 },
        uColor: { value: i % 3 === 0 ? COLOR.gold : COLOR.warm },
      }, { blending: THREE.AdditiveBlending })
    );
    // raking down from the window wall, well ahead of the camera
    shaft.position.set(rand(-0.6, 0.6), rand(2.0, 4.2), -8 - i * rand(4.5, 7));
    shaft.rotation.z = rand(-0.30, -0.13);
    shafts.add(shaft);
  }
  scene.add(shafts);

  /* ── floor plan overlay ──────────────────────────────────────── */

  const plan = new THREE.Group();
  const planLineMat = new THREE.LineBasicMaterial({
    color: COLOR.cyan, transparent: true, opacity: 0, depthWrite: false,
  });
  const planLabels = [];

  for (const r of ROOMS) {
    const hw = r.w / 2, hd = r.d / 2;
    plan.add(new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(r.x - hw, 0.06, r.z - hd), new THREE.Vector3(r.x + hw, 0.06, r.z - hd),
        new THREE.Vector3(r.x + hw, 0.06, r.z + hd), new THREE.Vector3(r.x - hw, 0.06, r.z + hd),
        new THREE.Vector3(r.x - hw, 0.06, r.z - hd),
      ]),
      planLineMat
    ));

    const { texture, aspect } = labelTexture(r.name);
    const lw = Math.min(r.w * 0.7, 3.4);
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(lw, lw / aspect),
      new THREE.MeshBasicMaterial({
        map: texture, transparent: true, opacity: 0,
        depthWrite: false, blending: THREE.AdditiveBlending,
      })
    );
    label.rotation.x = -Math.PI / 2;
    label.position.set(r.x, 0.07, r.z + r.d / 2 - lw / aspect);
    plan.add(label);
    planLabels.push(label.material);
  }

  // corridor spine + threshold marks
  plan.add(new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-CORRIDOR.w / 2, 0.06, CORRIDOR.near),
      new THREE.Vector3(-CORRIDOR.w / 2, 0.06, FAR_Z),
      new THREE.Vector3( CORRIDOR.w / 2, 0.06, FAR_Z),
      new THREE.Vector3( CORRIDOR.w / 2, 0.06, CORRIDOR.near),
    ]),
    planLineMat
  ));
  scene.add(plan);

  /* ── dust ────────────────────────────────────────────────────── */

  const DUST = 700;
  const dustPos  = new Float32Array(DUST * 3);
  const dustRise = new Float32Array(DUST);
  for (let i = 0; i < DUST; i++) {
    dustPos[i * 3]     = rand(-CORRIDOR.w / 2, CORRIDOR.w / 2);
    dustPos[i * 3 + 1] = rand(0.2, CORRIDOR.h);
    dustPos[i * 3 + 2] = rand(FAR_Z, CORRIDOR.near);
    dustRise[i] = 0.05 + Math.random() * 0.12;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
    map: glowTex, color: COLOR.gold, size: 0.075, sizeAttenuation: true,
    transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  scene.add(dust);

  /* ── post-processing ─────────────────────────────────────────── */

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.42, 0.38, 0.80);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  /* ── loop ────────────────────────────────────────────────────── */

  const pointer  = { x: 0, y: 0 };
  const smoothed = { x: 0, y: 0 };
  const camLook  = VIEW['3d'].look.clone();
  const reduced  = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clock    = new THREE.Clock();

  let mode = '3d';
  let blend = 0;                 // 0 = 3D · 1 = 2D
  let running = true;

  /* The canvas is sized by CSS, so the drawing buffer has to chase it. Every
     frame checks the element against the buffer and only reacts when they
     drift — two integer compares, and it self-heals from a resize event that
     never arrived (monitor swap, DPI change, a tab restored from bfcache). */
  function resize() {
    const w   = canvas.clientWidth  || window.innerWidth;
    const h   = canvas.clientHeight || window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio, 1.85);

    if (renderer.getPixelRatio() !== dpr) renderer.setPixelRatio(dpr);
    camera.aspect = w / h;
    camera.fov = w / h < 0.85 ? 60 : 44;        // widen on portrait screens
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
  }

  /** True when the backing buffer no longer matches the element on screen. */
  function sizeDrifted() {
    const dpr = Math.min(window.devicePixelRatio, 1.85);
    const w = Math.floor((canvas.clientWidth  || window.innerWidth)  * dpr);
    const h = Math.floor((canvas.clientHeight || window.innerHeight) * dpr);
    return canvas.width !== w || canvas.height !== h;
  }

  function frame() {
    if (!running) return;
    requestAnimationFrame(frame);

    if (sizeDrifted()) resize();

    const dt = Math.min(clock.getDelta(), 0.05);
    const t  = (uTime.value += dt);

    /* view cross-fade */
    blend = damp(blend, mode === '2d' ? 1 : 0, 3.2, dt);
    const e = blend * blend * (3 - 2 * blend);        // smoothstep
    const solid = 1 - e;

    uPlan.value = e;
    uFade.value = solid;
    planGroundMat.uniforms.uOpacity.value = e;
    planLineMat.opacity = e * 0.6;
    for (const m of planLabels) m.opacity = e * 0.9;
    dust.material.opacity = solid * 0.5;
    bloom.strength = 0.42 - e * 0.16;

    /* camera */
    smoothed.x = damp(smoothed.x, pointer.x, 2.4, dt);
    smoothed.y = damp(smoothed.y, pointer.y, 2.4, dt);
    const target = VIEW[mode];
    const sway = reduced ? 0 : solid;
    const px = smoothed.x * sway;
    const py = smoothed.y * sway;

    camera.position.x = damp(camera.position.x, target.pos.x + px * 0.9 + Math.sin(t * 0.22) * 0.10 * sway, 4.5, dt);
    camera.position.y = damp(camera.position.y, target.pos.y - py * 0.34 + Math.sin(t * 0.31) * 0.045 * sway, 4.5, dt);
    camera.position.z = damp(camera.position.z, target.pos.z, 3.0, dt);

    camLook.x = damp(camLook.x, target.look.x + px * 1.6, 4.0, dt);
    camLook.y = damp(camLook.y, target.look.y - py * 0.8, 4.0, dt);
    camLook.z = damp(camLook.z, target.look.z, 3.0, dt);
    camera.lookAt(camLook);

    /* teammates — silhouettes in 3D, live dots on the plan */
    for (const p of roster) {
      if (!p.static) {
        p.z += p.speed * dt;
        if (p.z > CORRIDOR.near + 2) p.z = WALK_FAR;
        if (p.z < WALK_FAR)          p.z = CORRIDOR.near + 1;
      }
      const x   = p.lane + Math.sin(t * 0.35 + p.phase) * p.sway;
      const bob = p.static ? 0 : Math.abs(Math.sin(t * 2.1 * Math.abs(p.speed) + p.phase)) * 0.035;

      p.mesh.position.set(x, bob, p.z);
      p.mesh.userData.upright.rotation.y = Math.sin(t * 0.3 + p.phase) * 0.12;
      for (const f of p.mesh.userData.fade) f.m.opacity = f.base * solid;

      if (p.dot) {
        p.dot.position.x = p.ring.position.x = x;
        p.dot.position.z = p.ring.position.z = p.z;
        p.dotMat.opacity = e * (0.55 + 0.25 * Math.sin(t * 2 + p.phase));
      }
    }
    /* the featured hologram + the seated crowd */
    figure.userData.pad.opacity = solid * (0.34 + 0.20 * Math.sin(t * 1.4));
    for (const f of seatedFade) f.m.opacity = f.base * solid;

    const inRoom = solid > 0.02;
    people.visible = seated.visible = figure.visible = inRoom;
    holos.visible  = echoes.visible = shafts.visible = inRoom;
    sun.visible    = sunEcho.visible = ceiling.visible = inRoom;
    leftWall.visible = rightWall.visible = inRoom;
    planDots.visible = plan.visible = e > 0.02;
    planGround.visible = e > 0.01;

    /* ambient drift — panels breathe, reflections follow */
    for (const [panel, echo] of holoPairs) {
      panel.position.y += Math.sin(t * 0.4 + panel.position.z) * panel.userData.drift * dt * 0.4;
      echo.position.y = -panel.position.y;
    }
    const dp = dustGeo.attributes.position;
    for (let i = 0; i < DUST; i++) {
      const y = dp.array[i * 3 + 1] + dustRise[i] * dt;
      dp.array[i * 3 + 1] = y > CORRIDOR.h ? 0.15 : y;
    }
    dp.needsUpdate = true;

    composer.render();
  }

  resize();

  /* Nothing here is fetched — the whole room is procedural — so "loading" is
     really shader compilation plus the first frame. compileAsync warms every
     program off the critical path; without it the first render blocks for a
     few hundred ms and the entrance stutters exactly where it should glide.
     `ready` resolves once a real frame is on the canvas, so the loader is
     hiding actual work rather than counting down a timer. */
  const ready = (async () => {
    try {
      if (typeof renderer.compileAsync === 'function') {
        await renderer.compileAsync(scene, camera);
      }
    } catch {
      /* compilation hints are best-effort — fall through to lazy compile */
    }
    frame();                                        // first real frame
    await new Promise(r => requestAnimationFrame(r));  // let it reach the screen
  })();

  return {
    ready,
    setMode(next) { mode = next === '2d' ? '2d' : '3d'; },
    setPointer(x, y) { pointer.x = x; pointer.y = y; },
    resize,
    stop() { running = false; },
    start() { if (!running) { running = true; clock.getDelta(); frame(); } },
  };
}
