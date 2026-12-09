// The war layer: what a simulated war looks like on the globe. The attacker's aircraft and fleet
// cross from its own shore into the target, missiles land as strike flashes, and the target's
// defenders and allies meet them.
// Units are symbols of the scenario, not positions of real forces.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { LonLat } from '../sim/types';
import { ll2v, v2ll } from './geo';

export interface Side { id?: string; name: string; at: LonLat }
/** Where a country is on the map: its centre, rough size, and a test for its territory. */
/** Where a tagged force sits, so the camera can visit it. */
export interface Spot { theatre: string; side: 0 | 1; title: string; lonLat: LonLat }
export interface Place { center: LonLat; sizeKm: number; contains: (at: LonLat) => boolean }
export interface Theatre {
  id: string;
  label: string;
  /** Where the fighting is: a country, or a strait. */
  target: Side;
  attacker?: Side;
  /** Countries fighting on the target's side. */
  allies: Side[];
  /** True when the allies were not named in the scenario. */
  assumedAllies?: boolean;
  from: number;
  to: number;
}

/** Glow and contrail colour per side: attackers red, defenders blue. */
const SIDE = [[1, 0.36, 0.3], [0.36, 0.66, 1]] as const;

const KM = 1 / 6371;
const TRAIL = 16;
const CAP = 64;
const MISSILES = 32;
const MSEG = 12;

interface Unit {
  theatre: number;
  side: 0 | 1;
  path: (t: number, out: THREE.Vector3) => void;
  bank: number;
  /** Seconds of flight the contrail covers. */
  trailT: number;
  pos: THREE.Vector3;
}
interface Missile { theatre: number; a: THREE.Vector3; b: THREE.Vector3; phase: number; period: number; arc: number }
interface Tag { el: HTMLDivElement; unit: Unit; on: boolean }
type Painter = (g: CanvasRenderingContext2D, X: (x: number) => number, Y: (y: number) => number, S: (d: number) => number) => void;

/** Merge parts, bake a top-lit shade into vertex colours (the scene has no lights) and map a painted top view onto the model. */
function model(parts: THREE.BufferGeometry[], w: number, h: number, paint: Painter): { geo: THREE.BufferGeometry; map: THREE.CanvasTexture } {
  const flat = parts.map((p) => { const g = p.index ? p.toNonIndexed() : p; g.deleteAttribute('uv'); g.computeVertexNormals(); return g; });
  const geo = mergeGeometries(flat)!;
  geo.computeBoundingBox();
  const { min, max } = geo.boundingBox!;
  const n = geo.getAttribute('normal'), p = geo.getAttribute('position');
  const col = new Float32Array(n.count * 3), uv = new Float32Array(n.count * 2);
  for (let i = 0; i < n.count; i++) {
    const s = Math.min(1.25, 0.72 + 0.5 * Math.max(0, n.getZ(i)) + 0.14 * Math.max(0, n.getX(i)) + 0.08 * Math.max(0, n.getY(i)));
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = s;
    uv[i * 2] = (p.getX(i) - min.x) / (max.x - min.x);
    uv[i * 2 + 1] = (p.getY(i) - min.y) / (max.y - min.y);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));

  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d')!;
  const X = (x: number) => ((x - min.x) / (max.x - min.x)) * w;
  const Y = (y: number) => (1 - (y - min.y) / (max.y - min.y)) * h;
  paint(g, X, Y, (d) => (d / (max.x - min.x)) * w);
  const map = new THREE.CanvasTexture(cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return { geo, map };
}

/** Fine grain so flat paint reads as worn metal. */
function grain(g: CanvasRenderingContext2D, amount: number) {
  const { width: w, height: h } = g.canvas;
  let s = 7;
  for (let i = 0; i < (w * h) / 22; i++) {
    s = (s * 16807) % 2147483647;
    const x = s % w, y = Math.floor(s / w) % h, v = (s >> 8) % 2;
    g.fillStyle = v ? `rgba(255,255,255,${amount})` : `rgba(0,0,0,${amount * 1.4})`;
    g.fillRect(x, y, 1 + (s % 3), 1);
  }
}

const outline = (pts: [number, number][]) => {
  const s = new THREE.Shape();
  pts.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
  for (let i = pts.length - 2; i > 0; i--) s.lineTo(-pts[i][0], pts[i][1]);
  s.closePath();
  return s;
};
const box = (w: number, l: number, h: number, y: number, z: number, x = 0) => new THREE.BoxGeometry(w, l, h).translate(x, y, z + h / 2);

