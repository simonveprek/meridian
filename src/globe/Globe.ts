// The Meridian globe: a monochrome three.js earth with real country geometry
// (Natural Earth 1:50m), trade links, shipments in transit and mock air traffic.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { geoArea, geoBounds, geoCentroid, geoContains } from 'd3-geo';
import { feature, mesh } from 'topojson-client';
import atlas from 'world-atlas/countries-50m.json';
import { resolve } from '../sim/engine';
import type { Flight } from '../sim/flights';
import { SECTOR_LABEL } from '../sim/types';
import type { Country, Id, LonLat, Run, SectorId, World, WorldEvent } from '../sim/types';
import { buildPath, densify, ll2v, samplePath, slerp, v2ll } from './geo';
import type { Path3 } from './geo';
import { WarLayer } from './war';
import { Santa } from './santa';
import type { Theatre } from './war';

export interface Selection { key: number; name: string; modelId: Id | null; num: string | null }
export interface Layers { links: boolean; shipments: boolean; flights: boolean; labels: boolean; conflicts: boolean }
export interface Marker { id: string; lonLat: LonLat; label: string; kind: string; zone?: { radiusKm: number; strength: number } }

interface Feat {
  key: number;
  name: string;
  model: Country | null;
  geo: GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
  bounds: [[number, number], [number, number]];
  center: LonLat;
  size: number; // angular extent in radians
  vStart: number;
  vCount: number;
  shade: number;
}

interface Label { el: HTMLDivElement; p: THREE.Vector3; kind: 'country' | 'node'; countryId: Id; on: boolean }

const MIN_ALT = 0.1; // the 4K texture turns to mush any closer
const MAX_ALT = 6;
const R_LAND = 1.0;
const R_BORDER = 1.0009;

const polysOf = (g: GeoJSON.Polygon | GeoJSON.MultiPolygon): number[][][][] =>
  g.type === 'Polygon' ? [g.coordinates] : g.coordinates;

