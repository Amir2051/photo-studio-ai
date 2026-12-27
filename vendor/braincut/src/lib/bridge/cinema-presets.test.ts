import { describe, it, expect } from 'vitest';
import { aspectToCanvas, describeShot, ASPECTS, CAMERA, FRAMING } from './cinema-presets';

describe('cinema presets', () => {
  it('maps aspect presets to even canvas dimensions', () => {
    expect(aspectToCanvas('vertical')).toEqual({ width: 1080, height: 1920, aspect_ratio: '9:16' });
    expect(aspectToCanvas('wide')).toEqual({ width: 1920, height: 1080, aspect_ratio: '16:9' });
    expect(aspectToCanvas('square')).toEqual({ width: 1920, height: 1920, aspect_ratio: '1:1' });
    const c = aspectToCanvas('cinemascope');
    expect(c.aspect_ratio).toBe('21:9');
    expect(c.width % 2).toBe(0);
    expect(c.height % 2).toBe(0);
  });

  it('accepts a raw ratio string and defaults safely', () => {
    expect(aspectToCanvas('16:9')).toEqual({ width: 1920, height: 1080, aspect_ratio: '16:9' });
    expect(aspectToCanvas('bogus').aspect_ratio).toBe('16:9');
  });

  it('describes a shot from its cinematic tags', () => {
    expect(describeShot({ id: 's1', seconds: 4, framing: 'cu', camera: 'push-in', color: 'teal-orange', lighting: 'low-key' }))
      .toBe('Close-up, push in, teal & orange grade, low-key');
    expect(describeShot({ id: 's2', seconds: 2 })).toBe('shot');
  });

  it('exposes non-empty preset catalogs', () => {
    expect(ASPECTS.length).toBeGreaterThan(3);
    expect(CAMERA.length).toBeGreaterThan(3);
    expect(FRAMING.length).toBeGreaterThan(3);
  });
});