/** A destroyer: long narrow hull, stepped superstructure, mast, a gun forward and a flight deck aft. Bow is +y, up is +z. */
function warship() {
  return model([
    new THREE.ExtrudeGeometry(outline([[0, 1.2], [0.1, 0.78], [0.17, 0.2], [0.17, -0.92], [0.12, -1.05], [0, -1.05]]), { depth: 0.15, bevelEnabled: false }),
    box(0.24, 0.62, 0.13, -0.02, 0.15), box(0.18, 0.26, 0.13, 0.12, 0.28), box(0.12, 0.14, 0.1, 0.1, 0.41),
    box(0.03, 0.03, 0.34, 0.06, 0.5), box(0.2, 0.03, 0.03, 0.06, 0.7),
    box(0.1, 0.1, 0.18, -0.22, 0.28),
    box(0.11, 0.15, 0.07, 0.62, 0.15), box(0.028, 0.26, 0.028, 0.8, 0.18),
    box(0.26, 0.34, 0.02, -0.76, 0.15),
  ], 160, 1024, (g, X, Y, S) => {
    const { width: w, height: h } = g.canvas;
    g.fillStyle = '#8b959c'; g.fillRect(0, 0, w, h); // hull grey
    g.fillStyle = '#6c767d'; g.fillRect(X(-0.11), 0, S(0.22), h); // deck
    g.fillStyle = '#5a646b'; g.fillRect(0, 0, S(0.022), h); g.fillRect(w - S(0.022), 0, S(0.022), h); // gunwale shadow
    // Deck plating seams.
    g.strokeStyle = 'rgba(30,36,40,0.35)'; g.lineWidth = 1;
    for (let y = -1; y < 1.2; y += 0.11) { g.beginPath(); g.moveTo(0, Y(y)); g.lineTo(w, Y(y)); g.stroke(); }
    // Superstructure block, lighter with dark windows.
    g.fillStyle = '#aab3b9'; g.fillRect(X(-0.12), Y(0.29), S(0.24), Y(-0.33) - Y(0.29));
    g.fillStyle = '#c3cbd0'; g.fillRect(X(-0.09), Y(0.25), S(0.18), Y(-0.01) - Y(0.25));
    g.fillStyle = '#1d2a35'; g.fillRect(X(-0.08), Y(0.245), S(0.16), 5); // bridge windows
    g.fillStyle = '#394148'; g.fillRect(X(-0.05), Y(-0.17), S(0.1), Y(-0.27) - Y(-0.17)); // funnel top
    // Missile cells forward of the bridge.
    g.fillStyle = '#4a545b';
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) g.fillRect(X(-0.07 + c * 0.037), Y(0.5 - r * 0.035), S(0.026), 5);
    g.fillStyle = '#b7c0c6'; g.fillRect(X(-0.055), Y(0.695), S(0.11), Y(0.545) - Y(0.695)); // gun house
    // Flight deck aft: darker pad, landing circle and centre line.
    g.fillStyle = '#4f595f'; g.fillRect(X(-0.13), Y(-0.59), S(0.26), Y(-0.93) - Y(-0.59));
    g.strokeStyle = '#e8ecee'; g.lineWidth = 3;
    g.beginPath(); g.arc(X(0), Y(-0.76), S(0.085), 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.moveTo(X(0), Y(-0.6)); g.lineTo(X(0), Y(-0.92)); g.stroke();
    g.strokeStyle = '#d9b23c'; g.lineWidth = 2; g.strokeRect(X(-0.125), Y(-0.595), S(0.25), Y(-0.925) - Y(-0.595));
    // Hull number on the bow.
    g.fillStyle = '#eef1f2'; g.font = `700 ${Math.round(S(0.09))}px sans-serif`; g.textAlign = 'center';
    g.fillText('71', X(0), Y(0.9));
    grain(g, 0.07);
  });
}

