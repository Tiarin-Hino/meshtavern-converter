import { describe, expect, it } from 'vitest';
import { pushOutward } from '../dev';
import type { Vec3 } from './base';
import { extractPlanarFaces } from './flat-cut';
import { cutPlaneBasis, fitMeeting, largestEigenvector, nudged, type FitPair } from './fit';
import type { PatchSummary } from './marks';
import { weldVertices, type IndexedMesh } from './mesh';
import {
  angleDeg,
  apply,
  cross,
  dot,
  fromAxisAngle,
  IDENTITY,
  multiply,
  normalise,
  type Rotation,
} from './rotation';

const patch = (centre: Vec3, normal: Vec3, areaMm2 = 10, flatness = 1): PatchSummary => ({
  file: 0,
  areaMm2,
  centre,
  normal,
  flatness,
});

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const placed = (fit: { rotation: Rotation; translation: Vec3 }, p: Vec3): Vec3 => {
  const r = apply(fit.rotation, p);
  return [r[0] + fit.translation[0], r[1] + fit.translation[1], r[2] + fit.translation[2]];
};
/** The angle of a rotation, from its w. */
const turnOf = (q: Rotation): number =>
  (2 * Math.acos(Math.min(1, Math.abs(q[3]))) * 180) / Math.PI;
const UP: Vec3 = [0, 1, 0];
/** The 3-4-5 tilt about x: up turned to (0, 4/5, 3/5), 36.87°. */
const TILTED: Vec3 = [0, 0.8, 0.6];

