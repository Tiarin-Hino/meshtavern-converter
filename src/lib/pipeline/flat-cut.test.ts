import { describe, expect, it } from 'vitest';
import { addBox, movedSoup } from '../../regression/shapes';
import { pushOutward } from '../dev';
import type { Vec3 } from './base';
import {
  extractPlanarFaces,
  facePairRank,
  FLAT_CUT_MIN_CREASE_SHARE,
  MAX_INNER_LOOPS,
  matchMirroredOutlines,
  outlineOfPatch,
  transformOutline,
  type FlatCutOutline,
  type OutlineLoop,
} from './flat-cut';
import { TriangleBvh } from './bvh';
import { resolvePatch } from './marks';
import { weldVertices, type IndexedMesh } from './mesh';
import { angleDeg, apply, fromAxisAngle, IDENTITY, multiply, type Rotation } from './rotation';

const welded = (soup: Float32Array): IndexedMesh => weldVertices(soup).mesh;

/** Transforms a triangle soup by `rotation * p + translation`. */
function transformSoup(soup: Float32Array, rotation: Rotation, translation: Vec3): Float32Array {
  const out = new Float32Array(soup.length);
  for (let i = 0; i < soup.length; i += 3) {
    const p = apply(rotation, [soup[i]!, soup[i + 1]!, soup[i + 2]!]);
    out[i] = p[0] + translation[0];
    out[i + 1] = p[1] + translation[1];
    out[i + 2] = p[2] + translation[2];
  }
  return out;
}

/** Measures max vertex distance between transformed `ofMesh` and `expectedPositions`. */
function maxVertexError(
  ofMesh: IndexedMesh,
  rotation: Rotation,
  translation: Vec3,
  expectedPositions: Float32Array,
): number {
  const actual = transformSoup(ofMesh.positions, rotation, translation);
  let maxErr = 0;
  for (let i = 0; i < actual.length; i += 3) {
    const px = actual[i]!;
    const py = actual[i + 1]!;
    const pz = actual[i + 2]!;
    let best = Infinity;
    for (let j = 0; j < expectedPositions.length; j += 3) {
      const d = Math.hypot(
        px - expectedPositions[j]!,
        py - expectedPositions[j + 1]!,
        pz - expectedPositions[j + 2]!,
      );
      if (d < best) best = d;
    }
    if (best > maxErr) maxErr = best;
  }
  return maxErr;
}

/** Extrudes a 2D CCW polygon in XY from z0 to z1 as an outward-facing closed prism. */
function extrudePolygon(
  poly: readonly [number, number][],
  z0: number,
  z1: number,
  center?: [number, number],
): number[] {
  const soup: number[] = [];
  const n = poly.length;
  let cx = 0;
  let cy = 0;
  if (center) {
    [cx, cy] = center;
  } else {
    for (const [x, y] of poly) {
      cx += x;
      cy += y;
    }
    cx /= n;
    cy /= n;
  }
  const inside: Vec3 = [cx, cy, (z0 + z1) / 2];
  for (let i = 0; i < n; i++) {
    const [ax, ay] = poly[i]!;
    const [bx, by] = poly[(i + 1) % n]!;
    pushOutward(soup, [cx, cy, z0], [bx, by, z0], [ax, ay, z0], inside);
    pushOutward(soup, [cx, cy, z1], [ax, ay, z1], [bx, by, z1], inside);
    pushOutward(soup, [ax, ay, z0], [bx, by, z0], [bx, by, z1], inside);
    pushOutward(soup, [ax, ay, z0], [bx, by, z1], [ax, ay, z1], inside);
  }
  return soup;
}

/**
 * Builds a square slab `[ -half..half, -half..half, z0..z1 ]` with rectangular openings/features
 * on its `zFace` (`z1` for top cut, `z0` for bottom cut).
 * Each feature is `[fx0, fy0, fx1, fy1, kind, depth]`:
 * - `'recess'`: pocket going INTO the slab from `zFace` by `depth`
 * - `'peg'`: boss sticking OUT of the slab from `zFace` by `depth`
 */
