# Design: Treat already-connected parts as a single object and allow rotating the assembled group (#212)

Status: design note, 2026-12-02 · Issue: #212 · Updates `docs/design/sequential-assembly.md` and `docs/design/patches-where-parts-meet.md` for multi-part figures of 3–6 figure files.

## 1. Problem

In sequential 1-by-1 multi-part assembly (`#204`):

1. **Multi-part assembled target (`one-part` lock & seam boundaries):** Once two or more parts are joined into `assembled`, they still behave as separate unconnected files for marking. A user attaching a third part (for instance, an arch spanning across a two-part split base) cannot place Pair 1 on file A and Pair 2 on file B (`addStroke` returns `'one-part'`), nor can a single `flat`, `tap`, `brush`, or `erase` stroke cross the seam between the already-connected parts.
2. **Rotating the assembled group:** There is no control to rotate the already-assembled group (e.g. stand up or turn a combined base) and keep that direction through the remaining assembly steps and into the final conversion (especially when `ask.up` is `false`, as in VTT).

## 2. Data shapes

### 2.1 `Stroke`, `PartJoint`, and `PartsOptions` (`marks.ts`, `assemble.ts`)

```ts
export type Stroke =
  | { tap: Vec3; file?: number }
  | { flat: Vec3; file?: number }
  | { brush: Vec3; radiusMm: number; file?: number }
  | { erase: Vec3; radiusMm: number; file?: number };

export interface PartJoint extends Meeting {
  part: number;
  onto: number;
  /** The files put together when the joint was marked (every marked joint from the third part on), so a replay bridges the same seams. */
  ontoFiles?: number[];
}

export interface PartsOptions {
  joints: PartJoint[];
  anchor?: number;
  /** Chosen rotation of the assembled figure in `parts` assembly (file -> scene). */
  rotation?: Rotation;
}
```

- When `assembled.length === 1`, `marksOf` omits `ontoFiles` and strokes omit `file`, keeping 2-part conversions bit-for-bit identical.
- `draftOf` validates that `joint.onto`, every entry in `joint.ontoFiles`, and every `pair.on.file` and `stroke.file` belong to `step.assembled`.

### 2.2 `ShownPatch`, `AssemblyProgress`, and `MeetAction` (`ask.ts`, `worker/handle.ts`)

- `ShownPatch` gains `parts?: { file: number; triangles: Uint32Array }[]` for additional assembled files spanned by a multi-file patch (`questionBuffers` in `worker/handle.ts` transfers each `triangles.buffer`).
- `AssemblyProgress` gains `assembledRotated?: boolean`.
- `MeetAction` gains `| { do: 'orient-assembled'; rotation?: Rotation; reset?: boolean }`.

## 3. Cross-seam patch resolution (`bvh.ts`, `marks.ts`, `assemble.ts`)

1. **`TriangleBvh.withinBox` (`bvh.ts`):** Iterative AABB query returning triangles whose 3 vertices' bounding boxes overlap the query box.
2. **`SEAM_BRIDGE_MM = 0.5` (`marks.ts`):**
   - `resolveAssembledPatch(files: ReadonlyMap<number, PlacedFile>, pick: PatchPick)` and `createAssembledPatchCache` resolve `pick` across all files in `assembled` using their current transforms into the anchor frame.
   - `flat`: runs `flatFaceFromSeed` on the seed file, then iteratively waves across boundary edges of newly added triangles to any other file in `files` within `SEAM_BRIDGE_MM` whose triangles are coplanar (`FLAT_FACE_ANGLE_DEG`, `FLAT_FACE_PLANE_MM`), running `flatFaceFromSeed` there. Non-touching coplanar pads remain unbridged.
   - `tap`: runs `tapTriangles` on the seed file and bridges across touching seams within `SEAM_BRIDGE_MM` while staying within `TAP_REACH_MM`, `TAP_CONE_DEG`, and `TAP_CREASE_DEG`.
   - `brush` / `erase`: projects the point (and surface normal for `brush`) via anchor frame into every file in `files` and applies `within(localPoint, radiusMm)`. `applyMeetAction` allows a single brush drag to cross seamlessly between files in `assembled`.
   - Summaries are computed in the anchor frame across all spanned triangles.
3. **Combined outline for single-pair flat-cut fit (`assemble.ts`):**
   - `jointDependencies(joint)` collects all referenced `on` files. When `deps.length === 1`, `jointTransform` uses the existing single-file path bit-for-bit.
   - When `deps.length > 1` and a single pair spans `>= 2` files in `on.byFile`, `mergedMultiPatchOutline` welds the selected patch triangles together with each file's 1-ring adjacent non-patch triangles (within `0.05 mm` via deterministic spatial grid) in the anchor frame and runs `outlineOfPatch`, cancelling internal seam edges while keeping perimeter and peg/recess wall heights intact.
   - `assembleFigure` resolves all `jointDependencies(joint)` before computing `jointTransform`, preserving cycle detection.

## 4. Rotating the assembled group (`run.ts`, `questions/scene.ts`, `questions/mount.ts`)

- In `askParts`, `defaultUp = upFor(anchor)`, `up = initialPartsRotation ?? defaultUp`, `upChosen = initialPartsRotation !== undefined`.
- `orient-assembled` updates `up` (`normaliseRotation(multiply(action.rotation, up))`, `upChosen = true`, or resets to `defaultUp`, `upChosen = false`) and preserves the current `stage` (`pairs` or `fitted`) and all marks/nudges via `askMeeting(..., from = answered.state)`.
- At `pairs` on print-plate kits (`forPrint`), `held.parts` (`assembled`) use `up` while `next` stays at `defaultUp`, placed to the right of `assembled`'s rotated bounding box on `y = 0` so rotating the assembled base never tumbles the unattached part. At `fitted`, the entire `[...assembled, next]` assembly is shown with `up`.
- Upon finishing `askParts`, `PartsOptions.rotation` is saved when `upChosen` is true and propagated into `figureChoice` (`OrientationOptions.rotation`), so both the converter (including `ask.up: false` as in VTT) and `UpChoices` / `.mtpaint` replays keep the exact direction.
- Question view (`#meet-orient` in `mount.ts`): Pitch / Roll / Turn ±90° buttons, Reset button, and `Rotate by hand` checkbox (using `QuestionScene.setFitGizmo` in `rotate` / `world` mode around `centerOfFiles`), visible at both `pairs` and `fitted` stages when `about === 'parts'`. Multi-file patches render highlights across all spanned files, show `"Assembled"` on pair chips, and offer one `"Assembled"` Look-at button (`focusFiles`) when `assembled.length > 1`.
