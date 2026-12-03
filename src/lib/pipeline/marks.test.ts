import { describe, expect, it } from 'vitest';
import {
  generateHoleBase,
  generatePegFigure,
  generatePlate,
  generateRecessBase,
  generateSlopeBase,
  HOLE_BASE,
  RECESS_BASE,
  SLOPE_BASE,
} from '../../regression/shapes';
import type { Vec3 } from './base';
import { TriangleBvh } from './bvh';
import { generateBumpySheet } from './generate';
import { fromAxisAngle, multiply } from './rotation';
import {
  applyMeetAction,
  createAssembledPatchCache,
  createPatchCache,
  draftOf,
  marksOf,
  MAX_PAIRS,
  MAX_STROKES,
  resolveAssembledPatch,
  resolvePatch,
  strokesCovering,
  startMeeting,
  TAP_REACH_MM,
  type MarkingAction,
  type Meeting,
  type MeetContext,
  type MeetState,
  type PartJoint,
  type PatchPair,
  type PlacedFile,
  type Stroke,
} from './marks';
import { weldVertices, type IndexedMesh } from './mesh';
import { angleDeg, IDENTITY } from './rotation';
import { placePairOnly, runPipeline } from './run';
import { encodeBinaryStl } from './stl';

const welded = (soup: Float32Array): IndexedMesh => weldVertices(soup).mesh;
/** -0 becomes 0, so exact comparisons do not trip on the sign of zero. */
const plain = (v: Vec3): Vec3 => [v[0] + 0, v[1] + 0, v[2] + 0];

/** The peg figure's file: a 3 mm peg 3.5 mm long under the figure, its end centred on the origin. */
const PEG_LENGTH_MM = 3.5;
const pegStl = (): ArrayBuffer => encodeBinaryStl(generatePegFigure(PEG_LENGTH_MM));
/** The peg's end and the top of its axis, in the figure's file. */
const PEG_END: Vec3 = [0, 0, 0];
const PEG_TOP: Vec3 = [0, 0, PEG_LENGTH_MM];

/** Where a file point of the figure ended in a marked pair: the merged mesh lists the figure first. */
function landed(soup: Float32Array, mesh: IndexedMesh, point: Vec3): Vec3 {
  const own = welded(soup);
  for (let v = 0; v < own.positions.length / 3; v++) {
    if (
      own.positions[v * 3] === point[0] &&
      own.positions[v * 3 + 1] === point[1] &&
      own.positions[v * 3 + 2] === point[2]
    )
      return [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!];
  }
  throw new Error(`no vertex at ${point.join(', ')}`);
}

/** One tap on each side. */
const tapPair = (onFile: number, on: Vec3, ofFile: number, of: Vec3): PatchPair => ({
  on: { file: onFile, strokes: [{ tap: on }] },
  of: { file: ofFile, strokes: [{ tap: of }] },
});

/** The peg's end tapped, and the hole's floor. */
const holeMeeting = (more: Partial<Meeting> = {}): Meeting => ({
  pairs: [tapPair(1, [0, 0, HOLE_BASE.floorMm], 0, PEG_END)],
  ...more,
});

