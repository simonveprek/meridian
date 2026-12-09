"use client";

// A light globe for the landing page: canvas 2D and an orthographic projection, no WebGL.
// It turns on its own, shades economies by stress, and shows shipments moving along the lanes.
import { useEffect, useRef } from "react";
import { geoDistance, geoGraticule10, geoOrthographic, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import atlas from "world-atlas/countries-110m.json";
import { world } from "@/lib/sim";
import type { LonLat, Run } from "@/engine/sim/types";

export interface GlobeFrame {
  run: Run | null;
  day: number;
  /** Where the camera should look; null lets the globe turn freely. */
  focus: LonLat | null;
  /** True while a simulation is on screen: the globe comes forward and centres. */
  live: boolean;
}

type Poly = GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
const RED = "235, 98, 99";

function prepare() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const topo = atlas as any;
  const all = (feature(topo, topo.objects.countries) as unknown as GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon>).features;
  const modelled: { i: number; name: string; at: LonLat; f: Poly }[] = [];
  const rest: Poly[] = [];
  for (const f of all) {
    const c = world.countryByNum.get(String(f.id));
    if (c) modelled.push({ i: world.countries.indexOf(c), name: c.name, at: c.coordinates, f });
    else rest.push(f);
  }
  const lanes = world.edges
    .filter((e) => !e.candidate && !e.hidden && world.nodes[e.supplier].countryId !== world.nodes[e.buyer].countryId)
    .sort((a, b) => b.baseFlow - a.baseFlow)
    .slice(0, 130)
    .map((e, n) => {
      // Cumulative length along the lane, so a shipment can be placed at any share of the way.
      const acc = [0];
      for (let k = 1; k < e.path.length; k++) acc.push(acc[k - 1] + geoDistance(e.path[k - 1], e.path[k]));
      return { idx: e.idx, base: e.baseFlow, path: e.path, acc, line: { type: "LineString" as const, coordinates: e.path }, offset: (n * 0.618) % 1, pace: 0.035 + ((n * 7) % 11) * 0.004 };
    });
  const top = Math.max(...lanes.map((l) => l.base));
  return { modelled, rest: { type: "FeatureCollection" as const, features: rest }, lanes, top, graticule: geoGraticule10() };
}

function along(l: { path: LonLat[]; acc: number[] }, share: number): LonLat {
  const want = share * l.acc[l.acc.length - 1];
  let k = 1;
  while (k < l.acc.length - 1 && l.acc[k] < want) k++;
  const span = l.acc[k] - l.acc[k - 1] || 1;
  const u = (want - l.acc[k - 1]) / span;
  const a = l.path[k - 1], b = l.path[k];
  let dLon = b[0] - a[0];
  if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
  return [a[0] + dLon * u, a[1] + (b[1] - a[1]) * u];
}

