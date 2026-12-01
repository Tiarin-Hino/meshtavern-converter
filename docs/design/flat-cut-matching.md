# Design: Mirrored flat-sliced cut face matching and snapping (#203)

Status: design note, 2026-12-01 · Issue: #203 (depends on #202) · Updates `docs/design/patches-where-parts-meet.md` for print-plate proposals and manual single-pair flat-face fitting.

## 1. Problem

Large terrain or environment models sliced flat into multiple parts (often with alignment pegs and recessed pockets, and exported flat on separate print plates) hit two limits in the meeting solver:

1. **Unconstrained spin & slide on a single flat pair.** When two flat faces are marked manually, `fitMeeting` (`src/lib/pipeline/fit.ts`) sees only a single `PatchSummary` pair (`centre`, `normal`, `areaMm2`, `flatness`) and uses `fromTo(of.normal, -on.normal)`, leaving rotation around the cut normal (spin) unconstrained and aligning only patch centroids.
2. **Skipped print-plate proposals.** `proposedJoints` (`src/lib/pipeline/assemble.ts`) only checks raw-coordinate proximity (`contactPatches`), and `askParts` (`src/lib/pipeline/run.ts`) skips proposals whenever `laidOutForPrint` detects parts centered on separate print plates.

## 2. Geometry & 3D-to-2D Mirrored Matching Math

For any planar patch with outward normal $n$ and origin $o$:

- Build a right-handed orthonormal basis $(u, v, n)$ with $u \times v = n$ (deterministic from $n$, choosing the coordinate axis least aligned with $n$ to cross with $n$).
- Any 3D point $p$ on the plane projects to 2D coordinates $(x, y) = ((p - o) \cdot u,\; (p - o) \cdot v)$.

When part `of` is rigidly rotated and translated onto part `on` so their planar faces meet face-to-face ($R\,n_{\text{of}} = -n_{\text{on}}$):

- A proper 3D rigid rotation $R$ reversing the plane normal induces an orientation-reversing isometry (reflection) between their local 2D frames:
  - First align normals with $q_0 = \text{fromTo}(n_{\text{of}}, -n_{\text{on}})$.
  - In the $(u_{\text{on}}, v_{\text{on}})$ plane, $q_0\,u_{\text{of}}$ and $q_0\,v_{\text{of}}$ form a left-handed 2D basis when viewed along $+n_{\text{on}}$ (`(q_0 u_of) × (q_0 v_of) = -n_on`).
  - Equivalently, mirroring `of`'s 2D points via $(x, y) \mapsto (x, -y)$ puts them into a right-handed frame aligned with $(u_{\text{on}}, v_{\text{on}})$, after which any face-to-face spin is a **proper** 2D rotation $(c, s) = (\cos\theta, \sin\theta)$ and 2D translation $(t_x, t_y)$:
    $$
    p_{\text{on}} = R\,p_{\text{of}} + t
    $$
    where:
    1. $q_0 = \text{fromTo}(n_{\text{of}}, -n_{\text{on}})$,
    2. $u_{\text{mirrored}} = \text{apply}(q_0, u_{\text{of}})$, $u_{\text{target}} = c\,u_{\text{on}} + s\,v_{\text{on}}$,
    3. $q_{\text{spin}} = \text{fromTo}(u_{\text{mirrored}}, u_{\text{target}})$ (or half-turn about $n_{\text{on}}$ when opposite),
    4. $R = \text{multiply}(q_{\text{spin}}, q_0)$,
    5. $t = (o_{\text{on}} + t_x\,u_{\text{on}} + t_y\,v_{\text{on}}) - \text{apply}(R, o_{\text{of}})$.

Building $R$ and $t$ from $(c, s)$ uses only `+ - * /` and `sqrt` (through `rotation.ts` and algebraic 2D Procrustes `(c, s)` normalization). Finding $(c, s)$ does not: the matcher's seed angles use `atan2`, `cos` and `sin`, and its ICP stops at a threshold, so a flat-cut placement is the same on one engine but may differ in its last bits between engines. This is the one exception to `fit.ts`'s rule; it is acceptable because a few ulps of a placement are far below what a person or the table can see, and a paint file replays through `stepsOnSurface`'s reach and `seedTriangle`, not exact bits (#197).

## 3. Data Shapes (`src/lib/pipeline/flat-cut.ts`)

