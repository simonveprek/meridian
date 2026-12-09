import { Vector3 } from 'three';
import type { LonLat, Mode } from '../sim/types';

export const DEG = Math.PI / 180;

/** lon/lat (degrees) → point on a sphere of radius r. +Y is north, lon 0 faces +X. */
export function ll2v(lon: number, lat: number, r = 1, out = new Vector3()): Vector3 {
  const la = lat * DEG;
  const lo = lon * DEG;
  return out.set(r * Math.cos(la) * Math.cos(lo), r * Math.sin(la), -r * Math.cos(la) * Math.sin(lo));
}

export function v2ll(v: Vector3): LonLat {
  const r = v.length();
  return [Math.atan2(-v.z, v.x) / DEG, Math.asin(v.y / r) / DEG];
}

/** Spherical interpolation between two unit vectors. */
export function slerp(a: Vector3, b: Vector3, t: number, out = new Vector3()): Vector3 {
  const dot = Math.min(1, Math.max(-1, a.dot(b)));
  const omega = Math.acos(dot);
  if (omega < 1e-6) return out.copy(a);
  const s = Math.sin(omega);
  const ka = Math.sin((1 - t) * omega) / s;
  const kb = Math.sin(t * omega) / s;
  return out.set(a.x * ka + b.x * kb, a.y * ka + b.y * kb, a.z * ka + b.z * kb);
}

/** Split a lon/lat segment so no piece is longer than `maxDeg` (straight in lon/lat space). */
export function densify(a: LonLat, b: LonLat, maxDeg: number, emit: (p: LonLat, q: LonLat) => void) {
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / maxDeg));
  let prev = a;
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const cur: LonLat = i === n ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    emit(prev, cur);
    prev = cur;
  }
}

export interface Path3 { pts: Float32Array; n: number; length: number }

/** Build an evenly sampled 3D polyline for a trade link. Air arcs lift off the surface; sea lanes hug it. */
export function buildPath(path: LonLat[], mode: Mode, step = 0.012): Path3 {
  let ctrl = path.map(([lon, lat]) => ll2v(lon, lat));
  if (mode === 'sea' && ctrl.length > 2) {
    // Chaikin corner cutting, twice, so lanes bend instead of kinking at waypoints.
    for (let k = 0; k < 2; k++) {
      const next = [ctrl[0]];
      for (let i = 0; i < ctrl.length - 1; i++) {
        next.push(ctrl[i].clone().lerp(ctrl[i + 1], 0.25).normalize(), ctrl[i].clone().lerp(ctrl[i + 1], 0.75).normalize());
      }
      next.push(ctrl[ctrl.length - 1]);
      ctrl = next;
    }
  }
  const dense: Vector3[] = [ctrl[0].clone()];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const ang = ctrl[i].angleTo(ctrl[i + 1]);
    const n = Math.max(1, Math.ceil(ang / (step * 0.5)));
    for (let k = 1; k <= n; k++) dense.push(slerp(ctrl[i], ctrl[i + 1], k / n));
  }
  const cum = new Float32Array(dense.length);
  for (let i = 1; i < dense.length; i++) cum[i] = cum[i - 1] + dense[i].distanceTo(dense[i - 1]);
  const total = cum[dense.length - 1];
  const n = Math.min(420, Math.max(6, Math.round(total / step) + 1));
  const pts = new Float32Array(n * 3);
  // Every link leaves the surface so it reads as a layer above the terrain: air
  // freight arcs high, sea lanes climb quickly to a cruising shell, land hops low.
  const arc = mode === 'air' ? 0.05 + 0.26 * (total / Math.PI) : mode === 'land' ? Math.min(0.03, 0.008 + total * 0.12) : 0;
  const shell = mode === 'sea' ? 0.03 : 0;
  const ramp = Math.min(0.09, total / 2);
  const tmp = new Vector3();
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const d = t * total;
    while (j < dense.length - 2 && cum[j + 1] < d) j++;
    const span = cum[j + 1] - cum[j] || 1;
    const edge = Math.min(1, Math.min(d, total - d) / ramp);
    const lift = arc * Math.sin(Math.PI * t) + shell * edge * edge * (3 - 2 * edge);
    tmp.copy(dense[j]).lerp(dense[j + 1], (d - cum[j]) / span).normalize().multiplyScalar(1.0045 + lift);
    pts[i * 3] = tmp.x; pts[i * 3 + 1] = tmp.y; pts[i * 3 + 2] = tmp.z;
  }
  return { pts, n, length: total };
}

export function samplePath(p: Path3, t: number, out: Vector3): Vector3 {
  const f = Math.min(1, Math.max(0, t)) * (p.n - 1);
  const i = Math.min(p.n - 2, Math.floor(f));
  const k = f - i;
  const a = i * 3;
  return out.set(
    p.pts[a] + (p.pts[a + 3] - p.pts[a]) * k,
    p.pts[a + 1] + (p.pts[a + 4] - p.pts[a + 1]) * k,
    p.pts[a + 2] + (p.pts[a + 5] - p.pts[a + 2]) * k,
  );
}
