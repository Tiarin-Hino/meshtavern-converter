import { describe, expect, it } from 'vitest';
import {
  addBox,
  generatePuddleFigureParts,
  generateRecessBase,
  generateWingedFigure,
  movedSoup,
  WINGED_FIGURE,
} from '../../regression/shapes';
import { pushOutward } from '../dev';
import { boxOf } from './ask';
import {
  APART_MIN_GAP_MM,
  apartTranslations,
  assembleFigure,
  laidOutForPrint,
  MAX_PARTS,
  proposedJoints,
} from './assemble';
import type { Vec3 } from './base';
import type { PartJoint, PatchPair } from './marks';
import { weldVertices, type IndexedMesh } from './mesh';
import { PROBLEM_MESSAGES } from './problems';
import { apply, fromAxisAngle, IDENTITY, multiply, type Rotation } from './rotation';
import { runPipeline } from './run';
import { encodeBinaryStl } from './stl';

const welded = (soup: Float32Array): IndexedMesh => weldVertices(soup).mesh;

/** The largest distance between two meshes' vertices, which must be listed alike. */
function farthest(a: Float32Array, b: Float32Array): number {
  expect(a.length).toBe(b.length);
  let most = 0;
  for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i]! - b[i]!));
  return most;
}

const WING_MOVE: Vec3 = [50, 0, 0];
const TIP_MOVE: Vec3 = [0, 60, -5];
const plus = (p: Vec3, by: Vec3): Vec3 => [p[0] + by[0], p[1] + by[1], p[2] + by[2]];
/** One tap on each side. */
const tapPair = (onFile: number, on: Vec3, ofFile: number, of: Vec3): PatchPair => ({
  on: { file: onFile, strokes: [{ tap: on }] },
  of: { file: ofFile, strokes: [{ tap: of }] },
});

