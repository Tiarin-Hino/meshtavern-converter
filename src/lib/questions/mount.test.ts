import { describe, expect, it } from 'vitest';
import type { Box } from '../index';
import {
  BRUSH_DEFAULT_MAX_MM,
  BRUSH_MAX_CAP_MM,
  BRUSH_MAX_MM,
  BRUSH_RADIUS_MM,
  brushScaleFor,
} from './mount';

const across = (mm: number): Box => ({ min: [0, 0, 0], max: [mm, mm / 2, mm / 3] });

describe('brushScaleFor (#202)', () => {
  it('keeps a small mini at the 1 mm brush and the 10 mm slider', () => {
    expect(brushScaleFor({ min: [-16, 0, -16], max: [16, 30, 16] })).toEqual({
      defaultMm: BRUSH_RADIUS_MM,
      maxMm: BRUSH_MAX_MM,
    });
    expect(brushScaleFor(across(50))).toEqual({ defaultMm: BRUSH_RADIUS_MM, maxMm: BRUSH_MAX_MM });
  });

  it('starts a larger model wider, in half millimetres, with a longer slider', () => {
    expect(brushScaleFor(across(120))).toEqual({ defaultMm: 3, maxMm: 18 });
    expect(brushScaleFor(across(150))).toEqual({ defaultMm: 4, maxMm: 23 });
    expect(brushScaleFor(across(60))).toEqual({ defaultMm: 1.5, maxMm: BRUSH_MAX_MM });
  });

  it('caps both on a very large model', () => {
    expect(brushScaleFor(across(2000))).toEqual({
      defaultMm: BRUSH_DEFAULT_MAX_MM,
      maxMm: BRUSH_MAX_CAP_MM,
    });
  });
});