describe('the marked placement (#93, patches §5.5)', () => {
  it("sets the peg's end on the hole's floor, its axis on the hole's axis, only moved", () => {
    const soup = generatePegFigure(PEG_LENGTH_MM);
    const placed = placePairOnly(pegStl(), encodeBinaryStl(generateHoleBase()), {
      placement: { marks: holeMeeting() },
    });
    const placement = placed.pair.placement!;
    expect(placement.method).toBe('marked');
    expect(placement.spot.kind).toBe('marked');
    expect(placement.candidates).toEqual([]);
    const marks = placement.marks!;
    expect(marks.fit.kept).toBe('standing');
    expect(marks.rotation).toBe(IDENTITY);
    const [pair] = marks.pairs;
    expect(plain(pair!.on.normal)).toEqual([0, 1, 0]);
    expect(pair!.on.centre[1]).toBeCloseTo(HOLE_BASE.floorMm, 6);
    const end = landed(soup, placed.mesh, PEG_END);
    const top = landed(soup, placed.mesh, PEG_TOP);
    for (const p of [end, top]) {
      expect(Math.abs(p[0] - pair!.on.centre[0])).toBeLessThan(0.05);
      expect(Math.abs(p[2] - pair!.on.centre[2])).toBeLessThan(0.05);
    }
    expect(Math.abs(end[1] - HOLE_BASE.floorMm)).toBeLessThan(0.05);
    // A flat end met a flat floor: the figure stands as it did, and says so.
    expect(placed.orientation.method).not.toBe('marked');
    expect(placed.orientation.tiltDeg).toBe(0);
  }, 60_000);

  it('tilts a figure onto a sloped rock, raised along and turned about the normal', () => {
    const soup = generatePegFigure(PEG_LENGTH_MM);
    const base = encodeBinaryStl(generateSlopeBase());
    const meeting: Meeting = {
      pairs: [tapPair(1, SLOPE_BASE.topCentre, 0, PEG_END)],
    };
    const flat = placePairOnly(pegStl(), base, {
      placement: { marks: meeting },
    });
    const marks = flat.pair.placement!.marks!;
    // 36.87° is more than the slack: the least change that fits tilts it.
    expect(marks.fit.kept).toBe('free');
    expect(flat.orientation.method).toBe('marked');
    expect(flat.orientation.tiltDeg).toBeCloseTo(36.87, 2);
    const n = marks.pairs[0]!.on.normal;
    expect(angleDeg(n, [0, 0.8, 0.6])).toBeLessThan(0.01);
    // The peg's axis now runs along the slope's normal.
    const axis = (placed: typeof flat): Vec3 => {
      const end = landed(soup, placed.mesh, PEG_END);
      const top = landed(soup, placed.mesh, PEG_TOP);
      return [top[0] - end[0], top[1] - end[1], top[2] - end[2]];
    };
    expect(angleDeg(axis(flat), n)).toBeLessThan(0.01);

    const raised = placePairOnly(pegStl(), base, {
      placement: { marks: { ...meeting, liftMm: 1 } },
    });
    const from = landed(soup, flat.mesh, PEG_END);
    const to = landed(soup, raised.mesh, PEG_END);
    const moved: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    for (let k = 0; k < 3; k++) expect(Math.abs(moved[k]! - n[k]!)).toBeLessThan(1e-4);
    expect(raised.pair.placement!.marks!.liftMm).toBe(1);

    const turned = placePairOnly(pegStl(), base, {
      placement: { marks: { ...meeting, turnDeg: 90 } },
    });
    expect(angleDeg(axis(turned), n)).toBeLessThan(0.01);
    expect(turned.pair.placement!.yawDeg).toBe(90);

    // Kept upright when asked: the peg stands as it did, its end on the slope's patch.
    const upright = placePairOnly(pegStl(), base, {
      placement: { marks: { ...meeting, turn: 'keep' } },
    });
    expect(upright.pair.placement!.marks!.fit.kept).toBe('standing');
    expect(upright.orientation.method).not.toBe('marked');
  }, 60_000);

  it('places automatically when no pair marks anything', () => {
    const automatic = placePairOnly(pegStl(), encodeBinaryStl(generateHoleBase()));
    const empty = placePairOnly(pegStl(), encodeBinaryStl(generateHoleBase()), {
      placement: {
        marks: {
          pairs: [{ on: { file: 1, strokes: [] }, of: { file: 0, strokes: [] } }],
        },
      },
    });
    expect(empty.pair.placement).toEqual(automatic.pair.placement);
  }, 60_000);

  it('refuses pairs on the wrong files', () => {
    expect(() =>
      placePairOnly(pegStl(), encodeBinaryStl(generateHoleBase()), {
        placement: { marks: { pairs: [tapPair(0, [0, 0, 0], 1, [0, 0, 1])] } },
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'unexpected',
        detail: expect.stringMatching(/pairs on files 0\/1/),
      }),
    );
  }, 60_000);

  it('converts again to the same bits with the choices it ended with', async () => {
    const options = {
      bake: 0,
      secondStl: encodeBinaryStl(generateHoleBase()),
    } as const;
    const first = await runPipeline(pegStl(), {
      ...options,
      placement: { marks: holeMeeting() },
    });
    expect(first.choices.placement?.marks).toEqual(holeMeeting());
    const again = await runPipeline(pegStl(), {
      ...options,
      orientation: first.choices.orientation,
      baseOrientation: first.choices.baseOrientation,
      pairing: first.choices.pairing,
      placement: first.choices.placement,
    });
    expect(again.mesh.positions).toEqual(first.mesh.positions);
    expect(again.pair).toEqual(first.pair);
  }, 120_000);
});