export class Globe {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 0.01, 80);
  private controls: OrbitControls;
  private raf = 0;
  private clock = new THREE.Clock();
  private ro: ResizeObserver;
  private dpr = Math.min(window.devicePixelRatio || 1, 2);
  private size = new THREE.Vector2(1, 1);
  private shift = new THREE.Vector2(0, 0);

  private feats: Feat[] = [];
  private featByModel = new Map<Id, Feat>();
  private landColors!: THREE.BufferAttribute;
  private outline: LineSegments2;
  private hoverOutline: LineSegments2;

  private paths: Path3[] = [];
  private segStart: number[] = [];
  private linkGeo!: LineSegmentsGeometry;
  private linkMat!: LineMaterial;
  private links!: LineSegments2;
  private edgeVis: Float32Array;
  private maxFlow = 1;

  private shipPts!: THREE.Points;
  private shipCap = 9000;
  /** 1 where a lane is under an event or carrying well below its normal volume. */
  private edgeHit: Uint8Array;
  private war!: WarLayer;
  private santa!: Santa;
  private route!: THREE.Points;
  private routeHead!: THREE.Points;
  private routeEdge: number | null = null;
  private warOn = true;
  private linkGain = 1;
  private minorFlow = 0;
  private nodePts!: THREE.Points;
  private nodeMat!: THREE.ShaderMaterial;
  private markers: { id: string; el: HTMLElement; p: THREE.Vector3; on: boolean; shown: boolean }[] = [];
  private markerLayer: HTMLElement | null = null;
  private paused = false;
  private zoneMesh: THREE.Mesh | null = null;
  private zoneMat: THREE.ShaderMaterial | null = null;
  private zoneIds: string[] = [];
  private zoneStrength: number[] = [];
  private sunDir = new THREE.Vector3(1, 0, 0);
  private sun!: THREE.Sprite;
  private moon!: THREE.Mesh;
  private shipMat!: THREE.ShaderMaterial;

  private planes!: THREE.InstancedMesh;
  private flightLines!: THREE.LineSegments;
  private flightPos: THREE.Vector3[] = [];
  private flightEnds: [THREE.Vector3, THREE.Vector3][] = [];

  private labels: Label[] = [];
  private tip: HTMLDivElement;

  private run: Run | null = null;
  private tick = 0;
  private tickInt = -1;
  private layers: Layers = { links: true, shipments: true, flights: true, labels: true, conflicts: true };
  private commodity: SectorId | null = null;
  private selected: Feat | null = null;
  private hovered: Feat | null = null;
  private hoveredFlight = -1;
  private nodeSpans: [number, number][][] = [];
  private edgeSpans: [number, number][][] = [];
  private countryIdx = new Map<Id, number>();

  private targetAlt = 3.3;
  /** Guided playback: after each move the camera keeps drifting sideways and easing in, down to this altitude. */
  private drift = false;
  private driftFloor = 0;
  /** Opening screen: the spin-up that carries the still globe into the app. */
  private spin: { t0: number; dur: number; alt0: number } | null = null;
  private pinned: { el: HTMLElement; p: THREE.Vector3 } | null = null;
  private fly: { from: THREE.Vector3; to: THREE.Vector3; alt0: number; alt1: number; t0: number; dur: number; hump: number } | null = null;
  private pointer = { x: 0, y: 0, downX: 0, downY: 0, down: false, inside: false, dirty: false };

  constructor(
    private host: HTMLElement,
    private world: World,
    private flights: Flight[],
    private onSelect: (s: Selection | null) => void,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setClearColor(0x000000, 1);
    host.appendChild(this.renderer.domElement);
    this.renderer.domElement.className = 'g-canvas';

    this.camera.position.copy(ll2v(40, 24, 1 + this.targetAlt));
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enablePan = false;
    this.controls.enableZoom = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.35;
    this.controls.minPolarAngle = 0.12;
    this.controls.maxPolarAngle = Math.PI - 0.12;

    world.countries.forEach((c, i) => this.countryIdx.set(c.id, i));
    this.edgeVis = new Float32Array(world.edges.length).fill(1);
    this.edgeHit = new Uint8Array(world.edges.length);
    this.nodeSpans = world.nodes.map(() => []);
    this.edgeSpans = world.edges.map(() => []);

    this.buildBackdrop();
    this.buildEarth();
    this.outline = this.makeOutline(1.9, 1);
    this.hoverOutline = this.makeOutline(1.1, 0.55);
    this.buildLinks();
    this.buildNodes();
    this.buildShipments();
    this.buildFlights();
    this.buildLabels();
    this.war = new WarLayer(this.scene, this.host, this.isLand, (id) => {
      const f = this.featByModel.get(id) ?? this.feats.find((x) => x.name.toLowerCase() === id.toLowerCase());
      return f ? { center: f.center, sizeKm: f.size * 6371, contains: (at) => geoContains(f.geo, at) } : null;
    });
    this.santa = new Santa(this.scene);
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(161 * 3), 3));
    // A dotted green line, heavy enough to read against the white trade lanes.
    this.route = new THREE.Points(rg, new THREE.PointsMaterial({ color: 0x4ade80, size: 3.5 * this.dpr, sizeAttenuation: false, transparent: true, depthWrite: false }));
    this.route.frustumCulled = false; this.route.renderOrder = 10; this.route.visible = false;
    this.scene.add(this.route);
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
    this.routeHead = new THREE.Points(hg, new THREE.PointsMaterial({ color: 0xd9ffe6, size: 13 * this.dpr, sizeAttenuation: false, transparent: true, depthWrite: false }));
    this.routeHead.frustumCulled = false; this.routeHead.renderOrder = 11; this.routeHead.visible = false;
    this.scene.add(this.routeHead);

    this.tip = document.createElement('div');
    this.tip.className = 'g-tip';
    host.appendChild(this.tip);

    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointerleave', this.onLeave);
    el.addEventListener('wheel', this.onWheel, { passive: false });

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    this.frame();
  }

  // ── public API ─────────────────────────────────────────────────────────────

  setRun(run: Run, events: WorldEvent[]) {
    this.run = run;
    for (const s of this.nodeSpans) s.length = 0;
    for (const s of this.edgeSpans) s.length = 0;
    if (run.scenario !== 'baseline') {
      for (const ev of events) {
        const r = resolve(this.world, ev);
        const span: [number, number] = [ev.startTick, ev.endTickExclusive];
        for (const [i] of [...r.cap, ...r.dem]) this.nodeSpans[i].push(span);
        for (const [i] of [...r.edge, ...r.lead]) this.edgeSpans[i].push(span);
      }
    }
    this.tickInt = -1;
  }

  setTick(t: number) { this.tick = t; }

  setLayers(l: Layers) {
    this.layers = l;
    this.links.visible = l.links;
    this.shipPts.visible = l.shipments;
    this.planes.visible = l.flights;
    this.flightLines.visible = l.flights;
    if (!l.flights) this.hoveredFlight = -1;
    if (this.markerLayer) this.markerLayer.style.display = l.conflicts ? '' : 'none';
    if (this.zoneMesh) this.zoneMesh.visible = l.conflicts;
  }

  /** Clickable pins on the surface (conflicts). */
  setMarkers(list: Marker[], onPick: (id: string) => void) {
    this.markerLayer?.remove();
    const layer = document.createElement('div');
    layer.className = 'g-markers';
    layer.style.display = this.layers.conflicts ? '' : 'none';
    this.markers = list.map((m) => {
      const el = document.createElement('button');
      el.className = `g-marker k-${m.kind}`;
      el.setAttribute('aria-label', m.label);
      el.innerHTML = '<i></i><span></span>';
      el.lastElementChild!.textContent = m.label;
      el.addEventListener('click', () => onPick(m.id));
      layer.appendChild(el);
      return { id: m.id, el, p: ll2v(m.lonLat[0], m.lonLat[1], 1.002), on: false, shown: true };
    });
    this.buildZones(list);
    this.host.appendChild(layer);
    this.markerLayer = layer;
  }

  setMarkerState(visible: Set<string>, active: string | null) {
    for (const m of this.markers) {
      m.shown = visible.has(m.id);
      m.el.classList.toggle('active', m.id === active);
    }
    if (this.zoneMat) this.zoneIds.forEach((id, i) => { this.zoneMat!.uniforms.uOn.value[i] = visible.has(id) ? this.zoneStrength[i] * (id === active ? 1.35 : 1) : 0; });
  }

  /** Conflict zones: ragged red stains on the surface whose edges crawl outward and back. */
  private buildZones(list: Marker[]) {
    if (this.zoneMesh) { this.scene.remove(this.zoneMesh); this.zoneMesh.geometry.dispose(); this.zoneMat?.dispose(); this.zoneMesh = null; this.zoneMat = null; }
    const zones = list.filter((m) => m.zone).slice(0, 16);
    if (!zones.length) return;
    const N = 16;
    const centers = Array.from({ length: N }, () => new THREE.Vector4(0, 1, 0, 0));
    const on = new Array<number>(N).fill(0);
    this.zoneIds = zones.map((z) => z.id);
    this.zoneStrength = zones.map((z) => z.zone!.strength);
    zones.forEach((z, i) => {
      const v = ll2v(z.lonLat[0], z.lonLat[1], 1);
      centers[i].set(v.x, v.y, v.z, z.zone!.radiusKm / 6371);
      on[i] = z.zone!.strength;
    });
    this.zoneMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uZones: { value: centers }, uOn: { value: on }, uTime: { value: 0 } },
      vertexShader: `varying vec3 vO; void main(){ vO = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform vec4 uZones[16]; uniform float uOn[16]; uniform float uTime; varying vec3 vO;
        float hash(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float noise(vec3 p){ vec3 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
          return mix(mix(mix(hash(i), hash(i+vec3(1,0,0)), f.x), mix(hash(i+vec3(0,1,0)), hash(i+vec3(1,1,0)), f.x), f.y),
                     mix(mix(hash(i+vec3(0,0,1)), hash(i+vec3(1,0,1)), f.x), mix(hash(i+vec3(0,1,1)), hash(i+vec3(1,1,1)), f.x), f.y), f.z); }
        float fbm(vec3 p){ float a = 0.5, s = 0.0; for(int i=0;i<4;i++){ s += a*noise(p); p *= 2.07; a *= 0.5; } return s; }
        void main(){
          vec3 n = normalize(vO);
          float fill = 0.0, rim = 0.0;
          for (int i = 0; i < 16; i++) {
            float k = uOn[i];
            if (k <= 0.0) continue;
            vec4 z = uZones[i];
            float d = acos(clamp(dot(n, z.xyz), -1.0, 1.0));
            if (d > z.w * 1.9) continue;
            float fi = float(i);
            // the border is ragged, and the raggedness drifts, so tongues push out and pull back
            float rag = fbm(n * (26.0 + fi) + vec3(0.0, uTime * 0.045, fi * 3.7));
            float breathe = 0.5 + 0.5 * sin(uTime * 0.35 + fi * 1.9);
            float r = z.w * (0.55 + 0.95 * rag) * (0.86 + 0.2 * breathe);
            float inside = 1.0 - smoothstep(r * 0.55, r, d);
            float edge = smoothstep(r * 0.7, r * 0.97, d) * (1.0 - smoothstep(r * 0.97, r * 1.05, d));
            // slow fronts travelling outward from the centre
            float wave = 0.5 + 0.5 * sin(d / z.w * 16.0 - uTime * 0.9 + rag * 6.0);
            float mott = 0.7 + 0.3 * fbm(n * 90.0 + fi);
            fill = max(fill, inside * k * mott * (0.5 + 0.14 * wave));
            rim = max(rim, edge * k);
          }
          float a = clamp(fill + rim * 0.5, 0.0, 0.82);
          if (a < 0.004) discard;
          vec3 col = mix(vec3(0.78, 0.02, 0.02), vec3(1.0, 0.2, 0.12), clamp(rim * 1.2, 0.0, 1.0));
          gl_FragColor = vec4(col, a);
          #include <colorspace_fragment>
        }`,
    });
    this.zoneMesh = new THREE.Mesh(new THREE.SphereGeometry(1.0022, 128, 96), this.zoneMat);
    this.zoneMesh.renderOrder = 2;
    this.zoneMesh.visible = this.layers.conflicts;
    this.scene.add(this.zoneMesh);
  }

  focus(target: LonLat, alt = 1.1) { this.flyTo(target, alt); }
  setPaused(p: boolean) { this.paused = p; }

  private updateMarkers() {
    if (!this.markers.length || !this.layers.conflicts) return;
    const cam = this.camera.position;
    const v = new THREE.Vector3();
    for (const m of this.markers) {
      const on = m.shown && m.p.dot(cam) > 1.03;
      if (on) {
        v.copy(m.p).project(this.camera);
        m.el.style.transform = `translate3d(${((v.x * 0.5 + 0.5) * this.size.x).toFixed(1)}px,${((-v.y * 0.5 + 0.5) * this.size.y).toFixed(1)}px,0)`;
      }
      if (on !== m.on) { m.on = on; m.el.classList.toggle('on', on); }
    }
  }

  setCommodity(c: SectorId | null) { this.commodity = c; this.tickInt = -1; }

  select(key: number | null, flyTo = true) {
    const f = key === null ? null : this.feats[key] ?? null;
    this.selected = f;
    this.setOutline(this.outline, f);
    this.tickInt = -1;
    if (f && flyTo) this.flyTo(f.center, THREE.MathUtils.clamp(f.size * 3.1, 0.14, 1.9));
  }

  /**
   * Guided playback: put one country in the spotlight without opening its panel. Its outline, its
   * sites and their labels and every lane that feeds or leaves it come forward; the rest steps back.
   * Returns the altitude that frames the country with room for its lanes.
   */
  spotlight(modelId: Id | null): number {
    const f = modelId ? this.featByModel.get(modelId) ?? null : null;
    this.selected = f;
    this.setOutline(this.outline, f);
    this.tickInt = -1;
    return f ? THREE.MathUtils.clamp(f.size * 2.6, 0.62, 1.12) : 0.75;
  }

  selectionFor(modelId: Id): Selection | null {
    const f = this.featByModel.get(modelId);
    return f ? { key: f.key, name: f.name, modelId, num: f.geo.id !== undefined ? String(f.geo.id) : null } : null;
  }

  /** Opening screen: a still, bare globe, slightly closer than the working view. */
  /** Keep an overlay element on a place as the camera moves (guided playback's location pulse). */
  pin(el: HTMLElement | null, at: LonLat | null) {
    this.pinned = el && at ? { el, p: ll2v(at[0], at[1]) } : null;
  }

  /** Draw a proposed route (a lane, by index) as a dotted green line, or clear it. */
  setRoute(edgeIdx: number | null, applied = false) {
    this.route.visible = edgeIdx !== null && !!this.paths[edgeIdx];
    // Once the route is in use, a shipment runs along it.
    this.routeEdge = this.route.visible && applied ? edgeIdx : null;
    this.routeHead.visible = this.routeEdge !== null;
    if (!this.route.visible) return;
    const pos = this.route.geometry.getAttribute('position') as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    for (let i = 0; i <= 160; i++) { samplePath(this.paths[edgeIdx!], i / 160, v); v.multiplyScalar(1.003); pos.setXYZ(i, v.x, v.y, v.z); }
    pos.needsUpdate = true;
  }

  /** Warships, fighter jets and strikes over each theatre of war. */
  setTheatres(list: Theatre[]) { return this.war.set(list); }

  /** True when a point is on land. Slow (point-in-polygon on coastlines), so only for one-off placement. */
  private isLand = (at: LonLat): boolean => {
    for (const f of this.feats) {
      const [[w, s], [e, n]] = f.bounds;
      if (at[1] < s || at[1] > n) continue;
      if (w <= e ? at[0] < w || at[0] > e : at[0] < w && at[0] > e) continue;
      if (geoContains(f.geo, at)) return true;
    }
    return false;
  };

  /** Camera height above the surface, in globe radii. */
  altitude() { return this.camera.position.length() - 1; }

  /** Slow sideways drift and push-in between camera moves, for guided playback. */
  setDrift(on: boolean) {
    this.drift = on;
    this.controls.autoRotateSpeed = on ? 0.16 : 0.35;
    if (!on) this.driftFloor = Infinity;
  }

  resetView() { this.flyTo(v2ll(this.camera.position), 3.3); }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose?.();
    });
    this.host.replaceChildren();
  }

  // ── construction ───────────────────────────────────────────────────────────

  private buildBackdrop() {
    const n = 1400;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (let i = 0; i < n; i++) {
      const u = rand() * 2 - 1;
      const th = rand() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      pos.set([40 * s * Math.cos(th), 40 * u, 40 * s * Math.sin(th)], i * 3);
      const b = 0.12 + rand() ** 3 * 0.55;
      const lin = b ** 2.2;
      col.set([lin, lin, lin], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.scene.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 1.4 * this.dpr, sizeAttenuation: false, vertexColors: true })));

    const atmosphere = new THREE.Mesh(
      new THREE.SphereGeometry(1.18, 96, 96),
      new THREE.ShaderMaterial({
        side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        uniforms: { uSun: { value: this.sunDir } },
        vertexShader: `varying vec3 vN; varying vec3 vP; varying vec3 vW;
          void main(){ vN = normalize(normalMatrix * normal); vW = normalize(mat3(modelMatrix) * normal); vec4 mv = modelViewMatrix * vec4(position,1.0); vP = mv.xyz; gl_Position = projectionMatrix * mv; }`,
        fragmentShader: `uniform vec3 uSun; varying vec3 vN; varying vec3 vP; varying vec3 vW;
          void main(){ float d = clamp(dot(normalize(vN), normalize(vP)) / 0.53, 0.0, 1.0);
            float day = smoothstep(-0.45, 0.35, dot(normalize(vW), uSun));
            gl_FragColor = vec4(mix(vec3(0.25, 0.4, 0.9), vec3(0.42, 0.68, 1.0), day), pow(d, 4.2) * mix(0.1, 0.5, day)); }`,
      }),
    );
    this.scene.add(atmosphere);
  }

  private buildSky() {
    // the sun: a hot core with a wide soft halo, far behind the stars
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const cx = cv.getContext('2d')!;
    const grad = cx.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.07, 'rgba(255,250,235,1)');
    grad.addColorStop(0.12, 'rgba(255,238,205,0.5)');
    grad.addColorStop(0.35, 'rgba(255,225,185,0.1)');
    grad.addColorStop(1, 'rgba(255,215,170,0)');
    cx.fillStyle = grad;
    cx.fillRect(0, 0, 256, 256);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.sun = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    this.sun.scale.setScalar(22);
    this.scene.add(this.sun);

    // the moon: procedural maria and craters, lit by the same sun
    this.moon = new THREE.Mesh(
      new THREE.SphereGeometry(0.2727, 64, 48),
      new THREE.ShaderMaterial({
        uniforms: { uSun: { value: this.sunDir } },
        vertexShader: `varying vec3 vO; varying vec3 vN;
          void main(){ vO = normalize(position); vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `uniform vec3 uSun; varying vec3 vO; varying vec3 vN;
          float hash(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
          float noise(vec3 p){ vec3 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
            return mix(mix(mix(hash(i), hash(i+vec3(1,0,0)), f.x), mix(hash(i+vec3(0,1,0)), hash(i+vec3(1,1,0)), f.x), f.y),
                       mix(mix(hash(i+vec3(0,0,1)), hash(i+vec3(1,0,1)), f.x), mix(hash(i+vec3(0,1,1)), hash(i+vec3(1,1,1)), f.x), f.y), f.z); }
          float fbm(vec3 p){ float a = 0.5, s = 0.0; for(int i=0;i<5;i++){ s += a*noise(p); p *= 2.1; a *= 0.5; } return s; }
          float craters(vec3 p, float sc){ vec3 q = p*sc; vec3 c = floor(q)+0.5; vec3 o = c + (vec3(hash(c), hash(c+7.0), hash(c+13.0))-0.5)*0.6;
            float d = length(q-o) / (0.18 + 0.25*hash(c+3.0)); return smoothstep(0.75,1.0,d)*(1.0 - smoothstep(1.0,1.25,d)) - (1.0-smoothstep(0.0,0.9,d))*0.6; }
          void main(){
            float maria = smoothstep(0.42, 0.62, fbm(vO*2.2 + 4.0));
            float g = mix(0.56, 0.24, maria) + (fbm(vO*14.0)-0.5)*0.16;
            g += (craters(vO, 5.0) + craters(vO + 3.1, 11.0)*0.6) * 0.09;
            float lit = smoothstep(-0.02, 0.3, dot(normalize(vN), uSun));
            vec3 c = vec3(g, g*0.985, g*0.95) * (0.018 + 1.25*lit);
            gl_FragColor = vec4(c, 1.0);
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.scene.add(this.moon);
    this.updateSky(0);
  }

  /** Sun drifts slowly in real time at the season's true declination; the moon follows the simulated calendar. */
  private updateSky(time: number) {
    const doy = 274 + this.tick; // simulation starts on 1 October
    const decl = -23.44 * Math.cos((2 * Math.PI * (doy + 10)) / 365);
    const sunLon = 70 - time * 1.5;
    ll2v(sunLon, decl, 1, this.sunDir);
    this.sun.position.copy(this.sunDir).multiplyScalar(60);
    const phase = (this.tick + 9) / 29.53;
    ll2v(sunLon + 150 + phase * 360, 5.1 * Math.sin(phase * 2 * Math.PI * 1.085), 9, this.moon.position);
    this.moon.lookAt(0, 0, 0);
  }

  private buildEarth() {
    // Blue Marble colour with a height map for relief. The light rides with the
    // camera, low and to one side, so mountain ranges always cast visible shading.
    const loader = new THREE.TextureLoader();
    const aniso = this.renderer.capabilities.getMaxAnisotropy();
    const color = loader.load(import.meta.env.BASE_URL + 'textures/earth-color.jpg');
    color.colorSpace = THREE.SRGBColorSpace;
    color.anisotropy = aniso;
    const relief = loader.load(import.meta.env.BASE_URL + 'textures/earth-relief.png');
    relief.anisotropy = aniso;
    const water = loader.load(import.meta.env.BASE_URL + 'textures/earth-water.png');
    const night = loader.load(import.meta.env.BASE_URL + 'textures/earth-night.jpg');
    night.colorSpace = THREE.SRGBColorSpace;
    night.anisotropy = aniso;
    // Sun-lit Earth: daylight with relief shading and ocean glint, city lights after dusk.
    const earth = new THREE.ShaderMaterial({
      uniforms: { uDay: { value: color }, uNight: { value: night }, uRelief: { value: relief }, uWater: { value: water }, uSun: { value: this.sunDir } },
      vertexShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vP;
        void main(){ vUv = uv; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position,1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `uniform sampler2D uDay, uNight, uRelief, uWater; uniform vec3 uSun; varying vec2 vUv; varying vec3 vN; varying vec3 vP;
        void main(){
          vec3 N = normalize(vN);
          vec3 T = normalize(cross(vec3(0.0,1.0,0.0), N));
          vec3 B = cross(N, T);
          vec2 e = vec2(1.0/2048.0, 1.0/1024.0);
          float hx = texture2D(uRelief, vUv + vec2(e.x,0.0)).r - texture2D(uRelief, vUv - vec2(e.x,0.0)).r;
          float hy = texture2D(uRelief, vUv + vec2(0.0,e.y)).r - texture2D(uRelief, vUv - vec2(0.0,e.y)).r;
          vec3 Np = normalize(N - 5.5 * (hx * T + hy * B));
          float sun = dot(N, uSun);
          float day = smoothstep(-0.12, 0.22, sun);
          float lit = max(dot(Np, uSun), 0.0);
          // a little side light everywhere in daylight keeps mountains readable at noon
          float reliefShade = 1.0 + 2.2 * dot(Np - N, normalize(uSun + T * 0.6 + B * 0.4));
          vec3 dayCol = texture2D(uDay, vUv).rgb;
          float water = texture2D(uWater, vUv).r;
          vec3 V = normalize(cameraPosition - vP);
          float spec = pow(max(dot(reflect(-uSun, Np), V), 0.0), 70.0) * water * 0.4;
          vec3 c = dayCol * (0.1 + 1.25 * lit) * clamp(reliefShade, 0.45, 1.6) + vec3(1.0, 0.95, 0.85) * spec;
          vec3 dusk = vec3(1.0, 0.55, 0.3) * smoothstep(0.0, 0.5, day) * (1.0 - smoothstep(0.5, 1.0, day)) * 0.12;
          vec3 nightCol = dayCol * vec3(0.035, 0.05, 0.085) + texture2D(uNight, vUv).rgb * vec3(1.5, 1.25, 0.9);
          gl_FragColor = vec4(mix(nightCol, c, day) + dusk * dayCol, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    this.scene.add(new THREE.Mesh(new THREE.SphereGeometry(0.9985, 256, 192), earth));
    this.buildSky();

    // graticule
    const grat: number[] = [];
    const seg = (a: LonLat, b: LonLat, r: number, out: number[]) =>
      densify(a, b, 1.5, (p, q) => { const u = ll2v(p[0], p[1], r); const v = ll2v(q[0], q[1], r); out.push(u.x, u.y, u.z, v.x, v.y, v.z); });
    for (let lon = -180; lon < 180; lon += 15) seg([lon, -82], [lon, 82], 0.9992, grat);
    for (let lat = -75; lat <= 75; lat += 15) seg([-180, lat], [180, lat], 0.9992, grat);
    this.scene.add(this.lineSegs(grat, 0.05));

    // countries
    const topo = atlas as any;
    const fc = feature(topo, topo.objects.countries) as unknown as GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
    const pos: number[] = [];
    const v = new THREE.Vector3();
    const MAX = 3; // degrees; keeps flat triangles from sinking under the sphere
    const emit = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number, depth: number) => {
      const ab = Math.max(Math.abs(ax - bx), Math.abs(ay - by));
      const bc = Math.max(Math.abs(bx - cx), Math.abs(by - cy));
      const ca = Math.max(Math.abs(cx - ax), Math.abs(cy - ay));
      const m = Math.max(ab, bc, ca);
      if (m <= MAX || depth > 9) {
        ll2v(ax, ay, R_LAND, v); pos.push(v.x, v.y, v.z);
        ll2v(bx, by, R_LAND, v); pos.push(v.x, v.y, v.z);
        ll2v(cx, cy, R_LAND, v); pos.push(v.x, v.y, v.z);
      } else if (m === ab) {
        const mx = (ax + bx) / 2, my = (ay + by) / 2;
        emit(ax, ay, mx, my, cx, cy, depth + 1); emit(mx, my, bx, by, cx, cy, depth + 1);
      } else if (m === bc) {
        const mx = (bx + cx) / 2, my = (by + cy) / 2;
        emit(ax, ay, bx, by, mx, my, depth + 1); emit(ax, ay, mx, my, cx, cy, depth + 1);
      } else {
        const mx = (cx + ax) / 2, my = (cy + ay) / 2;
        emit(ax, ay, bx, by, mx, my, depth + 1); emit(mx, my, bx, by, cx, cy, depth + 1);
      }
    };

    fc.features.forEach((f, key) => {
      const polys = polysOf(f.geometry);
      let main = polys[0];
      let best = -1;
      for (const p of polys) {
        const a = geoArea({ type: 'Polygon', coordinates: p });
        if (a > best) { best = a; main = p; }
      }
      const mainGeo: GeoJSON.Polygon = { type: 'Polygon', coordinates: main };
      const b = geoBounds(mainGeo);
      const c = geoCentroid(mainGeo) as LonLat;
      const dLon = ((b[1][0] - b[0][0] + 360) % 360) * Math.cos((c[1] * Math.PI) / 180);
      const model = f.id !== undefined ? this.world.countryByNum.get(String(f.id)) ?? null : null;
      const feat: Feat = {
        key, name: (f.properties as any)?.name ?? 'Unknown', model, geo: f, bounds: geoBounds(f) as Feat['bounds'], center: c,
        size: (Math.max(dLon, b[1][1] - b[0][1]) * Math.PI) / 180, vStart: pos.length / 3, vCount: 0, shade: -1,
      };
      for (const poly of polys) {
        const rings = poly.map((r) => r.slice(0, -1).map(([x, y]) => new THREE.Vector2(x, y))).filter((r) => r.length >= 3);
        if (!rings.length) continue;
        const faces = THREE.ShapeUtils.triangulateShape(rings[0], rings.slice(1));
        const all = rings.flat();
        for (const [i, j, k] of faces) emit(all[i].x, all[i].y, all[j].x, all[j].y, all[k].x, all[k].y, 0);
      }
      feat.vCount = pos.length / 3 - feat.vStart;
      this.feats.push(feat);
      if (model) this.featByModel.set(model.id, feat);
    });

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    this.landColors = new THREE.BufferAttribute(new Float32Array((pos.length / 3) * 4).fill(1), 4);
    this.landColors.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('color', this.landColors);
    this.scene.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide })));

    const toSegs = (m: GeoJSON.MultiLineString) => {
      const out: number[] = [];
      for (const line of m.coordinates) for (let i = 1; i < line.length; i++) seg(line[i - 1] as LonLat, line[i] as LonLat, R_BORDER, out);
      return out;
    };
    this.scene.add(this.lineSegs(toSegs(mesh(topo, topo.objects.countries, (a: unknown, b: unknown) => a !== b)), 0.3));
    this.scene.add(this.lineSegs(toSegs(mesh(topo, topo.objects.countries, (a: unknown, b: unknown) => a === b)), 0.42));
  }

  private lineSegs(positions: number[], opacity: number): THREE.LineSegments {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity, depthWrite: false }));
  }

  private makeOutline(width: number, opacity: number): LineSegments2 {
    const mat = new LineMaterial({ color: 0xffffff, linewidth: width * this.dpr, transparent: true, opacity, depthWrite: false });
    const l = new LineSegments2(new LineSegmentsGeometry(), mat);
    l.visible = false;
    l.renderOrder = 3;
    this.scene.add(l);
    return l;
  }

  private setOutline(line: LineSegments2, f: Feat | null) {
    if (!f) { line.visible = false; return; }
    const out: number[] = [];
    for (const poly of polysOf(f.geo.geometry)) for (const ring of poly) {
      for (let i = 1; i < ring.length; i++) {
        densify(ring[i - 1] as LonLat, ring[i] as LonLat, 1.5, (p, q) => {
          const u = ll2v(p[0], p[1], 1.0016); const v = ll2v(q[0], q[1], 1.0016);
          out.push(u.x, u.y, u.z, v.x, v.y, v.z);
        });
      }
    }
    line.geometry.dispose();
    line.geometry = new LineSegmentsGeometry().setPositions(out);
    line.visible = out.length > 0;
  }

  private buildLinks() {
    const { edges } = this.world;
    const pos: number[] = [];
    let seg = 0;
    for (const e of edges) {
      const p = buildPath(e.path, e.mode);
      this.paths.push(p);
      this.segStart.push(seg);
      for (let i = 0; i < p.n - 1; i++) {
        const a = i * 3;
        pos.push(p.pts[a], p.pts[a + 1], p.pts[a + 2], p.pts[a + 3], p.pts[a + 4], p.pts[a + 5]);
      }
      seg += p.n - 1;
      if (!e.hidden) this.maxFlow = Math.max(this.maxFlow, e.baseFlow);
    }
    this.segStart.push(seg);
    // A dense world (the backend's ~600 active lanes) would stack into solid white. Thin lanes are
    // kept for the country they belong to and drawn only when that country or a commodity is in focus.
    const active = edges.filter((e) => !e.hidden && e.baseFlow > 0).map((e) => e.baseFlow).sort((a, b) => a - b);
    this.linkGain = THREE.MathUtils.clamp(260 / Math.max(1, active.length), 0.45, 1);
    this.minorFlow = active.length > 400 ? active[Math.floor(active.length * 0.6)] : 0;
    this.linkGeo = new LineSegmentsGeometry().setPositions(pos);
    this.linkGeo.setColors(new Float32Array(pos.length));
    this.linkMat = new LineMaterial({
      vertexColors: true, linewidth: 1.15 * this.dpr, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.links = new LineSegments2(this.linkGeo, this.linkMat);
    this.links.renderOrder = 2;
    this.links.frustumCulled = false;
    this.scene.add(this.links);
  }

  private buildNodes() {
    const { nodes } = this.world;
    const n = nodes.length;
    const pos = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const kind = new Float32Array(n);
    const v = new THREE.Vector3();
    nodes.forEach((nd, i) => {
      ll2v(nd.lonLat[0], nd.lonLat[1], 1.0045, v);
      pos.set([v.x, v.y, v.z], i * 3);
      kind[i] = nd.kind === 'households' ? 1 : 0;
      size[i] = nd.kind === 'households' ? 8 : 7 + Math.min(5, Math.sqrt(nd.baseOutput) * 1.4);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aKind', new THREE.BufferAttribute(kind, 1));
    g.setAttribute('aAlert', new THREE.BufferAttribute(new Float32Array(n), 1));
    g.setAttribute('aPulse', new THREE.BufferAttribute(new Float32Array(n), 1));
    g.setAttribute('aDim', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
    this.nodeMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uScale: { value: 1 }, uTime: { value: 0 } },
      vertexShader: `attribute float aSize; attribute float aKind; attribute float aAlert; attribute float aPulse; attribute float aDim;
        uniform float uScale; varying float vKind; varying float vAlert; varying float vPulse; varying float vDim;
        void main(){ vKind = aKind; vAlert = aAlert; vPulse = aPulse; vDim = aDim;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uScale * (1.0 + aPulse * 1.6); }`,
      fragmentShader: `uniform float uTime; varying float vKind; varying float vAlert; varying float vPulse; varying float vDim;
        void main(){ float s = 1.0 + vPulse * 1.6; float d = length(gl_PointCoord - 0.5) * 2.0 * s; float a = 0.0;
          if (vKind < 0.5) a = smoothstep(0.44, 0.30, d) * (1.0 - vAlert) + smoothstep(0.62, 0.72, d) * smoothstep(1.0, 0.88, d) * (0.5 + 0.5 * vAlert);
          else a = smoothstep(0.42, 0.54, d) * smoothstep(0.94, 0.82, d) * 0.85 * (1.0 - 0.75 * vAlert);
          if (vPulse > 0.0) { float ph = fract(uTime * 0.55); a += smoothstep(0.14, 0.0, abs(d - (1.0 + ph * 1.5))) * (1.0 - ph); }
          a *= vDim; if (a < 0.01) discard;
          gl_FragColor = vec4(vec3(1.0), a); }`,
    });
    this.nodePts = new THREE.Points(g, this.nodeMat);
    this.nodePts.renderOrder = 5;
    this.nodePts.frustumCulled = false;
    this.scene.add(this.nodePts);
  }

  private buildShipments() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.shipCap * 3), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(this.shipCap), 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(this.shipCap), 1).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    this.shipMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uScale: { value: 1 } },
      vertexShader: `attribute float aSize; attribute float aAlpha; uniform float uScale; varying float vA;
        void main(){ vA = aAlpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = aSize * uScale; }`,
      fragmentShader: `varying float vA;
        void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; float a = smoothstep(1.0, 0.45, d) * vA; if (a < 0.01) discard; gl_FragColor = vec4(vec3(1.0), a); }`,
    });
    this.shipPts = new THREE.Points(g, this.shipMat);
    this.shipPts.renderOrder = 4;
    this.shipPts.frustumCulled = false;
    this.scene.add(this.shipPts);
  }

  private buildFlights() {
    const half: [number, number][] = [[0, 1], [0.14, 0.7], [0.16, 0.25], [1, -0.2], [1, -0.42], [0.16, -0.22], [0.12, -0.72], [0.42, -0.95], [0.42, -1.1], [0, -0.98]];
    const shape = new THREE.Shape();
    half.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)));
    for (let i = half.length - 2; i > 0; i--) shape.lineTo(-half[i][0], half[i][1]);
    shape.closePath();
    this.planes = new THREE.InstancedMesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }), this.flights.length);
    this.planes.frustumCulled = false;
    this.planes.renderOrder = 6;
    const routes: number[] = [];
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    this.flights.forEach((f, i) => {
      const from = ll2v(f.from.at[0], f.from.at[1]);
      const to = ll2v(f.to.at[0], f.to.at[1]);
      this.flightEnds.push([from, to]);
      this.flightPos.push(new THREE.Vector3());
      this.planes.setColorAt(i, new THREE.Color(f.cargo ? 0xffffff : 0x9a9a9a));
      const steps = Math.max(8, Math.ceil(from.angleTo(to) / 0.03));
      for (let k = 0; k < steps; k++) {
        this.flightPoint(i, k / steps, a); this.flightPoint(i, (k + 1) / steps, b);
        routes.push(a.x, a.y, a.z, b.x, b.y, b.z);
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(routes), 3));
    this.flightLines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.055, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.scene.add(this.flightLines, this.planes);
  }

  private flightPoint(i: number, t: number, out: THREE.Vector3): THREE.Vector3 {
    const [a, b] = this.flightEnds[i];
    const lift = 0.008 + 0.05 * (a.angleTo(b) / Math.PI);
    return slerp(a, b, t, out).multiplyScalar(1.006 + lift * Math.sin(Math.PI * t));
  }

  private buildLabels() {
    const layer = document.createElement('div');
    layer.className = 'g-labels';
    this.host.appendChild(layer);
    const add = (text: string, sub: string, p: THREE.Vector3, kind: Label['kind'], countryId: Id) => {
      const el = document.createElement('div');
      el.className = `g-label g-label-${kind}`;
      el.innerHTML = `<span></span>${sub ? '<em></em>' : ''}`;
      el.firstElementChild!.textContent = text;
      if (sub) el.lastElementChild!.textContent = sub;
      layer.appendChild(el);
      this.labels.push({ el, p, kind, countryId, on: false });
    };
    for (const c of this.world.countries) {
      const f = this.featByModel.get(c.id);
      const at = f ? f.center : c.coordinates;
      add(c.name, '', ll2v(at[0], at[1], 1.002), 'country', c.id);
    }
    for (const n of this.world.nodes) {
      if (n.kind === 'households') add('Households', n.countryId, ll2v(n.lonLat[0], n.lonLat[1], 1.0045), 'node', n.countryId);
      else add(n.place, SECTOR_LABEL[n.sector!], ll2v(n.lonLat[0], n.lonLat[1], 1.0045), 'node', n.countryId);
    }
  }

  // ── per-tick refresh ───────────────────────────────────────────────────────

  private active(spans: [number, number][], t: number) {
    for (const [a, b] of spans) if (t >= a && t < b) return true;
    return false;
  }

  private refresh() {
    const run = this.run;
    if (!run) return;
    const t = this.tickInt;
    const { nodes, edges } = this.world;
    const N = run.nNodes, E = run.nEdges, C = run.nCountries;
    const selId = this.selected?.model?.id ?? null;

    // land
    const col = this.landColors.array as Float32Array;
    for (const f of this.feats) {
      // A white veil over the terrain: the harder a country is hit, the paler it turns.
      let a = 0;
      if (f.model) {
        const stress = run.countryStress[t * C + this.countryIdx.get(f.model.id)!];
        if (stress > 0.02) a = Math.min(0.62, 0.12 + stress * 2.4);
      }
      if (f === this.hovered) a += 0.1;
      if (f === this.selected) a += 0.1;
      const shade = Math.round(a * 4000);
      if (shade === f.shade) continue;
      f.shade = shade;
      for (let i = f.vStart, end = f.vStart + f.vCount; i < end; i++) col[i * 4 + 3] = a;
    }
    this.landColors.needsUpdate = true;

    // nodes
    const g = this.nodePts.geometry;
    const aAlert = g.getAttribute('aAlert') as THREE.BufferAttribute;
    const aPulse = g.getAttribute('aPulse') as THREE.BufferAttribute;
    const aDim = g.getAttribute('aDim') as THREE.BufferAttribute;
    for (const n of nodes) {
      const r = run.nodeRatio[t * N + n.idx];
      aAlert.setX(n.idx, THREE.MathUtils.clamp((1 - r) * (n.kind === 'households' ? 7 : 2.6), 0, 1));
      aPulse.setX(n.idx, this.active(this.nodeSpans[n.idx], t) ? 1 : 0);
      let dim = 1;
      if (this.commodity && n.kind === 'sector' && n.sector !== this.commodity) dim = 0.22;
      if (selId && n.countryId !== selId) dim *= 0.45;
      if (n.kind === 'sector' && n.baseOutput <= 0) dim *= 0.4;
      aDim.setX(n.idx, dim);
    }
    aAlert.needsUpdate = aPulse.needsUpdate = aDim.needsUpdate = true;

    // links
    const start = this.linkGeo.getAttribute('instanceColorStart') as THREE.InterleavedBufferAttribute;
    const buf = start.data.array as Float32Array;
    for (const e of edges) {
      const flow = run.edgeFlow[t * E + e.idx];
      let vis = 1;
      if (e.hidden || (this.commodity && e.commodity !== this.commodity)) vis = 0;
      const touches = selId ? nodes[e.supplier].countryId === selId || nodes[e.buyer].countryId === selId : false;
      if (selId) vis *= touches ? 1 : 0.07;
      if (!touches && !this.commodity && e.baseFlow > 0 && e.baseFlow < this.minorFlow) vis = 0;
      this.edgeVis[e.idx] = vis;
      const mag = Math.sqrt(flow / this.maxFlow);
      let b = flow > 1e-6 ? (0.1 + 0.5 * mag) * (touches || this.commodity ? 1 : this.linkGain) : 0;
      if (e.baseFlow > 0) b *= 0.25 + 0.75 * Math.min(1, flow / e.baseFlow) ** 2; // a starved lane dims
      if (touches) b = Math.min(1, b * 1.9 + 0.08);
      if (this.commodity && vis > 0) b = Math.min(1, b * 1.5 + 0.04);
      // A lane under an event, or carrying well under its normal volume, turns red and stays lit.
      const hit = e.baseFlow > 0 && (this.active(this.edgeSpans[e.idx], t) || flow < e.baseFlow * 0.75);
      this.edgeHit[e.idx] = hit ? 1 : 0;
      if (hit) b = Math.max(b, touches ? 0.62 : 0.4);
      b = Math.pow(b, 1.9) * vis; // perceptual ramp: colours are linear, keep thin lanes faint
      const g2 = hit ? b * 0.2 : b, b2 = hit ? b * 0.16 : b;
      for (let s = this.segStart[e.idx] * 6, end = this.segStart[e.idx + 1] * 6; s < end; s += 3) { buf[s] = b; buf[s + 1] = g2; buf[s + 2] = b2; }
    }
    start.data.needsUpdate = true;
  }

  // ── per-frame ──────────────────────────────────────────────────────────────

  private updateShipments() {
    const run = this.run;
    if (!run || !this.layers.shipments) return;
    const { n, edge, dispatch, arrival, qty } = run.shipments;
    const g = this.shipPts.geometry;
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const size = g.getAttribute('aSize') as THREE.BufferAttribute;
    const alpha = g.getAttribute('aAlpha') as THREE.BufferAttribute;
    const p = pos.array as Float32Array;
    const v = new THREE.Vector3();
    const t = this.tick;
    let k = 0;
    for (let i = 0; i < n && k < this.shipCap; i++) {
      if (dispatch[i] > t || arrival[i] <= t) continue;
      const e = edge[i];
      const vis = this.edgeVis[e];
      if (vis < 0.5) continue;
      const u = (t - dispatch[i]) / (arrival[i] - dispatch[i]);
      samplePath(this.paths[e], u, v);
      p[k * 3] = v.x; p[k * 3 + 1] = v.y; p[k * 3 + 2] = v.z;
      const m = Math.sqrt(qty[i] / this.maxFlow);
      size.setX(k, 2.2 + 4.2 * m);
      alpha.setX(k, 0.35 + 0.65 * Math.min(1, m * 1.6));
      k++;
    }
    g.setDrawRange(0, k);
    pos.needsUpdate = size.needsUpdate = alpha.needsUpdate = true;
  }

  private updateFlights(time: number, alt: number) {
    if (!this.layers.flights) return;
    const m = new THREE.Matrix4();
    const next = new THREE.Vector3();
    const up = new THREE.Vector3();
    const fwd = new THREE.Vector3();
    const right = new THREE.Vector3();
    const s = 0.0085 * THREE.MathUtils.clamp(alt / 2.4, 0.06, 1.6);
    const scale = new THREE.Vector3();
    this.flights.forEach((f, i) => {
      const t = (time / f.period + f.offset) % 1;
      const p = this.flightPoint(i, t, this.flightPos[i]);
      this.flightPoint(i, Math.min(1, t + 0.004), next);
      up.copy(p).normalize();
      fwd.copy(next).sub(p);
      if (fwd.lengthSq() < 1e-12) fwd.set(0, 1, 0);
      fwd.addScaledVector(up, -fwd.dot(up)).normalize();
      right.crossVectors(fwd, up);
      const k = i === this.hoveredFlight ? s * 1.9 : s;
      m.makeBasis(right, fwd, up).scale(scale.set(k, k, k)).setPosition(p);
      this.planes.setMatrixAt(i, m);
    });
    this.planes.instanceMatrix.needsUpdate = true;
  }

  private updateLabels(alt: number) {
    const cam = this.camera.position;
    const w = this.size.x, h = this.size.y;
    const v = new THREE.Vector3();
    const selId = this.selected?.model?.id ?? null;
    for (const l of this.labels) {
      let on = this.layers.labels && l.p.dot(cam) > 1.0 + alt * 0.04;
      if (on) on = l.kind === 'country' ? alt > 0.62 && !(selId === l.countryId && alt < 1.2) : alt < 0.62 || (selId === l.countryId && alt < 1.2);
      if (on) {
        v.copy(l.p).project(this.camera);
        const x = (v.x * 0.5 + 0.5) * w, y = (-v.y * 0.5 + 0.5) * h;
        if (x < -80 || x > w + 80 || y < -30 || y > h + 30) on = false;
        else l.el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
      }
      if (on !== l.on) { l.on = on; l.el.classList.toggle('on', on); }
    }
  }

  private frame = () => {
    this.raf = requestAnimationFrame(this.frame);
    if (this.paused) return;
    const time = this.clock.getElapsedTime();
    const now = performance.now();

    if (this.fly) {
      const f = this.fly;
      const u = Math.min(1, (now - f.t0) / f.dur);
      const e = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
      const alt = f.alt0 + (f.alt1 - f.alt0) * e + Math.sin(Math.PI * e) * f.hump;
      slerp(f.from, f.to, e, this.camera.position).multiplyScalar(1 + alt);
      this.camera.lookAt(0, 0, 0);
      if (u >= 1) {
        this.fly = null; this.controls.enabled = true; this.targetAlt = f.alt1;
        if (this.drift) { this.controls.autoRotate = true; this.driftFloor = f.alt1 * 0.86; }
      }
    } else {
      if (this.spin) {
        const u = Math.min(1, (now - this.spin.t0) / this.spin.dur);
        // Slow start, a fast middle a little past halfway, a long settle.
        this.controls.autoRotateSpeed = 0.35 + 58 * Math.sin(Math.PI * u ** 1.35) ** 2;
        const e = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
        this.targetAlt = this.spin.alt0 + (3.3 - this.spin.alt0) * e;
        if (u >= 1) { this.spin = null; this.controls.autoRotateSpeed = 0.35; this.controls.enabled = true; }
      }
      this.controls.update();
      if (this.drift && this.targetAlt > this.driftFloor) this.targetAlt = Math.max(this.driftFloor, this.targetAlt * 0.9994);
      const cur = this.camera.position.length() - 1;
      const next = Math.abs(this.targetAlt - cur) < 1e-4 ? this.targetAlt : cur + (this.targetAlt - cur) * 0.16;
      this.camera.position.setLength(1 + next);
    }
    if (this.pinned) {
      const q = this.pinned.p.clone().project(this.camera);
      const r = this.renderer.domElement.getBoundingClientRect();
      this.pinned.el.style.transform = `translate3d(${((q.x + 1) / 2 * r.width).toFixed(1)}px,${((1 - q.y) / 2 * r.height).toFixed(1)}px,0)`;
    }
    const alt = this.camera.position.length() - 1;
    this.controls.rotateSpeed = THREE.MathUtils.clamp(alt / 2.2, 0.02, 1) * 0.85;
    const near = THREE.MathUtils.clamp(alt * 0.25, 0.004, 0.2);
    if (Math.abs(near - this.camera.near) > 1e-4) { this.camera.near = near; this.camera.updateProjectionMatrix(); }
    this.camera.updateMatrixWorld();

    const ti = Math.max(0, Math.min(this.run?.horizon ?? 0, Math.floor(this.tick + 1e-6)));
    if (this.run && ti !== this.tickInt) { this.tickInt = ti; this.refresh(); }

    const zoom = THREE.MathUtils.clamp(1.9 / (alt + 0.75), 0.75, 2.4) * this.dpr;
    this.nodeMat.uniforms.uScale.value = zoom;
    this.nodeMat.uniforms.uTime.value = time;
    this.shipMat.uniforms.uScale.value = THREE.MathUtils.clamp(1.6 / (alt + 0.7), 0.7, 1.9) * this.dpr;
    this.linkMat.linewidth = THREE.MathUtils.clamp(1.2 / (alt + 0.5), 0.7, 1.6) * this.dpr;

    this.updateSky(time);
    if (this.zoneMat) this.zoneMat.uniforms.uTime.value = time;
    this.updateShipments();
    this.updateFlights(time, alt);
    this.war.update(time, this.tick, alt, this.camera, this.size.x, this.size.y, this.dpr);
    this.santa.update(time, alt, this.dpr);
    if (this.routeEdge !== null) {
      const hp = this.routeHead.geometry.getAttribute('position') as THREE.BufferAttribute;
      const v = samplePath(this.paths[this.routeEdge], (time / 4.5) % 1, new THREE.Vector3()).multiplyScalar(1.003);
      hp.setXYZ(0, v.x, v.y, v.z);
      hp.needsUpdate = true;
    }
    this.updateLabels(alt);
    this.updateMarkers();
    if (this.pointer.dirty) { this.pointer.dirty = false; this.pick(); }
    this.renderer.render(this.scene, this.camera);
  };

  // ── interaction ────────────────────────────────────────────────────────────

  private flyTo(target: LonLat, alt: number) {
    const from = this.camera.position.clone().normalize();
    const to = ll2v(target[0], target[1]);
    const ang = from.angleTo(to);
    const alt0 = this.camera.position.length() - 1;
    this.fly = { from, to, alt0, alt1: alt, t0: performance.now(), dur: (900 + ang * 500) * (this.drift ? 1.25 : 1), hump: Math.max(0, ang * 0.45 - Math.max(alt0, alt) * 0.3) };
    this.controls.enabled = false;
    this.controls.autoRotate = false;
  }

  private surfacePoint(x: number, y: number): LonLat | null {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((x / this.size.x) * 2 - 1, -(y / this.size.y) * 2 + 1), this.camera);
    const hit = ray.ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), 1), new THREE.Vector3());
    return hit ? v2ll(hit) : null;
  }

  private featAt(p: LonLat): Feat | null {
    for (const f of this.feats) {
      const [[w, s], [e, n]] = f.bounds;
      if (p[1] < s || p[1] > n) continue;
      if (w <= e ? p[0] < w || p[0] > e : p[0] < w && p[0] > e) continue;
      if (geoContains(f.geo, p)) return f;
    }
    return null;
  }

  private pick() {
    const { x, y, inside, down } = this.pointer;
    if (!inside || down || this.fly) { this.setHover(null, -1); return; }
    // flights first: nearest plane within 13 px
    let best = -1;
    if (this.layers.flights) {
      let bd = 13 * 13;
      const v = new THREE.Vector3();
      const cam = this.camera.position;
      this.flightPos.forEach((p, i) => {
        if (p.dot(cam) < 1) return;
        v.copy(p).project(this.camera);
        const dx = (v.x * 0.5 + 0.5) * this.size.x - x, dy = (-v.y * 0.5 + 0.5) * this.size.y - y;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = i; }
      });
    }
    const p = best < 0 ? this.surfacePoint(x, y) : null;
    this.setHover(p ? this.featAt(p) : null, best);
  }

  private setHover(f: Feat | null, flight: number) {
    if (f !== this.hovered) {
      this.hovered = f;
      this.setOutline(this.hoverOutline, f && f !== this.selected ? f : null);
      this.tickInt = -1;
    }
    this.hoveredFlight = flight;
    this.renderer.domElement.style.cursor = f || flight >= 0 ? 'pointer' : 'grab';
    if (flight >= 0) {
      const fl = this.flights[flight];
      this.showTip(`${fl.id}`, `${fl.from.code} ${fl.from.city} → ${fl.to.code} ${fl.to.city}`, `${fl.cargo ? 'Cargo' : 'Passenger'} · ${Math.round(fl.km).toLocaleString('en')} km · mock traffic`);
    } else if (f) {
      let line = 'Not modelled individually · rest of world';
      if (f.model && this.run) {
        const t = Math.max(0, this.tickInt);
        const N = this.run.nNodes;
        let base = 0, out = 0, met = 1;
        for (const n of this.world.nodes) {
          if (n.countryId !== f.model.id) continue;
          if (n.kind === 'households') met = this.run.nodeRatio[t * N + n.idx];
          else { base += n.baseOutput; out += this.run.nodeRatio[t * N + n.idx] * n.baseOutput; }
        }
        line = `Demand met ${Math.round(met * 100)}%${base > 0 ? ` · Output ${Math.round((out / base) * 100)}%` : ''}`;
      }
      this.showTip(f.name, line, f.model ? 'Click to explore' : 'Click to zoom');
    } else this.tip.classList.remove('on');
  }

  private showTip(title: string, line: string, hint: string) {
    this.tip.replaceChildren();
    for (const [tag, text] of [['strong', title], ['span', line], ['em', hint]] as const) {
      const el = document.createElement(tag);
      el.textContent = text;
      this.tip.appendChild(el);
    }
    const x = Math.min(this.size.x - 250, this.pointer.x + 16);
    this.tip.style.transform = `translate3d(${x}px,${this.pointer.y + 18}px,0)`;
    this.tip.classList.add('on');
  }

  private local(ev: PointerEvent | WheelEvent) {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ev.clientX - r.left;
    this.pointer.y = ev.clientY - r.top;
  }

  private onDown = (ev: PointerEvent) => {
    this.local(ev);
    this.pointer.down = true;
    this.pointer.downX = this.pointer.x; this.pointer.downY = this.pointer.y;
    this.controls.autoRotate = false;
    this.tip.classList.remove('on');
  };

  private onMove = (ev: PointerEvent) => {
    this.local(ev);
    this.pointer.inside = true;
    this.pointer.dirty = true;
  };

  private onUp = (ev: PointerEvent) => {
    this.local(ev);
    const moved = Math.hypot(this.pointer.x - this.pointer.downX, this.pointer.y - this.pointer.downY);
    this.pointer.down = false;
    if (moved > 5 || this.fly) return;
    const p = this.surfacePoint(this.pointer.x, this.pointer.y);
    const f = p ? this.featAt(p) : null;
    this.onSelect(f ? { key: f.key, name: f.name, modelId: f.model?.id ?? null, num: f.geo.id !== undefined ? String(f.geo.id) : null } : null);
  };

  private onLeave = () => { this.pointer.inside = false; this.pointer.down = false; this.setHover(null, -1); };

  private onWheel = (ev: WheelEvent) => {
    ev.preventDefault();
    if (this.fly) return;
    this.controls.autoRotate = false;
    const k = ev.ctrlKey ? 0.012 : 0.0016;
    this.targetAlt = THREE.MathUtils.clamp(this.targetAlt * Math.exp(ev.deltaY * k), MIN_ALT, MAX_ALT);
  };

  private resize() {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.size.set(w, h);
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    // Shift the optical centre so the globe sits in the space the panels leave free.
    this.camera.setViewOffset(w, h, -this.shift.x, -this.shift.y, w, h);
    this.camera.updateProjectionMatrix();
  }

  /** Move the globe's centre by (x, y) CSS pixels from the middle of the canvas. */
  setViewShift(x: number, y: number) { this.shift.set(x, y); this.resize(); }
}
