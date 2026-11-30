---
title: Test triangle surface distance when marking connection pairs
date: 2026-11-30
phase: 2
issues: [200]
prs: [201]
topics: [placement, ui]
---

## What we did

Brushing, erasing, and tapping to mark connection pairs now test whether a triangle's surface touches the brush or tap radius, instead of checking only whether the triangle's centroid is inside it. Coarse flat planar faces made of large triangles now paint smoothly without missing triangles or dead spots.

## Why

When joining multi-part STLs with large flat cut faces, a single triangle can span more than 10 mm across. Because the brush defaults to a 1 mm radius (`BRUSH_RADIUS_MM = 1`) and taps reach 3 mm (`TAP_REACH_MM = 3`), brushing across the middle of a large triangle or near its edges left its centroid outside the radius, so `TriangleBvh.within()` and `tapTriangles()` skipped the triangle completely and left jagged unpainted holes.

## How

- `TriangleBvh.within()` in `src/lib/pipeline/bvh.ts` now evaluates exact point-to-triangle squared distance via `tryTriangle` (reusing a single `SurfaceHit` scratch object per query, with zero per-triangle allocations) instead of triangle centroid distance. The bounding-box pruning (`boxDistanceSquared(node, x, y, z) > r2`) already held for every point on every descendant triangle.
- `tapTriangles()` in `src/lib/pipeline/marks.ts` now checks `tree.distanceSquaredTo(t, px, py, pz) <= reach2` instead of centroid distance when walking across shared edges.
- Updated `bvh.test.ts` and `marks.test.ts` to verify exact surface distance and added regression tests for brushing, erasing, tapping, and `strokesCovering` on 20 mm × 20 mm flat faces made of large triangles.

## Marks already saved

Marks are kept as strokes and resolved again on every conversion: `result.choices` (`parts`, `placement.marks`) in paint files (`convertOptionsOf`) and the PM's recorded placements in `scripts/corpus-placements.json`. Under the new rule the same strokes take every triangle a dab or a tap's reach touches, a superset of the old set, and the tap's surface normal (`surfaceAt`, also through `within`) may average a few more triangles. A patch's area, centre and normal can therefore move a little, and with them the fit: a paint file saved before this change on a mini with marked parts may convert to a slightly different placement, and its paint replay on parts that moved. A proposal confirmed untouched is not affected (it is the contact placement, not strokes); one made editable becomes covering dabs and is.

Not measured: the review session that applied this had no `corpus/`, so `npm run score-placements` and a before/after conversion of a marked corpus mini were not run. **Call for the PM** _(proposal)_: accept the change for saved marks (no old branch kept; marks are judged on what they look like when made, and the old rule is the bug), after `npm run score-placements` on the development PC shows the recorded placements still score as before or the change is judged small.

## Still open

- The mini painter (`src/lib/painting/`) paints in 1024 × 1024 UV texture space on the table level and is unaffected for brush strokes; per-vertex sampling for close/far levels (`paintAtVertices`) and centroid-based group/mask fills are unchanged.
- Bump the `meshtavern-converter` dependency pin in the MeshTavern VTT repo once this PR merges.

## Story angle

Why a 1 mm brush on a 20 mm flat triangle missed completely — and how one centroid check turned flat cut faces into Swiss cheese.