```ts
export type LoopFeatureKind = 'outer' | 'peg' | 'recess' | 'neutral';

export interface OutlineLoop {
  kind: LoopFeatureKind;
  /** Closed 2D polygon vertices (simplified), CCW for outer, CW for interior holes. */
  points: [number, number][];
  /** Uniformly arc-length resampled 2D points for boundary matching. */
  samples: [number, number][];
  /** Signed shoelace area in mm² (+ outer, - interior). */
  signedAreaMm2: number;
  perimeterMm: number;
  /** Exact polygon area centroid in the patch's (u, v) frame. */
  centroid: [number, number];
  /** Largest distance between two simplified loop vertices (turn-invariant). */
  diameterMm: number;
}

export interface FlatCutOutline {
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  normal: Vec3;
  areaMm2: number;
  perimeterMm: number;
  diameterMm: number;
  /** Area-weighted outer centroid in 2D (u, v). */
  centroid: [number, number];
  /** Share of boundary edge length on real geometric creases (0–1). */
  creaseShare: number;
  outer: OutlineLoop[];
  inner: OutlineLoop[];
}

export interface PlanarFace {
  file: number;
  patch: Patch;
  outline: FlatCutOutline;
  /** One point on each connected coplanar island, for reproducible `{ flat: point }` strokes. */
  seeds: Vec3[];
}

export interface FlatCutMatch {
  rotation: Rotation;
  translation: Vec3;
  outerRmsMm: number;
  outerP95Mm: number;
  innerBoundaryRmsMm: number;
  matchedFeatures: number;
  pegRecessMatches: number;
  recessMatches: number;
  score: number;
}
```

In `src/lib/pipeline/assemble.ts`, `ProposedJoint` gains:

```ts
export interface ProposedJoint {
  part: number;
  onto: number;
  pairs: { on: Patch; of: Patch }[];
  source: 'contact' | 'flat-cut';
  strokes?: { on: Stroke[]; of: Stroke[] }[];
}
```

## 4. Named Constants _(proposals)_

- `FLAT_CUT_MIN_FLATNESS = 0.95` — minimum patch flatness to treat as a planar cut face.
- `FLAT_CUT_MIN_AREA_MM2 = 25` — minimum planar face area for auto-extraction (excludes small 2–4 mm shoulder pins/tabs while catching ≥ 5 × 5 mm cuts and terrain slices).
- `FLAT_CUT_ISLAND_MIN_AREA_MM2 = 4` — minimum area of a single connected coplanar island before merging coplanar islands on the same plane.
- `MAX_PLANAR_FACES_PER_PART = 12` — cap on extracted planar faces per part (largest area first).
- `MAX_PLANAR_CANDIDATES = 48` — cap on candidate planar groups checked with `outlineOfPatch` per part (`4 × MAX_PLANAR_FACES_PER_PART`).
- `MAX_INNER_LOOPS = 12` — cap on interior feature loops kept per planar outline (largest `|signedAreaMm2|` first).
- `FLAT_CUT_MAX_SEED_FEATURES = 8` — cap on largest interior loops per face used for inner-feature spin-seed generation.
- `FLAT_CUT_SEED_DEDUP_DEG = 1` — angular bin width (degrees) for deduplicating candidate spin seeds before `coarseScore`.
- `FLAT_CUT_MIN_CREASE_SHARE = 0.8` — minimum share of a patch's boundary edge length lying on real geometric creases (non-coplanar neighbor or open edge). Prevents small partial interior taps/brush patches from spinning to match jagged triangle edges.
- `FLAT_CUT_FEATURE_HEIGHT_MM = 0.05` — signed height threshold along `normal` of adjacent non-patch triangles to classify inner loops as `'peg'` (`> +0.05 mm`), `'recess'` (`< -0.05 mm`), or `'neutral'`.
- `FLAT_CUT_SIMPLIFY_MM = 0.05` — Ramer-Douglas-Peucker simplification tolerance for 2D boundary loops (adaptive fallback keeps each loop ≤ `MAX_LOOP_VERTICES = 256`).
- `FLAT_CUT_OUTER_SAMPLES = 128` — uniform arc-length sample points around outer loops.
- `FLAT_CUT_MIN_AREA_RATIO = 0.88`, `FLAT_CUT_MIN_PERIMETER_RATIO = 0.85`, `FLAT_CUT_MIN_DIAMETER_RATIO = 0.88` — O(1) outline compatibility pre-filters.
- `FLAT_CUT_RMS_MIN_MM = 0.6`, `FLAT_CUT_RMS_SHARE = 0.025` — symmetric outer boundary RMS error limit: `max(0.6, 0.025 * diameterMm)`.
- `FLAT_CUT_MAX_MIN_MM = 1.5`, `FLAT_CUT_MAX_SHARE = 0.06` — 95th-percentile outer boundary error limit: `max(1.5, 0.06 * diameterMm)`.
- `FLAT_CUT_FEATURE_TOL_MM = 2.0`, `FLAT_CUT_FEATURE_TOL_SHARE = 0.04` — centroid match tolerance for inner loops (`max(2.0, 0.04 * diameterMm)`), with size ratio `>= 0.5`.
- `FLAT_CUT_COARSE_ANGLES = 72`, `FLAT_CUT_TOP_CANDIDATES = 12`, `FLAT_CUT_ICP_ITERS = 15`, `FLAT_CUT_INNER_ICP_WEIGHT = 16`.
- `FLAT_CUT_SYMMETRY_TIE = 0.02` — score band within which tied symmetric spin angles pick the smallest 3D turn (`largest |q[3]|`).
- `FLAT_CUT_STANDING_DEG = 0.05` — angle threshold in `fitMeeting` below which a flat-cut fit reports `kept: 'standing'` with `IDENTITY` rotation and exact outline-aligned slide.

## 5. Algorithm & Safeguards