describe('applyMeetAction (§5.6)', () => {
  const base: MeetContext = { about: 'base', baseFile: 1, figureFiles: [0, 2] };
  const fresh = (context: MeetContext): MeetState => startMeeting(null, {}, context);
  const tap = (file: number, pair = 0): MarkingAction => ({
    do: 'tap',
    hit: { file, point: [file, 0, 0] },
    pair,
  });
  /** Actions one after the other; the notes of each. */
  const run = (context: MeetContext, actions: MarkingAction[], from = fresh(context)) => {
    let state = from;
    const notes: (string | null)[] = [];
    for (const action of actions) {
      const out = applyMeetAction(state, action, context);
      state = out.state;
      notes.push(out.note);
    }
    return { state, notes };
  };
  const sides = (state: MeetState): [number | null, number | null][] =>
    state.draft!.pairs.map(({ on, of }) => [on?.file ?? null, of?.file ?? null]);

  it('puts the base on the on side and a figure part on the of side, whichever comes first', () => {
    expect(sides(run(base, [tap(0), tap(1)]).state)).toEqual([[1, 0]]);
    expect(sides(run(base, [tap(1), tap(2)]).state)).toEqual([[1, 2]]);
    // A second tap on a side's file adds a stroke to it.
    const twice = run(base, [tap(1), tap(1)]).state;
    expect(twice.draft!.pairs[0]!.on!.strokes).toHaveLength(2);
  });

  it('refuses a third file on a pair with both sides, and a file that is neither', () => {
    const { notes, state } = run(base, [tap(1), tap(0), tap(2)]);
    expect(notes).toEqual([null, null, 'full']);
    expect(sides(state)).toEqual([[1, 0]]);
    expect(run(base, [tap(5)]).notes).toEqual(['missed']);
    expect(run(base, [{ do: 'tap', hit: null, pair: 0 }]).notes).toEqual(['missed']);
  });

  it('starts a new pair at the next index, and no more than MAX_PAIRS', () => {
    const { state } = run(base, [tap(1, 0), tap(0, 0), tap(1, 1), tap(2, 1)]);
    expect(sides(state)).toEqual([
      [1, 0],
      [1, 2],
    ]);
    expect(run(base, [tap(1, MAX_PAIRS)]).notes).toEqual(['full']);
    // An index past the end is the next pair.
    expect(sides(run(base, [tap(1, 3)]).state)).toEqual([[1, null]]);
  });

  it('takes erase only from a side already marked, and a drag on one part only', () => {
    const erase: MarkingAction = {
      do: 'brush',
      hits: [{ file: 1, point: [0, 0, 0] }],
      pair: 0,
      radiusMm: 1,
      erase: true,
    };
    expect(run(base, [erase]).notes).toEqual(['missed']);
    const drag: MarkingAction = {
      do: 'brush',
      hits: [
        { file: 1, point: [0, 0, 0] },
        null,
        { file: 0, point: [1, 0, 0] },
        { file: 1, point: [2, 0, 0] },
      ],
      pair: 0,
      radiusMm: 1,
    };
    const { state } = run(base, [drag]);
    expect(sides(state)).toEqual([[1, null]]);
    expect(state.draft!.pairs[0]!.on!.strokes).toEqual([
      { brush: [0, 0, 0], radiusMm: 1 },
      { brush: [2, 0, 0], radiusMm: 1 },
    ]);
  });

  it('clears a pair, starts over to the proposal, and undoes one action at a time', () => {
    const marked = run(base, [tap(1), tap(0), tap(1, 1)]).state;
    const cleared = run(base, [{ do: 'clear', pair: 0 }], marked).state;
    expect(sides(cleared)).toEqual([[1, null]]);
    const over = run(base, [{ do: 'clear' }], marked).state;
    expect(over.draft).toBeNull();
    const undone = run(base, [{ do: 'undo' }], over).state;
    expect(sides(undone)).toEqual(sides(marked));
    const back = run(base, [{ do: 'undo' }, { do: 'undo' }, { do: 'undo' }], marked).state;
    expect(back.draft).toBeNull();
    expect(run(base, [{ do: 'undo' }], back).state).toEqual(back);
  });

  it('records complete pairs only, with the nudges, and sets a record back', () => {
    const { state } = run(base, [
      tap(1),
      tap(0),
      tap(1, 1),
      { do: 'nudge', liftMm: 0.5 },
      { do: 'nudge', liftMm: 0.5, turnDeg: -15, turn: 'keep' },
    ]);
    const meeting = marksOf(state.draft, base) as Meeting;
    expect(meeting).toEqual({
      pairs: [tapPair(1, [1, 0, 0], 0, [0, 0, 0])],
      liftMm: 1,
      turnDeg: -15,
      turn: 'keep',
    });
    const set = run(base, [{ do: 'set', marks: meeting }]).state;
    expect(marksOf(set.draft, base)).toEqual(meeting);
    expect(run(base, [{ do: 'set', marks: null }], set).state.draft).toBeNull();
  });

  it('nudges the automatic placement while the proposal stands', () => {
    const { state } = run(
      base,
      [{ do: 'nudge', liftMm: 0.5, turnDeg: 15 }],
      startMeeting(null, { liftMm: 1 }, base),
    );
    expect(state.automatic).toEqual({ moveMm: [0, 0], liftMm: 1.5, turnDeg: 15, nudged: true });
    expect(state.draft).toBeNull();
  });

  it('accumulates moveMm, composes rotate with turnDeg folding, and resets on marked and automatic (#205)', () => {
    const axis: Vec3 = [0, 1, 0];
    const rx = fromAxisAngle([1, 0, 0], 5);
    const ry = fromAxisAngle(axis, 15);
    const rz = fromAxisAngle([0, 0, 1], -3);
    const { state } = run(base, [
      tap(1),
      tap(0),
      { do: 'nudge', moveMm: [0.1, 0, -0.5], turnDeg: 15, axis },
      { do: 'nudge', moveMm: [0.4, 0.2, 0.5], rotate: rx, axis },
      { do: 'nudge', turnDeg: -15, rotate: rz, turn: 'free', axis },
    ]);
    const meeting = marksOf(state.draft, base) as Meeting;
    expect(meeting.moveMm![0]).toBeCloseTo(0.5, 9);
    expect(meeting.moveMm![1]).toBeCloseTo(0.2, 9);
    expect(meeting.moveMm![2]).toBeCloseTo(0, 9);
    expect(meeting.turnDeg).toBeUndefined();
    expect(meeting.turn).toBe('free');
    const expectedRot = multiply(fromAxisAngle(axis, -15), multiply(rz, multiply(rx, ry)));
    meeting.rotate!.forEach((c, i) => expect(c).toBeCloseTo(expectedRot[i]!, 6));

    // Round-trip through draftOf -> marksOf preserves moveMm and rotate.
    const roundTrip = run(base, [{ do: 'set', marks: meeting }]).state;
    expect(marksOf(roundTrip.draft, base)).toEqual(meeting);

    // Reset clears moveMm, liftMm, turnDeg, and rotate while keeping turn mode.
    const reset = run(base, [{ do: 'nudge', reset: true }], state).state;
    expect(marksOf(reset.draft, base)).toEqual({
      pairs: meeting.pairs,
      turn: 'free',
    });

    // Automatic placement free moveMm, rotate, and reset.
    const autoMoved = run(
      base,
      [
        { do: 'nudge', moveMm: [1.5, 0.25, -2], turnDeg: 15 },
        { do: 'nudge', rotate: rx },
      ],
      startMeeting(null, {}, base),
    ).state;
    expect(autoMoved.automatic.moveMm).toEqual([1.5, -2]);
    expect(autoMoved.automatic.liftMm).toBe(0.25);
    expect(autoMoved.automatic.turnDeg).toBe(0);
    expect(autoMoved.automatic.nudged).toBe(true);
    const expectedAutoRot = multiply(rx, ry);
    autoMoved.automatic.rotate!.forEach((c, i) => expect(c).toBeCloseTo(expectedAutoRot[i]!, 6));

    const autoReset = run(base, [{ do: 'nudge', reset: true }], autoMoved).state;
    expect(autoReset.automatic).toEqual({ moveMm: [0, 0], liftMm: 0, turnDeg: 0, nudged: false });
  });

  it(`keeps at most ${MAX_STROKES} strokes on a side and reports stroke-limit`, () => {
    let state = fresh(base);
    let lastNote: string | null = null;
    for (let k = 0; k < MAX_STROKES + 5; k++) {
      const out = applyMeetAction(state, tap(1), base);
      state = out.state;
      lastNote = out.note;
    }
    expect(state.draft!.pairs[0]!.on!.strokes).toHaveLength(MAX_STROKES);
    expect(lastNote).toBe('stroke-limit');
    const flatOut = applyMeetAction(
      fresh(base),
      { do: 'tap', hit: { file: 1, point: [1, 0, 0] }, pair: 0, flat: true },
      base,
    );
    expect(flatOut.state.draft!.pairs[0]!.on!.strokes).toEqual([{ flat: [1, 0, 0] }]);
  });

  it('scopes marking, draftOf, and nudge to the active sequential step (#204)', () => {
    const stepCtx: MeetContext = {
      about: 'parts',
      baseFile: null,
      figureFiles: [0, 1, 2, 3],
      step: { assembled: [0, 1], next: 2 },
    };
    // Tapping 0 and 2 in either order puts 0 on `on` and 2 on `of`.
    expect(sides(run(stepCtx, [tap(0), tap(2)]).state)).toEqual([[0, 2]]);
    expect(sides(run(stepCtx, [tap(2), tap(0)]).state)).toEqual([[0, 2]]);
    // A waiting part (3) not in [assembled, next] returns 'missed'.
    expect(run(stepCtx, [tap(3)]).notes).toEqual(['missed']);
    // Tapping different assembled parts (0 and 1) on separate pairs succeeds without 'one-part' (#212).
    const twoOnto = run(stepCtx, [tap(0, 0), tap(2, 0), tap(1, 1), tap(2, 1)]);
    expect(twoOnto.notes).toEqual([null, null, null, null]);
    expect(sides(twoOnto.state)).toEqual([
      [0, 2],
      [1, 2],
    ]);
    // Tapping 1 on pair 0 when pair 0 already has on=0 appends a tagged stroke across assembled parts (#212).
    const crossPair = run(stepCtx, [tap(0, 0), tap(1, 0), tap(2, 0)]);
    expect(crossPair.notes).toEqual([null, null, null]);
    expect(crossPair.state.draft!.pairs[0]!.on).toEqual({
      file: 0,
      strokes: [{ tap: [0, 0, 0] }, { tap: [1, 0, 0], file: 1 }],
    });
    // Multi-file brush drag across assembled parts (0 -> 1) records dabs on both without dropping (#212).
    const crossDrag: MarkingAction = {
      do: 'brush',
      hits: [
        { file: 0, point: [0, 0, 0] },
        { file: 1, point: [1, 0, 0] },
        { file: 2, point: [2, 0, 0] },
      ],
      pair: 0,
      radiusMm: 1,
    };
    const dragged = run(stepCtx, [crossDrag]);
    expect(dragged.state.draft!.pairs[0]!.on).toEqual({
      file: 0,
      strokes: [
        { brush: [0, 0, 0], radiusMm: 1 },
        { brush: [1, 0, 0], radiusMm: 1, file: 1 },
      ],
    });
    expect(dragged.state.draft!.pairs[0]!.of).toBeNull();
    // Up to MAX_PAIRS pairs allowed per step.
    const fourPairs = run(stepCtx, [
      tap(0, 0),
      tap(2, 0),
      tap(0, 1),
      tap(2, 1),
      tap(0, 2),
      tap(2, 2),
      tap(0, 3),
      tap(2, 3),
      tap(0, MAX_PAIRS),
    ]);
    expect(fourPairs.notes.at(-1)).toBe('full');
    expect(fourPairs.state.draft!.pairs).toHaveLength(MAX_PAIRS);
    // marksOf records ontoFiles when assembled.length > 1; draftOf filters to joints whose targets are assembled.
    const joint1: PartJoint = { part: 1, onto: 0, pairs: [tapPair(0, [0, 0, 0], 1, [1, 0, 0])] };
    const joint2: PartJoint = {
      part: 2,
      onto: 1,
      ontoFiles: [0, 1],
      pairs: [tapPair(1, [1, 0, 0], 2, [2, 0, 0])],
    };
    const seeded = startMeeting([joint1, joint2], {}, stepCtx);
    expect(marksOf(seeded.draft, stepCtx)).toEqual([joint2]);
    // draftOf rejects a joint referencing a file not yet in step.assembled.
    expect(
      draftOf(
        [
          {
            part: 2,
            onto: 0,
            ontoFiles: [0, 3],
            pairs: [tapPair(0, [0, 0, 0], 2, [2, 0, 0])],
          },
        ],
        stepCtx,
      ),
    ).toBeNull();
    // Nudge without part targets step.next.
    const nudged = applyMeetAction(seeded, { do: 'nudge', liftMm: 0.5 }, stepCtx).state;
    expect(marksOf(nudged.draft, stepCtx)).toEqual([{ ...joint2, liftMm: 0.5 }]);
  });
});