describe('assembleFigure', { timeout: 60_000 }, () => {
  it('keeps parts where their files put them: the same bits as the one-piece mesh', () => {
    const { whole, body, wing, tip } = generateWingedFigure();
    const meshes = [body, wing, tip].map(welded);
    const { mesh, parts } = assembleFigure(meshes, [0, 1, 2], []);
    const one = welded(whole);
    expect(mesh.positions).toEqual(one.positions);
    expect(mesh.indices).toEqual(one.indices);
    expect(parts.map((part) => part.source)).toEqual(['body', 'files', 'files']);
    expect(parts.map((part) => part.triangles)).toEqual(meshes.map((m) => m.indices.length / 3));
  });

  it('puts a part exported apart back by a pair of taps, only moving it', () => {
    const { whole, body, wing, tip } = generateWingedFigure();
    const meshes = [body, movedSoup(wing, WING_MOVE), tip].map(welded);
    const joint: PartJoint = {
      part: 1,
      onto: 0,
      pairs: [tapPair(0, WINGED_FIGURE.joint, 1, plus(WINGED_FIGURE.joint, WING_MOVE))],
    };
    const { mesh, parts } = assembleFigure(meshes, [0, 1, 2], [joint]);
    expect(farthest(mesh.positions, welded(whole).positions)).toBeLessThan(0.01);
    expect(parts[1]).toMatchObject({ file: 1, source: 'marked', joint: { onto: 0, liftMm: 0 } });
    expect(parts[1]!.joint!.fit.kept).toBe('standing');
    expect(parts[1]!.rotation).toBe(IDENTITY);
    expect(parts[1]!.translation.map((t, k) => Math.round(t + WING_MOVE[k]!))).toEqual([0, 0, 0]);
  });

  it('turns a part exported a quarter turn away back by its pair', () => {
    const { body, wing } = generateWingedFigure();
    // A quarter turn about z, (x, y, z) → (-y, x, z), then 50 mm away.
    const quarter = (p: Vec3): Vec3 => plus([0 - p[1], p[0], p[2]], WING_MOVE);
    const turned = new Float32Array(wing.length);
    for (let i = 0; i < wing.length; i += 3) {
      turned.set(quarter([wing[i]!, wing[i + 1]!, wing[i + 2]!]), i);
    }
    const meshes = [body, turned].map(welded);
    const joint: PartJoint = {
      part: 1,
      onto: 0,
      pairs: [tapPair(0, WINGED_FIGURE.joint, 1, quarter(WINGED_FIGURE.joint))],
    };
    const { mesh, parts } = assembleFigure(meshes, [0, 1], [joint]);
    const one = welded(new Float32Array([...body, ...wing]));
    // Each part welded on its own lists its vertices as the one-piece mesh does.
    expect(farthest(mesh.positions, one.positions)).toBeLessThan(0.1);
    expect(parts[1]!.joint!.fit.kept).toBe('free');
  });

  it('resolves a joint onto a part that has its own joint after it, whatever the order', () => {
    const { whole, body, wing, tip } = generateWingedFigure();
    // The tip is the second file, joined onto the wing, the third file, joined onto the body.
    const meshes = [body, movedSoup(tip, TIP_MOVE), movedSoup(wing, WING_MOVE)].map(welded);
    const joints: PartJoint[] = [
      {
        part: 1,
        onto: 2,
        pairs: [
          tapPair(
            2,
            plus(WINGED_FIGURE.tipJoint, WING_MOVE),
            1,
            plus(WINGED_FIGURE.tipJoint, TIP_MOVE),
          ),
        ],
      },
      {
        part: 2,
        onto: 0,
        pairs: [tapPair(0, WINGED_FIGURE.joint, 2, plus(WINGED_FIGURE.joint, WING_MOVE))],
      },
    ];
    const { mesh } = assembleFigure(meshes, [0, 2, 1], joints);
    // Listed body, wing, tip: the order of `figureFiles`, the order of `whole`.
    expect(farthest(mesh.positions, welded(whole).positions)).toBeLessThan(0.01);
  });

  it('raises a part along the on patch normal and turns it about it', () => {
    const { body, wing } = generateWingedFigure();
    const meshes = [body, wing].map(welded);
    const joint = (more: Partial<PartJoint>): PartJoint => ({
      part: 1,
      onto: 0,
      pairs: [tapPair(0, WINGED_FIGURE.joint, 1, WINGED_FIGURE.joint)],
      ...more,
    });
    const raised = assembleFigure(meshes, [0, 1], [joint({ liftMm: 1 })]).parts[1]!;
    expect(raised.translation[0]).toBeCloseTo(1, 9);
    expect(raised.joint!.liftMm).toBe(1);
    const turned = assembleFigure(meshes, [0, 1], [joint({ turnDeg: 90 })]).parts[1]!;
    const [pair] = turned.joint!.pairs;
    for (let k = 0; k < 3; k++) expect(pair!.of.centre[k]).toBeCloseTo(pair!.on.centre[k]!, 9);
    expect(turned.joint!.turnDeg).toBe(90);

    const rot = fromAxisAngle([0, 1, 0], 10);
    const moveMm: Vec3 = [0.25, -1.5, 0.75];
    const tweaked = assembleFigure(meshes, [0, 1], [joint({ moveMm, rotate: rot })]);
    const part = tweaked.parts[1]!;
    expect(part.joint!.moveMm).toEqual(moveMm);
    expect(part.joint!.rotate).toEqual(rot);
    expect(part.rotation).toEqual(rot);
    expect(tweaked.jointFrames.get(1)!.axis).toEqual([1, 0, 0]);
  });

  it('leaves a part where its file puts it when its pairs mark nothing', () => {
    const { body, wing } = generateWingedFigure();
    const meshes = [body, wing].map(welded);
    const joint: PartJoint = {
      part: 1,
      onto: 0,
      pairs: [{ on: { file: 0, strokes: [] }, of: { file: 1, strokes: [] } }],
    };
    expect(assembleFigure(meshes, [0, 1], [joint]).parts[1]!.source).toBe('files');
  });

  it('refuses a joint that goes round or names a file that is not a part', () => {
    const { body, wing, tip } = generateWingedFigure();
    const meshes = [body, wing, tip].map(welded);
    const joint = (part: number, onto: number): PartJoint => ({
      part,
      onto,
      pairs: [tapPair(onto, [0, 0, 0], part, [0, 0, 0])],
    });
    const detail = (joints: PartJoint[], anchor?: number): string | undefined => {
      try {
        assembleFigure(meshes, [0, 1, 2], joints, undefined, anchor);
      } catch (error) {
        return (error as { detail?: string }).detail;
      }
      return undefined;
    };
    expect(detail([joint(1, 2), joint(2, 1)])).toMatch(/go round/);
    expect(detail([joint(0, 1)])).toMatch(/a joint of file 0/);
    expect(detail([{ part: 1, onto: 0, pairs: [tapPair(2, [0, 0, 0], 1, [0, 0, 0])] }])).toMatch(
      /pairs on 2\/1/,
    );
    expect(detail([], 5)).toMatch(/anchor 5/);
  });

  it('assembles around a custom anchor part while keeping figureFiles order (#204)', () => {
    const { whole, body, wing, tip } = generateWingedFigure();
    const bodyMove: Vec3 = [-30, 10, 0];
    const meshes = [
      movedSoup(body, bodyMove),
      movedSoup(wing, WING_MOVE),
      movedSoup(tip, TIP_MOVE),
    ].map(welded);
    const joints: PartJoint[] = [
      {
        part: 0,
        onto: 1,
        pairs: [
          tapPair(1, plus(WINGED_FIGURE.joint, WING_MOVE), 0, plus(WINGED_FIGURE.joint, bodyMove)),
        ],
      },
      {
        part: 2,
        onto: 1,
        pairs: [
          tapPair(
            1,
            plus(WINGED_FIGURE.tipJoint, WING_MOVE),
            2,
            plus(WINGED_FIGURE.tipJoint, TIP_MOVE),
          ),
        ],
      },
    ];
    const { mesh, parts } = assembleFigure(meshes, [0, 1, 2], joints, undefined, 1);
    expect(parts.map((p) => p.source)).toEqual(['marked', 'body', 'marked']);
    // File 1 stays in its own frame; 0 and 2 were brought onto 1 (shifted by WING_MOVE relative to whole).
    const shiftedWhole = welded(movedSoup(whole, WING_MOVE));
    expect(farthest(mesh.positions, shiftedWhole.positions)).toBeLessThan(0.01);
  });

  it('locks in-plane spin and flip on a single manual { flat } pair (#203)', () => {
    // Two parts sliced flat at z=10 with an asymmetric peg (part 0) and recess (part 1).
    const buildSlab = (
      z0: number,
      z1: number,
      zFace: 'top' | 'bottom',
      feat: {
        x0: number;
        y0: number;
        x1: number;
        y1: number;
        kind: 'peg' | 'recess';
        depth: number;
      },
    ): Float32Array => {
      const soup: number[] = [];
      const half = 20;
      const inside: Vec3 = [0, 0, (z0 + z1) / 2];
      const zCut = zFace === 'top' ? z1 : z0;
      const zOpp = zFace === 'top' ? z0 : z1;
      const dir = zFace === 'top' ? 1 : -1;
      const xs = [-half, feat.x0, feat.x1, half];
      const ys = [-half, feat.y0, feat.y1, half];
      pushOutward(soup, [-half, -half, zOpp], [half, -half, zOpp], [half, half, zOpp], inside);
      pushOutward(soup, [-half, -half, zOpp], [half, half, zOpp], [-half, half, zOpp], inside);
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
      for (let j = 0; j < 3; j++) {
        for (let i = 0; i < 3; i++) {
          if (i === 1 && j === 1) continue;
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
      const zTip = feat.kind === 'peg' ? zCut + dir * feat.depth : zCut - dir * feat.depth;
      const capIn: Vec3 = [
        (feat.x0 + feat.x1) / 2,
        (feat.y0 + feat.y1) / 2,
        feat.kind === 'peg' ? zCut : zCut - dir * feat.depth * 2,
      ];
      pushOutward(
        soup,
        [feat.x0, feat.y0, zTip],
        [feat.x1, feat.y0, zTip],
        [feat.x1, feat.y1, zTip],
        capIn,
      );
      pushOutward(
        soup,
        [feat.x0, feat.y0, zTip],
        [feat.x1, feat.y1, zTip],
        [feat.x0, feat.y1, zTip],
        capIn,
      );
      const fc: [number, number][] = [
        [feat.x0, feat.y0],
        [feat.x1, feat.y0],
        [feat.x1, feat.y1],
        [feat.x0, feat.y1],
      ];
      for (let k = 0; k < 4; k++) {
        const [ax, ay] = fc[k]!;
        const [bx, by] = fc[(k + 1) % 4]!;
        const wallRef: Vec3 =
          feat.kind === 'peg'
            ? [(feat.x0 + feat.x1) / 2, (feat.y0 + feat.y1) / 2, (zCut + zTip) / 2]
            : [
                ax + bx - (feat.x0 + feat.x1) / 2,
                ay + by - (feat.y0 + feat.y1) / 2,
                (zCut + zTip) / 2,
              ];
        pushOutward(soup, [ax, ay, zCut], [bx, by, zCut], [bx, by, zTip], wallRef);
        pushOutward(soup, [ax, ay, zCut], [bx, by, zTip], [ax, ay, zTip], wallRef);
      }
      return new Float32Array(soup);
    };

    const partASoup = buildSlab(0, 10, 'top', {
      x0: 6,
      y0: 4,
      x1: 10,
      y1: 8,
      kind: 'peg',
      depth: 3,
    });
    const partBOrigSoup = buildSlab(10, 20, 'bottom', {
      x0: 5.8,
      y0: 3.8,
      x1: 10.2,
      y1: 8.2,
      kind: 'recess',
      depth: 3.5,
    });
    // Spin B 180° in-plane AND flip cut-face-up on a separate print plate at x = +70.
    const plateRot: Rotation = multiply(
      fromAxisAngle([0, 0, 1], 180),
      fromAxisAngle([1, 0, 0], 180),
    );
    const transform = (s: Float32Array, r: Rotation, t: Vec3): Float32Array => {
      const out = new Float32Array(s.length);
      for (let i = 0; i < s.length; i += 3) {
        const p = apply(r, [s[i]!, s[i + 1]!, s[i + 2]!]);
        out[i] = p[0] + t[0];
        out[i + 1] = p[1] + t[1];
        out[i + 2] = p[2] + t[2];
      }
      return out;
    };
    const plateOffset: Vec3 = [70, 0, 20];
    const partBPlateSoup = transform(partBOrigSoup, plateRot, plateOffset);

    const meshA = welded(partASoup);
    const meshBOrig = welded(partBOrigSoup);
    const meshBPlate = welded(partBPlateSoup);
    const tapA: Vec3 = [-10, -10, 10];
    const tapBLocal = apply(plateRot, [-10, -10, 10]);
    const tapB: Vec3 = [
      tapBLocal[0] + plateOffset[0],
      tapBLocal[1] + plateOffset[1],
      tapBLocal[2] + plateOffset[2],
    ];

    const joint: PartJoint = {
      part: 1,
      onto: 0,
      pairs: [
        { on: { file: 0, strokes: [{ flat: tapA }] }, of: { file: 1, strokes: [{ flat: tapB }] } },
      ],
    };
    const { mesh, parts } = assembleFigure([meshA, meshBPlate], [0, 1], [joint]);
    expect(parts[1]!.source).toBe('marked');
    expect(parts[1]!.joint!.fit.kept).toBe('free');
    const whole = welded(new Float32Array([...partASoup, ...partBOrigSoup]));
    // Check that every placed vertex of part 1 matches its exact position in meshBOrig.
    const startB = meshA.positions.length;
    const placedB = mesh.positions.subarray(startB);
    let maxErr = 0;
    for (let i = 0; i < placedB.length; i += 3) {
      let best = Infinity;
      for (let j = 0; j < meshBOrig.positions.length; j += 3) {
        const d = Math.hypot(
          placedB[i]! - meshBOrig.positions[j]!,
          placedB[i + 1]! - meshBOrig.positions[j + 1]!,
          placedB[i + 2]! - meshBOrig.positions[j + 2]!,
        );
        if (d < best) best = d;
      }
      if (best > maxErr) maxErr = best;
    }
    expect(maxErr).toBeLessThan(0.05);
    expect(mesh.indices.length).toBe(whole.indices.length);
  });

  it('connects a third part across two already-assembled parts via separate pairs or a cross-seam flat face (#212)', () => {
    const boxMesh = (from: Vec3, to: Vec3): IndexedMesh => {
      const soup: number[] = [];
      addBox(soup, from, to);
      return welded(new Float32Array(soup));
    };
    const archMesh = (dy: number, dz: number): IndexedMesh => {
      const soup: number[] = [];
      addBox(soup, [-15, -5 + dy, 4 + dz], [-5, 5 + dy, 10 + dz]);
      addBox(soup, [5, -5 + dy, 4 + dz], [15, 5 + dy, 10 + dz]);
      addBox(soup, [-15, -5 + dy, 10 + dz], [15, 5 + dy, 14 + dz]);
      return welded(new Float32Array(soup));
    };
    // Left base [-20, 0], right base [0, 20] joined first; arch/bridge (part 2) offset by [0, 50, 10].
    const leftBase = boxMesh([-20, -10, 0], [0, 10, 4]);
    const rightBase = boxMesh([0, -10, 0], [20, 10, 4]);
    const bridgeAtOrigin = archMesh(0, 0);
    const bridgeMoved = archMesh(50, 10);

    const joints: PartJoint[] = [
      {
        part: 1,
        onto: 0,
        pairs: [tapPair(0, [0, 0, 2], 1, [0, 0, 2])],
      },
      {
        part: 2,
        onto: 0,
        ontoFiles: [0, 1],
        pairs: [tapPair(0, [-10, 0, 4], 2, [-10, 50, 14]), tapPair(1, [10, 0, 4], 2, [10, 50, 14])],
      },
    ];
    const { parts, mesh } = assembleFigure([leftBase, rightBase, bridgeMoved], [0, 1, 2], joints);
    expect(parts.map((p) => p.source)).toEqual(['body', 'marked', 'marked']);
    const start2 = leftBase.positions.length + rightBase.positions.length;
    const placed2 = mesh.positions.subarray(start2);
    // Arch bottom faces (z = 14 in moved frame) sit on base top (z = 4), spanning x = -15..15, z = 4..14.
    let minZ = Infinity;
    let maxZ = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < placed2.length; i += 3) {
      minX = Math.min(minX, placed2[i]!);
      maxX = Math.max(maxX, placed2[i]!);
      minZ = Math.min(minZ, placed2[i + 2]!);
      maxZ = Math.max(maxZ, placed2[i + 2]!);
    }
    expect(minX).toBeCloseTo(-15, 3);
    expect(maxX).toBeCloseTo(15, 3);
    expect(minZ).toBeCloseTo(4, 3);
    expect(maxZ).toBeCloseTo(14, 3);
    expect(farthest(placed2, bridgeAtOrigin.positions)).toBeLessThan(0.05);

    // Also test a single cross-seam { flat } pair spanning file 0 + file 1 with an asymmetric peg on file 0.
    const boxWithPeg = (): Float32Array => {
      const soup: number[] = [];
      const inside: Vec3 = [-10, 0, 2];
      // Bottom & sides for [-20, 0] x [-10, 10] x [0, 4]
      addBox(soup, [-20, -10, 0], [0, 10, 4]);
      // Add an asymmetric peg at [-14, -10] x [-6, -2] rising from z = 4 to z = 7.
      // Rebuild cleanly with flat top grid around peg so outlineOfPatch sees the recess/peg loop.
      const s: number[] = [];
      const xs = [-20, -14, -10, 0];
      const ys = [-10, -6, -2, 10];
      pushOutward(s, [-20, -10, 0], [0, 10, 0], [0, -10, 0], inside);
      pushOutward(s, [-20, -10, 0], [-20, 10, 0], [0, 10, 0], inside);
      const border: [number, number][] = [
        [-20, -10],
        [0, -10],
        [0, 10],
        [-20, 10],
      ];
      for (let k = 0; k < 4; k++) {
        const [ax, ay] = border[k]!;
        const [bx, by] = border[(k + 1) % 4]!;
        pushOutward(s, [ax, ay, 0], [bx, by, 0], [bx, by, 4], inside);
        pushOutward(s, [ax, ay, 0], [bx, by, 4], [ax, ay, 4], inside);
      }
      for (let j = 0; j < 3; j++) {
        for (let i = 0; i < 3; i++) {
          if (i === 1 && j === 1) continue;
          pushOutward(
            s,
            [xs[i]!, ys[j]!, 4],
            [xs[i + 1]!, ys[j]!, 4],
            [xs[i + 1]!, ys[j + 1]!, 4],
            inside,
          );
          pushOutward(
            s,
            [xs[i]!, ys[j]!, 4],
            [xs[i + 1]!, ys[j + 1]!, 4],
            [xs[i]!, ys[j + 1]!, 4],
            inside,
          );
        }
      }
      const pegIn: Vec3 = [-12, -4, 5.5];
      pushOutward(s, [-14, -6, 7], [-10, -6, 7], [-10, -2, 7], [pegIn[0], pegIn[1], 4]);
      pushOutward(s, [-14, -6, 7], [-10, -2, 7], [-14, -2, 7], [pegIn[0], pegIn[1], 4]);
      const fc: [number, number][] = [
        [-14, -6],
        [-10, -6],
        [-10, -2],
        [-14, -2],
      ];
      for (let k = 0; k < 4; k++) {
        const [ax, ay] = fc[k]!;
        const [bx, by] = fc[(k + 1) % 4]!;
        pushOutward(s, [ax, ay, 4], [bx, by, 4], [bx, by, 7], pegIn);
        pushOutward(s, [ax, ay, 4], [bx, by, 7], [ax, ay, 7], pegIn);
      }
      return new Float32Array(s);
    };
    const topHalfWithRecess = (): Float32Array => {
      const s: number[] = [];
      const inside: Vec3 = [0, 0, 6];
      const xs = [-20, -14.2, -9.8, 20];
      const ys = [-10, -6.2, -1.8, 10];
      pushOutward(s, [-20, -10, 8], [20, -10, 8], [20, 10, 8], inside);
      pushOutward(s, [-20, -10, 8], [20, 10, 8], [-20, 10, 8], inside);
      const border: [number, number][] = [
        [-20, -10],
        [20, -10],
        [20, 10],
        [-20, 10],
      ];
      for (let k = 0; k < 4; k++) {
        const [ax, ay] = border[k]!;
        const [bx, by] = border[(k + 1) % 4]!;
        pushOutward(s, [ax, ay, 4], [bx, by, 4], [bx, by, 8], inside);
        pushOutward(s, [ax, ay, 4], [bx, by, 8], [ax, ay, 8], inside);
      }
      for (let j = 0; j < 3; j++) {
        for (let i = 0; i < 3; i++) {
          if (i === 1 && j === 1) continue;
          pushOutward(
            s,
            [xs[i]!, ys[j]!, 4],
            [xs[i + 1]!, ys[j]!, 4],
            [xs[i + 1]!, ys[j + 1]!, 4],
            inside,
          );
          pushOutward(
            s,
            [xs[i]!, ys[j]!, 4],
            [xs[i + 1]!, ys[j + 1]!, 4],
            [xs[i]!, ys[j + 1]!, 4],
            inside,
          );
        }
      }
      const capIn: Vec3 = [-12, -4, 11];
      pushOutward(s, [-14.2, -6.2, 7.5], [-9.8, -6.2, 7.5], [-9.8, -1.8, 7.5], capIn);
      pushOutward(s, [-14.2, -6.2, 7.5], [-9.8, -1.8, 7.5], [-14.2, -1.8, 7.5], capIn);
      const fc: [number, number][] = [
        [-14.2, -6.2],
        [-9.8, -6.2],
        [-9.8, -1.8],
        [-14.2, -1.8],
      ];
      for (let k = 0; k < 4; k++) {
        const [ax, ay] = fc[k]!;
        const [bx, by] = fc[(k + 1) % 4]!;
        const wallRef: Vec3 = [ax + bx + 12, ay + by + 4, 5.75];
        pushOutward(s, [ax, ay, 4], [bx, by, 4], [bx, by, 7.5], wallRef);
        pushOutward(s, [ax, ay, 4], [bx, by, 7.5], [ax, ay, 7.5], wallRef);
      }
      return new Float32Array(s);
    };
    const rawTop = topHalfWithRecess();
    const topOrig = welded(rawTop);
    const spin180 = multiply(fromAxisAngle([0, 0, 1], 180), fromAxisAngle([1, 0, 0], 180));
    const topRotatedSoup = new Float32Array(rawTop.length);
    for (let i = 0; i < rawTop.length; i += 3) {
      const p = apply(spin180, [rawTop[i]!, rawTop[i + 1]!, rawTop[i + 2]!]);
      topRotatedSoup[i] = p[0] + 80;
      topRotatedSoup[i + 1] = p[1];
      topRotatedSoup[i + 2] = p[2] + 20;
    }
    const leftPeg = welded(boxWithPeg());
    const topPlate = welded(topRotatedSoup);
    const tapTopLocal = apply(spin180, [10, 5, 4]);
    const flatJoint: PartJoint[] = [
      {
        part: 1,
        onto: 0,
        pairs: [tapPair(0, [0, 0, 2], 1, [0, 0, 2])],
      },
      {
        part: 2,
        onto: 0,
        ontoFiles: [0, 1],
        pairs: [
          {
            on: { file: 0, strokes: [{ flat: [-5, 5, 4] }] },
            of: {
              file: 2,
              strokes: [{ flat: [tapTopLocal[0] + 80, tapTopLocal[1], tapTopLocal[2] + 20] }],
            },
          },
        ],
      },
    ];
    const flatAssembled = assembleFigure([leftPeg, rightBase, topPlate], [0, 1, 2], flatJoint);
    expect(flatAssembled.parts[2]!.joint!.fit.kept).toBe('free');
    const placedTop = flatAssembled.mesh.positions.subarray(
      leftPeg.positions.length + rightBase.positions.length,
    );
    let maxFlatErr = 0;
    for (let i = 0; i < placedTop.length; i += 3) {
      let best = Infinity;
      for (let j = 0; j < topOrig.positions.length; j += 3) {
        const d = Math.hypot(
          placedTop[i]! - topOrig.positions[j]!,
          placedTop[i + 1]! - topOrig.positions[j + 1]!,
          placedTop[i + 2]! - topOrig.positions[j + 2]!,
        );
        if (d < best) best = d;
      }
      if (best > maxFlatErr) maxFlatErr = best;
    }
    expect(maxFlatErr).toBeLessThan(0.05);

    // Cycle detection also catches circular dependencies through ontoFiles.
    let cycleDetail: string | undefined;
    try {
      assembleFigure(
        [leftBase, rightBase, bridgeMoved],
        [0, 1, 2],
        [
          { part: 1, onto: 0, ontoFiles: [0, 2], pairs: [tapPair(0, [0, 0, 2], 1, [0, 0, 2])] },
          { part: 2, onto: 1, pairs: [tapPair(1, [10, 0, 4], 2, [10, 50, 14])] },
        ],
      );
    } catch (error) {
      cycleDetail = (error as { detail?: string }).detail;
    }
    expect(cycleDetail).toMatch(/go round/);
  });
});

describe('proposedJoints', { timeout: 60_000 }, () => {
  it('proposes the pair where a part in place touches the body, and nothing for a part apart', () => {
    const { body, wing } = generateWingedFigure();
    const inPlace = [body, wing].map(welded);
    const [proposal, more] = proposedJoints(inPlace, [0, 1]);
    expect(more).toBeUndefined();
    expect(proposal).toMatchObject({ part: 1, onto: 0 });
    expect(proposal!.pairs).toHaveLength(1);
    // The wing's root lies on the shoulder plate's face, x = 8.5.
    expect(proposal!.pairs[0]!.of.centre[0]).toBeCloseTo(WINGED_FIGURE.joint[0], 4);
    expect(Math.abs(proposal!.pairs[0]!.on.centre[0] - WINGED_FIGURE.joint[0])).toBeLessThan(0.01);

    const apart = [body, movedSoup(wing, WING_MOVE)].map(welded);
    expect(proposedJoints(apart, [0, 1])).toEqual([]);
  });

  it('never proposes two parts hanging on each other', () => {
    // The body, a thin bar, barely meets A; A and B share a whole face. Each of A and B
    // touches the other most: proposing both would make them hang on each other.
    const box = (from: Vec3, to: Vec3): IndexedMesh => {
      const soup: number[] = [];
      addBox(soup, from, to);
      return welded(new Float32Array(soup));
    };
    const meshes = [
      box([0, 4, 4], [10, 6, 6]),
      box([10, 0, 0], [14, 10, 10]),
      box([14, 0, 0], [18, 10, 10]),
    ];
    const proposals = proposedJoints(meshes, [0, 1, 2]);
    const onto = new Map(proposals.map(({ part, onto: o }) => [part, o]));
    for (const [part, o] of onto) expect(onto.get(o)).not.toBe(part);
    expect(proposals.length).toBeGreaterThan(0);
  });

  it('lays the parts apart: each clear of the body and of the others, in its own direction', () => {
    const { body, wing, tip } = generateWingedFigure();
    const far = movedSoup(tip, [0, 200, 0]);
    const meshes = [body, wing, tip, far].map(welded);
    const pulled = apartTranslations(meshes.map((mesh) => boxOf(mesh.positions)));
    expect(pulled[0]).toEqual([0, 0, 0]);
    // The wing and the tip lie to the body's +x: they move that way, the tip beyond the wing.
    expect(pulled[1]![0]).toBeGreaterThan(0);
    expect(pulled[2]![0]).toBeGreaterThan(0);
    // A part already far from the body stays.
    expect(pulled[3]).toEqual([0, 0, 0]);
    const box = (k: number) => {
      const p = meshes[k]!.positions;
      const t = pulled[k]!;
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < p.length; i += 3)
        for (let a = 0; a < 3; a++) {
          min[a] = Math.min(min[a]!, p[i + a]! + t[a]!);
          max[a] = Math.max(max[a]!, p[i + a]! + t[a]!);
        }
      return { min, max };
    };
    const apart = (a: number, b: number) =>
      [0, 1, 2].some((k) => box(a).min[k]! >= box(b).max[k]! || box(b).min[k]! >= box(a).max[k]!);
    expect(apart(1, 0)).toBe(true);
    expect(apart(2, 0)).toBe(true);
    expect(apart(2, 1)).toBe(true);
    // At least the minimum gap from the body's box.
    expect(box(1).min[0]! - box(0).max[0]!).toBeGreaterThanOrEqual(APART_MIN_GAP_MM - 1e-9);
  });

  it('auto-proposes mirrored flat-cut joints for print-plate parts with pegs/recesses and 3-part stacks (#203)', () => {
    const buildSlab = (
      half: number,
      z0: number,
      z1: number,
      zFace: 'top' | 'bottom',
      feat?: {
        x0: number;
        y0: number;
        x1: number;
        y1: number;
        kind: 'peg' | 'recess';
        depth: number;
      },
    ): Float32Array => {
      const soup: number[] = [];
      const inside: Vec3 = [0, 0, (z0 + z1) / 2];
      const zCut = zFace === 'top' ? z1 : z0;
      const zOpp = zFace === 'top' ? z0 : z1;
      const dir = zFace === 'top' ? 1 : -1;
      const xs = feat ? [-half, feat.x0, feat.x1, half] : [-half, half];
      const ys = feat ? [-half, feat.y0, feat.y1, half] : [-half, half];
      pushOutward(soup, [-half, -half, zOpp], [half, -half, zOpp], [half, half, zOpp], inside);
      pushOutward(soup, [-half, -half, zOpp], [half, half, zOpp], [-half, half, zOpp], inside);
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
      for (let j = 0; j < ys.length - 1; j++) {
        for (let i = 0; i < xs.length - 1; i++) {
          if (feat && i === 1 && j === 1) continue;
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
      if (feat) {
        const zTip = feat.kind === 'peg' ? zCut + dir * feat.depth : zCut - dir * feat.depth;
        const capIn: Vec3 = [
          (feat.x0 + feat.x1) / 2,
          (feat.y0 + feat.y1) / 2,
          feat.kind === 'peg' ? zCut : zCut - dir * feat.depth * 2,
        ];
        pushOutward(
          soup,
          [feat.x0, feat.y0, zTip],
          [feat.x1, feat.y0, zTip],
          [feat.x1, feat.y1, zTip],
          capIn,
        );
        pushOutward(
          soup,
          [feat.x0, feat.y0, zTip],
          [feat.x1, feat.y1, zTip],
          [feat.x0, feat.y1, zTip],
          capIn,
        );
        const fc: [number, number][] = [
          [feat.x0, feat.y0],
          [feat.x1, feat.y0],
          [feat.x1, feat.y1],
          [feat.x0, feat.y1],
        ];
        for (let k = 0; k < 4; k++) {
          const [ax, ay] = fc[k]!;
          const [bx, by] = fc[(k + 1) % 4]!;
          const wallRef: Vec3 =
            feat.kind === 'peg'
              ? [(feat.x0 + feat.x1) / 2, (feat.y0 + feat.y1) / 2, (zCut + zTip) / 2]
              : [
                  ax + bx - (feat.x0 + feat.x1) / 2,
                  ay + by - (feat.y0 + feat.y1) / 2,
                  (zCut + zTip) / 2,
                ];
          pushOutward(soup, [ax, ay, zCut], [bx, by, zCut], [bx, by, zTip], wallRef);
          pushOutward(soup, [ax, ay, zCut], [bx, by, zTip], [ax, ay, zTip], wallRef);
        }
      }
      return new Float32Array(soup);
    };

    const transformSoup = (s: Float32Array, r: Rotation, t: Vec3): Float32Array => {
      const out = new Float32Array(s.length);
      for (let i = 0; i < s.length; i += 3) {
        const p = apply(r, [s[i]!, s[i + 1]!, s[i + 2]!]);
        out[i] = p[0] + t[0];
        out[i + 1] = p[1] + t[1];
        out[i + 2] = p[2] + t[2];
      }
      return out;
    };

    // 1) 2-part peg/recess pair laid out on separate print plates (flipped & spun 90°).
    const partA = buildSlab(20, 0, 10, 'top', {
      x0: 6,
      y0: 4,
      x1: 10,
      y1: 8,
      kind: 'peg',
      depth: 3,
    });
    const partBOrig = buildSlab(20, 10, 20, 'bottom', {
      x0: 5.8,
      y0: 3.8,
      x1: 10.2,
      y1: 8.2,
      kind: 'recess',
      depth: 3.5,
    });
    const plateB = onItsPlate(
      transformSoup(
        partBOrig,
        multiply(fromAxisAngle([0, 0, 1], 90), fromAxisAngle([1, 0, 0], 180)),
        [0, 0, 0],
      ),
    );
    const meshes2 = [partA, plateB].map(welded);
    expect(laidOutForPrint(meshes2, [0, 1])).toBe(true);
    const props2 = proposedJoints(meshes2, [0, 1], undefined, { forPrint: true });
    expect(props2).toHaveLength(1);
    expect(props2[0]!.source).toBe('flat-cut');
    expect(props2[0]!.strokes).toHaveLength(1);
    const joint2: PartJoint = {
      part: props2[0]!.part,
      onto: props2[0]!.onto,
      pairs: props2[0]!.pairs.map((p, k) => ({
        on: { file: p.on.file, strokes: props2[0]!.strokes![k]!.on },
        of: { file: p.of.file, strokes: props2[0]!.strokes![k]!.of },
      })),
    };
    const assembled2 = assembleFigure(meshes2, [0, 1], [joint2]);
    const meshBOrig = welded(partBOrig);
    const placedB = assembled2.mesh.positions.subarray(meshes2[0]!.positions.length);
    for (let i = 0; i < placedB.length; i += 3) {
      let best = Infinity;
      for (let j = 0; j < meshBOrig.positions.length; j += 3) {
        const d = Math.hypot(
          placedB[i]! - meshBOrig.positions[j]!,
          placedB[i + 1]! - meshBOrig.positions[j + 1]!,
          placedB[i + 2]! - meshBOrig.positions[j + 2]!,
        );
        if (d < best) best = d;
      }
      expect(best).toBeLessThan(0.05);
    }

    // 2) 3-part asymmetric L-prism stack (0 -> 1 -> 2) laid out on separate plates.
    const extrudeL = (poly: [number, number][], z0: number, z1: number): Float32Array => {
      const soup: number[] = [];
      const inside: Vec3 = [poly[0]![0] + 3, poly[0]![1] + 3, (z0 + z1) / 2];
      for (let i = 0; i < poly.length; i++) {
        const [ax, ay] = poly[i]!;
        const [bx, by] = poly[(i + 1) % poly.length]!;
        pushOutward(soup, [inside[0], inside[1], z0], [bx, by, z0], [ax, ay, z0], inside);
        pushOutward(soup, [inside[0], inside[1], z1], [ax, ay, z1], [bx, by, z1], inside);
        pushOutward(soup, [ax, ay, z0], [bx, by, z0], [bx, by, z1], inside);
        pushOutward(soup, [ax, ay, z0], [bx, by, z1], [ax, ay, z1], inside);
      }
      return new Float32Array(soup);
    };
    const p0 = extrudeL(
      [
        [-16, -16],
        [16, -16],
        [16, -4],
        [-4, -4],
        [-4, 16],
        [-16, 16],
      ],
      0,
      12,
    );
    const p1 = new Float32Array([
      ...extrudeL(
        [
          [-16, -16],
          [16, -16],
          [16, -4],
          [-4, -4],
          [-4, 16],
          [-16, 16],
        ],
        12,
        18,
      ),
      ...extrudeL(
        [
          [-11, -11],
          [11, -11],
          [11, -3],
          [-3, -3],
          [-3, 11],
          [-11, 11],
        ],
        18,
        24,
      ),
    ]);
    const p2 = extrudeL(
      [
        [-11, -11],
        [11, -11],
        [11, -3],
        [-3, -3],
        [-3, 11],
        [-11, 11],
      ],
      24,
      34,
    );
    const meshes3 = [
      onItsPlate(p0),
      onItsPlate(transformSoup(p1, fromAxisAngle([0, 0, 1], 65), [0, 0, 0])),
      onItsPlate(transformSoup(p2, fromAxisAngle([0, 0, 1], -110), [0, 0, 0])),
    ].map(welded);
    expect(laidOutForPrint(meshes3, [0, 1, 2])).toBe(true);
    const props3 = proposedJoints(meshes3, [0, 1, 2], undefined, { forPrint: true });
    expect(props3).toHaveLength(2);
    expect(props3.every((p) => p.source === 'flat-cut')).toBe(true);
    const joints3: PartJoint[] = props3.map((prop) => ({
      part: prop.part,
      onto: prop.onto,
      pairs: prop.pairs.map((p, k) => ({
        on: { file: p.on.file, strokes: prop.strokes![k]!.on },
        of: { file: p.of.file, strokes: prop.strokes![k]!.of },
      })),
    }));
    const assembled3 = assembleFigure(meshes3, [0, 1, 2], joints3);
    expect(assembled3.parts.map((p) => p.source)).toEqual(['body', 'marked', 'marked']);

    // 3) No false positives on generateWingedFigure laid out for print.
    const { body, wing } = generateWingedFigure();
    expect(
      proposedJoints([onItsPlate(body), onItsPlate(wing)].map(welded), [0, 1], undefined, {
        forPrint: true,
      }),
    ).toEqual([]);
  });

  it('proposes flat-cut joints across 4 print-plate parts with > MAX_INNER_LOOPS interior cutouts without hanging', () => {
    // 4-part stack (0 -> 1 -> 2 -> 3) with distinct cut sizes so each interface pairs unambiguously,
    // each interface carrying 16 small surface cutouts plus 1 larger peg/recess key.
    const buildGridCut = (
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
    ): Float32Array => {
      const soup: number[] = [];
      const inside: Vec3 = [0, 0, (z0 + z1) / 2];
      const zCut = zFace === 'top' ? z1 : z0;
      const zOpp = zFace === 'top' ? z0 : z1;
      const dir = zFace === 'top' ? 1 : -1;
      const xs = [-half, half, ...features.flatMap((f) => [f.x0, f.x1])]
        .filter((v, i, a) => a.indexOf(v) === i)
        .sort((a, b) => a - b);
      const ys = [-half, half, ...features.flatMap((f) => [f.y0, f.y1])]
        .filter((v, i, a) => a.indexOf(v) === i)
        .sort((a, b) => a - b);
      pushOutward(soup, [-half, -half, zOpp], [half, -half, zOpp], [half, half, zOpp], inside);
      pushOutward(soup, [-half, -half, zOpp], [half, half, zOpp], [-half, half, zOpp], inside);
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
      for (let j = 0; j < ys.length - 1; j++) {
        for (let i = 0; i < xs.length - 1; i++) {
          const cx = (xs[i]! + xs[i + 1]!) / 2;
          const cy = (ys[j]! + ys[j + 1]!) / 2;
          if (features.some((f) => cx > f.x0 && cx < f.x1 && cy > f.y0 && cy < f.y1)) continue;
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
        const capIn: Vec3 = [
          (f.x0 + f.x1) / 2,
          (f.y0 + f.y1) / 2,
          f.kind === 'peg' ? zCut : zCut - dir * f.depth * 2,
        ];
        pushOutward(soup, [f.x0, f.y0, zTip], [f.x1, f.y0, zTip], [f.x1, f.y1, zTip], capIn);
        pushOutward(soup, [f.x0, f.y0, zTip], [f.x1, f.y1, zTip], [f.x0, f.y1, zTip], capIn);
        const fc: [number, number][] = [
          [f.x0, f.y0],
          [f.x1, f.y0],
          [f.x1, f.y1],
          [f.x0, f.y1],
        ];
        for (let k = 0; k < 4; k++) {
          const [ax, ay] = fc[k]!;
          const [bx, by] = fc[(k + 1) % 4]!;
          const wallRef: Vec3 =
            f.kind === 'peg'
              ? [(f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2, (zCut + zTip) / 2]
              : [ax + bx - (f.x0 + f.x1) / 2, ay + by - (f.y0 + f.y1) / 2, (zCut + zTip) / 2];
          pushOutward(soup, [ax, ay, zCut], [bx, by, zCut], [bx, by, zTip], wallRef);
          pushOutward(soup, [ax, ay, zCut], [bx, by, zTip], [ax, ay, zTip], wallRef);
        }
      }
      return new Float32Array(soup);
    };

    const noisyCutouts = (
      half: number,
      kind: 'peg' | 'recess',
    ): {
      x0: number;
      y0: number;
      x1: number;
      y1: number;
      kind: 'peg' | 'recess';
      depth: number;
    }[] => {
      const list: {
        x0: number;
        y0: number;
        x1: number;
        y1: number;
        kind: 'peg' | 'recess';
        depth: number;
      }[] = [{ x0: 4, y0: 4, x1: 9, y1: 9, kind, depth: 2.5 }];
      const start = -half + 2;
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          const x0 = start + c * 3;
          const y0 = start + r * 3;
          list.push({ x0, y0, x1: x0 + 1, y1: y0 + 1, kind: 'recess', depth: 1 });
        }
      }
      return list;
    };

    const p0 = buildGridCut(24, 0, 12, 'top', noisyCutouts(24, 'peg'));
    const p1 = new Float32Array([
      ...buildGridCut(24, 12, 18, 'bottom', noisyCutouts(24, 'recess')),
      ...buildGridCut(18, 18, 24, 'top', noisyCutouts(18, 'peg')),
    ]);
    const p2 = new Float32Array([
      ...buildGridCut(18, 24, 30, 'bottom', noisyCutouts(18, 'recess')),
      ...buildGridCut(13, 30, 36, 'top', noisyCutouts(13, 'peg')),
    ]);
    const p3 = buildGridCut(13, 36, 44, 'bottom', noisyCutouts(13, 'recess'));

    const rotSoup = (s: Float32Array, deg: number): Float32Array => {
      const r = fromAxisAngle([0, 0, 1], deg);
      const out = new Float32Array(s.length);
      for (let i = 0; i < s.length; i += 3) {
        const p = apply(r, [s[i]!, s[i + 1]!, s[i + 2]!]);
        out[i] = p[0];
        out[i + 1] = p[1];
        out[i + 2] = p[2];
      }
      return out;
    };

    const meshes4 = [
      onItsPlate(p0),
      onItsPlate(rotSoup(p1, 55)),
      onItsPlate(rotSoup(p2, -95)),
      onItsPlate(rotSoup(p3, 145)),
    ].map(welded);

    expect(laidOutForPrint(meshes4, [0, 1, 2, 3])).toBe(true);
    const props = proposedJoints(meshes4, [0, 1, 2, 3], undefined, { forPrint: true });
    expect(props).toHaveLength(3);
    expect(props.every((p) => p.source === 'flat-cut')).toBe(true);
  });
});

/** A soup moved so its box is centred on the origin across x and y and rests on z = 0: a part laid out for print. */
function onItsPlate(soup: Float32Array): Float32Array {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < soup.length; i += 3)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, soup[i + k]!);
      max[k] = Math.max(max[k]!, soup[i + k]!);
    }
  return movedSoup(soup, [-(min[0]! + max[0]!) / 2, -(min[1]! + max[1]!) / 2, -min[2]!]);
}

