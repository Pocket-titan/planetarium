import { Matrix4, type PerspectiveCamera, Quaternion, Vector3 } from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const TURN_FRACTION = 0.3;
const easeInOut = (s: number) => (s < 0.5 ? 4 * s * s * s : 1 - Math.pow(-2 * s + 2, 3) / 2);

interface Transition<K> {
  to: K;
  elapsed: number;
  duration: number;
  startWorld: Vector3;
  startQuat: Quaternion;
  endDistance: number;
  /** Optional final viewing direction (unit vector from target to camera). */
  endDir: Vector3 | null;
  /** Fixed at the start of the travel phase. */
  travel: { dir: Vector3; startDistance: number } | null;
}

/**
 * Camera navigation with camera-relative rendering.
 *
 * - The floating origin is the camera's own world position: every frame the scene is rebuilt
 *   around (0, 0, 0) = camera, which is maximally precise at any scale.
 * - OrbitControls works on `offset` (camera relative to the focused target) with the target
 *   pinned at the centre and panning disabled, so dragging always orbits around the focused body
 *   and it stays centred.
 * - flyTo(): first turn in place until the new target is centred, then travel toward it along a
 *   logarithmic distance curve while looking at it — the target never leaves the frame.
 */
export class CameraRig<K extends string> {
  focus: K;
  /** Camera position relative to the focused target (km, float64). */
  readonly offset = new Vector3();
  /** Camera world position (km): the floating origin. */
  readonly world = new Vector3();
  /**
   * Where the camera orbits, relative to the focused target (km): moved with WASD, so the view
   * travels with the focused body while looking around elsewhere. Zero when centred.
   */
  readonly pan = new Vector3();
  private recentering = false;
  private transition: Transition<K> | null = null;
  private readonly lookMatrix = new Matrix4();
  private readonly tmp = new Vector3();
  private readonly tmpQ = new Quaternion();
  private readonly zero = new Vector3();

  constructor(
    private readonly camera: PerspectiveCamera,
    private readonly controls: OrbitControls,
    initial: K,
    initialOffset: Vector3,
  ) {
    this.focus = initial;
    this.offset.copy(initialOffset);
    camera.position.copy(initialOffset); // between frames the camera sits at its offset
    controls.enablePan = false;
    controls.target.set(0, 0, 0);
  }

  get transitioning(): boolean {
    return this.transition !== null;
  }

  /** Current camera distance to the focused (or incoming) target. */
  distance(positionOf: (k: K) => Vector3): number {
    return this.tmp.subVectors(positionOf(this.focus), this.world).length();
  }

  /** Distance the camera is settling at: the end of a flight in progress, else the current one. */
  restingDistance(positionOf: (k: K) => Vector3): number {
    return this.transition?.endDistance ?? this.distance(positionOf);
  }

  /**
   * Fly to `key`, ending `distance` km from it. `endDir` optionally fixes the final viewing
   * direction (unit vector from target to camera); by default the camera approaches from where it is.
   */
  flyTo(key: K, distance: number, positionOf: (k: K) => Vector3, endDir: Vector3 | null = null): void {
    const target = positionOf(key);
    const startDistance = Math.max(this.tmp.subVectors(this.world, target).length(), 1e-6);
    const zoomDecades = Math.abs(Math.log10(startDistance / distance));
    this.transition = {
      to: key,
      elapsed: 0,
      duration: Math.min(3, 1.1 + 0.18 * zoomDecades),
      startWorld: this.world.clone(),
      startQuat: this.camera.quaternion.clone(),
      endDistance: distance,
      endDir: endDir ? endDir.clone().normalize() : null,
      travel: null,
    };
    this.focus = key;
    this.pan.set(0, 0, 0);
    this.recentering = false;
    this.controls.enabled = false;
  }

  /** Move the orbit pivot by `delta` (km, world axes). Ignored during a flight. */
  panBy(delta: Vector3): void {
    if (this.transition) return;
    this.recentering = false;
    this.pan.add(delta);
  }

  get panned(): boolean {
    return this.pan.lengthSq() > 0;
  }

