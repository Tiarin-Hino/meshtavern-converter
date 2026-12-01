---
title: Flat-face selection, brush sizing, and bounded incremental patch caching
date: 2026-11-30
phase: 2
issues: [202]
prs: []
topics: [placement, performance, ui]
---

## What we did

Large multi-part models with flat slicer cuts now mark reliably without stalling or losing pointer control. A new **Flat face** toggle (`#meet-flat`) selects an entire coplanar cut plane in one tap while stopping at side walls, alignment pegs, and recessed holes. Brush and erase strokes now expose a **Brush size** slider (`#meet-brush-size`) scaled to the model's size, the per-patch stroke cap increased from 400 to 2000 with an explicit user-facing notice when reached, and patch resolution uses a bounded incremental cache instead of replaying every stroke from scratch on every drag frame.

## Why

Following #200 / PR #201 (which fixed `TriangleBvh.within` and tap reach to test triangle surface distance instead of centroids), large flat-sliced multi-part models still hit four usability and stability failures during marking (issue #202):

1. Painting a 100+ mm flat cut face with a fixed 1 mm brush or 3 mm tap was tedious and risked spilling onto alignment keys or recesses.
2. `MAX_STROKES = 400` silently dropped further dabs with no warning, making the brush appear to freeze mid-drag.
3. `patchOf` in `src/lib/pipeline/run.ts` keyed an unbounded `Map` by `JSON.stringify(pick.strokes)`. Each brush frame missed the cache, replayed every prior stroke through the BVH (`O(N²)` across a drag), and retained every intermediate `Uint32Array` until the conversion finished.
4. Releasing a mouse button outside the canvas or losing window focus left stale pointer IDs in `this.pointers` in `src/lib/questions/mount.ts`, locking out subsequent taps and brush drags.

## How

- **Flat-face flood (`src/lib/pipeline/marks.ts`):** Added `{ flat: Vec3 }` to `Stroke` and `flatFaceTriangles()`, reusing a shared `walkSharedEdges()` helper with `tapTriangles()`. Starting from the nearest triangle, it walks across shared edges with no radius cap while neighbour normals stay within `FLAT_FACE_ANGLE_DEG = 8°` of the seed normal and all three vertices stay within `FLAT_FACE_PLANE_MM = 0.25 mm` of the seed plane.
- **Bounded incremental cache (`createPatchCache`):** Replaced the `JSON.stringify` map in `run.ts` with a 32-entry LRU cache that compares stroke prefixes by value/reference and clones the cached triangle `Set` to apply only newly appended strokes, cleared in a `finally` block when `askMeeting()` exits.
- **Stroke limit notice:** Raised `MAX_STROKES` to `2000` and made `addStroke()` return `'stroke-limit'`, surfaced in `describePairs()` (`src/lib/questions/copy.ts`).
- **Scaled brush slider & pointer cleanup (`src/lib/questions/mount.ts`):** Added `#meet-flat` (mutually exclusive with Brush/Erase) and `#meet-brush-size` (default 1 mm up to 50 mm across, scaling up to 20 mm on larger models, max 10–40 mm). Added `setPointerCapture`, `lostpointercapture`, `window` `blur`, released-button checks in `pointermove`, and clearing queued brush dabs when switching to the `fitted` stage.

## Problems and how we solved them

- **The proposal's cover followed the stroke cap:** `strokesCovering` sized its dabs from `COVER_SHARE * MAX_STROKES`, so raising the cap to 2,000 would have made an edited proposal about 800 dabs instead of 160, up to 2.2 times narrower. The review caught it; the cover now has its own `COVER_STROKES = 400`, the old cap, and a proposal made editable is the same strokes as before.
- **Named sizes for the brush slider:** the review asked for the thresholds as constants beside `BRUSH_RADIUS_MM` (`BRUSH_MIN_MM`, `BRUSH_STEP_MM`, `BRUSH_MAX_MM`, `BRUSH_SCALE_ABOVE_MM`, `BRUSH_ACROSS_PER_MM`, `BRUSH_DEFAULT_MAX_MM`, `BRUSH_MAX_SHARE`, `BRUSH_MAX_CAP_MM`); `brushScaleFor` is exported from `mount.ts` (not the entry) and unit-tested, and `window.__mt` forwards `flat`, `radiusMm`, `setFlatFace` and `setBrushRadius` for a case in `e2e/meet.spec.ts` that also releases a brush drag outside the canvas and then taps.
- **Already-merged surface-distance fix:** Rebasing onto `origin/main` showed `f5ccd40` (#201) had just landed `TriangleBvh.within` surface-distance checking, so we built directly on it without duplicating `withinSurface`.

## Numbers

- Verified in unit and pipeline tests (`npm run check` on Development PC, Node `v20.19.2`), including a synthetic 120 × 80 mm flat face with both a raised alignment peg and a recessed pocket (`9100 mm²` selected cleanly with `flatness = 1`) and `createPatchCache` incremental prefix parity + 3-entry eviction bound.
- End-to-end Playwright tests (`e2e/meet.spec.ts`, `e2e/parts.spec.ts`) are deferred to the CI runner per project policy.

## Still open

- Follow-up issues filed in `meshtavern-converter`: #203 (mirrored flat-slice auto-detection and spin/slide lock), #204 (sequential 1-by-1 multi-part assembly), and #205 (free movement and finer rotation tweaks at the fit stage).
- Bump the `meshtavern-converter` pin in `vtt` once these fixes land.

## Story angle

Why painting a 120 mm flat terrain slice felt broken — and how incremental stroke caching, pointer capture, and a one-tap coplanar flood turned a multi-minute chore into one click.
