# Design: Free movement and finer rotation tweaks at the meeting fit stage (#205)

Status: design note, 2026-12-01 · Issue: #205 (depends on #204) · Updates `docs/design/patches-where-parts-meet.md` §3.1, §3.3, §7.2, and §15 decision 4.

## 1. Problem

At the `fitted` stage of a meet question (`about: 'parts'` or `about: 'base'`), the only adjustment controls are Raise/Lower by 0.5 mm along the patch normal (`liftMm`) and Turn by ±15° around the patch normal (`turnDeg`). When a marked fit or automatic placement is slightly off due to asymmetric contact patches, organic cut surfaces, or minor alignment error, the user needs:

- A 3D Move/Rotate gizmo (`TransformControls`) directly on the part being placed, toggleable between Move, Rotate, and Off, and between cut-plane axes and world axes.
- Finer step buttons (`0.1 / 0.5 / 2 mm` for Raise/Lower and in-plane slide, `1° / 5° / 15°` for Turn) and a one-click Reset to fit.
- Full persistence of free translation and rotation tweaks in `Meeting` and `UpChoices` so re-converting with saved choices (and `.mtpaint` paint files) reproduces the placement bit for bit.

## 2. Data shapes

### 2.1 `Meeting`, `PartResult`, `Placement` (`marks.ts`, `assemble.ts`, `place.ts`)

```ts
export interface Meeting {
  pairs: PatchPair[];
  /** Along the mean normal of the `on` patches, positive away from the surface. */
  liftMm?: number;
  /** About that normal through the centre of the `on` patches, degrees. */
  turnDeg?: number;
  /** Free 3D translation delta in target coordinates, mm (#205). */
  moveMm?: Vec3;
  /** Free 3D rotation delta about the moved pivot, target coordinates, unit quaternion (#205). */
  rotate?: Rotation;
  /** `keep`: the part is never turned. `free`: it is turned to fit. Left out: the least change that fits. */
  turn?: 'keep' | 'free';
}
```

- `PlacementOptions` gains `rotate?: Rotation` (for free 3D rotation on automatic base placements alongside `moveMm?: [number, number]`, `liftMm?: number`, `turnDeg?: number`).
- `PartResult['joint']` and `Placement['marks']` gain optional `moveMm?: Vec3` and `rotate?: Rotation`, recorded only when non-zero / non-identity.
- `MeetState['automatic']` holds `{ moveMm: [number, number]; liftMm: number; turnDeg: number; rotate?: Rotation; nudged: boolean }`.

### 2.2 `FitFrame` and `MeetAction` (`ask.ts`, `marks.ts`)

```ts
/**
 * Frame of reference for the 3D gizmo and in-plane slide controls at the `fitted` stage (#205).
 * Expressed in the `shown` scene coordinates so the view needs no transform math.
 */
export interface FitFrame {
  /** File indices that move together (the part being attached, or all figure parts over a base). */
  files: number[];
  /** Pivot in `shown` scene coordinates (moved fit pivot). */
  pivot: Vec3;
  /** Unit normal in `shown` coordinates (cut-plane Y / Raise axis). */
  normal: Vec3;
  /** In-plane unit axis in `shown` coordinates (cut-plane X, `u × normal = v`). */
  u: Vec3;
  /** In-plane unit axis in `shown` coordinates (cut-plane Z). */
  v: Vec3;
  /** True when any lift, turn, moveMm, or rotate tweak is currently active. */
  tweaked: boolean;
}
```

- `MeetQuestion` gains `fitFrame?: FitFrame | null` (populated at `stage === 'fitted'` when an adjustable part or base placement is shown; `null` otherwise).
- `MeetAction` (`do: 'nudge'`) gains `moveMm?: Vec3`, `rotate?: Rotation`, and `reset?: boolean` (delta in `shown` coordinates; worker transforms into the target frame using `sceneRotation` and `fitAxis`).
- `MarkingAction` (`do: 'nudge'`) gains `moveMm?: Vec3`, `rotate?: Rotation`, `reset?: boolean`, and `axis?: Vec3` (target-frame patch normal for folding `turnDeg` into `rotate` cleanly).

## 3. Coordinate frames and exact group action

1. **Cut-plane basis (`cutPlaneBasis(normal)` in `fit.ts`):**
   Given a unit normal `n` (falling back to `[0, 1, 0]` if degenerate):
   - Choose `ref = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1]`.
   - `u = normalise(cross(n, ref))`, `v = normalise(cross(u, n))`.
   - `(u, n, v)` is right-handed orthonormal (`u × n = v`, determinant `+1`). For `n = [0, 1, 0]`, `u = [1, 0, 0]` and `v = [0, 0, 1]`. For vertical cut faces, `u` is horizontal and `v` points upward.