describe('fitMeeting', () => {
  it('moves a flat sole onto a flat floor without turning it', () => {
    const pairs: FitPair[] = [
      { on: patch([1, 3, -2], [0, 1, 0]), of: patch([10, 20, 30], [0, -1, 0], 6) },
    ];
    const fit = fitMeeting(pairs, { up: UP });
    expect(fit.rotation).toBe(IDENTITY);
    expect(fit.fit.kept).toBe('standing');
    expect(placed(fit, [10, 20, 30])).toEqual([1, 3, -2]);
    expect(fit.fit.centreRmsMm).toBe(0);
    expect(fit.fit.normalsDeg).toBe(0);
  });

  it('moves a peg end into a hole in a vertical face, the figure upright', () => {
    const pairs: FitPair[] = [
      { on: patch([5, 12, 0], [1, 0, 0], 7), of: patch([-3, 8, 1], [-1, 0, 0], 7) },
    ];
    const fit = fitMeeting(pairs, { up: UP });
    expect(fit.fit.kept).toBe('standing');
    expect(placed(fit, [-3, 8, 1])).toEqual([5, 12, 0]);
  });

  it('tilts a sole onto a slope steeper than the slack, and keeps it upright on a gentler one', () => {
    const steep = fitMeeting([{ on: patch([0, 5, 0], TILTED), of: patch([2, 0, 2], [0, -1, 0]) }], {
      up: UP,
    });
    expect(steep.fit.kept).toBe('free');
    expect(Math.abs(turnOf(steep.rotation) - Math.atan2(3, 4) * (180 / Math.PI))).toBeLessThan(
      0.01,
    );
    expect(angleDeg(apply(steep.rotation, [0, -1, 0]), [0, -0.8, -0.6])).toBeLessThan(0.01);
    expect(distance(placed(steep, [2, 0, 2]), [0, 5, 0])).toBeLessThan(1e-9);

    // 10° about x.
    const gentle: Vec3 = [0, Math.cos(Math.PI / 18), Math.sin(Math.PI / 18)];
    const pairs: FitPair[] = [{ on: patch([0, 5, 0], gentle), of: patch([2, 0, 2], [0, -1, 0]) }];
    const kept = fitMeeting(pairs, { up: UP });
    expect(kept.fit.kept).toBe('standing');
    expect(kept.fit.normalsDeg).toBeCloseTo(10, 6);
    const tilted = fitMeeting(pairs, { up: UP, turn: 'free' });
    expect(tilted.fit.kept).toBe('free');
    expect(turnOf(tilted.rotation)).toBeCloseTo(10, 6);
  });

  it('turns two feet about the vertical when the figure stands turned 20°', () => {
    const turn = fromAxisAngle(UP, -20);
    const on: Vec3[] = [
      [-5, 0, 1],
      [5, 0, -1],
    ];
    // The figure's feet as it stands: the base's spots turned back by 20° and moved.
    const pairs: FitPair[] = on.map((centre) => {
      const turned = apply(turn, centre);
      return {
        on: patch(centre, [0, 1, 0]),
        of: patch([turned[0] + 30, turned[1] + 2, turned[2] - 7], [0, -1, 0]),
      };
    });
    const fit = fitMeeting(pairs, { up: UP });
    expect(fit.fit.kept).toBe('upright');
    expect(Math.abs(turnOf(fit.rotation) - 20)).toBeLessThan(0.1);
    pairs.forEach(({ on: o, of }) =>
      expect(distance(placed(fit, of.centre), o.centre)).toBeLessThan(1e-9),
    );
    // Without the base's up there is no upright candidate: the free turn finds the same.
    const free = fitMeeting(pairs);
    expect(free.fit.kept).toBe('free');
    expect(Math.abs(turnOf(free.rotation) - 20)).toBeLessThan(0.1);
  });

  it('turns three pairs under any rotation and move back together', () => {
    const rotation = multiply(fromAxisAngle([1, 2, 3], 73), fromAxisAngle([0, 1, 0], -41));
    const move: Vec3 = [12, -4, 9];
    const on: [Vec3, Vec3][] = [
      [
        [0, 0, 0],
        [0, 1, 0],
      ],
      [
        [6, 1, 0],
        [1, 0, 0],
      ],
      [
        [0, 2, 5],
        [0, 0, 1],
      ],
    ];
    // Each `of` is its `on` taken back: inverse rotation of (centre − move), normal opposite.
    const back = (v: Vec3): Vec3 =>
      apply([0 - rotation[0], 0 - rotation[1], 0 - rotation[2], rotation[3]], v);
    const pairs: FitPair[] = on.map(([centre, normal]) => ({
      on: patch(centre, normal),
      of: patch(
        back([centre[0] - move[0], centre[1] - move[1], centre[2] - move[2]]),
        back([0 - normal[0], 0 - normal[1], 0 - normal[2]]),
      ),
    }));
    const fit = fitMeeting(pairs, { up: UP });
    expect(fit.fit.kept).toBe('free');
    pairs.forEach(({ on: o, of }) =>
      expect(distance(placed(fit, of.centre), o.centre)).toBeLessThan(0.01),
    );
    expect(fit.fit.normalsDeg).toBeLessThan(0.01);
  });

  it('only moves when no turn makes the normals agree but the centres already meet', () => {
    // Three claws on a rock: two face back up, one sits on an edge, its sides 25° apart. A turn
    // cannot oppose all three: the figure is moved, not tilted.
    const edge: Vec3 = [Math.sin((25 * Math.PI) / 180), Math.cos((25 * Math.PI) / 180), 0];
    const pairs: FitPair[] = [
      { on: patch([-18, 0, -10], [0, 1, 0], 6), of: patch([-18, 3, -10], [0, -1, 0], 6) },
      { on: patch([27, 0, 7], [0, 1, 0], 5), of: patch([27, 3, 7], [0, -1, 0], 5) },
      { on: patch([30, 0, 6], edge, 3), of: patch([30, 3, 6], [0, -1, 0], 3) },
    ];
    const fit = fitMeeting(pairs, { up: UP });
    expect(fit.fit.kept).toBe('standing');
    expect(fit.rotation).toBe(IDENTITY);
    expect(fit.fit.centreRmsMm).toBeCloseTo(0, 9);
  });

  it('only moves one pair whose patches wrap around', () => {
    const fit = fitMeeting(
      [{ on: patch([0, 0, 0], TILTED, 10, 0.2), of: patch([1, 1, 1], [0, -1, 0], 10, 0.2) }],
      { up: UP },
    );
    expect(fit.fit.kept).toBe('standing');
    expect(fit.rotation).toBe(IDENTITY);
  });

  it('keeps the figure standing when asked, however its marks disagree', () => {
    const fit = fitMeeting([{ on: patch([0, 5, 0], TILTED), of: patch([2, 0, 2], [0, -1, 0]) }], {
      up: UP,
      turn: 'keep',
    });
    expect(fit.fit.kept).toBe('standing');
    expect(fit.rotation).toBe(IDENTITY);
    expect(fit.fit.normalsDeg).toBeCloseTo(Math.atan2(3, 4) * (180 / Math.PI), 6);
  });

  it('locks in-plane spin and slide on a single flat pair with mirrored outlines (#203)', () => {
    const lPoly: [number, number][] = [
      [-15, -15],
      [15, -15],
      [15, -5],
      [-3, -5],
      [-3, 15],
      [-15, 15],
    ];
    const buildL = (z0: number, z1: number): Float32Array => {
      const soup: number[] = [];
      const inside: Vec3 = [-9, -10, (z0 + z1) / 2];
      for (let i = 0; i < lPoly.length; i++) {
        const [ax, ay] = lPoly[i]!;
        const [bx, by] = lPoly[(i + 1) % lPoly.length]!;
        pushOutward(soup, [-9, -10, z0], [bx, by, z0], [ax, ay, z0], inside);
        pushOutward(soup, [-9, -10, z1], [ax, ay, z1], [bx, by, z1], inside);
        pushOutward(soup, [ax, ay, z0], [bx, by, z0], [bx, by, z1], inside);
        pushOutward(soup, [ax, ay, z0], [bx, by, z1], [ax, ay, z1], inside);
      }
      return new Float32Array(soup);
    };
    const meshA: IndexedMesh = weldVertices(buildL(0, 10)).mesh;
    const soupB = buildL(10, 20);
    const faceA = extractPlanarFaces(meshA, 0).find((f) => f.outline.normal[2] > 0.99)!;

    for (const deg of [90, 180]) {
      const rot = fromAxisAngle([0, 0, 1], deg);
      const spun = new Float32Array(soupB.length);
      for (let i = 0; i < soupB.length; i += 3) {
        const p = apply(rot, [soupB[i]!, soupB[i + 1]!, soupB[i + 2]!]);
        spun[i] = p[0] + 40;
        spun[i + 1] = p[1] - 20;
        spun[i + 2] = p[2];
      }
      const meshB = weldVertices(spun).mesh;
      const faceB = extractPlanarFaces(meshB, 1).find((f) => f.outline.normal[2] < -0.99)!;

      // Normals already oppose ([0,0,-1] vs [0,0,+1]), yet spin must still lock to -deg!
      const pair: FitPair = {
        on: faceA.patch,
        of: faceB.patch,
        onOutline: faceA.outline,
        ofOutline: faceB.outline,
      };
      const fit = fitMeeting([pair], { up: UP });
      expect(fit.fit.kept).toBe('free');
      expect(Math.abs(turnOf(fit.rotation) - deg)).toBeLessThan(0.1);
      const cornerB = apply(rot, [15, -5, 10]);
      const snapped = placed(fit, [cornerB[0] + 40, cornerB[1] - 20, cornerB[2]]);
      expect(distance(snapped, [15, -5, 10])).toBeLessThan(0.05);

      const kept = fitMeeting([pair], { up: UP, turn: 'keep' });
      expect(kept.fit.kept).toBe('standing');
      expect(kept.rotation).toBe(IDENTITY);
    }
  });
});