describe('resolveAssembledPatch across seams (#212)', () => {
  const treeOf = (mesh: IndexedMesh): TriangleBvh => new TriangleBvh(mesh);
  const boxSoup = (
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
  ): Float32Array => {
    const soup: number[] = [];
    const inside: Vec3 = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
    const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3): void => {
      const pushTri = (p: Vec3, q: Vec3, r: Vec3): void => {
        const u: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
        const v: Vec3 = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
        const n: Vec3 = [
          u[1] * v[2] - u[2] * v[1],
          u[2] * v[0] - u[0] * v[2],
          u[0] * v[1] - u[1] * v[0],
        ];
        const toIn: Vec3 = [inside[0] - p[0], inside[1] - p[1], inside[2] - p[2]];
        const flip = n[0] * toIn[0] + n[1] * toIn[1] + n[2] * toIn[2] > 0;
        soup.push(...(flip ? [...p, ...r, ...q] : [...p, ...q, ...r]));
      };
      pushTri(a, b, c);
      pushTri(a, c, d);
    };
    quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
    quad([x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]);
    quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
    quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]);
    quad([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]);
    quad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]);
    return new Float32Array(soup);
  };

  it('bridges coplanar flat faces, taps, brushes, and erases across touching seams without jumping gaps', () => {
    // Left half [-10, 0] and right half [0, 10] touch at x = 0; an isolated island [15, 25] sits 5 mm away.
    const left = welded(boxSoup(-10, 0, -5, 5, 0, 4));
    const right = welded(boxSoup(0, 10, -5, 5, 0, 4));
    const island = welded(boxSoup(15, 25, -5, 5, 0, 4));
    const files = new Map<number, PlacedFile>([
      [
        0,
        { file: 0, mesh: left, tree: treeOf(left), rotation: [0, 0, 0, 1], translation: [0, 0, 0] },
      ],
      [
        1,
        {
          file: 1,
          mesh: right,
          tree: treeOf(right),
          rotation: [0, 0, 0, 1],
          translation: [0, 0, 0],
        },
      ],
      [
        2,
        {
          file: 2,
          mesh: island,
          tree: treeOf(island),
          rotation: [0, 0, 0, 1],
          translation: [0, 0, 0],
        },
      ],
    ]);

    // Flat-face tap on left bridges across seam x = 0 onto right, but stops before the 5 mm gap to island.
    const flatRes = resolveAssembledPatch(files, {
      file: 0,
      strokes: [{ flat: [-5, 0, 4] }],
    });
    expect(flatRes.byFile.get(0)!.length).toBe(2);
    expect(flatRes.byFile.get(1)!.length).toBe(2);
    expect(flatRes.byFile.has(2)).toBe(false);
    expect(flatRes.summary.areaMm2).toBeCloseTo(200, 4);
    expect(flatRes.summary.centre[0]).toBeCloseTo(0, 4);
    expect(flatRes.summary.centre[2]).toBeCloseTo(4, 4);

    // Tap near the seam x = 0 bridges within TAP_REACH_MM across both halves.
    const tapRes = resolveAssembledPatch(files, {
      file: 0,
      strokes: [{ tap: [-0.2, 0, 4] }],
    });
    expect(tapRes.byFile.get(0)!.length).toBeGreaterThan(0);
    expect(tapRes.byFile.get(1)!.length).toBeGreaterThan(0);
    expect(tapRes.byFile.has(2)).toBe(false);

    // Brush straddling the seam paints both halves, and erase near the seam erases from both.
    const cache = createAssembledPatchCache(files);
    const brushed = cache.resolve({
      file: 0,
      strokes: [{ brush: [-0.2, 0, 4], radiusMm: 1.5 }],
    });
    expect(brushed.byFile.get(0)!.length).toBe(1);
    expect(brushed.byFile.get(1)!.length).toBe(1);
    expect(brushed.byFile.has(2)).toBe(false);

    const erased = cache.resolve({
      file: 0,
      strokes: [
        { brush: [-0.2, 0, 4], radiusMm: 1.5 },
        { erase: [0.1, 0, 4], radiusMm: 1.5, file: 1 },
      ],
    });
    expect(erased.byFile.size).toBe(0);
    expect(erased.summary.areaMm2).toBe(0);
  });
});
describe('strokesCovering and pairsAllowed (a proposal made editable)', () => {
  it('covers a patch with brush dabs that resolve to at least it, and little more', () => {
    const mesh = welded(generatePlate(30, 2, 0.25, () => false));
    const tree = new TriangleBvh(mesh);
    const patch = resolvePatch(mesh, tree, {
      file: 2,
      strokes: [{ tap: [-4, 0, 2] }, { tap: [4, 0, 2] }],
    });
    const strokes = strokesCovering(mesh, tree, patch);
    expect(strokes.length).toBeGreaterThan(1);
    expect(strokes.length).toBeLessThanOrEqual(MAX_STROKES);
    expect(strokes.every((stroke) => 'brush' in stroke)).toBe(true);
    const again = resolvePatch(mesh, tree, { file: 2, strokes });
    expect([...again.triangles]).toEqual(expect.arrayContaining([...patch.triangles]));
    // A rim of one dab's radius at most around two 3 mm discs.
    expect(again.areaMm2).toBeLessThan(patch.areaMm2 * 1.8);
    expect(strokesCovering(mesh, tree, { ...patch, triangles: new Uint32Array(0) })).toEqual([]);
  });
});

