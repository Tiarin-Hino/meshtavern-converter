# Design: Sequential one-by-one multi-part assembly (#204)

Status: design note, 2026-12-01 · Issue: #204 (depends on #203) · Updates `docs/design/patches-where-parts-meet.md` §15 decision 9 for multi-part figures of 3–6 figure files.

## 1. Problem

When a multi-part figure has three or more parts, the `parts` meet question previously placed every part in the scene at once (`pairs` stage) and fitted all joints in one step (`fitted` stage). With several large or flat-sliced pieces, showing every part and every seam simultaneously clutters the viewport, hides interior contact surfaces behind neighbouring pieces, and forces the user to verify every joint at once before advancing.

## 2. Sequential 1-by-1 assembly flow

The `parts` question becomes a sequence of $N - 1$ attachment steps (for $N$ figure files, $N \ge 2$):

1. **Anchor part (`assembled = [anchor]`):**
   - Starts at `figureFiles[0]` (the bulkiest figure file, or `PartsOptions.anchor` when replaying saved choices).
   - On step 1 (`assembled.length === 1`), the user may switch the starting anchor to any figure part via `select-start`, which re-roots proposals and `up` orientation at the chosen anchor.
2. **Next part (`next`):**
   - Defaults to the first remaining part with an existing initial joint or proposal onto `assembled`, else the first remaining part in file order.
   - Whenever more than one part remains, the user may pick which remaining part comes next via `select-part`.
3. **Scene visibility (focused pairs & fitted stages):**
   - At `pairs`: shows **only** the rigidly joined `assembled` group plus the single `next` part (pulled apart or in place; for print-plate kits, `next` is laid beside `assembled`'s bounding box). Waiting parts are omitted from the 3D scene and listed as `waiting` in `#meet-parts`.
   - At `fitted`: fits and shows **only** `[...assembled, next]`, letting the user inspect and nudge that single seam cleanly. When `inPlace && !marked && !proposedFlat`, `fitted` is skipped just as before (§15 Q5).
4. **Commit & step back:**
   - Confirming at `fitted` (or at `pairs` when `fitted` is skipped) commits `next` and its joint (if marked or proposed flat-cut) into `assembled`.
   - When `remaining` becomes empty, the full figure is assembled in `figureFiles` order around `anchor` and the conversion moves on to the base / up question.
   - On step 2+, `prev-step` steps back to the previously committed part at its `pairs` stage with its saved draft restored.

For two figure files ($N = 2$), there is 1 step (`totalSteps = 1`), no part selectors are shown, and the user-visible flow matches the existing 2-part flow.

## 3. Data shapes

### 3.1 `PartsOptions` and `assembleFigure` (`src/lib/pipeline/assemble.ts`)

```ts
export interface PartsOptions {
  /** One joint per part that is not where its file puts it; a part without one stays where its file puts it. */
  joints: PartJoint[];
  /** Starting anchor part in `figureFiles`; left out, `figureFiles[0]` (the body). (#204) */
  anchor?: number;
}
```

`assembleFigure(meshes, figureFiles, joints, treeOf, anchor = figureFiles[0]!)` keeps `anchor` fixed at `HOLD` (`source: 'body'`) and resolves all other parts against `anchor` or against parts reachable from `anchor`, while still emitting the merged mesh and `PartResult[]` in `figureFiles` order so default `anchor = figureFiles[0]` is bit-identical to before.

### 3.2 `AssemblyProgress` and `MeetAction` (`src/lib/pipeline/ask.ts`)

```ts
export interface AssemblyProgress {
  /** Parts already joined together (`assembled[0]` is the starting anchor). */
  assembled: number[];
  /** The single part being attached in this step. */
  next: number;
  /** Parts not yet committed, including `next`, in file order. */
  remaining: number[];
  /** 1-based current step (`assembled.length`). */
  step: number;
  /** Total attachment steps (`figureFiles.length - 1`). */
  totalSteps: number;
  /** True when this step's proposal is a flat-cut match, so confirming at `pairs` always shows `fitted`. */
  proposedFlat?: boolean;
}
```

`MeetQuestion` gains `assembly?: AssemblyProgress;` (set whenever `about === 'parts'`).

`MeetAction` gains:

- `{ do: 'select-start'; part: number }` — step 1 only, changes `anchor` and re-roots proposals.
- `{ do: 'select-part'; part: number }` — switches `next` to another part in `remaining`.
- `{ do: 'prev-step' }` — steps back to the previously committed part at `pairs` with its saved draft.
- `{ do: 'orient-assembled'; rotation?: Rotation; reset?: boolean }` — rotates the already-assembled group (or resets to automatic orientation) and preserves the direction into `PartsOptions.rotation` and `OrientationOptions.rotation` (#212).

### 3.3 Per-step marking context (`src/lib/pipeline/marks.ts`)

`MeetContext` gains `step?: { assembled: readonly number[]; next: number };`.

When `step` is present:

- Every pair in the step has up to `MAX_PAIRS` (4) pairs for that one joint (`next` onto the assembled group).
- `file === next` goes on `of`; any `file` in `assembled` goes on `on` (different pairs and individual `flat`/`tap`/`brush`/`erase` strokes can target or span multiple files in `assembled`, #212); any waiting file not in `[...assembled, next]` returns `'missed'`.
- `marksOf` records `ontoFiles` when `assembled.length > 1`; `draftOf` filters an array of `PartJoint[]` down to the joint with `part === step.next` whose `onto`, `ontoFiles`, `on.file`, and `stroke.file` targets are all in `step.assembled`.
- `nudge` without `action.part` targets `step.next`.

## 4. Update to 2026-10-01 decision 9

In `docs/design/patches-where-parts-meet.md` §15 decision 9 (which showed all parts at once pulled apart or in a row): for figures with multiple parts, the `parts` stop now proceeds one part at a time, showing only the already-assembled group plus the next part to attach (either pulled apart / beside the assembled group's box or in place), with controls to choose the starting part on step 1, pick which remaining part comes next, or step back to the previous part.

## 5. Build order and verification

1. `assemble.ts` (`PartsOptions.anchor`, `assembleFigure` root parameter), `ask.ts` (`AssemblyProgress`, `MeetQuestion.assembly`, new `MeetAction` variants), `marks.ts` (`MeetContext.step`), and `index.ts` type export — verified by `assemble.test.ts` and `marks.test.ts`.
2. `run.ts` (sequential `askParts` loop, `anchorChoice`, `figureSourceOf`) and `scripts/lib/answer-up.mjs` (`selectStart` / `selectPart` handling) — verified by `run.test.ts`.
3. `src/lib/questions/` (`copy.ts`, `mount.ts`, `questions.css`, `questions.ts`) and `src/page/main.ts` hooks — verified by `copy.test.ts`, `index.test.ts`, `check:colours` and `build`; the view's step rules (`endsMeeting`, `lastQuestion` on a step before the last, `unplacedParts`, the Start with and Next part selects) by `e2e/parts.spec.ts`.
4. `e2e/parts.spec.ts` and visual verification (`verify-3d`) of sequential assembly screenshots.
5. `docs/design/patches-where-parts-meet.md`, `CLAUDE.md`, and `docs/journal/` entry.