/** A fighter: slim fuselage, swept delta wing, tailplanes and twin canted fins. Nose is +y, up is +z. */
function fighter() {
  const wing = new THREE.ExtrudeGeometry(outline([[0, 0.62], [0.08, 0.5], [0.78, -0.5], [0.78, -0.66], [0.1, -0.56], [0, -0.56]]), { depth: 0.035, bevelEnabled: false }).translate(0, 0, 0.03);
  const tail = new THREE.ExtrudeGeometry(outline([[0, -0.62], [0.08, -0.62], [0.4, -1.0], [0.4, -1.1], [0.08, -1.04], [0, -1.04]]), { depth: 0.03, bevelEnabled: false }).translate(0, 0, 0.04);
  const fuselage = new THREE.ExtrudeGeometry(outline([[0, 1.28], [0.045, 1.02], [0.09, 0.5], [0.1, -0.9], [0.07, -1.08], [0, -1.08]]), { depth: 0.13, bevelEnabled: false });
  const fin = (x: number) => new THREE.BoxGeometry(0.02, 0.3, 0.24).applyMatrix4(new THREE.Matrix4().makeShear(0, 0, 0, 0, 0, -0.7)).translate(x, -0.78, 0.24);
  return model([fuselage, wing, tail, box(0.07, 0.3, 0.06, 0.52, 0.13), fin(0.1), fin(-0.1)], 512, 768, (g, X, Y, S) => {
    const { width: w, height: h } = g.canvas;
    g.fillStyle = '#8a959d'; g.fillRect(0, 0, w, h); // air-superiority grey
    // Two-tone camouflage, mirrored so it reads as painted on.
    const blobs: [number, number, number, number][] = [[0.3, 0.1, 0.22, 0.3], [0.55, -0.45, 0.2, 0.16], [0.12, -0.7, 0.16, 0.2], [0.05, 0.75, 0.1, 0.22], [0.42, -0.2, 0.12, 0.2]];
    for (const [x, y, rx, ry] of blobs) for (const sx of [1, -1]) {
      g.fillStyle = sx * x > 0.2 || y < -0.5 ? '#6b757d' : '#a3adb4';
      g.beginPath(); g.ellipse(X(sx * x), Y(y), S(rx), S(ry), sx * 0.5, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = '#59636a'; g.beginPath(); g.ellipse(X(0), Y(1.16), S(0.05), S(0.16), 0, 0, Math.PI * 2); g.fill(); // radome
    // Panel lines along the spine and across the wings.
    g.strokeStyle = 'rgba(28,34,40,0.45)'; g.lineWidth = 1.5;
    for (const sx of [1, -1]) {
      g.beginPath(); g.moveTo(X(sx * 0.1), Y(0.5)); g.lineTo(X(sx * 0.1), Y(-1)); g.stroke();
      for (const k of [0.3, 0.52, 0.7]) { g.beginPath(); g.moveTo(X(sx * k), Y(0.52 - k * 1.3)); g.lineTo(X(sx * k), Y(-0.52 - k * 0.14)); g.stroke(); }
      g.beginPath(); g.moveTo(X(sx * 0.1), Y(-0.34)); g.lineTo(X(sx * 0.78), Y(-0.56)); g.stroke(); // flap hinge
    }
    // Canopy glass with a highlight.
    g.fillStyle = '#16283a'; g.beginPath(); g.ellipse(X(0), Y(0.54), S(0.05), S(0.19), 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(150,200,235,0.7)'; g.beginPath(); g.ellipse(X(-0.012), Y(0.6), S(0.016), S(0.09), 0, 0, Math.PI * 2); g.fill();
    // Wingtip rails, intakes and scorched exhausts.
    g.fillStyle = '#d9dee1'; for (const sx of [1, -1]) g.fillRect(X(sx * 0.78) - (sx > 0 ? S(0.03) : 0), Y(-0.44), S(0.03), Y(-0.68) - Y(-0.44));
    g.fillStyle = '#2b3238'; for (const sx of [1, -1]) g.fillRect(X(sx * 0.11) - S(0.02), Y(0.36), S(0.04), Y(0.24) - Y(0.36));
    g.fillStyle = '#31343a'; g.fillRect(X(-0.1), Y(-0.9), S(0.2), Y(-1.1) - Y(-0.9));
    g.fillStyle = '#c96a2c'; for (const sx of [1, -1]) { g.beginPath(); g.arc(X(sx * 0.045), Y(-1.02), S(0.03), 0, Math.PI * 2); g.fill(); }
    grain(g, 0.06);
  });
}

export class WarLayer {
  private ships: THREE.InstancedMesh;
  private jets: THREE.InstancedMesh;
  private trails: THREE.LineSegments;
  private rockets: THREE.LineSegments;
  private strikes: THREE.Points;
  private halos: THREE.Points;
  private strikeMat: THREE.ShaderMaterial;
  private layer: HTMLDivElement;
  private theatres: Theatre[] = [];
  private shipUnits: Unit[] = [];
  private jetUnits: Unit[] = [];
  private missiles: Missile[] = [];
  private strikeOf: number[] = [];
  private tags: Tag[] = [];

  constructor(private scene: THREE.Scene, host: HTMLElement, private isLand: (at: LonLat) => boolean, private locate: (countryId: string) => Place | null) {
    const mesh = (m: { geo: THREE.BufferGeometry; map: THREE.CanvasTexture }) => {
      const o = new THREE.InstancedMesh(m.geo, new THREE.MeshBasicMaterial({ vertexColors: true, map: m.map, transparent: true }), CAP);
      o.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      o.count = 0; o.frustumCulled = false; o.renderOrder = 9;
      scene.add(o);
      return o;
    };
    this.ships = mesh(warship());
    this.jets = mesh(fighter());

    const lines = (verts: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage));
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(verts * 3), 3));
      g.setDrawRange(0, 0);
      const o = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      o.frustumCulled = false; o.renderOrder = 8;
      scene.add(o);
      return o;
    };
    this.trails = lines(CAP * TRAIL * 2);
    this.rockets = lines(MISSILES * MSEG * 2);
    this.fade(this.rockets, 0, MISSILES, MSEG, [1, 0.8, 0.45]);

    // A soft glow under every unit, in its side's colour, so the war stands out from the trade lanes.
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const c2 = cv.getContext('2d')!;
    const rg = c2.createRadialGradient(32, 32, 0, 32, 32, 32);
    rg.addColorStop(0, 'rgba(255,255,255,0.4)'); rg.addColorStop(0.5, 'rgba(255,255,255,0.13)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
    c2.fillStyle = rg; c2.fillRect(0, 0, 64, 64);
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(CAP * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    hg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(CAP * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    hg.setDrawRange(0, 0);
    this.halos = new THREE.Points(hg, new THREE.PointsMaterial({ map: new THREE.CanvasTexture(cv), size: 48, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.halos.frustumCulled = false; this.halos.renderOrder = 7;
    scene.add(this.halos);

    this.strikeMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 }, uScale: { value: 1 } },
      vertexShader: `attribute float aPhase; attribute float aPeriod; attribute float aOn; uniform float uTime; uniform float uScale; varying float vU; varying float vOn;
        void main(){ vU = fract(uTime / aPeriod + aPhase); vOn = aOn; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = (6.0 + 46.0 * min(1.0, vU * 3.2)) * uScale; }`,
      fragmentShader: `varying float vU; varying float vOn;
        void main(){ float u = min(1.0, vU * 3.2); if (vU > 0.3125 || vOn < 0.5) discard; float d = length(gl_PointCoord - 0.5) * 2.0;
          float core = smoothstep(0.5, 0.0, d) * (1.0 - u) * (1.0 - u); float ring = smoothstep(0.16, 0.0, abs(d - (0.3 + 0.62 * u))) * (1.0 - u);
          float a = max(core, ring * 0.8); if (a < 0.01) discard; gl_FragColor = vec4(mix(vec3(1.0, 0.36, 0.2), vec3(1.0, 0.92, 0.75), core), a); }`,
    });
    this.strikes = new THREE.Points(new THREE.BufferGeometry(), this.strikeMat);
    this.strikes.frustumCulled = false; this.strikes.renderOrder = 8;
    scene.add(this.strikes);

    this.layer = document.createElement('div');
    this.layer.className = 'g-tags';
    host.appendChild(this.layer);
  }

  /** Line colours never change after set(): bright at the head, gone at the tail. */
  private fade(o: THREE.LineSegments, first: number, count: number, seg: number, rgb: readonly number[]) {
    const col = o.geometry.getAttribute('color') as THREE.BufferAttribute;
    for (let j = first; j < first + count; j++) for (let s = 0; s < seg; s++) {
      const a = (1 - s / seg) ** 2, b = (1 - (s + 1) / seg) ** 2;
      col.array.set([rgb[0] * a, rgb[1] * a, rgb[2] * a, rgb[0] * b, rgb[1] * b, rgb[2] * b], (j * seg + s) * 6);
    }
    col.needsUpdate = true;
  }

  set(theatres: Theatre[]): Spot[] {
    const spots: Spot[] = [];
    const probe = new THREE.Vector3();
    this.theatres = theatres;
    this.shipUnits = []; this.jetUnits = []; this.missiles = []; this.strikeOf = [];
    this.layer.replaceChildren();
    this.tags = [];
    const Yax = new THREE.Vector3(0, 1, 0);
    const strikePos: number[] = [], phase: number[] = [], period: number[] = [];
    const vec = (at: LonLat) => ll2v(at[0], at[1]).normalize();
    const basis = (p: THREE.Vector3) => { const a = new THREE.Vector3().crossVectors(Yax, p).normalize(); return { e1: a, e2: new THREE.Vector3().crossVectors(p, a).normalize() }; };
    const around = (c: THREE.Vector3, bearing: number, km: number) => {
      const { e1, e2 } = basis(c);
      return new THREE.Vector3().copy(c).multiplyScalar(Math.cos(km * KM)).addScaledVector(e1, Math.sin(bearing) * Math.sin(km * KM)).addScaledVector(e2, Math.cos(bearing) * Math.sin(km * KM)).normalize();
    };
    /** The point km along the great circle from c towards `to`; negative km backs away from it. */
    const towards = (c: THREE.Vector3, to: THREE.Vector3, km: number) => {
      const t = new THREE.Vector3().copy(to).addScaledVector(c, -c.dot(to)).normalize();
      return new THREE.Vector3().copy(c).multiplyScalar(Math.cos(km * KM)).addScaledVector(t, Math.sin(km * KM)).normalize();
    };
    const sea = (p: THREE.Vector3) => !this.isLand(v2ll(p));
    const openSea = (p: THREE.Vector3) => sea(p) && [0, 1, 2, 3].every((q) => sea(around(p, (q * Math.PI) / 2, 45)));

    const circle = (ti: number, side: 0 | 1, c: THREE.Vector3, rKm: number, loop: number, ph: number, dir: 1 | -1, height: number, bank: number): Unit => {
      const { e1, e2 } = basis(c), r = rKm * KM;
      return {
        theatre: ti, side, bank: bank * dir, trailT: (150 * KM * loop) / (2 * Math.PI * r), pos: new THREE.Vector3(),
        path: (t, out) => { const a = ph + dir * (t / loop) * Math.PI * 2; out.copy(c).multiplyScalar(Math.cos(r)).addScaledVector(e1, Math.cos(a) * Math.sin(r)).addScaledVector(e2, Math.sin(a) * Math.sin(r)).normalize().multiplyScalar(height); },
      };
    };
    /** Out along one side from p0 to p1, a tight turn, and back along the other. */
    const racetrack = (ti: number, side: 0 | 1, p0: THREE.Vector3, p1: THREE.Vector3, widthKm: number, loop: number, ph: number, dir: 1 | -1, height: number, bank: number): Unit => {
      const m = new THREE.Vector3().addVectors(p0, p1).normalize();
      const eLong = new THREE.Vector3().copy(p1).addScaledVector(m, -p1.dot(m)).normalize();
      const eLat = new THREE.Vector3().crossVectors(m, eLong).normalize();
      const a = Math.tan(p0.angleTo(p1) / 2), b = Math.tan(widthKm * KM);
      return {
        theatre: ti, side, bank: bank * dir, trailT: loop * 0.12, pos: new THREE.Vector3(),
        path: (t, out) => { const g = ph + dir * (t / loop) * Math.PI * 2; out.copy(m).addScaledVector(eLong, a * Math.cos(g)).addScaledVector(eLat, b * Math.sin(g)).normalize().multiplyScalar(height); },
      };
    };

    theatres.forEach((th, ti) => {
      const tp = th.target.id ? this.locate(th.target.id) : null;
      const c = vec(tp?.center ?? th.target.at);
      const inTarget = (p: THREE.Vector3) => (tp ? tp.contains(v2ll(p)) : false);
      const strait = !th.target.id;
      const reach = tp ? THREE.MathUtils.clamp(tp.sizeKm * 0.45, 90, 420) : 110;
      const tag = (u: Unit, title: string, note: string) => {
        u.path(0, probe);
        spots.push({ theatre: th.id, side: u.side, title, lonLat: v2ll(probe) });
        const el = document.createElement('div');
        el.className = `g-tag ${u.side ? 'def' : 'sim'}`;
        el.innerHTML = '<i></i><span></span><em></em>';
        el.children[1].textContent = title;
        el.children[2].textContent = note;
        this.layer.appendChild(el);
        this.tags.push({ el, unit: u, on: false });
      };
      const jet = (u: Unit, title?: string, note = th.label) => { this.jetUnits.push(u); if (title) tag(u, title, note); };
      const ship = (u: Unit, title?: string, note = th.label) => { this.shipUnits.push(u); if (title) tag(u, title, note); };
      /** Open water near the target, searched outward, skipping anything already taken. */
      const taken: THREE.Vector3[] = [];
      const anchorage = (from: THREE.Vector3 | null, startKm: number) => {
        for (let km = startKm; km < startKm + 900; km += 60) for (let b = 0; b < (from ? 1 : 12); b++) {
          const p = from ? towards(c, from, km) : around(c, (b / 12) * Math.PI * 2 + ti, km);
          if (openSea(p) && !inTarget(p) && taken.every((s) => s.angleTo(p) > 90 * KM)) { taken.push(p); return p; }
        }
        return null;
      };

      let launch: THREE.Vector3 | null = null;
      if (strait) {
        // A blockade: warships holding station across the water, with aircraft patrolling overhead.
        const who = th.attacker ? `${th.attacker.name} · ` : '';
        let k = 0;
        for (let km = 0; km <= 260 && k < 5; km += 26) for (let b = 0; b < (km ? 10 : 1) && k < 5; b++) {
          const p = around(c, (b / 10) * Math.PI * 2 + 0.4, km);
          if (!sea(p) || taken.some((s) => s.angleTo(p) < 42 * KM)) continue;
          taken.push(p);
          ship(circle(ti, 0, p, 9, 38 + k * 6, k * 1.3, k % 2 ? -1 : 1, 1.0016, 0), k === 0 ? `${who}naval blockade` : undefined, th.target.name);
          k++;
        }
        for (let j = 0; j < 2; j++) jet(circle(ti, 0, c, 60 + j * 55, 9 + j * 3, j * 2, j % 2 ? -1 : 1, 1.013, 0.5), j === 0 ? `${who}air patrol` : undefined, th.target.name);
      } else if (th.attacker) {
        const ap = th.attacker.id ? this.locate(th.attacker.id) : null;
        const far = vec(ap?.center ?? th.attacker.at);
        const gap = c.angleTo(far) / KM;
        // The attacker's shore facing the target: walk from the target towards the attacker until its territory starts.
        let shoreKm = Math.min(gap, 600);
        if (ap) for (let km = 20; km < gap; km += 20) if (ap.contains(v2ll(towards(c, far, km)))) { shoreKm = km; break; }
        launch = towards(c, far, Math.min(gap, shoreKm + 260));
        const beyond = towards(c, far, -(40 + reach * 0.35));

        // Strike aircraft: from inland bases, over the target, and home again.
        for (let k = 0; k < 4; k++) jet(racetrack(ti, 0, launch, beyond, 30 + k * 22, 9 + k * 1.4, (k / 4) * Math.PI * 2, k % 2 ? -1 : 1, 1.014 + k * 0.002, 0.25), k === 0 ? `${th.attacker.name} · strike aircraft` : undefined);

        // The fleet: across the water between the two shores, right up to the target's coast.
        let s0 = -1, s1 = -1;
        for (let km = shoreKm; km > 0; km -= 10) {
          const p = towards(c, far, km), wet = sea(p) && !inTarget(p);
          if (wet && s0 < 0) s0 = km;
          if (s0 >= 0 && !wet) break;
          if (wet) s1 = km;
        }
        if (s0 - s1 > 50) {
          for (let k = 0; k < 4; k++) ship(racetrack(ti, 0, towards(c, far, s0 - 8), towards(c, far, s1 + 8), 10 + k * 9, 34 + k * 5, (k / 4) * Math.PI * 2, k % 2 ? -1 : 1, 1.0016, 0), k === 0 ? `${th.attacker.name} · invasion fleet` : undefined);
        } else {
          for (let k = 0; k < 3; k++) { const p = anchorage(null, reach * 0.5); if (p) ship(circle(ti, 0, p, 30, 60 + k * 10, k * 1.7, k % 2 ? -1 : 1, 1.0016, 0), k === 0 ? `${th.attacker.name} · warships` : undefined); }
        }

        // The defence: the target's own aircraft over its territory, and each ally arriving from its side of the map.
        for (let k = 0; k < 2; k++) jet(circle(ti, 1, c, reach * (0.35 + k * 0.3), 8 + k * 3, k * 2.4, k % 2 ? -1 : 1, 1.012, 0.55), k === 0 ? `${th.target.name} · air defence` : undefined, 'Defending');
        th.allies.forEach((al, ai) => {
          // Allies come in over the far side from the attacker, which for an island is the open ocean.
          const home = around(towards(c, far, -1500), ai * 2.1 + 0.9, 500 + ai * 300);
          const stage = towards(c, home, 700 + ai * 120);
          for (let k = 0; k < 2; k++) jet(racetrack(ti, 1, stage, towards(c, home, -30), 45 + k * 30, 11 + k * 1.6, k * Math.PI + ai, k % 2 ? -1 : 1, 1.015 + k * 0.002, 0.25), k === 0 ? `${al.name} · fighter jets` : undefined, th.assumedAllies ? 'Assumed ally' : 'Ally');
          for (let k = 0; k < 2; k++) { const p = anchorage(home, 180 + reach * 0.4); if (p) ship(circle(ti, 1, p, 32, 56 + k * 9, k * 2.1, k % 2 ? -1 : 1, 1.0016, 0), k === 0 ? `${al.name} · carrier group` : undefined, th.assumedAllies ? 'Assumed ally' : 'Ally'); }
        });
      } else {
        // No named attacker: the fighting is shown over the target, with a blockade offshore.
        for (let k = 0; k < 3; k++) jet(circle(ti, 0, k ? around(c, ti + k * 2.1, reach * 0.3) : c, reach * (k ? 0.4 : 0.7), 10 + k * 3, k * 1.3, k % 2 ? -1 : 1, 1.014, 0.55), k === 0 ? 'Fighter jets' : undefined);
        for (let k = 0; k < 3; k++) { const p = anchorage(null, reach * 0.5); if (p) ship(circle(ti, 0, p, 30, 60 + k * 10, k * 1.7, k % 2 ? -1 : 1, 1.0016, 0), k === 0 ? 'Warships' : undefined); }
      }

      // Strikes land inside the target; with an attacker each one is a missile from its launch area.
      let hits = 0;
      for (let k = 0; k < 40 && hits < (strait ? 3 : 8); k++) {
        const h = Math.abs(Math.sin((ti * 12.9898 + k * 78.233) * 43758.5453) % 1);
        const hit = around(c, k * 2.399 + ti, reach * (0.05 + 0.9 * h));
        if (strait ? !sea(hit) : tp && !inTarget(hit)) continue;
        const ph = (hits * 0.618 + ti * 0.21) % 1, per = 3.6 + ((hits * 1.7 + ti) % 3) * 0.8;
        strikePos.push(hit.x * 1.003, hit.y * 1.003, hit.z * 1.003); phase.push(ph); period.push(per);
        this.strikeOf.push(ti);
        if (launch && this.missiles.length < MISSILES) {
          const from = around(launch, k * 1.9, 60 + 120 * h);
          this.missiles.push({ theatre: ti, a: from, b: hit, phase: ph, period: per, arc: Math.min(0.05, from.angleTo(hit) * 0.3) });
        }
        hits++;
      }
    });

    this.jetUnits.slice(0, CAP).forEach((u, i) => this.fade(this.trails, i, 1, TRAIL, SIDE[u.side]));

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(strikePos), 3));
    g.setAttribute('aPhase', new THREE.BufferAttribute(new Float32Array(phase), 1));
    g.setAttribute('aPeriod', new THREE.BufferAttribute(new Float32Array(period), 1));
    g.setAttribute('aOn', new THREE.BufferAttribute(new Float32Array(phase.length).fill(1), 1).setUsage(THREE.DynamicDrawUsage));
    this.strikes.geometry.dispose();
    this.strikes.geometry = g;
    return spots;
  }

  update(time: number, tick: number, alt: number, camera: THREE.PerspectiveCamera, w: number, h: number, dpr: number) {
    const live = this.theatres.map((t) => tick >= t.from && tick < t.to);
    const m = new THREE.Matrix4(), fwd = new THREE.Vector3(), up = new THREE.Vector3(), right = new THREE.Vector3(), sc = new THREE.Vector3(), q = new THREE.Vector3();
    const zoom = THREE.MathUtils.clamp(alt / 2.2, 0.07, 0.7);
    const pose = (u: Unit, size: number) => {
      u.path(time, u.pos);
      u.path(time + 0.15, fwd);
      up.copy(u.pos).normalize();
      fwd.sub(u.pos).addScaledVector(up, -fwd.dot(up)).normalize();
      right.crossVectors(fwd, up);
      if (u.bank) { up.multiplyScalar(Math.cos(u.bank)).addScaledVector(right, -Math.sin(u.bank)).normalize(); right.crossVectors(fwd, up); }
      const k = live[u.theatre] ? size * zoom : 0;
      m.makeBasis(right, fwd, up).scale(sc.set(k, k, k)).setPosition(u.pos);
    };

    const hp = this.halos.geometry.getAttribute('position') as THREE.BufferAttribute;
    const hc = this.halos.geometry.getAttribute('color') as THREE.BufferAttribute;
    let glow = 0;
    const halo = (u: Unit) => { if (!live[u.theatre]) return; hp.setXYZ(glow, u.pos.x, u.pos.y, u.pos.z); hc.setXYZ(glow++, SIDE[u.side][0], SIDE[u.side][1], SIDE[u.side][2]); };
    let n = 0;
    for (const u of this.shipUnits) { if (n >= CAP) break; pose(u, 0.036); halo(u); this.ships.setMatrixAt(n++, m); }
    this.ships.count = n; this.ships.instanceMatrix.needsUpdate = true;

    const tp = this.trails.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = tp.array as Float32Array;
    n = 0;
    for (const u of this.jetUnits) {
      if (n >= CAP) break;
      pose(u, 0.03);
      halo(u);
      this.jets.setMatrixAt(n, m);
      for (let s = 0; s <= TRAIL; s++) {
        if (live[u.theatre]) u.path(time - (s / TRAIL) * u.trailT, q); else q.copy(u.pos);
        if (s < TRAIL) arr.set([q.x, q.y, q.z], (n * TRAIL + s) * 6);
        if (s > 0) arr.set([q.x, q.y, q.z], (n * TRAIL + s - 1) * 6 + 3);
      }
      n++;
    }
    this.jets.count = n; this.jets.instanceMatrix.needsUpdate = true;
    this.trails.geometry.setDrawRange(0, n * TRAIL * 2);
    tp.needsUpdate = true;
    this.halos.geometry.setDrawRange(0, glow);
    hp.needsUpdate = hc.needsUpdate = true;
    (this.halos.material as THREE.PointsMaterial).size = 44 * dpr * THREE.MathUtils.clamp(1.1 / (alt + 0.3), 0.4, 1.4);

    // Missiles spend the second half of each cycle in flight and land as the strike flash begins.
    const rp = this.rockets.geometry.getAttribute('position') as THREE.BufferAttribute;
    const ra = rp.array as Float32Array;
    this.missiles.forEach((ms, i) => {
      const f = (((time / ms.period + ms.phase) % 1) - 0.45) / 0.55;
      for (let s = 0; s <= MSEG; s++) {
        const fs = live[ms.theatre] && f > 0 ? Math.max(0, f - s * 0.03) : 0;
        q.copy(ms.a).lerp(ms.b, fs).normalize().multiplyScalar(1.004 + ms.arc * Math.sin(Math.PI * fs));
        if (s < MSEG) ra.set([q.x, q.y, q.z], (i * MSEG + s) * 6);
        if (s > 0) ra.set([q.x, q.y, q.z], (i * MSEG + s - 1) * 6 + 3);
      }
    });
    this.rockets.geometry.setDrawRange(0, this.missiles.length * MSEG * 2);
    rp.needsUpdate = true;

    this.strikeMat.uniforms.uTime.value = time;
    this.strikeMat.uniforms.uScale.value = dpr * THREE.MathUtils.clamp(1.5 / (alt + 0.35), 0.45, 2.4);
    const on = this.strikes.geometry.getAttribute('aOn') as THREE.BufferAttribute | undefined;
    if (on) { this.strikeOf.forEach((ti, i) => on.setX(i, live[ti] ? 1 : 0)); on.needsUpdate = true; }

    const cam = camera.position;
    for (const t of this.tags) {
      let show = live[t.unit.theatre] && alt < 2.4 && t.unit.pos.dot(cam) > 1.0 + alt * 0.04;
      if (show) {
        q.copy(t.unit.pos).project(camera);
        const x = (q.x * 0.5 + 0.5) * w, y = (-q.y * 0.5 + 0.5) * h;
        if (x < -60 || x > w + 60 || y < -30 || y > h + 30) show = false;
        else t.el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
      }
      if (show !== t.on) { t.on = show; t.el.classList.toggle('on', show); }
    }
  }

  dispose() {
    for (const o of [this.ships, this.jets, this.trails, this.rockets, this.strikes, this.halos]) { this.scene.remove(o); o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    this.layer.remove();
  }
}
