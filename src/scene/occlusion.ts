import type { Vector3 } from 'three';

/**
 * True if a sphere (centre `c`, radius `r`) lies across the line of sight from the origin (the
 * camera) to point `p` — i.e. the segment enters the sphere before reaching `p`.
 */
export function blocksSight(p: Vector3, c: Vector3, r: number): boolean {
  const len = p.length();
  if (len === 0) return false;
  const t = (c.x * p.x + c.y * p.y + c.z * p.z) / len; // closest approach along the line of sight
  const d2 = c.lengthSq() - t * t;
  if (d2 >= r * r) return false;
  const entry = t - Math.sqrt(r * r - d2);
  return entry > 0 && entry < len;
}