export function Globe({ frame, className }: { frame: () => GlobeFrame; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const read = useRef(frame);
  read.current = frame;

  useEffect(() => {
    const cv = ref.current;
    const g = cv?.getContext("2d");
    if (!cv || !g) return;
    const data = prepare();
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = 0, h = 0, raf = 0, last = performance.now(), t = 0;
    let lon = 20, lat = 16, cx = 0, cy = 0, R = 0, first = true;
    let drag: { x: number; y: number; lon: number; lat: number } | null = null;
    let held = 0;

    const size = () => {
      w = cv.clientWidth; h = cv.clientHeight;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const ro = new ResizeObserver(size);
    ro.observe(cv);
    size();

    const down = (e: PointerEvent) => { drag = { x: e.clientX, y: e.clientY, lon, lat }; cv.setPointerCapture(e.pointerId); };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      lon = drag.lon - ((e.clientX - drag.x) / R) * 60;
      lat = Math.max(-60, Math.min(60, drag.lat + ((e.clientY - drag.y) / R) * 60));
      held = performance.now();
    };
    const up = () => { drag = null; };
    cv.addEventListener("pointerdown", down);
    cv.addEventListener("pointermove", move);
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", up);

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now; t += dt;
      const f = read.current();
      const run = f.run, day = Math.min(run ? run.horizon : 0, Math.max(0, Math.floor(f.day)));

      // Idle, the globe rises from the bottom like a horizon. Live, it comes to the centre.
      const wantR = f.live ? Math.min(w * 0.3, h * 0.36) : Math.max(w * 0.46, h * 0.62);
      const wantY = f.live ? h * 0.5 : h * 0.47 + wantR;
      const ease = first ? 1 : 1 - Math.exp(-dt * 2.6);
      first = false;
      R += (wantR - R) * ease; cx += (w / 2 - cx) * ease; cy += (wantY - cy) * ease;

      if (!drag && now - held > 2500) {
        if (f.focus) {
          let d = f.focus[0] - lon;
          d = ((d + 540) % 360) - 180;
          const k = 1 - Math.exp(-dt * 1.4);
          lon += d * k; lat += (Math.max(-45, Math.min(45, f.focus[1] * 0.75)) - lat) * k;
        } else if (!still) {
          lon += dt * (f.live ? 2.5 : 4.5);
          lat += (16 - lat) * (1 - Math.exp(-dt * 0.8));
        }
      }

      const projection = geoOrthographic().scale(R).translate([cx, cy]).rotate([-lon, -lat]).clipAngle(90);
      const path = geoPath(projection, g);
      const centre: LonLat = [lon, lat];
      g.clearRect(0, 0, w, h);

      // Atmosphere, then the sphere itself.
      const halo = g.createRadialGradient(cx, cy, R * 0.97, cx, cy, R * 1.22);
      halo.addColorStop(0, "rgba(150, 185, 255, 0.22)"); halo.addColorStop(0.4, "rgba(120, 150, 255, 0.07)"); halo.addColorStop(1, "rgba(120, 150, 255, 0)");
      g.fillStyle = halo; g.beginPath(); g.arc(cx, cy, R * 1.22, 0, 6.2832); g.fill();
      const body = g.createRadialGradient(cx - R * 0.35, cy - R * 0.45, R * 0.1, cx, cy, R);
      body.addColorStop(0, "#151c2a"); body.addColorStop(0.6, "#0a0e16"); body.addColorStop(1, "#04060a");
      g.fillStyle = body; g.beginPath(); path({ type: "Sphere" }); g.fill();

      g.lineWidth = 0.5; g.strokeStyle = "rgba(255, 255, 255, 0.045)";
      g.beginPath(); path(data.graticule); g.stroke();

      g.fillStyle = "rgba(255, 255, 255, 0.1)"; g.strokeStyle = "rgba(255, 255, 255, 0.14)";
      g.beginPath(); path(data.rest); g.fill(); g.stroke();
      for (const c of data.modelled) {
        const s = run ? Math.min(1, run.countryStress[day * run.nCountries + c.i] * 2.2) : 0;
        g.fillStyle = s > 0.02 ? `rgba(${RED}, ${0.16 + s * 0.74})` : "rgba(255, 255, 255, 0.15)";
        g.strokeStyle = s > 0.02 ? `rgba(${RED}, 0.9)` : "rgba(255, 255, 255, 0.3)";
        g.beginPath(); path(c.f); g.fill(); g.stroke();
      }

      // Lanes, and shipments moving along them. A lane that has lost its flow turns red and empties.
      for (const l of data.lanes) {
        const ratio = run ? run.edgeFlow[day * run.nEdges + l.idx] / l.base : 1;
        const hit = ratio < 0.75;
        g.lineWidth = 0.5 + (l.base / data.top) * 1.6;
        g.strokeStyle = hit ? `rgba(${RED}, 0.85)` : `rgba(255, 255, 255, ${0.07 + Math.min(1, ratio) * 0.2})`;
        g.beginPath(); path(l.line); g.stroke();
        if (still || ratio < 0.08) continue;
        const p = along(l, (t * l.pace + l.offset) % 1);
        if (geoDistance(p, centre) > 1.5) continue;
        const at = projection(p);
        if (!at) continue;
        g.fillStyle = hit ? `rgba(${RED}, 1)` : "rgba(255, 255, 255, 0.95)";
        g.beginPath(); g.arc(at[0], at[1], hit ? 1.6 : 1.3 + (l.base / data.top) * 0.9, 0, 6.2832); g.fill();
      }

      // Capitals, and a label on the economies that are hurting.
      g.font = "500 11px var(--font-geist-sans), system-ui, sans-serif"; g.textAlign = "center";
      for (const c of data.modelled) {
        if (geoDistance(c.at, centre) > 1.45) continue;
        const at = projection(c.at);
        if (!at) continue;
        const s = run ? run.countryStress[day * run.nCountries + c.i] : 0;
        g.fillStyle = "#fff"; g.beginPath(); g.arc(at[0], at[1], 1.8, 0, 6.2832); g.fill();
        if (f.live && s > 0.06) {
          const text = `${c.name} ${Math.round(s * 100)}%`;
          g.lineWidth = 3; g.strokeStyle = "rgba(0, 0, 0, 0.8)"; g.strokeText(text, at[0], at[1] - 8);
          g.fillStyle = "#fff"; g.fillText(text, at[0], at[1] - 8);
        }
      }

      // Shade the far limb so the sphere reads as round.
      const limb = g.createRadialGradient(cx - R * 0.25, cy - R * 0.3, R * 0.55, cx, cy, R);
      limb.addColorStop(0, "rgba(0, 0, 0, 0)"); limb.addColorStop(1, "rgba(0, 0, 0, 0.55)");
      g.fillStyle = limb; g.beginPath(); g.arc(cx, cy, R, 0, 6.2832); g.fill();

      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf); ro.disconnect();
      cv.removeEventListener("pointerdown", down); cv.removeEventListener("pointermove", move);
      cv.removeEventListener("pointerup", up); cv.removeEventListener("pointercancel", up);
    };
  }, []);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