1. **Boundary extraction (`outlineOfPatch`)**:
   - Count undirected patch edges (`lo * vertexCount + hi`), keep directed boundary edges (`count === 1`) preserving triangle winding.
   - Using `surfaceIndexOf(mesh)`, inspect adjacent non-patch triangles across each boundary edge to compute `creaseShare` and edge-weighted signed height of the third vertex along `normal`.
   - Chain boundary edges into closed loops (pinch vertices pick the unused outgoing edge with smallest interior angle).
   - Compute exact shoelace signed area and centroid in `(u, v)` before RDP simplification (splitting closed loops at their two farthest points so simplification does not depend on vertex indexing).
   - Classify `signedAreaMm2 > 0` as `'outer'` and `signedAreaMm2 < 0` as `'peg'` / `'recess'` / `'neutral'`, sort interior loops descending by `|signedAreaMm2|` (tie-broken by centroid), and keep at most `MAX_INNER_LOOPS = 12` before arc-length resampling.
2. **Planar face extraction (`extractPlanarFaces`)**:
   - Single O(T) bin pass over quantised `(normal, planeD)` buckets, sorting candidate bins descending by area.
   - Flood connected coplanar components (`FLAT_FACE_ANGLE_DEG`, `FLAT_FACE_PLANE_MM`), refining the plane once if the mean normal shifts > 0.8°.
   - Merge coplanar islands on the same plane (`>= FLAT_CUT_MIN_AREA_MM2`), check at most `MAX_PLANAR_CANDIDATES = 48` candidate groups, keep at most `MAX_PLANAR_FACES_PER_PART = 12`, build `Patch` + `FlatCutOutline` + per-island `{ flat: seed }` points.
3. **Mirrored outline matching (`matchMirroredOutlines`)**:
   - Require `creaseShare >= FLAT_CUT_MIN_CREASE_SHARE` and compatible area/perimeter/diameter ratios; defensively cap `on.inner` and `of.inner` to `MAX_INNER_LOOPS = 12` (largest `|signedAreaMm2|` first).
   - Mirror `of` via `(x, y) -> (x, -y)` centered at area-weighted outer centroids.
   - Seed candidate spin angles in priority order into `FLAT_CUT_SEED_DEDUP_DEG = 1°` bins so exact alignments win their bin: 4 PCA axis alignments, exact inner-feature radial/PCA/pairwise angles over the largest `FLAT_CUT_MAX_SEED_FEATURES = 8` interior loops per face, and 72 uniform coarse angles.
   - Coarse-score on 32 subsampled outer points + inner centroids, keep top 12 distinct minima, refine with 2D symmetric point-to-segment ICP + weighted algebraic 2D Procrustes (with outlier trimming after iteration 1).
   - Enforce peg/recess compatibility: reject any `peg <-> peg` collision, any unmatched `peg` (which would collide with solid flat face), and any outline pair that has inner features with zero matches. Break centered keyed-slot/peg ties using `innerBoundaryRmsMm`.
   - Break symmetry ties within `FLAT_CUT_SYMMETRY_TIE` by smallest 3D rotation (`largest |R[3]|`).
4. **Auto-proposal & manual spin/slide lock**:
   - `proposedJoints` keeps `contactPatches` first (when `!forPrint`), then runs Prim's maximum-rank spanning tree over `extractPlanarFaces` for remaining unplaced parts (caching already-evaluated `(onto, onIdx, part, ofIdx)` pair ranks across tree iterations), ranking pairs via `facePairRank` (preferring `peg<->recess`, then `recess<->recess`, then silhouette distinctiveness so terrain cut faces beat rectangular print-bed bottoms).
   - `askParts` runs `proposedJoints` even when `laidOutForPrint` is true; `proposalDraft` preserves `{ flat: seed }` strokes on proposed flat-cut pairs so editing stays exact; untouched confirmation of flat-cut proposals snaps the parts and persists `choices.parts`.
   - Manual single-pair flat marking computes `onOutline` / `ofOutline` in `assemble.ts` (`jointTransform`) and `run.ts` (`placeMarkedPair`), passing them to `fitMeeting` (`fit.ts`) unless `turn === 'keep'`.

## 6. Build Order & Verification

1. `src/lib/pipeline/flat-cut.ts` + `src/lib/pipeline/flat-cut.test.ts` (unit tests for plain asymmetric cuts, peg+recess symmetry breaking, hermaphroditic peg/recess rejection, dual recesses, circular cuts with off-center peg, centered rectangular keyed pegs, oblique cuts, terrain cut vs print-bed bottom ranking, negative tests, symmetry tie-breaking).
2. `fit.ts`, `assemble.ts`, `place.ts`, `run.ts` manual single-pair spin/slide lock + `fit.test.ts` & `assemble.test.ts` tests.
3. `assemble.ts`, `run.ts`, `mount.ts` auto-proposal for print plates + `assemble.test.ts` & `run.test.ts` end-to-end pipeline tests.
4. `CLAUDE.md`, `docs/design/patches-where-parts-meet.md`, journal entry in `docs/journal/`, full `npm run check`, and CI checks on the PR.
