"use client";
// Copied from the Meridian app by scripts/sync-engine.mjs. Edit the original, then sync.
import { useEffect, useRef } from 'react';

const HEIGHT = 190; // how far above the input the snow is drawn
const DEEPEST = 15; // the drift never gets taller than this
const CORNER = 26; // the input's corners are rounded, so the drift thins out towards them
const REACH = 64; // how far the pointer's push is felt

interface Flake { x: number; y: number; vx: number; vy: number; r: number; z: number; fall: number; sway: number; swayRate: number; a: number; loose: boolean }

/**
 * Snow falling onto the element below it and gathering along its top edge. It drifts on a wind
 * that gusts, swirls away from the pointer, and the drift can be brushed off with the pointer.
 * Decorative: it never takes pointer events itself.
 */
export function Snow() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    const g = cv?.getContext('2d');
    if (!cv || !g) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = 0, raf = 0, last = performance.now(), t = 0;
    let drift = new Float32Array(0), scratch = new Float32Array(0);
    let flakes: Flake[] = [];
    // Pointer in canvas coordinates, with a smoothed velocity.
    const mouse = { x: -999, y: -999, vx: 0, vy: 0, seen: 0 };

    const room = (x: number) => {
      const edge = Math.max(0, Math.min(x, w - x) - 3) / CORNER;
      // Uneven ground: the drift is allowed to sit a little higher in some places than others.
      const lumps = 0.78 + 0.22 * Math.sin(x * 0.021 + 1.3) * Math.sin(x * 0.0063 + 0.4);
      return DEEPEST * lumps * Math.min(1, edge * edge * (3 - 2 * Math.min(1, edge)));
    };
    const spawn = (anywhere: boolean): Flake => {
      const z = 0.35 + Math.random() * 0.65; // depth: far flakes are small, faint and slow
      return {
        x: Math.random() * (w + 80) - 40, y: anywhere ? Math.random() * HEIGHT : -8, vx: 0, vy: 0,
        r: (0.7 + Math.random() * 1.9) * z, z, fall: (14 + Math.random() * 22) * (0.5 + z * 0.7),
        sway: Math.random() * 6.28, swayRate: 0.6 + Math.random() * 1.4, a: 0.3 + 0.65 * z, loose: false,
      };
    };

    const size = () => {
      w = cv.clientWidth;
      cv.width = Math.round(w * dpr); cv.height = Math.round(HEIGHT * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const old = drift;
      drift = new Float32Array(Math.max(2, Math.ceil(w)));
      scratch = new Float32Array(drift.length);
      for (let i = 0; i < drift.length; i++) drift[i] = Math.min(room(i), old.length ? old[Math.floor((i / drift.length) * old.length)] : still ? room(i) * 0.7 : 0);
      flakes = Array.from({ length: still ? 0 : Math.round(w / 9) }, () => spawn(true));
    };
    const ro = new ResizeObserver(size);
    ro.observe(cv);
    size();

    const onMove = (e: PointerEvent) => {
      const b = cv.getBoundingClientRect();
      const x = e.clientX - b.left, y = e.clientY - b.top, now = performance.now();
      const dt = Math.max(8, now - mouse.seen) / 1000;
      if (mouse.x > -900) { mouse.vx += ((x - mouse.x) / dt - mouse.vx) * 0.5; mouse.vy += ((y - mouse.y) / dt - mouse.vy) * 0.5; }
      mouse.x = x; mouse.y = y; mouse.seen = now;
    };
    const onLeave = () => { mouse.x = mouse.y = -999; mouse.vx = mouse.vy = 0; };
    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerleave', onLeave);

    const at = (x: number) => Math.min(drift.length - 1, Math.max(0, Math.round(x)));
    /** A flake settles as a soft mound whose width depends on its size. */
    const land = (x: number, r: number) => {
      const i = at(x), spread = 5 + r * 4;
      for (let k = -Math.ceil(spread * 2); k <= spread * 2; k++) {
        const j = i + k;
        if (j < 0 || j >= drift.length) continue;
        drift[j] = Math.min(room(j), drift[j] + r * 1.3 * Math.exp(-(k * k) / (spread * spread)));
      }
    };
    /** The pointer brushing the drift knocks snow loose, and it flies off the way the pointer was going. */
    const brush = () => {
      if (mouse.x < 0 || mouse.x > w) return;
      const top = HEIGHT - drift[at(mouse.x)], speed = Math.hypot(mouse.vx, mouse.vy);
      if (mouse.y < top - 12 || mouse.y > HEIGHT + 26 || speed < 30) return;
      const radius = 16, power = Math.min(1, speed / 500);
      let taken = 0;
      for (let k = -radius; k <= radius; k++) {
        const j = at(mouse.x) + k;
        if (j < 0 || j >= drift.length) continue;
        const cut = drift[j] * power * 0.5 * (1 - (k * k) / (radius * radius));
        drift[j] -= cut; taken += cut;
      }
      for (let n = Math.min(6, Math.floor(taken / 1.6)); n > 0; n--) {
        const f = spawn(false);
        f.x = mouse.x + (Math.random() - 0.5) * radius * 1.6; f.y = top - Math.random() * 4;
        f.vx = mouse.vx * (0.15 + Math.random() * 0.25) + (Math.random() - 0.5) * 60;
        f.vy = -40 - Math.random() * 90 - Math.abs(mouse.vx) * 0.12;
        f.z = 1; f.r = 0.9 + Math.random() * 1.6; f.a = 0.95; f.loose = true;
        if (flakes.length < 600) flakes.push(f);
      }
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now; t += dt;
      // The pointer's velocity dies away when it stops.
      if (now - mouse.seen > 60) { mouse.vx *= 0.85; mouse.vy *= 0.85; }
      // Wind: a slow breeze that changes direction, with gusts riding on it.
      const wind = Math.sin(t * 0.23) * 9 + Math.sin(t * 0.71 + 1.7) * 5 + Math.max(0, Math.sin(t * 0.13 + 4)) ** 6 * 26;
      if (!still) brush();

      g.clearRect(0, 0, w, HEIGHT);
      g.fillStyle = '#fff';
      for (let n = flakes.length - 1; n >= 0; n--) {
        const f = flakes[n];
        f.sway += dt * f.swayRate;
        // Each flake eases towards the air around it: the wind, its own flutter, and its fall speed.
        let ax = (wind * f.z + Math.sin(f.sway) * 11 + Math.sin(f.sway * 2.3 + f.x * 0.02) * 4 - f.vx) * 1.6;
        let ay = (f.fall - f.vy) * (f.loose ? 0.9 : 2.2) + (f.loose ? 120 : 0);
        const dx = f.x - mouse.x, dy = f.y - mouse.y, d2 = dx * dx + dy * dy;
        if (d2 < REACH * REACH) {
          // Near the pointer the air is pushed aside and dragged along with it.
          const d = Math.sqrt(d2) + 0.001, k = (1 - d / REACH) ** 2;
          ax += (dx / d) * 520 * k + mouse.vx * 2.4 * k;
          ay += (dy / d) * 520 * k + mouse.vy * 2.4 * k;
        }
        f.vx += ax * dt; f.vy += ay * dt;
        f.x += f.vx * dt; f.y += f.vy * dt;
        const floor = HEIGHT - drift[at(f.x)];
        if (f.y >= floor - f.r && f.vy > 0) {
          if (f.x > 0 && f.x < w) land(f.x, f.r);
          if (f.loose) flakes.splice(n, 1); else Object.assign(f, spawn(false));
          continue;
        }
        if (f.x < -60 || f.x > w + 60 || f.y < -40) { if (f.loose) flakes.splice(n, 1); else Object.assign(f, spawn(false)); continue; }
        // Fade in from the top so the snow has no hard upper edge.
        g.globalAlpha = f.a * Math.min(1, Math.max(0, f.y) / 54);
        g.beginPath(); g.arc(f.x, f.y, f.r, 0, 6.2832); g.fill();
      }

      // The drift relaxes like loose powder (steep sides slump) and slowly packs down, so more can always gather.
      if (!still) {
        for (let pass = 0; pass < 2; pass++) {
          for (let i = 0; i < drift.length; i++) scratch[i] = (drift[Math.max(0, i - 1)] + drift[i] * 2 + drift[Math.min(drift.length - 1, i + 1)]) / 4;
          for (let i = 0; i < drift.length; i++) drift[i] = Math.min(room(i), drift[i] + (scratch[i] - drift[i]) * 0.35);
        }
        for (let i = 0; i < drift.length; i++) drift[i] *= 1 - dt * 0.004;
      }

      // Draw the drift as one soft body: a smooth curve, lit from above and cool at the base.
      const step = 6;
      g.globalAlpha = 1;
      g.beginPath(); g.moveTo(0, HEIGHT + 1); g.lineTo(0, HEIGHT - drift[0]);
      for (let x = step; x < w; x += step) {
        const y0 = HEIGHT - drift[at(x - step / 2)], y1 = HEIGHT - drift[at(x)];
        g.quadraticCurveTo(x - step / 2, y0, x, (y0 + y1) / 2 + (y1 - y0) / 2);
      }
      g.lineTo(w, HEIGHT - drift[drift.length - 1]); g.lineTo(w, HEIGHT + 1); g.closePath();
      const shade = g.createLinearGradient(0, HEIGHT - DEEPEST, 0, HEIGHT);
      shade.addColorStop(0, '#ffffff'); shade.addColorStop(0.55, '#f1f6ff'); shade.addColorStop(1, '#c4d6f2');
      g.fillStyle = shade;
      g.shadowColor = 'rgba(170, 205, 255, 0.5)'; g.shadowBlur = 9;
      g.fill();
      g.shadowBlur = 0;
      if (!still) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf); ro.disconnect();
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerleave', onLeave);
    };
  }, []);

  return <canvas ref={ref} className="snow" aria-hidden="true" style={{ height: HEIGHT }} />;
}
