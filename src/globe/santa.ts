// Santa's sleigh, circling the whole planet with a trail of gold behind it.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const TRAIL = 90;
const TRAIL_SECONDS = 16;

/** One coloured part: the scene has no lights, so a top-lit shade is baked into the vertex colours. */
function part(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  g.computeVertexNormals();
  const n = g.getAttribute('normal'), c = new THREE.Color(hex);
  const col = new Float32Array(n.count * 3);
  for (let i = 0; i < n.count; i++) {
    const s = Math.min(1.2, 0.62 + 0.5 * Math.max(0, n.getZ(i)) + 0.14 * Math.max(0, n.getX(i)));
    col.set([c.r * s, c.g * s, c.b * s], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
const box = (w: number, l: number, h: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, l, h).translate(x, y, z);
const ball = (r: number, x: number, y: number, z: number) => new THREE.IcosahedronGeometry(r, 1).translate(x, y, z);

/** Sleigh, Santa, sack and four reindeer with Rudolph in front. Forward is +y, up is +z. */
function sleigh(): THREE.BufferGeometry {
  const RED = 0xc8202a, GOLD = 0xf2c14e, FUR = 0x8a5a33, DARK = 0x4a2f1a, WHITE = 0xf7f4ee, GREEN = 0x1f7a4a;
  // Side profile of the sleigh body, swept across its width: low at the front, high curved back.
  const prof = new THREE.Shape();
  ([[-0.62, 0.0], [0.18, 0.0], [0.32, 0.1], [0.36, 0.3], [0.26, 0.3], [0.2, 0.16], [-0.3, 0.16], [-0.42, 0.44], [-0.62, 0.48]] as [number, number][]).forEach(([y, z], i) => (i ? prof.lineTo(y, z) : prof.moveTo(y, z)));
  prof.closePath();
  const body = new THREE.ExtrudeGeometry(prof, { depth: 0.44, bevelEnabled: false }).applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0))).translate(-0.22, -0.78, 0.1);
  const parts: THREE.BufferGeometry[] = [
    part(body, RED),
    part(box(0.46, 0.05, 0.05, 0, -1.4, 0.56), GOLD), // trim on the back rail
    part(box(0.035, 1.06, 0.035, 0.2, -0.9, 0.02), GOLD), part(box(0.035, 1.06, 0.035, -0.2, -0.9, 0.02), GOLD), // runners
    part(box(0.035, 0.035, 0.1, 0.2, -1.2, 0.07), GOLD), part(box(0.035, 0.035, 0.1, -0.2, -1.2, 0.07), GOLD),
    part(box(0.035, 0.035, 0.1, 0.2, -0.6, 0.07), GOLD), part(box(0.035, 0.035, 0.1, -0.2, -0.6, 0.07), GOLD),
    part(ball(0.2, 0, -1.18, 0.5), GREEN), // sack of presents
    part(box(0.12, 0.12, 0.12, 0.1, -1.05, 0.66), GOLD), part(box(0.1, 0.1, 0.1, -0.1, -1.12, 0.68), RED),
    part(ball(0.15, 0, -0.84, 0.42), RED), // Santa
    part(ball(0.085, 0, -0.82, 0.62), 0xf0c8a8), part(ball(0.07, 0, -0.77, 0.57), WHITE),
    part(new THREE.ConeGeometry(0.08, 0.17, 8).rotateX(Math.PI / 2).translate(0, -0.84, 0.74), RED), part(ball(0.035, 0, -0.84, 0.83), WHITE),
    part(box(0.012, 1.5, 0.012, 0.07, 0.24, 0.36), DARK), part(box(0.012, 1.5, 0.012, -0.07, 0.24, 0.36), DARK), // reins
  ];
  const deer = (x: number, y: number, lead: boolean) => {
    parts.push(
      part(box(0.11, 0.34, 0.13, x, y, 0.3), FUR),
      part(box(0.08, 0.1, 0.16, x, y + 0.19, 0.42), FUR), part(box(0.075, 0.15, 0.08, x, y + 0.27, 0.5), FUR),
      part(ball(lead ? 0.035 : 0.022, x, y + 0.36, 0.5), lead ? 0xff2a2a : DARK),
      part(box(0.012, 0.012, 0.13, x + 0.03, y + 0.22, 0.6), DARK), part(box(0.012, 0.012, 0.13, x - 0.03, y + 0.22, 0.6), DARK),
      part(box(0.05, 0.012, 0.012, x + 0.05, y + 0.22, 0.64), DARK), part(box(0.05, 0.012, 0.012, x - 0.05, y + 0.22, 0.64), DARK),
    );
    for (const [dx, dy, lean] of [[0.04, 0.13, 0.5], [-0.04, 0.13, 0.5], [0.04, -0.13, -0.5], [-0.04, -0.13, -0.5]] as const) {
      parts.push(part(new THREE.BoxGeometry(0.03, 0.03, 0.22).rotateX(-lean).translate(x + dx, y + dy + lean * 0.1, 0.15), DARK));
    }
  };
  deer(0.11, 0.2, false); deer(-0.11, 0.2, false); deer(0.11, 0.78, false); deer(-0.11, 0.78, false);
  deer(0, 1.32, true);
  return mergeGeometries(parts)!;
}

