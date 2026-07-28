/* ══════════════════════════════════════════════════════════════════
   Alsa Office — page wiring
   ══════════════════════════════════════════════════════════════════ */

const body   = document.body;
const canvas = document.getElementById('scene');
const toggle = document.getElementById('toggle');

/* ── boot the WebGL stage (degrades to the CSS gradient) ───────── */

let stage = null;

/* The loader must never outlast the scene, and never look like a stall:
   MIN keeps a fast machine from flashing it, CAP guarantees it leaves even
   if the scene never reports ready (lost context, throttled background tab). */
const MIN_HOLD_MS = 850;
const CAP_MS      = 6000;

const started = performance.now();
const wait    = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const { createScene } = await import('./scene.js');
  stage = createScene(canvas);
  await Promise.race([stage.ready, wait(CAP_MS)]);
} catch (err) {
  console.warn('[alsa] WebGL stage unavailable, falling back to the static grade.', err);
}

const held = performance.now() - started;
if (held < MIN_HOLD_MS) await wait(MIN_HOLD_MS - held);

/* Order matters: bring the canvas up first so it is already fading in
   behind the loader, then lift the loader off it, then stage the copy. */
if (stage) body.classList.add('is-live');
requestAnimationFrame(() => {
  body.classList.add('is-loaded');
  requestAnimationFrame(() => body.classList.add('is-ready'));
});

/* ── 2D ⇄ 3D view switch ───────────────────────────────────────── */

function setMode(mode) {
  toggle.dataset.mode = mode;
  for (const b of toggle.querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
  }
  stage?.setMode(mode);
}

toggle.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-mode]');
  if (btn) setMode(btn.dataset.mode);
});

setMode('3d');

/* ── camera parallax ───────────────────────────────────────────── */

if (stage && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    stage.setPointer(
      (e.clientX / window.innerWidth  - 0.5) * 2,
      (e.clientY / window.innerHeight - 0.5) * 2
    );
  }, { passive: true });

  window.addEventListener('pointerleave', () => stage.setPointer(0, 0), { passive: true });

  // gentle device-tilt parallax on phones
  window.addEventListener('deviceorientation', (e) => {
    if (e.gamma == null || e.beta == null) return;
    stage.setPointer(
      Math.max(-1, Math.min(1, e.gamma / 35)),
      Math.max(-1, Math.min(1, (e.beta - 45) / 45))
    );
  }, { passive: true });
}

/* ── housekeeping ──────────────────────────────────────────────── */

/* Observe the canvas itself rather than the window: it fires on the layout
   change that actually matters, with no debounce lag. The render loop also
   checks for drift each frame, so this is the fast path, not the safety net. */
if (stage) {
  if ('ResizeObserver' in window) {
    new ResizeObserver(() => stage.resize()).observe(canvas);
  } else {
    window.addEventListener('resize', () => stage.resize(), { passive: true });
  }
}

document.addEventListener('visibilitychange', () => {
  if (!stage) return;
  document.hidden ? stage.stop() : stage.start();
});
