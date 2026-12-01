/**
 * Mirrored planar cut-face extraction and 2D outline matching (#203, design note
 * docs/design/flat-cut-matching.md).
 *
 * Extracts major planar faces on each part along with their 2D outer and interior (peg/recess)
 * boundary loops, matches mirrored outlines face-to-face across all 6 degrees of freedom, and
 * reconstructs a 3D rigid transform from the 2D match.
 *
 * Not bit-for-bit across engines: the matcher's seed angles use atan2, cos and sin, and its ICP
 * stops at a threshold, so a flat-cut placement may differ in its last bits between JavaScript
 * engines (the same engine gives the same bits). The 3D transform built from the 2D (c, s) uses
 * only + - * / and sqrt.
 */
import type { Vec3 } from './base';
import {
  FLAT_FACE_ANGLE_DEG,
  FLAT_FACE_PLANE_MM,
  summarise,
  surfaceIndexOf,
  turnVector,
  type Patch,
} from './marks';
import type { IndexedMesh } from './mesh';
import { apply, cross, dot, fromTo, multiply, normalise, type Rotation } from './rotation';

/** Minimum patch flatness to treat a patch as a planar cut face. _(proposal)_ */
export const FLAT_CUT_MIN_FLATNESS = 0.95;
/** Minimum planar face area in mm² for auto-extraction (excludes small 2–4 mm tabs). _(proposal)_ */
export const FLAT_CUT_MIN_AREA_MM2 = 25;
/** Minimum area in mm² of a connected coplanar island before same-plane merging. _(proposal)_ */
export const FLAT_CUT_ISLAND_MIN_AREA_MM2 = 4;
/** Maximum extracted planar faces kept per part (largest area first). _(proposal)_ */
export const MAX_PLANAR_FACES_PER_PART = 12;
/** Maximum candidate planar groups checked with `outlineOfPatch` per part. _(proposal)_ */
export const MAX_PLANAR_CANDIDATES = MAX_PLANAR_FACES_PER_PART * 4;
/** Maximum interior feature loops kept per planar outline (largest area first). _(proposal)_ */
export const MAX_INNER_LOOPS = 12;
/** Maximum largest interior loops per face used for inner-feature spin-seed generation. _(proposal)_ */
export const FLAT_CUT_MAX_SEED_FEATURES = 8;
/** Angular bin width (degrees) for deduplicating candidate spin seeds before coarse scoring. _(proposal)_ */
export const FLAT_CUT_SEED_DEDUP_DEG = 1;
/**
 * Minimum share of boundary edge length lying on real geometric creases (non-coplanar neighbor
 * or open edge). Prevents small interior taps from spinning to match jagged triangle edges.
 * _(proposal)_
 */
export const FLAT_CUT_MIN_CREASE_SHARE = 0.8;
/** Signed height threshold (mm) along face normal to classify inner loops as peg or recess. _(proposal)_ */
export const FLAT_CUT_FEATURE_HEIGHT_MM = 0.05;
/** Ramer-Douglas-Peucker simplification tolerance in mm for 2D boundary loops. _(proposal)_ */
export const FLAT_CUT_SIMPLIFY_MM = 0.05;
/** Hard cap on simplified vertices per 2D loop. _(proposal)_ */
export const MAX_LOOP_VERTICES = 256;
/** Uniform arc-length sample count across outer boundary loops. _(proposal)_ */
export const FLAT_CUT_OUTER_SAMPLES = 128;
/** Uniform arc-length sample count per interior loop for keyed feature scoring. _(proposal)_ */
export const FLAT_CUT_INNER_SAMPLES = 32;
/** Minimum smaller/larger ratio of outer area for two outlines to match. _(proposal)_ */
export const FLAT_CUT_MIN_AREA_RATIO = 0.88;
/** Minimum smaller/larger ratio of outer perimeter for two outlines to match. _(proposal)_ */
export const FLAT_CUT_MIN_PERIMETER_RATIO = 0.85;
/** Minimum smaller/larger ratio of outer diameter for two outlines to match. _(proposal)_ */
export const FLAT_CUT_MIN_DIAMETER_RATIO = 0.88;
/** Minimum outer boundary RMS threshold in mm. _(proposal)_ */
export const FLAT_CUT_RMS_MIN_MM = 0.6;
/** Scale-aware outer boundary RMS threshold as a share of outer diameter. _(proposal)_ */
export const FLAT_CUT_RMS_SHARE = 0.025;
/** Minimum outer boundary 95th-percentile threshold in mm. _(proposal)_ */
export const FLAT_CUT_MAX_MIN_MM = 1.5;
/** Scale-aware outer boundary 95th-percentile threshold as a share of outer diameter. _(proposal)_ */
export const FLAT_CUT_MAX_SHARE = 0.06;
/** Minimum centroid match tolerance in mm for interior peg/recess loops. _(proposal)_ */
export const FLAT_CUT_FEATURE_TOL_MM = 2.0;
/** Scale-aware centroid match tolerance for interior loops as a share of outer diameter. _(proposal)_ */
export const FLAT_CUT_FEATURE_TOL_SHARE = 0.04;
/** Minimum smaller/larger diameter ratio for two interior loops to pair. _(proposal)_ */
export const FLAT_CUT_FEATURE_SIZE_RATIO = 0.5;
/** Uniform coarse spin angle count (every 5°). _(proposal)_ */
export const FLAT_CUT_COARSE_ANGLES = 72;
/** Top distinct coarse spin candidates refined by 2D ICP. _(proposal)_ */
export const FLAT_CUT_TOP_CANDIDATES = 12;
/** Maximum 2D symmetric point-to-segment ICP iterations per candidate. _(proposal)_ */
export const FLAT_CUT_ICP_ITERS = 15;
/** Weight applied to matched interior feature centroids in 2D ICP. _(proposal)_ */
export const FLAT_CUT_INNER_ICP_WEIGHT = 16;
/** Score band within which symmetric spin candidates pick the smallest 3D turn. _(proposal)_ */
export const FLAT_CUT_SYMMETRY_TIE = 0.02;

const FLAT_FACE_COS = Math.cos((FLAT_FACE_ANGLE_DEG * Math.PI) / 180);
const REFINE_ANGLE_COS = Math.cos((0.8 * Math.PI) / 180);
const COARSE_SAMPLES = 32;
const SLIVER_AREA_MM2 = 0.05;
const SLIVER_PERIMETER_MM = 0.5;
const TWO_PI = Math.PI * 2;

export type Vec2 = readonly [number, number];
export type LoopFeatureKind = 'outer' | 'peg' | 'recess' | 'neutral';

export interface OutlineLoop {
  kind: LoopFeatureKind;
  /** Closed simplified 2D polygon vertices in the patch's (u, v) frame. */
  points: [number, number][];
  /** Uniformly arc-length resampled 2D points along the loop. */
  samples: [number, number][];
  /** Signed shoelace area in mm² (+ outer, - interior). */
  signedAreaMm2: number;
  perimeterMm: number;
  /** Exact polygon area centroid in (u, v). */
  centroid: [number, number];
  /** Largest distance between two simplified loop vertices in mm (turn-invariant). */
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
  /** Area-weighted outer centroid in (u, v). */
  centroid: [number, number];
  /** Share of boundary edge length lying on real geometric creases (0–1). */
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

const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function areaNormal(positions: Float32Array, indices: Uint32Array, t: number): Vec3 {
  const a = indices[t * 3]! * 3;
  const b = indices[t * 3 + 1]! * 3;
  const c = indices[t * 3 + 2]! * 3;
  const ux = positions[b]! - positions[a]!;
  const uy = positions[b + 1]! - positions[a + 1]!;
  const uz = positions[b + 2]! - positions[a + 2]!;
  const vx = positions[c]! - positions[a]!;
  const vy = positions[c + 1]! - positions[a + 1]!;
  const vz = positions[c + 2]! - positions[a + 2]!;
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

const unitNormal = (positions: Float32Array, indices: Uint32Array, t: number): Vec3 =>
  normalise(areaNormal(positions, indices, t));

/** Builds a right-handed orthonormal frame `(u, v, n)` with `u × v = n`. */
function orthonormalBasis(normal: Vec3): { u: Vec3; v: Vec3; n: Vec3 } | null {
  const n = normalise(normal);
  if (dot(n, n) === 0) return null;
  const ax = Math.abs(n[0]);
  const ay = Math.abs(n[1]);
  const az = Math.abs(n[2]);
  const helper: Vec3 = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
  const u = normalise(cross(helper, n));
  const v = normalise(cross(n, u));
  return { u, v, n };
}

function project2(p: Vec3, origin: Vec3, u: Vec3, v: Vec3): [number, number] {
  const dx = p[0] - origin[0];
  const dy = p[1] - origin[1];
  const dz = p[2] - origin[2];
  return [dx * u[0] + dy * u[1] + dz * u[2], dx * v[0] + dy * v[1] + dz * v[2]];
}

function dist2(a: Vec2, b: Vec2): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function maxPairwiseDiameter(pts: readonly [number, number][]): number {
  let max2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i]!;
    for (let j = i + 1; j < pts.length; j++) {
      const dx = pts[j]![0] - ax;
      const dy = pts[j]![1] - ay;
      const d2 = dx * dx + dy * dy;
      if (d2 > max2) max2 = d2;
    }
  }
  return Math.sqrt(max2);
}

