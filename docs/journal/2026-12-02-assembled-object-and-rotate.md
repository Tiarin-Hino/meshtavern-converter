# Single-object assembled marking and assembled-group rotation (#212)

Date: 2026-12-02 · Issue: #212 · Design note: [assembled-object-and-rotate](../design/assembled-object-and-rotate.md)

## What was done

1. **Treated already-assembled parts as a single target object (`bvh.ts`, `marks.ts`, `assemble.ts`, `ask.ts`, `worker/handle.ts`, `run.ts`):**
   - Removed the `'one-part'` block between files in `context.step.assembled` so different pairs can target different already-connected parts (e.g. Pair 1 on half A, Pair 2 on half B).
   - Added `TriangleBvh.withinBox` (`bvh.ts`), `Stroke.file`, `SEAM_BRIDGE_MM = 0.5`, `resolveAssembledPatch`, and `createAssembledPatchCache` (`marks.ts`) so `flat`, `tap`, `brush`, and `erase` strokes bridge touching coplanar seams across `assembled` files without jumping across gaps, and multi-file brush drags record strokes seamlessly across `assembled`.
   - Added `PartJoint.ontoFiles` (`marks.ts`), `jointDependencies`, and `mergedMultiPatchOutline` (`assemble.ts`) to weld multi-file `on` patches with 1-ring adjacent walls (0.05 mm grid) for combined flat-cut boundary matching, and added `ShownPatch.parts` (`ask.ts`, `worker/handle.ts`, `mount.ts`) so highlights and `"Assembled"` chip labels reflect multi-file patches.
2. **Added assembled-group rotation during `parts` assembly (`ask.ts`, `run.ts`, `assemble.ts`, `questions/{scene,copy,mount}.ts`, `page/main.ts`):**
   - Added `MeetAction` `orient-assembled` and `PartsOptions.rotation` (`askParts` preserves `up` / `upChosen`, keeps `next` unrotated beside `assembled`'s rotated bounding box on `forPrint` kits at `pairs`, preserves `stage: 'fitted'` when rotating at `fitted`, and propagates `PartsOptions.rotation` into `figureChoice` / `effectiveOrientation` so conversions with `ask.up: false` and `UpChoices` / `.mtpaint` replays retain the exact orientation).
   - The group's turn is one record with the figure's orientation: when the up question after the parts answers otherwise (reset to the detection, or another axis), `parts.rotation` is dropped from the choices, so a replay stands the mini as confirmed (review of PR #213; `run.test.ts`).
   - Added `#meet-orient` (Pitch / Roll / Turn ±90°, Reset, `Rotate by hand` 3D gizmo) and combined `"Assembled"` Look-at framing (`QuestionScene.focusFiles` / `centerOfFiles`) to `mountQuestions`, and exposed `rotateAssembled`, `resetAssembledOrientation`, and `setOrientGizmo` on `window.__mt`.

A changed path: `marksOf` writes `ontoFiles` (every file put together so far) on every marked joint from the third part on, so marked figures of three or more parts now resolve through `jointTransform`'s multi-file path (anchor-frame summaries, seam bridging) even when the marks touch one file. Two-part figures and unmarked joints keep the old path, bit for bit.

## How it was verified

- Unit tests in `bvh.test.ts`, `marks.test.ts`, `assemble.test.ts`, `run.test.ts`, `paint-file.test.ts`, `handle.test.ts`, and `copy.test.ts` (including split-base arch attachment across 2 halves, cross-seam flat-cut peg/recess snap, seam bridging vs gap isolation, `orient-assembled` across `pairs`/`fitted`/`ask.up: false`/replay, and `ShownPatch.parts` buffer transfer).
- E2E coverage added to `e2e/parts.spec.ts` (runs on CI; not executed locally per PC rules).
- `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `check:colours`, `build`) passed in the worktree (CPU/RAM: development PC, Node 20.19.2).
