---
title: Mirrored flat-cut face matching and snapping (#203)
date: 2026-12-01
phase: 2
issues: [203, 210]
prs: [207]
topics: [pipeline, parts, flat-cut, matching]
---

# Mirrored flat-cut face matching and snapping (#203)

## What we did

We added `src/lib/pipeline/flat-cut.ts` and wired it into `fit.ts`, `assemble.ts`, `place.ts`, `run.ts`, and `src/lib/questions/mount.ts` so multi-part figures sliced along flat planes snap together automatically — both when manually marked with the Flat face tool (#202) and when auto-proposed across parts exported on separate print plates (`laidOutForPrint`). Previously, single-pair fitting left in-plane spin around the face normal unconstrained (`fromTo`), and print-plate kits received no joint proposals because their parts did not touch in world coordinates.

## Why

Split-for-print sculpts are typically cut along flat planes — often with alignment pegs and recesses — and laid flat on separate build plates, flipped or spun arbitrarily. Requiring the user to guess in-plane rotation or manually mark three pairs per cut defeated the workflow after #202 added single-click coplanar flat-face selection.

## How

1. **Planar face & 2D outline extraction (`flat-cut.ts`):** `extractPlanarFaces` segments boundary-bounded planar regions using crease angles and face-plane distances, keeping at most `MAX_PLANAR_FACES_PER_PART = 12` candidates (`area >= 25 mm^2`, boundary crease share `>= 0.8`). `outlineOfPatch` traces boundary loops on the cut plane `(u, v)` and classifies interior loops by vertex displacement normal to the plane into `peg`, `recess`, or `neutral` features.
2. **Mirrored 2D ICP + feature matching (`matchMirroredOutlines`):** Candidate `of` outlines are mirrored in 2D by `(x, y) -> (x, -y)`, the v axis (flipping `of.normal` onto `-on.normal`) and tested across 72 coarse in-plane angles (plus principal-axis angles), refining the best candidates with weighted ICP (giving interior peg/recess loops `FLAT_CUT_INNER_ICP_WEIGHT = 16`). Matches require peg-to-recess polarity compatibility and reject hermaphroditic peg-on-peg pairs.
3. **Fit integration (`fit.ts`, `assemble.ts`, `place.ts`, `run.ts`):** A single flat-cut pair (`onOutline` / `ofOutline`) locks all 6 DOF inside `fitMeeting` while still honouring `turn: 'keep'` and standing tolerances. In `proposedJoints`, after `contactPatches` places touching parts, Stage 2 runs a Prim maximum-rank spanning tree (`facePairRank` favours complex silhouettes with pegs/recesses over smooth rectangular print beds) for print-plate kits and seeds `{ flat }` strokes in `run.ts` so confirmed proposals assemble untouched and edits keep the flat-cut lock.

## Problems and how we solved them

- **Rotation-variant bounding-box diameter:** Our first implementation computed `diameterMm` from the 2D `(u, v)` AABB diagonal. Under 45° or 137° print-plate rotations, the AABB diagonal shifted by ~20%, tripping `FLAT_CUT_MIN_DIAMETER_RATIO = 0.88`. Switching to exact `maxPairwiseDiameter` over simplified outer vertices and OBB principal-axis fill in `silhouetteComplexity` made rejection and ranking rotation-invariant.
- **Test-suite CPU contention on the Development PC:** Running the entire Vitest suite concurrently occasionally pushed an unrelated `place.test.ts` fixture (`keeps the one that rests on the base better`) near its 5 s timeout, whereas running `place.test.ts` standalone passed cleanly in 2322 ms. Running the full check sequence with `npx vitest run --maxWorkers=4` avoided worker contention and passed all 67 test files (817 tests) cleanly.
- **Not bit-for-bit across engines:** `fit.ts` promised that only `+ - * /` and `sqrt` feed a coordinate. The matcher's seed angles use `atan2`, `cos` and `sin` and its ICP stops at a threshold, so a flat-cut placement (and a mini converted again from its `choices`) may differ in its last bits between JavaScript engines. We state the exception in `fit.ts`, `flat-cut.ts` and design note §2 instead of rewriting the seeds as `(c, s)` pairs: a few ulps of a placement are far below what anyone sees, and a paint file replays through reach and the closest triangle (#197), not exact bits. Same engine, same bits.
- **A dense cut face overflowed the call stack:** merging a face's islands with `allTris.push(...isl.triangles)` spread a whole island as call arguments, which throws a `RangeError` past roughly 65k (Safari) to 120k (Chrome) triangles; this runs on the welded full-detail files. It now appends in a loop, and `flat-cut.test.ts` extracts a 320,000-triangle flat face.
- **Proposal edits losing `{ flat }` identity:** Converting proposed patches into 400 brush dabs stripped `flat: true` on edit/nudge. Keeping `{ flat }` strokes in `proposalDraft` preserved the spin lock across edits and Undo.
- **Unbounded interior-loop matching hung a 4-part environment model (#210):** Real sculpted slabs with uneven textured faces produced up to 239 small interior boundary loops (`< 2 mm` dimples/pockets) in `outlineOfPatch`. With no loop cap and no angle deduplication, `matchMirroredOutlines` ran an $O(M^2 N^2)$ pairwise loop (up to $239 \times 238 \times 49 \times 48 \approx 1.34 \times 10^8$ iterations on a single face pair) and scored every angle, freezing the worker indefinitely during `Putting the parts together…` with no console or network output. **Fix:** `outlineOfPatch` and `matchMirroredOutlines` now keep at most `MAX_INNER_LOOPS = 12` interior loops (largest `|signedAreaMm2|` first), `matchMirroredOutlines` generates inner-feature seeds from at most `FLAT_CUT_MAX_SEED_FEATURES = 8` loops and deduplicates spin angles into `FLAT_CUT_SEED_DEDUP_DEG = 1°` bins (exact PCA/feature angles before the 72-angle grid), `extractPlanarFaces` caps checked candidate groups at `MAX_PLANAR_CANDIDATES = 48`, and `proposedJoints` caches `(onto, onIdx, part, ofIdx)` pair ranks across spanning-tree iterations.

## Dead ends

Trying to use `contactPatches` alone on print-plate kits required proximity in world space; synthetic proximity translation fails whenever plates are arbitrarily spun or flipped. Solving 2D mirrored shape registration directly on the cut plane avoided any world-space contact assumption.

## Numbers

- Machine: Development PC (Intel i7-11700F, NVIDIA RTX 3060, 64 GB RAM, Node `v20.19.2`).
- Targeted checks after Step 4: `prettier --check .`, `eslint .`, `tsc --noEmit`, `check:colours` (89 files), `vite build`, and 77/77 tests across `mount.test.ts` (3), `assemble.test.ts` (17), and `run.test.ts` (57) exited 0.
- Full check sequence (`format:check`, `lint`, `typecheck`, `npx vitest run --maxWorkers=4` — 67 test files, 817 tests, 266.6 s — `check:colours` across 89 files, and `npm run build` in 685 ms) exited 0; Playwright `npm run e2e` is deferred to the self-hosted CI runner.
- Follow-up hang fix (#210) on the Development PC (Intel i7-11700F, NVIDIA RTX 3060, 64 GB RAM, Node `v20.19.2`), 4-part environment model (13–44 MB per file, ~2.36M triangles total): before the fix, `proposedJoints` hung indefinitely in `matchMirroredOutlines` (239 × 49 inner loops); after the fix, `read + weld` took 2,089 ms, `extractPlanarFaces` took 3,170 ms across the 3 figure parts, `matchMirroredOutlines` across all pairs took 900 ms, `proposedJoints` took 4,615 ms, and `runPipeline` reached the first `askParts` question in 6,863 ms.

## Still open

- Multi-part kits with several symmetric circular cuts lacking off-center keys fall back cleanly to manual marking or follow-up rotation controls; future UI spin nudges can build directly on `matchMirroredOutlines`'s candidate list.
- Time of `extractPlanarFaces` and of the parts question against `QUESTION_BUDGET_MS` on a real kit (`large-creature/large-04`) or a generated 2M-triangle part, on the Development PC: not measured yet (the review fix ran in a CI container without the corpus).
- Browser e2e coverage for the parts-question print-plate flat-cut flow (`e2e/` on CI).

## Story angle

Print-split minis arrive lying flat like model sprues; matching their cut outlines and dowel pins in 2D lets the converter click split torsos, capes, and limbs straight back together on the screen without guesswork.