2. **Exact group action (`nudged()` in `fit.ts`):**
   With `W = fromAxisAngle(axis, turnDeg)`, `Q = rotate ?? IDENTITY`, `R_nudge = Q · W`, `shift = liftMm * axis + moveMm`, and `movedPivot = pivot + shift`:
   - `rotation = R_nudge · fitted.rotation`
   - `translation = R_nudge · (fitted.translation - pivot) + pivot + shift`
     Left-multiplying a gizmo drag rotation `ΔQ` about `movedPivot` and adding `Δt` equals composing `ΔQ` onto `R_nudge` and adding `Δt` onto `shift`, so live 60 fps `TransformControls` dragging in the scene matches worker recomputation with zero drift.
3. **Folding `turnDeg` and `rotate` (`applyMeetAction` in `marks.ts`):**
   - Applying `rotate` folds any existing `turnDeg` via `fromAxisAngle(axis, turnDeg)` first, left-multiplies `action.rotate`, normalises, and zeroes `turnDeg` (deleting `rotate` if identity).
   - Applying `turnDeg` when `rotate` is already set left-multiplies `fromAxisAngle(axis, turnDeg)` onto `rotate` (if `axis` is provided); otherwise it accumulates `turnDeg`.
   - `reset: true` clears `liftMm`, `turnDeg`, `moveMm`, and `rotate` while preserving `turn` (`'keep' | 'free'`).
4. **Scene vs target frame (`run.ts`):**
   At `about: 'parts'`, the scene stands by `up` (`standShown`), so the worker maps `action.moveMm` by `apply(invert(up), moveMm)` and `action.rotate` by `invert(up) · rotate · up` before passing to `applyMeetAction`, and maps the resulting `axis` and `pivot` forward (`apply(up, pivot) + shift`) into `FitFrame`. At `about: 'base'`, target and scene frames share orientation (`IDENTITY`).

## 4. Question view UI (`#meet-final`)

At `stage === 'fitted'` when `meet.adjust` is visible:

- **Gizmo row:** `#meet-gizmo-mode` segmented toggle (`Off` / `Move` / `Rotate`, default `Move`) and `#meet-gizmo-space` segmented toggle (`Cut plane` / `World`, default `Cut plane`, hidden when `Off`).
- **Move controls:** `#meet-move-step` segmented selector (`0.1 mm` / `0.5 mm` / `2 mm`, default `0.5 mm`), Raise / Lower along `fitFrame.normal`, and in-plane Slide buttons along `±u` (`Left` / `Right`) and `±v` (`Back` / `Forward`).
- **Turn controls:** `#meet-turn-step` segmented selector (`1°` / `5°` / `15°`, default `15°`), Turn `−` / `+` buttons, `#meet-tilt` (`Let it tilt to fit` / `Keep it upright`), and `#meet-reset-fit` (`Reset to fit`, disabled unless `fitFrame.tweaked` is true).
- **3D `TransformControls` (`QuestionScene.setFitGizmo`):**
  - Attached to a `tweakGroup` at `fitFrame.pivot` oriented to `(u, normal, v)` in `holder` space.
  - Mutually exclusive with `setTurnGizmo` so only one `TransformControls` is ever bound to the canvas.
  - Live `objectChange` updates only the moving `QuestionFile` transforms at 60 fps without worker round-trips; `dragging-changed` false commits the net delta once to the worker and re-enables `OrbitControls`.

## 5. Build order and verification

1. `fit.ts`, `marks.ts`, `assemble.ts`, `place.ts`, `ask.ts`, `run.ts`, `index.ts` — verified by unit tests in `fit.test.ts`, `marks.test.ts`, `assemble.test.ts`, `place.test.ts`, `run.test.ts`, `paint-file.test.ts`, `index.test.ts`, and `baseline.test.ts`.
2. `scripts/lib/icons.mjs`, `src/lib/questions/{scene,copy,mount,icons}.ts`, `src/lib/questions.css`, `src/lib/questions.ts`, `src/page/main.ts` — verified by `copy.test.ts`, `index.test.ts`, `check:colours`, and `npm run docker:check`.
3. `e2e/meet.spec.ts` and `e2e/parts.spec.ts` + `verify-3d` screenshots under `docs/design/fit-stage-tweaks/` — verified by `npm run docker:e2e`.
4. Documentation (`docs/design/patches-where-parts-meet.md`, `docs/design/questions-view.md`, `CLAUDE.md`) and journal entry (`docs/journal/2026-12-01-fit-stage-tweaks.md`).