function polygonStats(pts: readonly [number, number][]): {
  signedAreaMm2: number;
  perimeterMm: number;
  centroid: [number, number];
  diameterMm: number;
} {
  let area2 = 0;
  let cx6 = 0;
  let cy6 = 0;
  let perim = 0;
  let pxSum = 0;
  let pySum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = pts[i]!;
    const [x1, y1] = pts[(i + 1) % n]!;
    const c = x0 * y1 - x1 * y0;
    area2 += c;
    cx6 += (x0 + x1) * c;
    cy6 += (y0 + y1) * c;
    const seg = Math.hypot(x1 - x0, y1 - y0);
    perim += seg;
    pxSum += ((x0 + x1) / 2) * seg;
    pySum += ((y0 + y1) / 2) * seg;
  }
  const signedAreaMm2 = area2 / 2;
  const centroid: [number, number] =
    Math.abs(area2) > 1e-12
      ? [cx6 / (3 * area2), cy6 / (3 * area2)]
      : perim > 0
        ? [pxSum / perim, pySum / perim]
        : [pts[0]![0], pts[0]![1]];
  return {
    signedAreaMm2,
    perimeterMm: perim,
    centroid,
    diameterMm: 0,
  };
}

function rdpOpen(
  pts: readonly [number, number][],
  start: number,
  end: number,
  eps: number,
  out: number[],
): void {
  if (end - start <= 1) return;
  const [ax, ay] = pts[start]!;
  const [bx, by] = pts[end]!;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  let bestIdx = -1;
  let bestDist = -1;
  for (let i = start + 1; i < end; i++) {
    const [px, py] = pts[i]!;
    const d =
      len > 1e-12 ? Math.abs(dx * (ay - py) - (ax - px) * dy) / len : Math.hypot(px - ax, py - ay);
    if (d > bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  if (bestIdx >= 0 && bestDist > eps) {
    rdpOpen(pts, start, bestIdx, eps, out);
    out.push(bestIdx);
    rdpOpen(pts, bestIdx, end, eps, out);
  }
}

function simplifyClosed(pts: readonly [number, number][], eps: number): [number, number][] {
  const n = pts.length;
  if (n <= 3) return pts.map(([x, y]) => [x, y]);
  // Deterministic start: lexicographically smallest (x, y), paired with the farthest vertex.
  let i0 = 0;
  for (let i = 1; i < n; i++) {
    if (pts[i]![0] < pts[i0]![0] || (pts[i]![0] === pts[i0]![0] && pts[i]![1] < pts[i0]![1]))
      i0 = i;
  }
  let i1 = i0;
  let far2 = -1;
  for (let i = 0; i < n; i++) {
    const dx = pts[i]![0] - pts[i0]![0];
    const dy = pts[i]![1] - pts[i0]![1];
    const d2 = dx * dx + dy * dy;
    if (d2 > far2) {
      far2 = d2;
      i1 = i;
    }
  }
  if (i1 === i0) return pts.slice(0, 3).map(([x, y]) => [x, y]);
  const rotated: [number, number][] = [];
  for (let k = 0; k < n; k++) rotated.push(pts[(i0 + k) % n]!);
  const split = (i1 - i0 + n) % n;
  const open2 = rotated.slice(split);
  open2.push(rotated[0]!);
  const keep1 = [0];
  rdpOpen(rotated, 0, split, eps, keep1);
  keep1.push(split);
  const keep2 = [0];
  rdpOpen(open2, 0, open2.length - 1, eps, keep2);
  const out: [number, number][] = [];
  for (const idx of keep1) out.push([rotated[idx]![0], rotated[idx]![1]]);
  for (let k = 1; k < keep2.length; k++) {
    const p = open2[keep2[k]!]!;
    out.push([p[0], p[1]]);
  }
  return out.length >= 3 ? out : pts.slice(0, 3).map(([x, y]) => [x, y]);
}

function simplifyClosedCapped(pts: readonly [number, number][]): [number, number][] {
  let eps = FLAT_CUT_SIMPLIFY_MM;
  let out = simplifyClosed(pts, eps);
  while (out.length > MAX_LOOP_VERTICES && eps < 16) {
    eps *= 2;
    out = simplifyClosed(pts, eps);
  }
  return out;
}

function resampleClosed(pts: readonly [number, number][], count: number): [number, number][] {
  const n = pts.length;
  if (n === 0 || count <= 0) return [];
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cum[i + 1] = cum[i]! + dist2(pts[i]!, pts[(i + 1) % n]!);
  const total = cum[n]!;
  if (total <= 1e-12) return Array.from({ length: count }, () => [pts[0]![0], pts[0]![1]]);
  const out: [number, number][] = [];
  let seg = 0;
  for (let k = 0; k < count; k++) {
    const s = (k * total) / count;
    while (seg < n - 1 && cum[seg + 1]! < s) seg++;
    const s0 = cum[seg]!;
    const segLen = cum[seg + 1]! - s0;
    const t = segLen > 1e-12 ? (s - s0) / segLen : 0;
    const [ax, ay] = pts[seg]!;
    const [bx, by] = pts[(seg + 1) % n]!;
    out.push([ax + (bx - ax) * t, ay + (by - ay) * t]);
  }
  return out;
}

/**
 * Extracts a 2D boundary outline from a planar patch on `mesh`.
 * Returns `null` if the patch is empty, non-planar (`flatness < FLAT_CUT_MIN_FLATNESS`),
 * or yields no valid outer boundary loop.
 */
export function outlineOfPatch(mesh: IndexedMesh, patch: Patch): FlatCutOutline | null {
  if (patch.triangles.length === 0 || patch.areaMm2 <= 0 || patch.flatness < FLAT_CUT_MIN_FLATNESS)
    return null;
  const basis = orthonormalBasis(patch.normal);
  if (!basis) return null;
  const { u, v, n: normal } = basis;
  const origin = patch.centre;
  const { positions, indices } = mesh;
  const vertexCount = positions.length / 3;
  const patchSet = new Set<number>(patch.triangles);
  const edgeKey = (a: number, b: number): number =>
    a < b ? a * vertexCount + b : b * vertexCount + a;

  const edgeCounts = new Map<number, number>();
  for (const t of patch.triangles) {
    const a = indices[t * 3]!;
    const b = indices[t * 3 + 1]!;
    const c = indices[t * 3 + 2]!;
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const k = edgeKey(p, q);
      edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
    }
  }

  interface BoundaryEdge {
    a: number;
    b: number;
    len: number;
    hasHeight: boolean;
    heightMm: number;
  }
  const boundaryEdges: BoundaryEdge[] = [];
  const outgoing = new Map<number, number[]>();
  const surfaceIdx = surfaceIndexOf(mesh);
  const planeD = dot(origin, normal);
  let totalBoundaryLen = 0;
  let creaseLen = 0;

  const isCoplanarNeighbor = (t: number): boolean => {
    const tn = unitNormal(positions, indices, t);
    if (dot(tn, normal) < FLAT_FACE_COS) return false;
    for (let k = 0; k < 3; k++) {
      const idx = indices[t * 3 + k]! * 3;
      const d =
        normal[0] * positions[idx]! +
        normal[1] * positions[idx + 1]! +
        normal[2] * positions[idx + 2]!;
      if (Math.abs(d - planeD) > FLAT_FACE_PLANE_MM) return false;
    }
    return true;
  };

  for (const t of patch.triangles) {
    const verts = [indices[t * 3]!, indices[t * 3 + 1]!, indices[t * 3 + 2]!] as const;
    for (let k = 0; k < 3; k++) {
      const a = verts[k]!;
      const b = verts[(k + 1) % 3]!;
      if (edgeCounts.get(edgeKey(a, b)) !== 1) continue;
      const ax = positions[a * 3]!;
      const ay = positions[a * 3 + 1]!;
      const az = positions[a * 3 + 2]!;
      const bx = positions[b * 3]!;
      const by = positions[b * 3 + 1]!;
      const bz = positions[b * 3 + 2]!;
      const len = Math.hypot(bx - ax, by - ay, bz - az);
      totalBoundaryLen += len;

      let nonPatchCount = 0;
      let nonCoplanarCount = 0;
      let hSum = 0;
      for (let i = surfaceIdx.offsets[a]!; i < surfaceIdx.offsets[a + 1]!; i++) {
        const adj = surfaceIdx.list[i]!;
        if (patchSet.has(adj)) continue;
        const v0 = indices[adj * 3]!;
        const v1 = indices[adj * 3 + 1]!;
        const v2 = indices[adj * 3 + 2]!;
        if (v0 !== b && v1 !== b && v2 !== b) continue;
        nonPatchCount++;
        if (!isCoplanarNeighbor(adj)) {
          nonCoplanarCount++;
          const third = v0 !== a && v0 !== b ? v0 : v1 !== a && v1 !== b ? v1 : v2;
          const t3 = third * 3;
          const h =
            (positions[t3]! - origin[0]) * normal[0] +
            (positions[t3 + 1]! - origin[1]) * normal[1] +
            (positions[t3 + 2]! - origin[2]) * normal[2];
          hSum += h;
        }
      }
      if (nonPatchCount === 0 || nonCoplanarCount > 0) creaseLen += len;

      const edgeIndex = boundaryEdges.length;
      boundaryEdges.push({
        a,
        b,
        len,
        hasHeight: nonCoplanarCount > 0,
        heightMm: nonCoplanarCount > 0 ? hSum / nonCoplanarCount : 0,
      });
      const list = outgoing.get(a);
      if (list) list.push(edgeIndex);
      else outgoing.set(a, [edgeIndex]);
    }
  }

  if (boundaryEdges.length === 0 || totalBoundaryLen <= 0) return null;
  const creaseShare = creaseLen / totalBoundaryLen;

  const used = new Uint8Array(boundaryEdges.length);
  const startVerts = [...outgoing.keys()].sort((a, b) => a - b);
  const projVertex = (vIdx: number): [number, number] =>
    project2(
      [positions[vIdx * 3]!, positions[vIdx * 3 + 1]!, positions[vIdx * 3 + 2]!],
      origin,
      u,
      v,
    );

  const rawLoops: { verts: number[]; meanHeightMm: number; hasHeight: boolean }[] = [];
  for (const startV of startVerts) {
    for (const firstEdge of outgoing.get(startV)!) {
      if (used[firstEdge]) continue;
      const verts: number[] = [startV];
      let curEdge = firstEdge;
      let hWeighted = 0;
      let hWeight = 0;
      let closed = false;
      for (let steps = 0; steps <= boundaryEdges.length; steps++) {
        used[curEdge] = 1;
        const edge = boundaryEdges[curEdge]!;
        if (edge.hasHeight) {
          hWeighted += edge.heightMm * edge.len;
          hWeight += edge.len;
        }
        const curr = edge.b;
        if (curr === startV) {
          closed = true;
          break;
        }
        verts.push(curr);
        const candidates = outgoing.get(curr)?.filter((idx) => !used[idx]);
        if (!candidates || candidates.length === 0) break;
        if (candidates.length === 1) {
          curEdge = candidates[0]!;
        } else {
          // Pinch vertex: pick unused outgoing edge hugging the patch interior (smallest CW turn from d_in).
          const pPrev = projVertex(edge.a);
          const pCurr = projVertex(curr);
          const inX = pPrev[0] - pCurr[0];
          const inY = pPrev[1] - pCurr[1];
          let bestIdx = candidates[0]!;
          let bestAngle = Infinity;
          for (const cand of candidates) {
            const pNext = projVertex(boundaryEdges[cand]!.b);
            const outX = pNext[0] - pCurr[0];
            const outY = pNext[1] - pCurr[1];
            const ccw = Math.atan2(inX * outY - inY * outX, inX * outX + inY * outY);
            let cw = -ccw;
            if (cw <= 1e-12) cw += TWO_PI;
            if (cw < bestAngle) {
              bestAngle = cw;
              bestIdx = cand;
            }
          }
          curEdge = bestIdx;
        }
      }
      if (closed && verts.length >= 3) {
        rawLoops.push({
          verts,
          meanHeightMm: hWeight > 0 ? hWeighted / hWeight : 0,
          hasHeight: hWeight > 0,
        });
      }
    }
  }

  const outerRaw: {
    points: [number, number][];
    signedAreaMm2: number;
    perimeterMm: number;
    centroid: [number, number];
    diameterMm: number;
  }[] = [];
  const innerRaw: {
    kind: LoopFeatureKind;
    points: [number, number][];
    signedAreaMm2: number;
    perimeterMm: number;
    centroid: [number, number];
    diameterMm: number;
  }[] = [];

  for (const raw of rawLoops) {
    const pts2 = raw.verts.map(projVertex);
    const stats = polygonStats(pts2);
    if (Math.abs(stats.signedAreaMm2) < SLIVER_AREA_MM2 && stats.perimeterMm < SLIVER_PERIMETER_MM)
      continue;
    const simplified = simplifyClosedCapped(pts2);
    const loopDiam = maxPairwiseDiameter(simplified);
    if (stats.signedAreaMm2 > 0) {
      outerRaw.push({
        points: simplified,
        signedAreaMm2: stats.signedAreaMm2,
        perimeterMm: stats.perimeterMm,
        centroid: stats.centroid,
        diameterMm: loopDiam,
      });
    } else {
      const kind: LoopFeatureKind = !raw.hasHeight
        ? 'neutral'
        : raw.meanHeightMm > FLAT_CUT_FEATURE_HEIGHT_MM
          ? 'peg'
          : raw.meanHeightMm < -FLAT_CUT_FEATURE_HEIGHT_MM
            ? 'recess'
            : 'neutral';
      innerRaw.push({
        kind,
        points: simplified,
        signedAreaMm2: stats.signedAreaMm2,
        perimeterMm: stats.perimeterMm,
        centroid: stats.centroid,
        diameterMm: loopDiam,
      });
    }
  }

  if (outerRaw.length === 0) return null;

  let totalOuterPerim = 0;
  let totalOuterArea = 0;
  let cxSum = 0;
  let cySum = 0;
  const allOuterPts: [number, number][] = [];
  for (const loop of outerRaw) {
    totalOuterPerim += loop.perimeterMm;
    totalOuterArea += loop.signedAreaMm2;
    cxSum += loop.centroid[0] * loop.signedAreaMm2;
    cySum += loop.centroid[1] * loop.signedAreaMm2;
    for (const pt of loop.points) allOuterPts.push(pt);
  }

  const outer: OutlineLoop[] = outerRaw.map((loop) => {
    const count =
      outerRaw.length === 1
        ? FLAT_CUT_OUTER_SAMPLES
        : Math.max(8, Math.round((FLAT_CUT_OUTER_SAMPLES * loop.perimeterMm) / totalOuterPerim));
    return {
      kind: 'outer',
      points: loop.points,
      samples: resampleClosed(loop.points, count),
      signedAreaMm2: loop.signedAreaMm2,
      perimeterMm: loop.perimeterMm,
      centroid: loop.centroid,
      diameterMm: loop.diameterMm,
    };
  });

  // Sort inner loops deterministically by descending |area|, then centroid (x, y), and keep the largest.
  innerRaw.sort(
    (a, b) =>
      Math.abs(b.signedAreaMm2) - Math.abs(a.signedAreaMm2) ||
      a.centroid[0] - b.centroid[0] ||
      a.centroid[1] - b.centroid[1],
  );
  const inner: OutlineLoop[] = innerRaw.slice(0, MAX_INNER_LOOPS).map((loop) => ({
    kind: loop.kind,
    points: loop.points,
    samples: resampleClosed(loop.points, FLAT_CUT_INNER_SAMPLES),
    signedAreaMm2: loop.signedAreaMm2,
    perimeterMm: loop.perimeterMm,
    centroid: loop.centroid,
    diameterMm: loop.diameterMm,
  }));

  return {
    origin,
    u,
    v,
    normal,
    areaMm2: patch.areaMm2,
    perimeterMm: totalOuterPerim,
    diameterMm: maxPairwiseDiameter(allOuterPts),
    centroid:
      totalOuterArea > 0 ? [cxSum / totalOuterArea, cySum / totalOuterArea] : outer[0]!.centroid,
    creaseShare,
    outer,
    inner,
  };
}

/** Carries an outline's 3D frame by a rigid transform in O(1) without touching its 2D loops. */
export function transformOutline(
  transform: { rotation: Rotation; translation: Vec3 },
  outline: FlatCutOutline,
): FlatCutOutline {
  const o = turnVector(transform.rotation, outline.origin);
  return {
    ...outline,
    origin: [
      o[0] + transform.translation[0],
      o[1] + transform.translation[1],
      o[2] + transform.translation[2],
    ],
    u: turnVector(transform.rotation, outline.u),
    v: turnVector(transform.rotation, outline.v),
    normal: turnVector(transform.rotation, outline.normal),
  };
}

/**
 * Extracts the major planar faces of `mesh` (largest first, up to `MAX_PLANAR_FACES_PER_PART`).
 * Coplanar disconnected islands on the same plane are merged into one `PlanarFace` with one
 * `{ flat }` seed point per island.
 */
export function extractPlanarFaces(mesh: IndexedMesh, file: number): PlanarFace[] {
  const { positions, indices } = mesh;
  const triCount = indices.length / 3;
  if (triCount === 0) return [];

  // Bin triangles by quantised normal + plane offset using numeric keys (no string allocations).
  interface Bin {
    area: number;
    bestTri: number;
    bestArea: number;
  }
  const bins = new Map<number, Bin>();
  const triNormals = new Float32Array(triCount * 3);
  const triAreas = new Float32Array(triCount);

  for (let t = 0; t < triCount; t++) {
    const an = areaNormal(positions, indices, t);
    const twice = Math.hypot(an[0], an[1], an[2]);
    if (twice <= 1e-12) continue;
    const area = twice / 2;
    const nx = an[0] / twice;
    const ny = an[1] / twice;
    const nz = an[2] / twice;
    triNormals[t * 3] = nx;
    triNormals[t * 3 + 1] = ny;
    triNormals[t * 3 + 2] = nz;
    triAreas[t] = area;

    const va = indices[t * 3]! * 3;
    const d = nx * positions[va]! + ny * positions[va + 1]! + nz * positions[va + 2]!;
    const qx = Math.round(nx * 20) + 25;
    const qy = Math.round(ny * 20) + 25;
    const qz = Math.round(nz * 20) + 25;
    const qd = Math.round(d * 2) + 100000;
    const key = ((qx * 64 + qy) * 64 + qz) * 262144 + qd;
    const bin = bins.get(key);
    if (bin) {
      bin.area += area;
      if (area > bin.bestArea) {
        bin.bestArea = area;
        bin.bestTri = t;
      }
    } else {
      bins.set(key, { area, bestTri: t, bestArea: area });
    }
  }

  const candidateBins = [...bins.values()]
    .filter((bin) => bin.area >= FLAT_CUT_MIN_AREA_MM2 / 4)
    .sort((a, b) => b.area - a.area || a.bestTri - b.bestTri);
  if (candidateBins.length === 0) return [];

  const surfaceIdx = surfaceIndexOf(mesh);
  const claimed = new Uint8Array(triCount);
  const uses = (t: number, v: number): boolean =>
    indices[t * 3] === v || indices[t * 3 + 1] === v || indices[t * 3 + 2] === v;

  const floodFrom = (seed: number, n: Vec3, planeD: number): number[] => {
    if (surfaceIdx.walk === 0xffffffff) {
      surfaceIdx.stamp.fill(0);
      surfaceIdx.walk = 0;
    }
    const walk = ++surfaceIdx.walk;
    const taken = [seed];
    surfaceIdx.stamp[seed] = walk;
    for (let at = 0; at < taken.length; at++) {
      const from = taken[at]!;
      for (let k = 0; k < 3; k++) {
        const a = indices[from * 3 + k]!;
        const b = indices[from * 3 + ((k + 1) % 3)]!;
        for (let i = surfaceIdx.offsets[a]!; i < surfaceIdx.offsets[a + 1]!; i++) {
          const next = surfaceIdx.list[i]!;
          if (next === from || claimed[next] || surfaceIdx.stamp[next] === walk || !uses(next, b))
            continue;
          const nnx = triNormals[next * 3]!;
          const nny = triNormals[next * 3 + 1]!;
          const nnz = triNormals[next * 3 + 2]!;
          if (nnx * n[0] + nny * n[1] + nnz * n[2] < FLAT_FACE_COS) continue;
          let onPlane = true;
          for (let v = 0; v < 3; v++) {
            const idx = indices[next * 3 + v]! * 3;
            const d =
              n[0] * positions[idx]! + n[1] * positions[idx + 1]! + n[2] * positions[idx + 2]!;
            if (Math.abs(d - planeD) > FLAT_FACE_PLANE_MM) {
              onPlane = false;
              break;
            }
          }
          if (!onPlane) continue;
          surfaceIdx.stamp[next] = walk;
          taken.push(next);
        }
      }
    }
    return taken;
  };

  interface Island {
    triangles: number[];
    area: number;
    normal: Vec3;
    centre: Vec3;
    seed: Vec3;
  }
  const islands: Island[] = [];

  for (const bin of candidateBins) {
    const seed = bin.bestTri;
    if (claimed[seed]) continue;
    const seedN: Vec3 = [
      triNormals[seed * 3]!,
      triNormals[seed * 3 + 1]!,
      triNormals[seed * 3 + 2]!,
    ];
    const sva = indices[seed * 3]! * 3;
    const seedD =
      seedN[0] * positions[sva]! + seedN[1] * positions[sva + 1]! + seedN[2] * positions[sva + 2]!;
    let tris = floodFrom(seed, seedN, seedD);

    // Compute mean normal and plane offset; refine once if normal shifted > 0.8°.
    const measureTris = (list: readonly number[]) => {
      let nx = 0;
      let ny = 0;
      let nz = 0;
      let cx = 0;
      let cy = 0;
      let cz = 0;
      let areaSum = 0;
      let bestT = list[0]!;
      let bestA = -1;
      for (const t of list) {
        const a = triAreas[t]!;
        if (a > bestA) {
          bestA = a;
          bestT = t;
        }
        areaSum += a;
        nx += triNormals[t * 3]! * a;
        ny += triNormals[t * 3 + 1]! * a;
        nz += triNormals[t * 3 + 2]! * a;
        const i0 = indices[t * 3]! * 3;
        const i1 = indices[t * 3 + 1]! * 3;
        const i2 = indices[t * 3 + 2]! * 3;
        cx += ((positions[i0]! + positions[i1]! + positions[i2]!) / 3) * a;
        cy += ((positions[i0 + 1]! + positions[i1 + 1]! + positions[i2 + 1]!) / 3) * a;
        cz += ((positions[i0 + 2]! + positions[i1 + 2]! + positions[i2 + 2]!) / 3) * a;
      }
      const meanN = normalise([nx, ny, nz]);
      const centre: Vec3 = areaSum > 0 ? [cx / areaSum, cy / areaSum, cz / areaSum] : [0, 0, 0];
      return { meanN, centre, areaSum, bestT };
    };

    let stats = measureTris(tris);
    if (dot(stats.meanN, seedN) < REFINE_ANGLE_COS) {
      tris = floodFrom(seed, stats.meanN, dot(stats.meanN, stats.centre));
      stats = measureTris(tris);
    }
    if (stats.areaSum < FLAT_CUT_ISLAND_MIN_AREA_MM2) continue;
    for (const t of tris) claimed[t] = 1;
    const bt = stats.bestT;
    const i0 = indices[bt * 3]! * 3;
    const i1 = indices[bt * 3 + 1]! * 3;
    const i2 = indices[bt * 3 + 2]! * 3;
    const seedPt: Vec3 = [
      (positions[i0]! + positions[i1]! + positions[i2]!) / 3,
      (positions[i0 + 1]! + positions[i1 + 1]! + positions[i2 + 1]!) / 3,
      (positions[i0 + 2]! + positions[i1 + 2]! + positions[i2 + 2]!) / 3,
    ];
    islands.push({
      triangles: tris,
      area: stats.areaSum,
      normal: stats.meanN,
      centre: stats.centre,
      seed: seedPt,
    });
  }

  // Merge disconnected coplanar islands sharing the same plane.
  const groups: Island[][] = [];
  for (const island of islands) {
    let targetGroup: Island[] | null = null;
    for (const group of groups) {
      const ref = group[0]!;
      if (dot(island.normal, ref.normal) < FLAT_FACE_COS) continue;
      const diff = sub3(island.centre, ref.centre);
      if (
        Math.abs(dot(diff, ref.normal)) <= FLAT_FACE_PLANE_MM &&
        Math.abs(dot(diff, island.normal)) <= FLAT_FACE_PLANE_MM
      ) {
        targetGroup = group;
        break;
      }
    }
    if (targetGroup) targetGroup.push(island);
    else groups.push([island]);
  }

  const candidateGroups = groups
    .map((group) => ({
      group,
      area: group.reduce((sum, isl) => sum + isl.area, 0),
    }))
    .filter((entry) => entry.area >= FLAT_CUT_MIN_AREA_MM2)
    .sort((a, b) => b.area - a.area);

  const faces: PlanarFace[] = [];
  let checked = 0;
  for (const { group } of candidateGroups) {
    if (faces.length >= MAX_PLANAR_FACES_PER_PART || checked >= MAX_PLANAR_CANDIDATES) break;
    checked++;
    const allTris: number[] = [];
    for (const isl of group) for (const t of isl.triangles) allTris.push(t);
    allTris.sort((a, b) => a - b);
    const patch = summarise(file, mesh, Uint32Array.from(allTris));
    const outline = outlineOfPatch(mesh, patch);
    if (!outline || outline.creaseShare < FLAT_CUT_MIN_CREASE_SHARE) continue;
    faces.push({
      file,
      patch,
      outline,
      seeds: group.map((isl) => isl.seed),
    });
  }
  return faces;
}

/** Closest squared distance from point `(px, py)` to segment `(ax, ay)-(bx, by)`. */
function pointToSegmentDist2(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { d2: number; qx: number; qy: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = 0;
  if (len2 > 1e-18) {
    t = ((px - ax) * dx + (py - ay) * dy) / len2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const qx = ax + t * dx;
  const qy = ay + t * dy;
  const ex = px - qx;
  const ey = py - qy;
  return { d2: ex * ex + ey * ey, qx, qy };
}

function closestOnLoops(
  px: number,
  py: number,
  loops: readonly (readonly [number, number][])[],
): { d2: number; qx: number; qy: number } {
  let bestD2 = Infinity;
  let bestQx = px;
  let bestQy = py;
  for (const pts of loops) {
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const [ax, ay] = pts[i]!;
      const [bx, by] = pts[(i + 1) % n]!;
      const hit = pointToSegmentDist2(px, py, ax, ay, bx, by);
      if (hit.d2 < bestD2) {
        bestD2 = hit.d2;
        bestQx = hit.qx;
        bestQy = hit.qy;
      }
    }
  }
  return { d2: bestD2, qx: bestQx, qy: bestQy };
}

function principalAngle2(pts: readonly [number, number][], cx: number, cy: number): number | null {
  if (pts.length < 3) return null;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const [x, y] of pts) {
    const dx = x - cx;
    const dy = y - cy;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const diff = (sxx - syy) / 2;
  const spread = Math.hypot(diff, sxy);
  if (spread <= 1e-6 * (sxx + syy + 1)) return null;
  const major = (sxx + syy) / 2 + spread;
  // Eigenvector of major eigenvalue: (sxy, major - sxx) or (major - syy, sxy)
  const vx = Math.abs(sxy) + Math.abs(major - sxx);
  const vy = Math.abs(major - syy) + Math.abs(sxy);
  return vx >= vy ? Math.atan2(major - sxx, sxy) : Math.atan2(sxy, major - syy);
}

const normAngle = (a: number): number => {
  let x = a % TWO_PI;
  if (x < 0) x += TWO_PI;
  return x;
};

const angleDiff = (a: number, b: number): number => {
  let d = Math.abs(a - b) % TWO_PI;
  if (d > Math.PI) d = TWO_PI - d;
  return d;
};

/** Whether two inner loop kinds can mate (`peg<->peg` is a hard collision). */
function innerKindsCompatible(a: LoopFeatureKind, b: LoopFeatureKind): number {
  if (a === 'peg' && b === 'peg') return -1;
  if ((a === 'peg' && b === 'recess') || (a === 'recess' && b === 'peg')) return 1.0;
  if (a === 'recess' && b === 'recess') return 0.6;
  if ((a === 'peg' && b === 'neutral') || (a === 'neutral' && b === 'peg')) return 0.5;
  if (a === 'neutral' || b === 'neutral') return 0.4;
  return -1;
}

/**
 * Reconstructs exact 3D `(rotation, translation)` taking `of` onto `on` face-to-face,
 * given the 2D proper rotation `(c, s)` and raw translation `(tx, ty)` of `of`'s mirrored
 * `(x, -y)` coordinates onto `on`'s `(x, y)` coordinates.
 */
function reconstructTransform(
  on: FlatCutOutline,
  of: FlatCutOutline,
  c: number,
  s: number,
  tx: number,
  ty: number,
): { rotation: Rotation; translation: Vec3 } {
  const negOnNormal: Vec3 = [-on.normal[0], -on.normal[1], -on.normal[2]];
  const q0 = fromTo(of.normal, negOnNormal);
  const u0Raw = apply(q0, of.u);
  // Project onto on's plane to guard against tiny numerical drift before computing spin around on.normal.
  const u0DotN = dot(u0Raw, on.normal);
  const u0 = normalise([
    u0Raw[0] - u0DotN * on.normal[0],
    u0Raw[1] - u0DotN * on.normal[1],
    u0Raw[2] - u0DotN * on.normal[2],
  ]);
  const uTarget: Vec3 = [
    c * on.u[0] + s * on.v[0],
    c * on.u[1] + s * on.v[1],
    c * on.u[2] + s * on.v[2],
  ];
  const d = Math.max(-1, Math.min(1, dot(u0, uTarget)));
  const k = dot(cross(u0, uTarget), on.normal);
  let qSpin: Rotation;
  if (1 + d < 1e-12) {
    qSpin = [on.normal[0], on.normal[1], on.normal[2], 0];
  } else {
    const cosHalf = Math.sqrt((1 + d) / 2);
    const sinHalf = (k < 0 ? -1 : 1) * Math.sqrt(Math.max(0, (1 - d) / 2));
    qSpin = [on.normal[0] * sinHalf, on.normal[1] * sinHalf, on.normal[2] * sinHalf, cosHalf];
  }
  const rotation = multiply(qSpin, q0);
  const ro = apply(rotation, of.origin);
  const targetOrigin: Vec3 = [
    on.origin[0] + tx * on.u[0] + ty * on.v[0],
    on.origin[1] + tx * on.u[1] + ty * on.v[1],
    on.origin[2] + tx * on.u[2] + ty * on.v[2],
  ];
  return {
    rotation,
    translation: sub3(targetOrigin, ro),
  };
}

/**
 * Matches two planar outlines face-to-face (`of` mirrored against `on`).
 * Returns the best rigid 3D transform and quality metrics, or `null` if incompatible.
 */
export function matchMirroredOutlines(on: FlatCutOutline, of: FlatCutOutline): FlatCutMatch | null {
  if (on.creaseShare < FLAT_CUT_MIN_CREASE_SHARE || of.creaseShare < FLAT_CUT_MIN_CREASE_SHARE)
    return null;
  if (on.outer.length === 0 || of.outer.length === 0) return null;

  const areaRatio = Math.min(on.areaMm2, of.areaMm2) / Math.max(on.areaMm2, of.areaMm2);
  const perimRatio =
    Math.min(on.perimeterMm, of.perimeterMm) / Math.max(on.perimeterMm, of.perimeterMm);
  const diamRatio = Math.min(on.diameterMm, of.diameterMm) / Math.max(on.diameterMm, of.diameterMm);
  if (
    areaRatio < FLAT_CUT_MIN_AREA_RATIO ||
    perimRatio < FLAT_CUT_MIN_PERIMETER_RATIO ||
    diamRatio < FLAT_CUT_MIN_DIAMETER_RATIO
  )
    return null;

  const [cOnX, cOnY] = on.centroid;
  // Mirror `of` in 2D: (x, y) -> (x, -y).
  const cOfMX = of.centroid[0];
  const cOfMY = -of.centroid[1];

  const onPolys = on.outer.map((l) => l.points);
  const ofMPolys = of.outer.map((l) => l.points.map(([x, y]): [number, number] => [x, -y]));
  const onSamples = on.outer.flatMap((l) => l.samples);
  const ofMSamples = of.outer.flatMap((l) => l.samples.map(([x, y]): [number, number] => [x, -y]));
  if (onSamples.length === 0 || ofMSamples.length === 0) return null;

  const capInner = (loops: readonly OutlineLoop[]): readonly OutlineLoop[] =>
    loops.length <= MAX_INNER_LOOPS
      ? loops
      : loops
          .slice()
          .sort(
            (a, b) =>
              Math.abs(b.signedAreaMm2) - Math.abs(a.signedAreaMm2) ||
              a.centroid[0] - b.centroid[0] ||
              a.centroid[1] - b.centroid[1],
          )
          .slice(0, MAX_INNER_LOOPS);
  const onInner = capInner(on.inner);
  const ofInner = capInner(of.inner);

  const onInnerPolys = onInner.map((l) => l.points);
  const ofMInnerPolys = ofInner.map((l) => l.points.map(([x, y]): [number, number] => [x, -y]));
  const ofMInnerSamples = ofInner.map((l) => l.samples.map(([x, y]): [number, number] => [x, -y]));
  const ofMInnerCentroids = ofInner.map((l): [number, number] => [l.centroid[0], -l.centroid[1]]);

  const diam = Math.max(on.diameterMm, of.diameterMm);
  const rmsLimit = Math.max(FLAT_CUT_RMS_MIN_MM, FLAT_CUT_RMS_SHARE * diam);
  const maxLimit = Math.max(FLAT_CUT_MAX_MIN_MM, FLAT_CUT_MAX_SHARE * diam);
  const innerTol = Math.max(FLAT_CUT_FEATURE_TOL_MM, FLAT_CUT_FEATURE_TOL_SHARE * diam);

  // Build candidate spin angles (theta rotating centered ofM onto centered on), deduplicated per 1° bin.
  // Exact PCA and inner-feature angles are added first so they win their bin over the coarse grid.
  const seedBins = Math.round(360 / FLAT_CUT_SEED_DEDUP_DEG);
  const seedAngles: number[] = [];
  const seenBins = new Uint8Array(seedBins);
  const addSeed = (theta: number): void => {
    const norm = normAngle(theta);
    const bin = Math.floor((norm * seedBins) / TWO_PI) % seedBins;
    if (seenBins[bin]) return;
    seenBins[bin] = 1;
    seedAngles.push(norm);
  };

  const pcaOn = principalAngle2(onSamples, cOnX, cOnY);
  const pcaOfM = principalAngle2(ofMSamples, cOfMX, cOfMY);
  if (pcaOn !== null && pcaOfM !== null) {
    for (let k = 0; k < 4; k++) addSeed(pcaOn - pcaOfM + (k * Math.PI) / 2);
  }

  // Exact inner-feature alignment seeds (radial angles, pairwise vectors, and inner loop PCA).
  const onSeedCount = Math.min(onInner.length, FLAT_CUT_MAX_SEED_FEATURES);
  const ofSeedCount = Math.min(ofInner.length, FLAT_CUT_MAX_SEED_FEATURES);
  for (let i = 0; i < onSeedCount; i++) {
    const li = onInner[i]!;
    const onRx = li.centroid[0] - cOnX;
    const onRy = li.centroid[1] - cOnY;
    const onR = Math.hypot(onRx, onRy);
    const inPcaOn = principalAngle2(li.samples, li.centroid[0], li.centroid[1]);
    for (let j = 0; j < ofSeedCount; j++) {
      const lj = ofInner[j]!;
      if (innerKindsCompatible(li.kind, lj.kind) < 0) continue;
      const ofRx = ofMInnerCentroids[j]![0] - cOfMX;
      const ofRy = ofMInnerCentroids[j]![1] - cOfMY;
      const ofR = Math.hypot(ofRx, ofRy);
      if (onR > 0.2 && ofR > 0.2) {
        addSeed(Math.atan2(onRy, onRx) - Math.atan2(ofRy, ofRx));
      }
      const inPcaOfM = principalAngle2(
        ofMInnerSamples[j]!,
        ofMInnerCentroids[j]![0],
        ofMInnerCentroids[j]![1],
      );
      if (inPcaOn !== null && inPcaOfM !== null) {
        for (let k = 0; k < 4; k++) addSeed(inPcaOn - inPcaOfM + (k * Math.PI) / 2);
      }
    }
  }
  if (onSeedCount >= 2 && ofSeedCount >= 2) {
    for (let i1 = 0; i1 < onSeedCount; i1++) {
      for (let i2 = 0; i2 < onSeedCount; i2++) {
        if (i1 === i2) continue;
        const dxOn = onInner[i2]!.centroid[0] - onInner[i1]!.centroid[0];
        const dyOn = onInner[i2]!.centroid[1] - onInner[i1]!.centroid[1];
        const dOn = Math.hypot(dxOn, dyOn);
        if (dOn <= 0.2) continue;
        for (let j1 = 0; j1 < ofSeedCount; j1++) {
          if (innerKindsCompatible(onInner[i1]!.kind, ofInner[j1]!.kind) < 0) continue;
          for (let j2 = 0; j2 < ofSeedCount; j2++) {
            if (j1 === j2) continue;
            if (innerKindsCompatible(onInner[i2]!.kind, ofInner[j2]!.kind) < 0) continue;
            const dxOf = ofMInnerCentroids[j2]![0] - ofMInnerCentroids[j1]![0];
            const dyOf = ofMInnerCentroids[j2]![1] - ofMInnerCentroids[j1]![1];
            const dOf = Math.hypot(dxOf, dyOf);
            if (dOf <= 0.2 || Math.abs(dOn - dOf) > innerTol * 2) continue;
            addSeed(Math.atan2(dyOn, dxOn) - Math.atan2(dyOf, dxOf));
          }
        }
      }
    }
  }

  for (let k = 0; k < FLAT_CUT_COARSE_ANGLES; k++) addSeed((k * TWO_PI) / FLAT_CUT_COARSE_ANGLES);

  // Subsample outer points for fast coarse scoring.
  const step = Math.max(1, Math.floor(ofMSamples.length / COARSE_SAMPLES));
  const coarsePts: [number, number][] = [];
  for (let i = 0; i < ofMSamples.length; i += step) coarsePts.push(ofMSamples[i]!);

  const coarseScore = (theta: number): number => {
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    let sum = 0;
    for (const [px, py] of coarsePts) {
      const dx = px - cOfMX;
      const dy = py - cOfMY;
      const tx = cOnX + c * dx - s * dy;
      const ty = cOnY + s * dx + c * dy;
      sum += closestOnLoops(tx, ty, onPolys).d2;
    }
    let err = sum / coarsePts.length;
    if (onInner.length > 0 && ofInner.length > 0) {
      for (let j = 0; j < ofInner.length; j++) {
        const lj = ofInner[j]!;
        const dx = ofMInnerCentroids[j]![0] - cOfMX;
        const dy = ofMInnerCentroids[j]![1] - cOfMY;
        const tx = cOnX + c * dx - s * dy;
        const ty = cOnY + s * dx + c * dy;
        let bestCompat = Infinity;
        let pegHit = false;
        for (let i = 0; i < onInner.length; i++) {
          const li = onInner[i]!;
          const d = Math.hypot(tx - li.centroid[0], ty - li.centroid[1]);
          const compat = innerKindsCompatible(li.kind, lj.kind);
          if (compat < 0) {
            if (d < innerTol) pegHit = true;
            continue;
          }
          if (d < bestCompat) bestCompat = d;
        }
        if (pegHit) err += 1e6;
        else if (lj.kind === 'peg' && bestCompat > innerTol) err += 1e4;
        else if (bestCompat < Infinity) err += Math.min(bestCompat, innerTol * 2) ** 2;
      }
    }
    return err;
  };

  const scoredSeeds = seedAngles
    .map((theta) => ({ theta, err: coarseScore(theta) }))
    .sort((a, b) => a.err - b.err);
  const topSeeds: number[] = [];
  const minSep = (4 * Math.PI) / 180;
  for (const { theta } of scoredSeeds) {
    if (topSeeds.every((prev) => angleDiff(prev, theta) >= minSep)) {
      topSeeds.push(theta);
      if (topSeeds.length >= FLAT_CUT_TOP_CANDIDATES) break;
    }
  }

  interface CandidateResult {
    match: FlatCutMatch;
    turnAbsW: number;
  }
  const results: CandidateResult[] = [];
  const invWeight = ofMSamples.length / onSamples.length;

  for (const seedTheta of topSeeds) {
    let c = Math.cos(seedTheta);
    let s = Math.sin(seedTheta);
    let tx = cOnX - (c * cOfMX - s * cOfMY);
    let ty = cOnY - (s * cOfMX + c * cOfMY);

    // 2D symmetric point-to-segment ICP + weighted algebraic 2D Procrustes.
    for (let iter = 0; iter < FLAT_CUT_ICP_ITERS; iter++) {
      const srcX: number[] = [];
      const srcY: number[] = [];
      const dstX: number[] = [];
      const dstY: number[] = [];
      const wts: number[] = [];
      const d2s: number[] = [];

      // Forward: ofM samples -> onPolys
      for (const [px, py] of ofMSamples) {
        const rx = c * px - s * py + tx;
        const ry = s * px + c * py + ty;
        const hit = closestOnLoops(rx, ry, onPolys);
        srcX.push(px);
        srcY.push(py);
        dstX.push(hit.qx);
        dstY.push(hit.qy);
        wts.push(1);
        d2s.push(hit.d2);
      }

      // Reverse: on samples -> ofMPolys, solved in inverse frame then brought back into pairs (p_ofM, q_on)
      const invTx = -(c * tx + s * ty);
      const invTy = -(-s * tx + c * ty);
      for (const [qx, qy] of onSamples) {
        const px = c * qx + s * qy + invTx;
        const py = -s * qx + c * qy + invTy;
        const hit = closestOnLoops(px, py, ofMPolys);
        srcX.push(hit.qx);
        srcY.push(hit.qy);
        dstX.push(qx);
        dstY.push(qy);
        wts.push(invWeight);
        d2s.push(hit.d2);
      }

      // Outlier trimming after iteration 0 based on median distance.
      const sortedD2 = d2s.slice().sort((a, b) => a - b);
      const medD = Math.sqrt(sortedD2[sortedD2.length >> 1]!);
      const cut2 = iter > 0 ? Math.max(2.5 * medD, 1.0) ** 2 : Infinity;
      for (let i = 0; i < wts.length; i++) {
        if (d2s[i]! > cut2) wts[i] = 0;
      }

      // Compatible inner feature centroids.
      if (onInner.length > 0 && ofInner.length > 0) {
        for (let j = 0; j < ofInner.length; j++) {
          const lj = ofInner[j]!;
          const [px, py] = ofMInnerCentroids[j]!;
          const rx = c * px - s * py + tx;
          const ry = s * px + c * py + ty;
          let bestI = -1;
          let bestDist = innerTol * 2;
          for (let i = 0; i < onInner.length; i++) {
            const li = onInner[i]!;
            if (innerKindsCompatible(li.kind, lj.kind) < 0) continue;
            const ratio =
              Math.min(li.diameterMm, lj.diameterMm) / Math.max(li.diameterMm, lj.diameterMm);
            if (ratio < FLAT_CUT_FEATURE_SIZE_RATIO) continue;
            const d = Math.hypot(rx - li.centroid[0], ry - li.centroid[1]);
            if (d < bestDist) {
              bestDist = d;
              bestI = i;
            }
          }
          if (bestI >= 0) {
            srcX.push(px);
            srcY.push(py);
            dstX.push(onInner[bestI]!.centroid[0]);
            dstY.push(onInner[bestI]!.centroid[1]);
            wts.push(FLAT_CUT_INNER_ICP_WEIGHT);
          }
        }
      }

      // Weighted 2D Procrustes.
      let wSum = 0;
      let sxMean = 0;
      let syMean = 0;
      let dxMean = 0;
      let dyMean = 0;
      for (let i = 0; i < wts.length; i++) {
        const w = wts[i]!;
        if (w <= 0) continue;
        wSum += w;
        sxMean += w * srcX[i]!;
        syMean += w * srcY[i]!;
        dxMean += w * dstX[i]!;
        dyMean += w * dstY[i]!;
      }
      if (wSum <= 0) break;
      sxMean /= wSum;
      syMean /= wSum;
      dxMean /= wSum;
      dyMean /= wSum;

      let C = 0;
      let S = 0;
      for (let i = 0; i < wts.length; i++) {
        const w = wts[i]!;
        if (w <= 0) continue;
        const ax = srcX[i]! - sxMean;
        const ay = srcY[i]! - syMean;
        const bx = dstX[i]! - dxMean;
        const by = dstY[i]! - dyMean;
        C += w * (ax * bx + ay * by);
        S += w * (ax * by - ay * bx);
      }
      const len = Math.hypot(C, S);
      const nextC = len > 1e-12 ? C / len : c;
      const nextS = len > 1e-12 ? S / len : s;
      const nextTx = dxMean - (nextC * sxMean - nextS * syMean);
      const nextTy = dyMean - (nextS * sxMean + nextC * syMean);

      const moveStep = Math.hypot(nextTx - tx, nextTy - ty);
      const rotStep = Math.hypot(nextC - c, nextS - s);
      c = nextC;
      s = nextS;
      tx = nextTx;
      ty = nextTy;
      if (moveStep < 1e-5 && rotStep < 1e-6) break;
    }

    // Evaluate symmetric outer error.
    const allD2: number[] = [];
    let sumD2 = 0;
    for (const [px, py] of ofMSamples) {
      const rx = c * px - s * py + tx;
      const ry = s * px + c * py + ty;
      const d2 = closestOnLoops(rx, ry, onPolys).d2;
      allD2.push(d2);
      sumD2 += d2;
    }
    const invTx = -(c * tx + s * ty);
    const invTy = -(-s * tx + c * ty);
    for (const [qx, qy] of onSamples) {
      const px = c * qx + s * qy + invTx;
      const py = -s * qx + c * qy + invTy;
      const d2 = closestOnLoops(px, py, ofMPolys).d2;
      allD2.push(d2);
      sumD2 += d2;
    }
    const outerRmsMm = Math.sqrt(sumD2 / allD2.length);
    allD2.sort((a, b) => a - b);
    const p95Idx = Math.min(allD2.length - 1, Math.floor(0.95 * allD2.length));
    const outerP95Mm = Math.sqrt(allD2[p95Idx]!);
    if (outerRmsMm > rmsLimit || outerP95Mm > maxLimit) continue;

    // Greedy inner feature matching + collision / unmatched peg checks.
    const onMatched = new Uint8Array(onInner.length);
    const ofMatched = new Uint8Array(ofInner.length);
    let pegCollisions = 0;
    const featureCandidates: {
      i: number;
      j: number;
      d: number;
      compat: number;
    }[] = [];

    for (let j = 0; j < ofInner.length; j++) {
      const lj = ofInner[j]!;
      const [px, py] = ofMInnerCentroids[j]!;
      const rx = c * px - s * py + tx;
      const ry = s * px + c * py + ty;
      for (let i = 0; i < onInner.length; i++) {
        const li = onInner[i]!;
        const d = Math.hypot(rx - li.centroid[0], ry - li.centroid[1]);
        if (d > innerTol) continue;
        const compat = innerKindsCompatible(li.kind, lj.kind);
        if (compat < 0) {
          if (li.kind === 'peg' && lj.kind === 'peg') pegCollisions++;
          continue;
        }
        const ratio =
          Math.min(li.diameterMm, lj.diameterMm) / Math.max(li.diameterMm, lj.diameterMm);
        if (ratio < FLAT_CUT_FEATURE_SIZE_RATIO) continue;
        featureCandidates.push({ i, j, d, compat });
      }
    }
    if (pegCollisions > 0) continue;

    featureCandidates.sort((a, b) => a.d - b.d || b.compat - a.compat);
    let matchedFeatures = 0;
    let pegRecessMatches = 0;
    let recessMatches = 0;
    let innerSumD2 = 0;
    let innerSamplesCount = 0;

    for (const cand of featureCandidates) {
      if (onMatched[cand.i] || ofMatched[cand.j]) continue;
      onMatched[cand.i] = 1;
      ofMatched[cand.j] = 1;
      matchedFeatures++;
      const ki = onInner[cand.i]!.kind;
      const kj = ofInner[cand.j]!.kind;
      if ((ki === 'peg' && kj === 'recess') || (ki === 'recess' && kj === 'peg'))
        pegRecessMatches++;
      else if (ki === 'recess' && kj === 'recess') recessMatches++;

      const onPoly = [onInnerPolys[cand.i]!];
      const ofMPoly = [ofMInnerPolys[cand.j]!];
      for (const [px, py] of ofMInnerSamples[cand.j]!) {
        const rx = c * px - s * py + tx;
        const ry = s * px + c * py + ty;
        innerSumD2 += closestOnLoops(rx, ry, onPoly).d2;
        innerSamplesCount++;
      }
      for (const [qx, qy] of onInner[cand.i]!.samples) {
        const px = c * qx + s * qy + invTx;
        const py = -s * qx + c * qy + invTy;
        innerSumD2 += closestOnLoops(px, py, ofMPoly).d2;
        innerSamplesCount++;
      }
    }

    let unmatchedPegs = 0;
    for (let i = 0; i < onInner.length; i++)
      if (!onMatched[i] && onInner[i]!.kind === 'peg') unmatchedPegs++;
    for (let j = 0; j < ofInner.length; j++)
      if (!ofMatched[j] && ofInner[j]!.kind === 'peg') unmatchedPegs++;
    if (unmatchedPegs > 0) continue;
    if (onInner.length > 0 && ofInner.length > 0 && matchedFeatures === 0) continue;

    const innerBoundaryRmsMm =
      innerSamplesCount > 0 ? Math.sqrt(innerSumD2 / innerSamplesCount) : 0;

    // Lower score is better: normalised outer error + normalised inner error - feature bonus.
    const normOuter = outerRmsMm / rmsLimit + 0.5 * (outerP95Mm / maxLimit);
    const normInner = innerBoundaryRmsMm / Math.max(0.5, innerTol);
    const featureBonus = pegRecessMatches * 0.4 + recessMatches * 0.25 + matchedFeatures * 0.05;
    const score = normOuter + normInner - featureBonus;

    const { rotation, translation } = reconstructTransform(on, of, c, s, tx, ty);
    results.push({
      match: {
        rotation,
        translation,
        outerRmsMm,
        outerP95Mm,
        innerBoundaryRmsMm,
        matchedFeatures,
        pegRecessMatches,
        recessMatches,
        score,
      },
      turnAbsW: Math.abs(rotation[3]),
    });
  }

  if (results.length === 0) return null;
  results.sort((a, b) => a.match.score - b.match.score);
  const best = results[0]!;
  // Symmetry tie-breaker: among candidates within FLAT_CUT_SYMMETRY_TIE with equal feature count,
  // prefer the smallest 3D turn (largest |q[3]|).
  let chosen = best;
  for (const cand of results) {
    if (cand.match.score - best.match.score > FLAT_CUT_SYMMETRY_TIE) break;
    if (cand.match.matchedFeatures < best.match.matchedFeatures) continue;
    if (
      cand.match.matchedFeatures > chosen.match.matchedFeatures ||
      cand.turnAbsW > chosen.turnAbsW + 1e-6
    ) {
      chosen = cand;
    }
  }
  return chosen.match;
}

/**
 * Computes rotation-invariant silhouette distinctiveness in 2D: non-rectangular / complex
 * outlines score higher than plain rectangular print-bed bottoms so terrain cut faces win over
 * flat undersides when both parts share similar box footprints.
 */
function silhouetteComplexity(outline: FlatCutOutline): number {
  if (outline.outer.length === 0) return 0;
  const allSamples = outline.outer.flatMap((l) => l.samples);
  const angle = principalAngle2(allSamples, outline.centroid[0], outline.centroid[1]) ?? 0;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let areaSum = 0;
  let vertSum = 0;
  for (const loop of outline.outer) {
    areaSum += loop.signedAreaMm2;
    vertSum += loop.points.length;
    for (const [x, y] of loop.points) {
      const rx = c * x + s * y;
      const ry = -s * x + c * y;
      if (rx < minU) minU = rx;
      if (rx > maxU) maxU = rx;
      if (ry < minV) minV = ry;
      if (ry > maxV) maxV = ry;
    }
  }
  const obbArea = (maxU - minU) * (maxV - minV);
  const fill = obbArea > 0 ? Math.min(1, areaSum / obbArea) : 1;
  // A plain 4-vertex rectangle has OBB fill ~ 1 and 4 vertices; wavy/stepped terrain cuts
  // deviate from fill = 1 and carry more vertices or multiple islands.
  const vertexSignal = Math.min(20, Math.max(0, vertSum - 4)) * 0.1;
  const concavitySignal = Math.max(0, 1 - fill) * 4;
  const islandSignal = (outline.outer.length - 1) * 1.5;
  return vertexSignal + concavitySignal + islandSignal;
}

/**
 * Ranks a matched pair of planar faces for `proposedJoints`:
 * peg↔recess > recess↔recess > irregular silhouette complexity > tight match > larger shared area.
 */
export function facePairRank(on: FlatCutOutline, of: FlatCutOutline, match: FlatCutMatch): number {
  const area = Math.min(on.areaMm2, of.areaMm2);
  const complexity = (silhouetteComplexity(on) + silhouetteComplexity(of)) / 2;
  return (
    match.pegRecessMatches * 1000 +
    match.recessMatches * 400 +
    match.matchedFeatures * 100 +
    complexity * 50 +
    Math.log1p(area) * 2 -
    match.score * 20
  );
}