describe('patches (the rework, §5.1–5.2)', () => {
  const treeOf = (mesh: IndexedMesh): TriangleBvh => new TriangleBvh(mesh);
  const centroid = (mesh: IndexedMesh, t: number): Vec3 =>
    [0, 1, 2].map(
      (axis) =>
        (mesh.positions[mesh.indices[t * 3]! * 3 + axis]! +
          mesh.positions[mesh.indices[t * 3 + 1]! * 3 + axis]! +
          mesh.positions[mesh.indices[t * 3 + 2]! * 3 + axis]!) /
        3,
    ) as Vec3;
  const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  it('takes the recess floor around a tap and nothing of its walls or the top', () => {
    const mesh = welded(generateRecessBase());
    const tree = treeOf(mesh);
    const floor = RECESS_BASE.heightMm - RECESS_BASE.recessDepthMm;
    const tap: Vec3 = [0.2, -0.1, floor];
    const patch = resolvePatch(mesh, tree, { file: 0, strokes: [{ tap }] });
    // Every floor triangle whose surface lies within reach, and no other.
    const expected: number[] = [];
    for (let t = 0; t < mesh.indices.length / 3; t++) {
      const g = centroid(mesh, t);
      if (g[2] === floor && tree.distanceSquaredTo(t, ...tap) <= TAP_REACH_MM ** 2) {
        expected.push(t);
      }
    }
    expect([...patch.triangles]).toEqual(expected);
    expect(plain(patch.normal)).toEqual([0, 0, 1]);
    expect(patch.flatness).toBe(1);
    expect(patch.areaMm2).toBeGreaterThan(Math.PI * TAP_REACH_MM ** 2 * 0.8);
  });

  it('takes a disc of the reach on a plate larger than it, centred on the tap', () => {
    const mesh = welded(generatePlate(20, 2, 0.25, () => false));
    const tree = treeOf(mesh);
    const tap: Vec3 = [1.3, -0.7, 2];
    const patch = resolvePatch(mesh, tree, { file: 3, strokes: [{ tap }] });
    expect(patch.file).toBe(3);
    expect(Math.hypot(patch.centre[0] - tap[0], patch.centre[1] - tap[1])).toBeLessThan(0.1);
    expect(patch.centre[2]).toBe(2);
    for (const t of patch.triangles)
      expect(tree.distanceSquaredTo(t, ...tap)).toBeLessThanOrEqual(TAP_REACH_MM ** 2);
    expect(patch.areaMm2).toBeGreaterThan(Math.PI * TAP_REACH_MM ** 2 * 0.9);
    expect(patch.areaMm2).toBeLessThan(Math.PI * (TAP_REACH_MM + 0.5) ** 2);
  });

  it('takes a curved surface around the tap, nearly flat and centred near it', () => {
    const mesh = welded(generateBumpySheet(200));
    // A crest of the sheet: sin(0.9 x) = 1 at x = π / 1.8, cos(0.7 y) = 1 at y = 0... on a vertex column.
    const tap: Vec3 = [1.75, 10 * (50 / 200), 0];
    tap[2] = 2 * Math.sin(tap[0] * 0.9) * Math.cos(tap[1] * 0.7) + 3;
    const patch = resolvePatch(mesh, treeOf(mesh), { file: 0, strokes: [{ tap }] });
    expect(patch.triangles.length).toBeGreaterThan(20);
    expect(patch.flatness).toBeGreaterThan(0.9);
    expect(distance(patch.centre, tap)).toBeLessThan(0.5);
  });

  it('adds a second tap, and resolves the same strokes to the same triangles every time', () => {
    const mesh = welded(generatePlate(20, 2, 0.25, () => false));
    const one = resolvePatch(mesh, treeOf(mesh), { file: 0, strokes: [{ tap: [-5, 0, 2] }] });
    const two = resolvePatch(mesh, treeOf(mesh), {
      file: 0,
      strokes: [{ tap: [-5, 0, 2] }, { tap: [5, 0, 2] }],
    });
    const again = resolvePatch(mesh, treeOf(mesh), {
      file: 0,
      strokes: [{ tap: [-5, 0, 2] }, { tap: [5, 0, 2] }],
    });
    expect(two.areaMm2).toBeCloseTo(2 * one.areaMm2, 6);
    expect([...two.triangles]).toEqual(expect.arrayContaining([...one.triangles]));
    expect([...again.triangles]).toEqual([...two.triangles]);
    expect(again.centre).toEqual(two.centre);
  });

  it('brushes the triangles in its radius and not the far side of a 1 mm wall; erases them again', () => {
    const mesh = welded(generatePlate(20, 1, 0.25, () => false));
    const tree = treeOf(mesh);
    const brushed = resolvePatch(mesh, tree, {
      file: 0,
      strokes: [{ brush: [0, 0, 1], radiusMm: 2 }],
    });
    expect(brushed.triangles.length).toBeGreaterThan(0);
    for (const t of brushed.triangles) {
      const g = centroid(mesh, t);
      expect(g[2]).toBe(1);
      expect(tree.distanceSquaredTo(t, 0, 0, 1)).toBeLessThanOrEqual(4);
    }
    expect(plain(brushed.normal)).toEqual([0, 0, 1]);
    const erased = resolvePatch(mesh, tree, {
      file: 0,
      strokes: [
        { brush: [0, 0, 1], radiusMm: 2 },
        { erase: [1, 0, 1], radiusMm: 1 },
      ],
    });
    expect(erased.areaMm2).toBeLessThan(brushed.areaMm2);
    for (const t of erased.triangles) expect(tree.distanceSquaredTo(t, 1, 0, 1)).toBeGreaterThan(1);
  });

  it('brushes, erases, and taps coarse flat faces made of large triangles without dead spots', () => {
    // Two coplanar 20 mm x 20 mm top triangles (z = 2) and an opposite bottom face (z = 0, 2 mm away).
    // Each top triangle's centroid is > 6 mm from the corners, far beyond a 1 mm brush or 3 mm tap.
    const positions = new Float32Array([
      // top face (+z)
      0, 0, 2, 20, 0, 2, 20, 20, 2, 0, 20, 2,
      // bottom face (-z)
      0, 0, 0, 20, 0, 0, 20, 20, 0, 0, 20, 0,
    ]);
    const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6]);
    const mesh: IndexedMesh = { positions, indices };
    const tree = treeOf(mesh);

    // Brushing near a corner with a 1 mm radius paints triangle 0 and skips the bottom face.
    const cornerBrush = resolvePatch(mesh, tree, {
      file: 0,
      strokes: [{ brush: [19, 1, 2], radiusMm: 1 }],
    });
    expect([...cornerBrush.triangles]).toEqual([0]);

    // Brushing near the shared diagonal paints both large top triangles.
    const edgeBrush = resolvePatch(mesh, tree, {
      file: 0,
      strokes: [{ brush: [10, 10, 2], radiusMm: 1 }],
    });
    expect([...edgeBrush.triangles]).toEqual([0, 1]);

    // Erasing far from triangle 0's centroid still removes triangle 0.
    const afterErase = resolvePatch(mesh, tree, {
      file: 0,
      strokes: [
        { brush: [10, 10, 2], radiusMm: 1 },
        { erase: [19, 1, 2], radiusMm: 1 },
      ],
    });
    expect([...afterErase.triangles]).toEqual([1]);

    // Tapping near the shared edge takes both large top triangles.
    const tapped = resolvePatch(mesh, tree, {
      file: 0,
      strokes: [{ tap: [10, 10, 2] }],
    });
    expect([...tapped.triangles]).toEqual([0, 1]);

    // strokesCovering reproduces every triangle in a patch of large triangles.
    const covered = resolvePatch(mesh, tree, {
      file: 0,
      strokes: strokesCovering(mesh, tree, tapped),
    });
    expect([...covered.triangles]).toEqual([0, 1]);
  });

  it('selects an entire 120 × 80 mm flat face with { flat } while excluding walls, pegs, and recesses', () => {
    const xs = [-60, -30, -10, 10, 20, 60];
    const ys = [-40, -20, 0, 10, 20, 40];
    const tris: number[] = [];
    const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3): void => {
      tris.push(...a, ...b, ...c, ...a, ...c, ...d);
    };
    for (let ix = 0; ix < xs.length - 1; ix++) {
      for (let iy = 0; iy < ys.length - 1; iy++) {
        const x0 = xs[ix]!;
        const x1 = xs[ix + 1]!;
        const y0 = ys[iy]!;
        const y1 = ys[iy + 1]!;
        const isPeg = x0 === 10 && x1 === 20 && y0 === 10 && y1 === 20;
        const isRecess = x0 === -30 && x1 === -10 && y0 === -20 && y1 === 0;
        if (isPeg) {
          quad([x0, y0, 16], [x1, y0, 16], [x1, y1, 16], [x0, y1, 16]);
          quad([x0, y0, 10], [x1, y0, 10], [x1, y0, 16], [x0, y0, 16]);
          quad([x1, y0, 10], [x1, y1, 10], [x1, y1, 16], [x1, y0, 16]);
          quad([x1, y1, 10], [x0, y1, 10], [x0, y1, 16], [x1, y1, 16]);
          quad([x0, y1, 10], [x0, y0, 10], [x0, y0, 16], [x0, y1, 16]);
        } else if (isRecess) {
          quad([x0, y0, 4], [x1, y0, 4], [x1, y1, 4], [x0, y1, 4]);
          quad([x0, y0, 10], [x0, y0, 4], [x1, y0, 4], [x1, y0, 10]);
          quad([x1, y0, 10], [x1, y0, 4], [x1, y1, 4], [x1, y1, 10]);
          quad([x1, y1, 10], [x1, y1, 4], [x0, y1, 4], [x0, y1, 10]);
          quad([x0, y1, 10], [x0, y1, 4], [x0, y0, 4], [x0, y0, 10]);
        } else {
          quad([x0, y0, 10], [x1, y0, 10], [x1, y1, 10], [x0, y1, 10]);
        }
      }
    }
    // Outer side walls along the grid border and bottom face at z = 0.
    for (let ix = 0; ix < xs.length - 1; ix++) {
      quad([xs[ix]!, -40, 0], [xs[ix + 1]!, -40, 0], [xs[ix + 1]!, -40, 10], [xs[ix]!, -40, 10]);
      quad([xs[ix + 1]!, 40, 0], [xs[ix]!, 40, 0], [xs[ix]!, 40, 10], [xs[ix + 1]!, 40, 10]);
    }
    for (let iy = 0; iy < ys.length - 1; iy++) {
      quad([60, ys[iy]!, 0], [60, ys[iy + 1]!, 0], [60, ys[iy + 1]!, 10], [60, ys[iy]!, 10]);
      quad([-60, ys[iy + 1]!, 0], [-60, ys[iy]!, 0], [-60, ys[iy]!, 10], [-60, ys[iy + 1]!, 10]);
    }
    quad([-60, 40, 0], [60, 40, 0], [60, -40, 0], [-60, -40, 0]);

    const mesh = welded(new Float32Array(tris));
    const tree = treeOf(mesh);
    const patch = resolvePatch(mesh, tree, { file: 0, strokes: [{ flat: [40, -25, 10] }] });

    expect(patch.areaMm2).toBeCloseTo(120 * 80 - 10 * 10 - 20 * 20, 4);
    expect(plain(patch.normal)).toEqual([0, 0, 1]);
    expect(patch.flatness).toBeCloseTo(1, 6);
    for (const t of patch.triangles) {
      for (let k = 0; k < 3; k++) {
        const z = mesh.positions[mesh.indices[t * 3 + k]! * 3 + 2]!;
        expect(z).toBe(10);
      }
    }
  });

  it(`ignores strokes after the first ${MAX_STROKES}`, () => {
    const mesh = welded(generatePlate(20, 2, 0.5, () => false));
    const strokes: Stroke[] = Array.from({ length: MAX_STROKES }, () => ({
      tap: [-5, 0, 2] as Vec3,
    }));
    const kept = resolvePatch(mesh, treeOf(mesh), { file: 0, strokes });
    const more = resolvePatch(mesh, treeOf(mesh), {
      file: 0,
      strokes: [...strokes, { tap: [5, 0, 2] }],
    });
    expect([...more.triangles]).toEqual([...kept.triangles]);
  });

  it('resolves no strokes, or a mesh without triangles, to an empty patch', () => {
    const empty = { positions: new Float32Array(0), indices: new Uint32Array(0) };
    const patch = resolvePatch(empty, treeOf(empty), { file: 0, strokes: [{ tap: [0, 0, 0] }] });
    expect(patch.triangles.length).toBe(0);
    expect(patch.areaMm2).toBe(0);
  });
});