function slabWithFeatures(
  half: number,
  z0: number,
  z1: number,
  zFace: 'top' | 'bottom',
  features: readonly {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    kind: 'peg' | 'recess';
    depth: number;
  }[],
): Float32Array {
  const soup: number[] = [];
  const inside: Vec3 = [0, 0, (z0 + z1) / 2];
  const zCut = zFace === 'top' ? z1 : z0;
  const dir = zFace === 'top' ? 1 : -1;

  // Partition XY grid by all feature lines so the planar face has exact conformal hole boundaries.
  const xs = [-half, half, ...features.flatMap((f) => [f.x0, f.x1])]
    .filter((v, i, a) => a.indexOf(v) === i)
    .sort((a, b) => a - b);
  const ys = [-half, half, ...features.flatMap((f) => [f.y0, f.y1])]
    .filter((v, i, a) => a.indexOf(v) === i)
    .sort((a, b) => a - b);

  const zOpp = zFace === 'top' ? z0 : z1;
  // Opposite face (plain solid square)
  pushOutward(soup, [-half, -half, zOpp], [half, -half, zOpp], [half, half, zOpp], inside);
  pushOutward(soup, [-half, -half, zOpp], [half, half, zOpp], [-half, half, zOpp], inside);

  // Outer perimeter walls
  const corners: [number, number][] = [
    [-half, -half],
    [half, -half],
    [half, half],
    [-half, half],
  ];
  for (let k = 0; k < 4; k++) {
    const [ax, ay] = corners[k]!;
    const [bx, by] = corners[(k + 1) % 4]!;
    pushOutward(soup, [ax, ay, z0], [bx, by, z0], [bx, by, z1], inside);
    pushOutward(soup, [ax, ay, z0], [bx, by, z1], [ax, ay, z1], inside);
  }

  // Cut face cells, leaving out cells inside any feature, and adding peg/recess walls + caps.
  for (let j = 0; j < ys.length - 1; j++) {
    for (let i = 0; i < xs.length - 1; i++) {
      const cx = (xs[i]! + xs[i + 1]!) / 2;
      const cy = (ys[j]! + ys[j + 1]!) / 2;
      const feat = features.find((f) => cx > f.x0 && cx < f.x1 && cy > f.y0 && cy < f.y1);
      if (feat) continue;
      pushOutward(
        soup,
        [xs[i]!, ys[j]!, zCut],
        [xs[i + 1]!, ys[j]!, zCut],
        [xs[i + 1]!, ys[j + 1]!, zCut],
        inside,
      );
      pushOutward(
        soup,
        [xs[i]!, ys[j]!, zCut],
        [xs[i + 1]!, ys[j + 1]!, zCut],
        [xs[i]!, ys[j + 1]!, zCut],
        inside,
      );
    }
  }

  for (const f of features) {
    const zTip = f.kind === 'peg' ? zCut + dir * f.depth : zCut - dir * f.depth;
    // Feature cap
    const capInside: Vec3 = [
      (f.x0 + f.x1) / 2,
      (f.y0 + f.y1) / 2,
      f.kind === 'peg' ? zCut : zCut - dir * f.depth * 2,
    ];
    pushOutward(soup, [f.x0, f.y0, zTip], [f.x1, f.y0, zTip], [f.x1, f.y1, zTip], capInside);
    pushOutward(soup, [f.x0, f.y0, zTip], [f.x1, f.y1, zTip], [f.x0, f.y1, zTip], capInside);
    // Side walls: outward for peg, inward for recess
    const wallRef: Vec3 =
      f.kind === 'peg'
        ? [(f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2, (zCut + zTip) / 2]
        : [f.x0 - 10, f.y0 - 10, (zCut + zTip) / 2];
    const fc: [number, number][] = [
      [f.x0, f.y0],
      [f.x1, f.y0],
      [f.x1, f.y1],
      [f.x0, f.y1],
    ];
    for (let k = 0; k < 4; k++) {
      const [ax, ay] = fc[k]!;
      const [bx, by] = fc[(k + 1) % 4]!;
      if (f.kind === 'peg') {
        pushOutward(soup, [ax, ay, zCut], [bx, by, zCut], [bx, by, zTip], wallRef);
        pushOutward(soup, [ax, ay, zCut], [bx, by, zTip], [ax, ay, zTip], wallRef);
      } else {
        // For recess, the solid is OUTSIDE the pocket, so normals point toward pocket centre.
        const mid: Vec3 = [(f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2, (zCut + zTip) / 2];
        const edgeMid: Vec3 = [(ax + bx) / 2, (ay + by) / 2, (zCut + zTip) / 2];
        // Fake "inside" behind the wall = away from mid
        const solidBehind: Vec3 = [
          edgeMid[0] + (edgeMid[0] - mid[0]),
          edgeMid[1] + (edgeMid[1] - mid[1]),
          edgeMid[2],
        ];
        pushOutward(soup, [ax, ay, zCut], [bx, by, zCut], [bx, by, zTip], solidBehind);
        pushOutward(soup, [ax, ay, zCut], [bx, by, zTip], [ax, ay, zTip], solidBehind);
      }
    }
  }
  return new Float32Array(soup);
}

/** Finds the planar face closest to `targetNormal`. */
function faceWithNormal(faces: ReturnType<typeof extractPlanarFaces>, targetNormal: Vec3) {
  return faces.slice().sort((a, b) => {
    const da =
      a.outline.normal[0] * targetNormal[0] +
      a.outline.normal[1] * targetNormal[1] +
      a.outline.normal[2] * targetNormal[2];
    const db =
      b.outline.normal[0] * targetNormal[0] +
      b.outline.normal[1] * targetNormal[1] +
      b.outline.normal[2] * targetNormal[2];
    return db - da;
  })[0]!;
}

describe('flat-cut extraction and mirrored outline matching (#203)', () => {
  it('matches an asymmetric L-shaped cut face after arbitrary 6-DOF print-plate rotation', () => {
    const lPoly: [number, number][] = [
      [-15, -15],
      [15, -15],
      [15, -5],
      [-3, -5],
      [-3, 15],
      [-15, 15],
    ];
    const partA = welded(new Float32Array(extrudePolygon(lPoly, 0, 10, [-9, -10])));
    const soupB = new Float32Array(extrudePolygon(lPoly, 10, 20, [-9, -10]));
    const partBOriginal = welded(soupB);
    // Lay B cut-face-up or cut-face-down on a separate print plate and spin by 137 deg.
    const plateRot = multiply(fromAxisAngle([0, 0, 1], 137), fromAxisAngle([1, 0, 0], 180));
    const partBPlate = welded(transformSoup(soupB, plateRot, [90, -40, 20]));

    const faceA = faceWithNormal(extractPlanarFaces(partA, 0), [0, 0, 1]);
    const faceB = faceWithNormal(extractPlanarFaces(partBPlate, 1), apply(plateRot, [0, 0, -1]));

    const match = matchMirroredOutlines(faceA.outline, faceB.outline);
    expect(match).not.toBeNull();
    expect(match!.outerRmsMm).toBeLessThan(0.05);
    expect(
      maxVertexError(partBPlate, match!.rotation, match!.translation, partBOriginal.positions),
    ).toBeLessThan(0.05);
  });

  it('uses an asymmetric peg and slightly larger recess to break 4-fold square symmetry', () => {
    // Part A: 40x40 slab, cut at z=10 with an off-center 4x4 mm peg.
    const partA = welded(
      slabWithFeatures(20, 0, 10, 'top', [{ x0: 6, y0: 4, x1: 10, y1: 8, kind: 'peg', depth: 3 }]),
    );
    // Part B: 40x40 slab, cut at z=10 with a matching 4.4x4.4 mm recess (0.2 mm print clearance).
    const soupB = slabWithFeatures(20, 10, 20, 'bottom', [
      { x0: 5.8, y0: 3.8, x1: 10.2, y1: 8.2, kind: 'recess', depth: 3.5 },
    ]);
    const partBOrig = welded(soupB);

    const faceA = faceWithNormal(extractPlanarFaces(partA, 0), [0, 0, 1]);
    expect(faceA.outline.inner).toHaveLength(1);
    expect(faceA.outline.inner[0]!.kind).toBe('peg');

    for (const deg of [90, 180, 270]) {
      const rot = fromAxisAngle([0, 0, 1], deg);
      const partBSpun = welded(transformSoup(soupB, rot, [60, 10, -10]));
      const faceB = faceWithNormal(extractPlanarFaces(partBSpun, 1), [0, 0, -1]);
      expect(faceB.outline.inner).toHaveLength(1);
      expect(faceB.outline.inner[0]!.kind).toBe('recess');

      const match = matchMirroredOutlines(faceA.outline, faceB.outline);
      expect(match).not.toBeNull();
      expect(match!.pegRecessMatches).toBe(1);
      expect(
        maxVertexError(partBSpun, match!.rotation, match!.translation, partBOrig.positions),
      ).toBeLessThan(0.05);
    }
  });

  it('rejects 180° peg-on-peg collision on a symmetric square with hermaphroditic peg + recess', () => {
    // Part A has peg at (+8, +8) and recess at (-8, -8); Part B has recess at (+8, +8) and peg at (-8, -8).
    const partA = welded(
      slabWithFeatures(20, 0, 10, 'top', [
        { x0: 6, y0: 6, x1: 10, y1: 10, kind: 'peg', depth: 2 },
        { x0: -10, y0: -10, x1: -6, y1: -6, kind: 'recess', depth: 2.5 },
      ]),
    );
    const soupB = slabWithFeatures(20, 10, 20, 'bottom', [
      { x0: 5.8, y0: 5.8, x1: 10.2, y1: 10.2, kind: 'recess', depth: 2.5 },
      { x0: -10, y0: -10, x1: -6, y1: -6, kind: 'peg', depth: 2 },
    ]);
    const partBOrig = welded(soupB);
    // Spin B 180° around Z on a separate plate so the wrong 0° alignment would collide pegs!
    const rot = fromAxisAngle([0, 0, 1], 180);
    const partBSpun = welded(transformSoup(soupB, rot, [70, 0, -10]));

    const faceA = faceWithNormal(extractPlanarFaces(partA, 0), [0, 0, 1]);
    const faceB = faceWithNormal(extractPlanarFaces(partBSpun, 1), [0, 0, -1]);
    const match = matchMirroredOutlines(faceA.outline, faceB.outline);
    expect(match).not.toBeNull();
    expect(match!.pegRecessMatches).toBe(2);
    expect(
      maxVertexError(partBSpun, match!.rotation, match!.translation, partBOrig.positions),
    ).toBeLessThan(0.05);
  });

  it('aligns dual-recess (magnet/dowel pocket) symmetric squares uniquely', () => {
    const features = [
      { x0: 7, y0: 5, x1: 11, y1: 9, kind: 'recess' as const, depth: 2 },
      { x0: -11, y0: 5, x1: -7, y1: 9, kind: 'recess' as const, depth: 2 },
    ];
    const partA = welded(slabWithFeatures(20, 0, 10, 'top', features));
    const soupB = slabWithFeatures(20, 10, 20, 'bottom', features);
    const partBOrig = welded(soupB);
    const rot = fromAxisAngle([0, 0, 1], 90);
    const partBSpun = welded(transformSoup(soupB, rot, [50, 20, -10]));

    const faceA = faceWithNormal(extractPlanarFaces(partA, 0), [0, 0, 1]);
    const faceB = faceWithNormal(extractPlanarFaces(partBSpun, 1), [0, 0, -1]);
    const match = matchMirroredOutlines(faceA.outline, faceB.outline);
    expect(match).not.toBeNull();
    expect(match!.recessMatches).toBe(2);
    expect(
      maxVertexError(partBSpun, match!.rotation, match!.translation, partBOrig.positions),
    ).toBeLessThan(0.05);
  });

  it('locks spin around a circular cut face using an off-center peg and recess', () => {
    const buildDiscWithFeature = (
      z0: number,
      z1: number,
      zFace: 'top' | 'bottom',
      kind: 'peg' | 'recess',
    ) => {
      const soup: number[] = [];
      const inside: Vec3 = [0, 0, (z0 + z1) / 2];
      const zCut = zFace === 'top' ? z1 : z0;
      const zOpp = zFace === 'top' ? z0 : z1;
      const dir = zFace === 'top' ? 1 : -1;
      const n = 32;
      const R = 20;
      // Feature square centred at (10, 0) from x: 8..12, y: -2..2
      const fx0 = 8;
      const fx1 = 12;
      const fy0 = -2;
      const fy1 = 2;
      const fcx = 10;
      const fcy = 0;
      const cornerOf = (px: number, py: number): [number, number] => {
        const dx = px - fcx;
        const dy = py - fcy;
        if (dx > 0 && dy >= 0) return [fx1, fy1];
        if (dx <= 0 && dy > 0) return [fx0, fy1];
        if (dx < 0 && dy <= 0) return [fx0, fy0];
        return [fx1, fy0];
      };
      for (let i = 0; i < n; i++) {
        const a0 = (i * 2 * Math.PI) / n;
        const a1 = (((i + 1) % n) * 2 * Math.PI) / n;
        const p0: [number, number] = [R * Math.cos(a0), R * Math.sin(a0)];
        const p1: [number, number] = [R * Math.cos(a1), R * Math.sin(a1)];
        pushOutward(soup, [0, 0, zOpp], [p0[0], p0[1], zOpp], [p1[0], p1[1], zOpp], inside);
        pushOutward(soup, [p0[0], p0[1], z0], [p1[0], p1[1], z0], [p1[0], p1[1], z1], inside);
        pushOutward(soup, [p0[0], p0[1], z0], [p1[0], p1[1], z1], [p0[0], p0[1], z1], inside);
        const c0 = cornerOf(p0[0], p0[1]);
        const c1 = cornerOf(p1[0], p1[1]);
        if (c0[0] === c1[0] && c0[1] === c1[1]) {
          pushOutward(
            soup,
            [c0[0], c0[1], zCut],
            [p0[0], p0[1], zCut],
            [p1[0], p1[1], zCut],
            inside,
          );
        } else {
          pushOutward(
            soup,
            [c0[0], c0[1], zCut],
            [p0[0], p0[1], zCut],
            [p1[0], p1[1], zCut],
            inside,
          );
          pushOutward(
            soup,
            [c0[0], c0[1], zCut],
            [p1[0], p1[1], zCut],
            [c1[0], c1[1], zCut],
            inside,
          );
        }
      }
      // Peg/recess cap and walls
      const zTip = kind === 'peg' ? zCut + dir * 3 : zCut - dir * 3;
      const capIn: Vec3 = [fcx, fcy, kind === 'peg' ? zCut : zCut - dir * 6];
      pushOutward(soup, [fx0, fy0, zTip], [fx1, fy0, zTip], [fx1, fy1, zTip], capIn);
      pushOutward(soup, [fx0, fy0, zTip], [fx1, fy1, zTip], [fx0, fy1, zTip], capIn);
      const fc: [number, number][] = [
        [fx0, fy0],
        [fx1, fy0],
        [fx1, fy1],
        [fx0, fy1],
      ];
      for (let k = 0; k < 4; k++) {
        const [ax, ay] = fc[k]!;
        const [bx, by] = fc[(k + 1) % 4]!;
        const wallIn: Vec3 =
          kind === 'peg'
            ? [fcx, fcy, (zCut + zTip) / 2]
            : [ax + bx - fcx, ay + by - fcy, (zCut + zTip) / 2];
        pushOutward(soup, [ax, ay, zCut], [bx, by, zCut], [bx, by, zTip], wallIn);
        pushOutward(soup, [ax, ay, zCut], [bx, by, zTip], [ax, ay, zTip], wallIn);
      }
      return new Float32Array(soup);
    };

    const partA = welded(buildDiscWithFeature(0, 10, 'top', 'peg'));
    const soupB = buildDiscWithFeature(10, 20, 'bottom', 'recess');
    const partBOrig = welded(soupB);
    const rot = fromAxisAngle([0, 0, 1], 112);
    const partBSpun = welded(transformSoup(soupB, rot, [45, -15, -10]));

    const faceA = faceWithNormal(extractPlanarFaces(partA, 0), [0, 0, 1]);
    const faceB = faceWithNormal(extractPlanarFaces(partBSpun, 1), [0, 0, -1]);
    const match = matchMirroredOutlines(faceA.outline, faceB.outline);
    expect(match).not.toBeNull();
    expect(match!.pegRecessMatches).toBe(1);
    expect(
      maxVertexError(partBSpun, match!.rotation, match!.translation, partBOrig.positions),
    ).toBeLessThan(0.15);
  });

  it('breaks 90° symmetry for a centered rectangular keyed peg and slot', () => {
    const partA = welded(
      slabWithFeatures(20, 0, 10, 'top', [{ x0: -6, y0: -2, x1: 6, y1: 2, kind: 'peg', depth: 3 }]),
    );
    const soupB = slabWithFeatures(20, 10, 20, 'bottom', [
      { x0: -6.2, y0: -2.2, x1: 6.2, y1: 2.2, kind: 'recess', depth: 3.5 },
    ]);
    const partBOrig = welded(soupB);
    const rot = fromAxisAngle([0, 0, 1], 90);
    const partBSpun = welded(transformSoup(soupB, rot, [50, 0, -10]));

    const faceA = faceWithNormal(extractPlanarFaces(partA, 0), [0, 0, 1]);
    const faceB = faceWithNormal(extractPlanarFaces(partBSpun, 1), [0, 0, -1]);
    const match = matchMirroredOutlines(faceA.outline, faceB.outline);
    expect(match).not.toBeNull();
    expect(match!.innerBoundaryRmsMm).toBeLessThan(0.3);
    expect(
      maxVertexError(partBSpun, match!.rotation, match!.translation, partBOrig.positions),
    ).toBeLessThan(0.05);
  });

  it('recovers exact 6-DOF alignment for an oblique 30° cut plane laid flat on print plates', () => {
    // Asymmetric L-shaped slab tilted 30° in world space, then both halves laid flat on separate plates.
    const lPoly: [number, number][] = [
      [-12, -10],
      [12, -10],
      [12, -2],
      [0, -2],
      [0, 10],
      [-12, 10],
    ];
    const tilt = fromAxisAngle([1, 0, 0], 30);
    const partA = welded(
      transformSoup(new Float32Array(extrudePolygon(lPoly, 0, 10, [-6, -6])), tilt, [0, 0, 0]),
    );
    const soupB = transformSoup(
      new Float32Array(extrudePolygon(lPoly, 10, 20, [-6, -6])),
      tilt,
      [0, 0, 0],
    );
    const partBOrig = welded(soupB);
    // Lay part B flat on a print plate (undoing tilt, flipping, and spinning).
    const plateRot = multiply(fromAxisAngle([0, 0, 1], 73), fromAxisAngle([1, 0, 0], -30));
    const partBPlate = welded(transformSoup(soupB, plateRot, [80, 30, 0]));

    const cutNormalA = apply(tilt, [0, 0, 1]);
    const cutNormalB = apply(plateRot, apply(tilt, [0, 0, -1]));
    const faceA = faceWithNormal(extractPlanarFaces(partA, 0), cutNormalA);
    const faceB = faceWithNormal(extractPlanarFaces(partBPlate, 1), cutNormalB);
    const match = matchMirroredOutlines(faceA.outline, faceB.outline);
    expect(match).not.toBeNull();
    expect(
      maxVertexError(partBPlate, match!.rotation, match!.translation, partBOrig.positions),
    ).toBeLessThan(0.05);
  });

  it('ranks wavy terrain cut faces above plain rectangular print-bed bottoms', () => {
    // Two terrain halves: flat rectangular bottom (z=0) and wavy profile top/side cut at x=0.
    // Part A: x in [-20, 0], y in [-15, 15], wavy top ridge along y at x=0: z(y) = 12 + 4*sin(...)
    const buildTerrainHalf = (xStart: number, xEnd: number): IndexedMesh => {
      const soup: number[] = [];
      const steps = 12;
      const y0 = -15;
      const dy = 30 / steps;
      const topZ = (y: number): number =>
        12 + 4 * Math.sin((y / 15) * Math.PI) + 2 * Math.cos((y / 7.5) * Math.PI);
      const inside: Vec3 = [(xStart + xEnd) / 2, 0, 5];
      for (let i = 0; i < steps; i++) {
        const ya = y0 + i * dy;
        const yb = y0 + (i + 1) * dy;
        const za = topZ(ya);
        const zb = topZ(yb);
        // Bottom (flat rectangle)
        pushOutward(soup, [xStart, ya, 0], [xEnd, ya, 0], [xEnd, yb, 0], inside);
        pushOutward(soup, [xStart, ya, 0], [xEnd, yb, 0], [xStart, yb, 0], inside);
        // Wavy top
        pushOutward(soup, [xStart, ya, za], [xEnd, ya, za], [xEnd, yb, zb], inside);
        pushOutward(soup, [xStart, ya, za], [xEnd, yb, zb], [xStart, yb, zb], inside);
        // Cut face at xStart and xEnd (wavy vertical polygons!)
        for (const x of [xStart, xEnd]) {
          pushOutward(soup, [x, ya, 0], [x, yb, 0], [x, yb, zb], inside);
          pushOutward(soup, [x, ya, 0], [x, yb, zb], [x, ya, za], inside);
        }
      }
      // Y-end walls
      for (const y of [-15, 15]) {
        const z = topZ(y);
        pushOutward(soup, [xStart, y, 0], [xEnd, y, 0], [xEnd, y, z], inside);
        pushOutward(soup, [xStart, y, 0], [xEnd, y, z], [xStart, y, z], inside);
      }
      return welded(new Float32Array(soup));
    };

    const left = buildTerrainHalf(-20, 0);
    const right = buildTerrainHalf(0, 20);
    const facesL = extractPlanarFaces(left, 0);
    const facesR = extractPlanarFaces(right, 1);

    const cutL = faceWithNormal(facesL, [1, 0, 0]);
    const cutR = faceWithNormal(facesR, [-1, 0, 0]);
    const bottomL = faceWithNormal(facesL, [0, 0, -1]);
    const bottomR = faceWithNormal(facesR, [0, 0, -1]);

    const cutMatch = matchMirroredOutlines(cutL.outline, cutR.outline);
    const bottomMatch = matchMirroredOutlines(bottomL.outline, bottomR.outline);
    expect(cutMatch).not.toBeNull();
    expect(bottomMatch).not.toBeNull();
    expect(facePairRank(cutL.outline, cutR.outline, cutMatch!)).toBeGreaterThan(
      facePairRank(bottomL.outline, bottomR.outline, bottomMatch!),
    );
  });

  it('rejects mismatched sizes, peg-against-flat-face, and partial interior taps', () => {
    const small = welded(
      new Float32Array(
        extrudePolygon(
          [
            [-5, -5],
            [5, -5],
            [5, 5],
            [-5, 5],
          ],
          0,
          5,
        ),
      ),
    );
    const large = welded(
      new Float32Array(
        extrudePolygon(
          [
            [-12, -12],
            [12, -12],
            [12, 12],
            [-12, 12],
          ],
          0,
          5,
        ),
      ),
    );
    const fSmall = faceWithNormal(extractPlanarFaces(small, 0), [0, 0, 1]);
    const fLarge = faceWithNormal(extractPlanarFaces(large, 1), [0, 0, -1]);
    expect(matchMirroredOutlines(fSmall.outline, fLarge.outline)).toBeNull();

    // Peg against plain flat face
    const withPeg = welded(
      slabWithFeatures(20, 0, 10, 'top', [{ x0: 4, y0: 4, x1: 8, y1: 8, kind: 'peg', depth: 2 }]),
    );
    const plainFlat = welded(slabWithFeatures(20, 10, 20, 'bottom', []));
    const fPeg = faceWithNormal(extractPlanarFaces(withPeg, 0), [0, 0, 1]);
    const fFlat = faceWithNormal(extractPlanarFaces(plainFlat, 1), [0, 0, -1]);
    expect(matchMirroredOutlines(fPeg.outline, fFlat.outline)).toBeNull();

    // Partial interior 3 mm tap on a finely subdivided flat plate: creaseShare < 0.8 -> rejected.
    const soup: number[] = [];
    const n = 10;
    const step = 4;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x0 = -20 + i * step;
        const x1 = x0 + step;
        const y0 = -20 + j * step;
        const y1 = y0 + step;
        pushOutward(soup, [x0, y0, 10], [x1, y0, 10], [x1, y1, 10], [0, 0, 5]);
        pushOutward(soup, [x0, y0, 10], [x1, y1, 10], [x0, y1, 10], [0, 0, 5]);
      }
    }
    addBox(soup, [-20, -20, 0], [20, 20, 10]);
    const gridded = welded(new Float32Array(soup));
    const tree = new TriangleBvh(gridded);
    const partial = resolvePatch(gridded, tree, { file: 0, strokes: [{ tap: [0, 0, 10] }] });
    const partialOutline = outlineOfPatch(gridded, partial);
    expect(partialOutline).not.toBeNull();
    expect(partialOutline!.creaseShare).toBeLessThan(FLAT_CUT_MIN_CREASE_SHARE);
    expect(matchMirroredOutlines(partialOutline!, partialOutline!)).toBeNull();
  });

  it('caps outline.inner to MAX_INNER_LOOPS while retaining the largest peg/recess features', () => {
    const features: {
      x0: number;
      y0: number;
      x1: number;
      y1: number;
      kind: 'peg' | 'recess';
      depth: number;
    }[] = [{ x0: 6, y0: 4, x1: 12, y1: 10, kind: 'peg', depth: 3 }];
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 5; col++) {
        const x0 = -18 + col * 3.5;
        const y0 = -18 + row * 3.5;
        features.push({ x0, y0, x1: x0 + 1.5, y1: y0 + 1.5, kind: 'recess', depth: 1.5 });
      }
    }
    const slab = welded(slabWithFeatures(22, 0, 10, 'top', features));
    const face = faceWithNormal(extractPlanarFaces(slab, 0), [0, 0, 1]);
    expect(face.outline.inner).toHaveLength(MAX_INNER_LOOPS);
    expect(face.outline.inner[0]!.kind).toBe('peg');
    expect(Math.abs(face.outline.inner[0]!.signedAreaMm2)).toBeCloseTo(36, 1);
  });

  it('matches quickly when outlines carry 240 inner loops (1 real peg/recess + 239 small cutouts)', () => {
    const partA = welded(
      slabWithFeatures(20, 0, 10, 'top', [{ x0: 6, y0: 4, x1: 10, y1: 8, kind: 'peg', depth: 3 }]),
    );
    const soupB = slabWithFeatures(20, 10, 20, 'bottom', [
      { x0: 5.8, y0: 3.8, x1: 10.2, y1: 8.2, kind: 'recess', depth: 3.5 },
    ]);
    const rot = fromAxisAngle([0, 0, 1], 137);
    const partBSpun = welded(transformSoup(soupB, rot, [60, 10, -10]));
    const faceA = faceWithNormal(extractPlanarFaces(partA, 0), [0, 0, 1]);
    const faceB = faceWithNormal(extractPlanarFaces(partBSpun, 1), [0, 0, -1]);

    const noiseLoops = (count: number): OutlineLoop[] =>
      Array.from({ length: count }, (_, idx) => {
        const cx = -15 + (idx % 16) * 1.8;
        const cy = -15 + Math.floor(idx / 16) * 1.8;
        const pts: [number, number][] = [
          [cx - 0.2, cy - 0.2],
          [cx - 0.2, cy + 0.2],
          [cx + 0.2, cy + 0.2],
          [cx + 0.2, cy - 0.2],
        ];
        return {
          kind: 'neutral',
          points: pts,
          samples: pts,
          signedAreaMm2: -0.16,
          perimeterMm: 1.6,
          centroid: [cx, cy],
          diameterMm: Math.hypot(0.4, 0.4),
        };
      });

    const noisyA: FlatCutOutline = {
      ...faceA.outline,
      inner: [...noiseLoops(239), ...faceA.outline.inner],
    };
    const noisyB: FlatCutOutline = {
      ...faceB.outline,
      inner: [...noiseLoops(239), ...faceB.outline.inner],
    };

    const started = performance.now();
    const match = matchMirroredOutlines(noisyA, noisyB);
    const elapsedMs = performance.now() - started;

    expect(elapsedMs).toBeLessThan(500);
    expect(match).not.toBeNull();
    expect(match!.pegRecessMatches).toBe(1);
    expect(match!.outerRmsMm).toBeLessThan(0.1);
  });

  it('breaks symmetric rectangle 0° vs 180° ties in favour of IDENTITY (smallest 3D turn)', () => {
    const rectA = welded(
      new Float32Array(
        extrudePolygon(
          [
            [-15, -8],
            [15, -8],
            [15, 8],
            [-15, 8],
          ],
          0,
          10,
        ),
      ),
    );
    const rectB = welded(
      new Float32Array(
        movedSoup(
          new Float32Array(
            extrudePolygon(
              [
                [-15, -8],
                [15, -8],
                [15, 8],
                [-15, 8],
              ],
              10,
              20,
            ),
          ),
          [50, 10, 0],
        ),
      ),
    );
    const faceA = faceWithNormal(extractPlanarFaces(rectA, 0), [0, 0, 1]);
    const faceB = faceWithNormal(extractPlanarFaces(rectB, 1), [0, 0, -1]);
    const match = matchMirroredOutlines(faceA.outline, faceB.outline);
    expect(match).not.toBeNull();
    expect(angleDeg(apply(match!.rotation, [1, 0, 0]), [1, 0, 0])).toBeLessThan(0.05);
    expect(Math.abs(match!.rotation[3])).toBeCloseTo(1, 5);
    expect(
      transformOutline({ rotation: IDENTITY, translation: [0, 0, 0] }, faceA.outline).origin,
    ).toEqual(faceA.outline.origin);
  });
});

describe('flat-cut extraction on a densely triangulated cut', () => {
  it('takes a flat face of a few hundred thousand triangles without overflowing the call stack', () => {
    // A 400 × 400 grid on z = 0 (320,000 triangles, 60 mm across) facing up: one island, more
    // triangles than an engine takes as a call's arguments.
    const n = 400;
    const step = 60 / n;
    const positions = new Float32Array((n + 1) * (n + 1) * 3);
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const k = (j * (n + 1) + i) * 3;
        positions[k] = i * step;
        positions[k + 1] = j * step;
      }
    }
    const indices = new Uint32Array(n * n * 6);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i;
        indices.set([a, a + 1, a + n + 2, a, a + n + 2, a + n + 1], (j * n + i) * 6);
      }
    }
    const faces = extractPlanarFaces({ positions, indices }, 0);
    const top = faceWithNormal(faces, [0, 0, 1]);
    expect(top.patch.triangles.length).toBe(n * n * 2);
    expect(top.outline.areaMm2).toBeCloseTo(3600, 0);
  }, 60_000);
});
