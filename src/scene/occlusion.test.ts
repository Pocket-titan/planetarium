import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { blocksSight } from './occlusion';

describe('blocksSight', () => {
  const earth = new Vector3(0, 0, -100_000); // 100,000 km in front of the camera
  const R = 6371;
  it('hides objects behind the sphere and keeps those in front or beside it', () => {
    expect(blocksSight(new Vector3(0, 0, -110_000), earth, R)).toBe(true); // straight behind
    expect(blocksSight(new Vector3(0, 0, -93_000), earth, R)).toBe(false); // in front
    expect(blocksSight(new Vector3(8000, 0, -110_000), earth, R)).toBe(false); // behind but off the limb
    expect(blocksSight(new Vector3(0, 0, 50_000), earth, R)).toBe(false); // behind the camera
  });
});