  /** Glide the pivot back onto the focused target. */
  recenter(): void {
    if (this.panned) this.recentering = true;
  }

  /** Camera-to-pivot distance (the zoom level), for scaling pan speed. */
  get orbitDistance(): number {
    return this.offset.length();
  }

  /**
   * Per frame. Updates `world`, `offset` and the camera orientation. Afterwards the camera sits at
   * the scene origin: render everything at (worldPosition − rig.world), then call afterRender().
   */
  update(dt: number, positionOf: (k: K) => Vector3): void {
    const t = this.transition;
    if (!t) {
      if (this.recentering) {
        this.pan.multiplyScalar(Math.exp(-dt * 6));
        if (this.pan.length() < this.offset.length() * 1e-4) {
          this.pan.set(0, 0, 0);
          this.recentering = false;
        }
      }
      const target = this.tmp.copy(positionOf(this.focus)).add(this.pan);
      // The camera sits at its offset between frames (afterRender), and OrbitControls' event
      // handlers may have moved it since: take the offset from the camera, not the other way round.
      this.offset.copy(this.camera.position);
      this.controls.target.set(0, 0, 0);
      this.controls.update();
      this.offset.copy(this.camera.position);
      this.world.addVectors(target, this.offset);
      this.camera.position.set(0, 0, 0);
      return;
    }

    t.elapsed = Math.min(t.duration, t.elapsed + dt);
    const s = t.elapsed / t.duration;
    const target = positionOf(t.to);

    if (s < TURN_FRACTION) {
      // Phase 1: turn in place toward the (moving) target.
      this.world.copy(t.startWorld);
      this.lookAtQuat(this.tmp.subVectors(target, this.world), this.tmpQ);
      this.camera.quaternion.slerpQuaternions(t.startQuat, this.tmpQ, easeInOut(s / TURN_FRACTION));
    } else {
      // Phase 2: travel along a log-distance curve, always looking at the target.
      if (!t.travel) {
        const from = new Vector3().subVectors(t.startWorld, target);
        t.travel = { startDistance: Math.max(from.length(), 1e-6), dir: from.normalize() };
      }
      const u = easeInOut((s - TURN_FRACTION) / (1 - TURN_FRACTION));
      const d = Math.exp(Math.log(t.travel.startDistance) * (1 - u) + Math.log(t.endDistance) * u);
      const dir = this.tmp.copy(t.travel.dir);
      if (t.endDir) dir.lerp(t.endDir, u).normalize();
      this.world.copy(target).addScaledVector(dir, d);
      this.lookAtQuat(this.tmp.subVectors(target, this.world), this.camera.quaternion);
    }
    this.offset.subVectors(this.world, target);

    if (t.elapsed >= t.duration) {
      // Hand over to OrbitControls with identical framing.
      this.transition = null;
      this.camera.position.copy(this.offset);
      this.controls.target.set(0, 0, 0);
      this.controls.enabled = true;
      this.controls.update();
      this.offset.copy(this.camera.position);
      this.world.addVectors(target, this.offset);
    }
    this.camera.position.set(0, 0, 0);
  }

  /**
   * Call after rendering. Puts the camera back at its target-relative offset, because
   * OrbitControls applies wheel / drag input inside its DOM event handlers (between frames) and
   * needs the real offset there.
   */
  afterRender(): void {
    this.camera.position.copy(this.offset);
  }

  /** Run `fn` with the camera in scene space (at the origin), e.g. for picking between frames. */
  inSceneSpace<T>(fn: () => T): T {
    this.camera.position.set(0, 0, 0);
    this.camera.updateMatrixWorld();
    try {
      return fn();
    } finally {
      this.camera.position.copy(this.offset);
    }
  }

  private lookAtQuat(direction: Vector3, out: Quaternion): void {
    // Matrix4.lookAt(eye, target, up) builds a rotation whose −Z axis points from eye to target.
    this.lookMatrix.lookAt(this.zero, direction, this.camera.up);
    out.setFromRotationMatrix(this.lookMatrix);
  }
}
