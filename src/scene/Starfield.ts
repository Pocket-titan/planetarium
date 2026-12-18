import { BufferAttribute, BufferGeometry, Points, PointsMaterial } from 'three';

/**
 * Random background stars on a sphere that follows the camera, so they act as if infinitely
 * far away. Placeholder until a real catalog (HYG / Gaia) is added.
 */
export function createStarfield(count = 8000, radius = 1e9): Points {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  let seed = 12345;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

  for (let i = 0; i < count; i++) {
    const z = rand() * 2 - 1;
    const phi = rand() * Math.PI * 2;
    const s = Math.sqrt(1 - z * z);
    positions.set([radius * s * Math.cos(phi), radius * s * Math.sin(phi), radius * z], i * 3);
    // Mostly faint stars, a few bright ones; slight colour-temperature variation.
    const b = 0.15 + 0.85 * Math.pow(rand(), 6);
    const t = rand();
    const [r, g, bl] = t < 0.15 ? [1, 0.8, 0.6] : t < 0.3 ? [0.75, 0.85, 1] : [1, 1, 1];
    colors.set([r * b, g * b, bl * b], i * 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  const points = new Points(
    geometry,
    new PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, depthTest: false, depthWrite: false }),
  );
  points.renderOrder = -1;
  points.frustumCulled = false;
  return points;
}