describe('parts laid out for print (#93)', () => {
  const { body, wing, tip } = generateWingedFigure();

  it('tells parts laid out for print from parts exported in place', () => {
    const plated = [body, wing, tip].map(onItsPlate).map(welded);
    expect(laidOutForPrint(plated, [0, 1, 2])).toBe(true);
    // In place: the wing and the tip are off the middle.
    expect(laidOutForPrint([body, wing, tip].map(welded), [0, 1, 2])).toBe(false);
    // One part laid out for print among parts in place is not enough.
    expect(laidOutForPrint([onItsPlate(body), wing, tip].map(welded), [0, 1, 2])).toBe(false);
    expect(laidOutForPrint(plated, [0])).toBe(false);
  });
});

describe('a figure in several files (#93)', () => {
  const [body, arm] = generatePuddleFigureParts(12);

  it('converts body, arm and base like the figure of one file on the base', async () => {
    const base = encodeBinaryStl(generateRecessBase());
    const whole = encodeBinaryStl(new Float32Array([...body, ...arm]));
    const one = await runPipeline(whole, { bake: 0, secondStl: base });
    const parts = await runPipeline(encodeBinaryStl(body), {
      bake: 0,
      secondStl: base,
      moreStl: [encodeBinaryStl(arm)],
    });
    expect(parts.mesh.positions).toEqual(one.mesh.positions);
    expect(parts.lods.map((lod) => lod.triangles)).toEqual(one.lods.map((lod) => lod.triangles));
    expect(parts.pair!.placement).toEqual(one.pair!.placement);
    expect(parts.pair!.pairing.baseFile).toBe(1);
    expect(
      parts.pair!.parts.map(({ file, source, triangles }) => [file, source, triangles]),
    ).toEqual([
      [0, 'body', body.length / 9],
      [2, 'files', arm.length / 9],
    ]);
    expect(parts.stats.timings.map((t) => t.step)).toContain('assemble');
  }, 120_000);

  it('converts parts without a base file like the one file they make', async () => {
    const whole = await runPipeline(encodeBinaryStl(new Float32Array([...body, ...arm])), {
      bake: 0,
    });
    const parts = await runPipeline(encodeBinaryStl(body), {
      bake: 0,
      secondStl: encodeBinaryStl(arm),
      pairing: { baseFile: null },
    });
    expect(parts.mesh.positions).toEqual(whole.mesh.positions);
    expect(parts.orientation).toEqual(whole.orientation);
    expect(parts.sizing).toEqual(whole.sizing);
    expect(parts.pair).toMatchObject({ placement: null, baseOrientation: null });
    expect(parts.pair!.pairing.baseFile).toBeNull();
    expect(parts.stats.timings.map((t) => t.step)).not.toContain('place');
  }, 120_000);

  it(`refuses more than ${MAX_PARTS} files before reading any`, async () => {
    const empty = new ArrayBuffer(0);
    const files = Array.from({ length: MAX_PARTS }, () => empty);
    await expect(runPipeline(empty, { secondStl: empty, moreStl: files })).rejects.toMatchObject({
      code: 'too-many-files',
    });
    expect(PROBLEM_MESSAGES['too-many-files']).toContain(`${MAX_PARTS} files`);
  });
});