export class Santa {
  private mesh: THREE.Mesh;
  private trail: THREE.Line;
  private sparks: THREE.Points;
  private on = true;
  private pos = new THREE.Vector3();

  constructor(private scene: THREE.Scene) {
    this.mesh = new THREE.Mesh(sleigh(), new THREE.MeshBasicMaterial({ vertexColors: true }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 9; this.mesh.matrixAutoUpdate = false;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((TRAIL + 1) * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const col = new Float32Array((TRAIL + 1) * 3);
    for (let s = 0; s <= TRAIL; s++) { const a = (1 - s / TRAIL) ** 1.6; col.set([1.0 * a, 0.8 * a, 0.36 * a], s * 3); }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.trail = new THREE.Line(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.trail.frustumCulled = false; this.trail.renderOrder = 8;

    // Sparkles shed along the trail.
    const cv = document.createElement('canvas');
    cv.width = cv.height = 32;
    const c2 = cv.getContext('2d')!;
    const rg = c2.createRadialGradient(16, 16, 0, 16, 16, 16);
    rg.addColorStop(0, 'rgba(255,255,255,1)'); rg.addColorStop(0.3, 'rgba(255,220,140,0.6)'); rg.addColorStop(1, 'rgba(255,200,90,0)');
    c2.fillStyle = rg; c2.fillRect(0, 0, 32, 32);
    this.sparks = new THREE.Points(g, new THREE.PointsMaterial({ map: new THREE.CanvasTexture(cv), size: 9, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.sparks.frustumCulled = false; this.sparks.renderOrder = 8;
    scene.add(this.mesh, this.trail, this.sparks);
  }

  setVisible(on: boolean) {
    this.on = on;
    this.mesh.visible = this.trail.visible = this.sparks.visible = on;
  }

  /** A tilted orbit whose plane slowly turns, so over a few minutes the sleigh passes over every part of the world. */
  private path(t: number, out: THREE.Vector3) {
    const a = (t / 70) * Math.PI * 2, inc = 0.66, turn = (t / 310) * Math.PI * 2 + 1.1;
    const x = Math.cos(a), y = Math.sin(a) * Math.sin(inc), z = Math.sin(a) * Math.cos(inc);
    out.set(x * Math.cos(turn) + z * Math.sin(turn), y, -x * Math.sin(turn) + z * Math.cos(turn)).multiplyScalar(1.05 + 0.006 * Math.sin(t * 1.7));
  }

  update(time: number, alt: number, dpr: number) {
    if (!this.on) return;
    const fwd = new THREE.Vector3(), up = new THREE.Vector3(), right = new THREE.Vector3(), q = new THREE.Vector3();
    this.path(time, this.pos);
    this.path(time + 0.1, fwd);
    up.copy(this.pos).normalize();
    fwd.sub(this.pos).normalize();
    right.crossVectors(fwd, up).normalize();
    up.crossVectors(right, fwd);
    const k = 0.036 * THREE.MathUtils.clamp(alt / 2.2, 0.2, 1.1);
    this.mesh.matrix.makeBasis(right, fwd, up).scale(q.set(k, k, k)).setPosition(this.pos);

    const p = this.trail.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let s = 0; s <= TRAIL; s++) {
      this.path(time - 0.25 - (s / TRAIL) * TRAIL_SECONDS, q);
      // A little shimmer, so the sparkles do not sit on a perfect line.
      const j = 0.0025 * Math.sin(s * 12.9898 + Math.floor(time * 6) * 0.7);
      p.setXYZ(s, q.x + j, q.y + j * 0.6, q.z - j);
    }
    p.needsUpdate = true;
    (this.sparks.material as THREE.PointsMaterial).size = 8 * dpr;
  }

  dispose() {
    for (const o of [this.mesh, this.trail, this.sparks]) { this.scene.remove(o); (o.material as THREE.Material).dispose(); }
    this.mesh.geometry.dispose(); this.trail.geometry.dispose();
  }
}