describe('nudged', () => {
  const pairs: FitPair[] = [{ on: patch([1, 5, 2], TILTED), of: patch([4, 0, 4], [0, -1, 0]) }];

  it('raises along the on normal and turns about it, the on centre staying where it is', () => {
    const fit = fitMeeting(pairs, { up: UP });
    const turned = nudged(fit, pairs, 0, 30);
    expect(distance(placed(turned, [4, 0, 4]), [1, 5, 2])).toBeLessThan(1e-9);
    const raised = nudged(fit, pairs, 1.5, 30);
    const expected: Vec3 = [1, 5 + 1.5 * 0.8, 2 + 1.5 * 0.6];
    expect(distance(placed(raised, [4, 0, 4]), expected)).toBeLessThan(1e-9);
    expect(
      turnOf(
        multiply(raised.rotation, [
          0 - fit.rotation[0],
          0 - fit.rotation[1],
          0 - fit.rotation[2],
          fit.rotation[3],
        ]),
      ),
    ).toBeCloseTo(30, 6);
  });

  it('changes nothing without a nudge', () => {
    const fit = fitMeeting(pairs, { up: UP });
    const same = nudged(fit, pairs, 0, 0);
    expect(same.rotation).toBe(fit.rotation);
    expect(same.translation).toBe(fit.translation);
    expect(same.movedPivot).toEqual(same.pivot);
  });

  it('applies free moveMm and rotate about the moved pivot as an exact group action (#205)', () => {
    const fit = fitMeeting(pairs, { up: UP });
    const moveMm: Vec3 = [1.5, -0.4, 2.2];
    const rotate = fromAxisAngle([1, 0, 0], 7);
    const first = nudged(fit, pairs, 0.5, 15, UP, moveMm, rotate);
    expect(first.movedPivot).toEqual([
      first.pivot[0] + 0.5 * first.axis[0] + moveMm[0],
      first.pivot[1] + 0.5 * first.axis[1] + moveMm[1],
      first.pivot[2] + 0.5 * first.axis[2] + moveMm[2],
    ]);

    // A second gizmo drag ΔQ about movedPivot and Δt matches composing onto R_nudge and moveMm.
    const deltaQ = fromAxisAngle([0, 1, 0], -9);
    const deltaT: Vec3 = [-0.3, 0.8, 0.25];
    const sample: Vec3 = [9, -3, 7];
    const afterFirst = placed(first, sample);
    const turned: Vec3 = [
      afterFirst[0] - first.movedPivot[0],
      afterFirst[1] - first.movedPivot[1],
      afterFirst[2] - first.movedPivot[2],
    ];
    const rotatedAfter = apply(deltaQ, turned);
    const expectedPoint: Vec3 = [
      rotatedAfter[0] + first.movedPivot[0] + deltaT[0],
      rotatedAfter[1] + first.movedPivot[1] + deltaT[1],
      rotatedAfter[2] + first.movedPivot[2] + deltaT[2],
    ];

    const composedQ = multiply(deltaQ, multiply(rotate, fromAxisAngle(first.axis, 15)));
    const composedMove: Vec3 = [
      moveMm[0] + deltaT[0],
      moveMm[1] + deltaT[1],
      moveMm[2] + deltaT[2],
    ];
    const recomputed = nudged(fit, pairs, 0.5, 0, UP, composedMove, composedQ);
    expect(distance(placed(recomputed, sample), expectedPoint)).toBeLessThan(1e-9);
  });
});