describe('createPatchCache', () => {
  it('resolves appended strokes incrementally, bounds size, and clears on dispose', () => {
    const mesh = welded(generatePlate(20, 2, 0.25, () => false));
    const tree = new TriangleBvh(mesh);
    const cache = createPatchCache([mesh], () => tree, 3);

    const s1: Stroke = { brush: [-4, 0, 2], radiusMm: 2 };
    const s2: Stroke = { brush: [2, 0, 2], radiusMm: 2 };
    const s3: Stroke = { erase: [-4, 0, 2], radiusMm: 1 };

    const p1 = cache.resolve({ file: 0, strokes: [s1] });
    const p2 = cache.resolve({ file: 0, strokes: [s1, s2] });
    const p3 = cache.resolve({ file: 0, strokes: [s1, s2, s3] });
    const exact = resolvePatch(mesh, tree, { file: 0, strokes: [s1, s2, s3] });

    expect([...p3.triangles]).toEqual([...exact.triangles]);
    expect(p3.areaMm2).toBe(exact.areaMm2);
    expect(p3.centre).toEqual(exact.centre);
    expect(p3.normal).toEqual(exact.normal);
    expect(p3.flatness).toBe(exact.flatness);
    expect(p2.areaMm2).toBeGreaterThan(p1.areaMm2);
    expect(cache.size()).toBe(3);

    // Adding two more distinct entries respects maxEntries = 3.
    cache.resolve({ file: 0, strokes: [{ tap: [6, 0, 2] }] });
    cache.resolve({ file: 0, strokes: [{ tap: [-6, 0, 2] }] });
    expect(cache.size()).toBe(3);

    cache.clear();
    expect(cache.size()).toBe(0);
  });
});