describe('cutPlaneBasis', () => {
  it('produces a right-handed orthonormal frame (u, n, v) for horizontal, vertical, and tilted normals', () => {
    const normals: Vec3[] = [
      [0, 1, 0],
      [0, -1, 0],
      [1, 0, 0],
      [0, 0, -1],
      [0, 0.8, 0.6],
      normalise([1, 2, -3]),
    ];
    for (const raw of normals) {
      const n = normalise(raw);
      const { u, v } = cutPlaneBasis(raw);
      expect(Math.hypot(...u)).toBeCloseTo(1, 9);
      expect(Math.hypot(...v)).toBeCloseTo(1, 9);
      expect(dot(u, n)).toBeCloseTo(0, 9);
      expect(dot(v, n)).toBeCloseTo(0, 9);
      expect(dot(u, v)).toBeCloseTo(0, 9);
      const uxn = cross(u, n);
      expect(distance(uxn, v)).toBeLessThan(1e-9);
    }
    const flat = cutPlaneBasis([0, 1, 0]);
    expect(flat.u).toEqual([1, 0, 0]);
    expect(flat.v).toEqual([0, 0, 1]);
    const vert = cutPlaneBasis([1, 0, 0]);
    expect(vert.u[1]).toBeCloseTo(0, 9);
    expect(vert.v[1]).toBeGreaterThan(0.99);
  });
});

describe('largestEigenvector', () => {
  it('finds the eigenvector of the largest eigenvalue of a symmetric matrix', () => {
    // diag(1, 4, 2, 3) turned by a known orthogonal matrix would do; a diagonal one is enough to pin the order.
    expect(
      largestEigenvector([1, 0, 0, 0, 0, 4, 0, 0, 0, 0, 2, 0, 0, 0, 0, 3]).map(Math.abs),
    ).toEqual([0, 1, 0, 0]);
    const [a, b, c, d] = largestEigenvector([2, 1, 0, 0, 1, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(Math.abs(a)).toBeCloseTo(Math.SQRT1_2, 9);
    expect(Math.abs(b)).toBeCloseTo(Math.SQRT1_2, 9);
    expect(c).toBeCloseTo(0, 9);
    expect(d).toBeCloseTo(0, 9);
  });
});
