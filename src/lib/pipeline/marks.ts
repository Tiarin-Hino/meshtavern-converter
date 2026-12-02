/**
 * Marks where two parts meet (issue #93, design note docs/design/patches-where-parts-meet.md
 * §3.1, §5.1–5.2, §5.6): a mark is a patch, an area of a part's surface made by taps and brush
 * dabs recorded as points in its file's coordinates. Two patches that touch are a pair; where two
 * parts meet is one or more pairs. The worker resolves the strokes on the full-detail mesh with
 * the file's search tree, and owns the marks while a question is open (`applyMeetAction`).
 *
 * Deterministic: only + - * / and sqrt on the geometry, so a patch resolves to the same triangles
 * on every machine.
 */
import type { Vec3 } from './base';
import type { TriangleBvh } from './bvh';
import type { IndexedMesh } from './mesh';
import { quarterTurnAxis, TO_Y_UP } from './orient';
import {
  apply,
  dot,
  fromAxisAngle,
  IDENTITY,
  invert,
  isIdentityRotation,
  multiply,
  normalise,
  normaliseRotation,
  toMatrix,
  type Rotation,
} from './rotation';

/** Where two parts meet: their pairs, and what the person adjusted at the final view. */
export interface Meeting {
  pairs: PatchPair[];
  /** Along the mean normal of the `on` patches, positive away from the surface. */
  liftMm?: number;
  /** About that normal through the centre of the `on` patches, degrees. */
  turnDeg?: number;
  /** Free 3D translation delta in target coordinates, mm (#205). */
  moveMm?: Vec3;
  /** Free 3D rotation delta about the moved fit pivot in target coordinates, unit quaternion (#205). */
  rotate?: Rotation;
  /** `keep`: the part is never turned. `free`: it is turned to fit. Left out: the least change that fits (§5.4). */
  turn?: 'keep' | 'free';
}

/** A part placed against another: every pair's `on.file` is `onto` (or in `ontoFiles`), every `of.file` is `part`. */
export interface PartJoint extends Meeting {
  /** The part placed: a figure part that is not the body. */
  part: number;
  /** The primary part it is placed against: the body or a part already placed. */
  onto: number;
  /**
   * The files that were put together when the joint was marked, so a replay bridges the same
   * seams (#212): written on every marked joint from the third part on, whether or not its marks
   * reach more than one of them.
   */
  ontoFiles?: number[];
}

/**
 * A tap's surface normal takes the triangles near the point whose normal is within this angle
 * of the nearest triangle's: the other wall of a thin recess and the rim of a hole stay out.
 * _(proposal)_
 */
export const TAP_NORMAL_CONE_DEG = 60;

const CONE_COS = Math.cos((TAP_NORMAL_CONE_DEG * Math.PI) / 180);

/** A triangle's normal times twice its area, from its winding. */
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

/**
 * A direction or a point turned by a rotation; a quarter turn swaps and negates exactly, as
 * `orientAndPlace` turns the mesh, so a patch on an axis-aligned face keeps an exact normal.
 */
export function turnVector(rotation: Rotation, v: Vec3): Vec3 {
  const axis = quarterTurnAxis(rotation);
  return axis ? TO_Y_UP[axis](v[0], v[1], v[2]) : apply(rotation, v);
}

/** One thing a person did on a part's surface, in that file's coordinates (`file` when spanning assembled parts). */
export type Stroke =
  /** A tap: the surface around this point that faces the same way (§5.2). */
  | { tap: Vec3; file?: number }
  /** A flat-face tap: the coplanar flat surface around this point, stopping at creases, pegs, and holes. */
  | { flat: Vec3; file?: number }
  /** A dab of the brush: every triangle within the radius that faces the way the surface does at the point. */
  | { brush: Vec3; radiusMm: number; file?: number }
  /** A dab of the eraser: every triangle of the patch within the radius. */
  | { erase: Vec3; radiusMm: number; file?: number };

/** A patch as the person made it: what is recorded. */
export interface PatchPick {
  file: number;
  strokes: Stroke[];
}

/** A resolved patch without its triangles, in the frame stated where it is used. */
export interface PatchSummary {
  file: number;
  areaMm2: number;
  /** Area-weighted centre and mean normal. */
  centre: Vec3;
  normal: Vec3;
  /** |Σ area × normal| / Σ area: 1 for a flat patch, towards 0 for one that wraps around. */
  flatness: number;
}

/** A patch as resolved on its file's welded mesh, file coordinates. */
export interface Patch extends PatchSummary {
  /** Triangle indices into the welded mesh, ascending. */
  triangles: Uint32Array;
}

/** Two patches that touch: `on` the part in place (the base, the body), `of` the part that goes there. */
export interface PatchPair {
  on: PatchPick;
  of: PatchPick;
}

/**
 * One tap once the file's tree exists: the ray, the growth and the summary, on an ordinary corpus
 * mini, development PC, Node. `scripts/measure-fit.mjs` measures it. _(proposal)_
 */
export const PICK_BUDGET_MS = 20;
/** At most this many pairs where two parts meet; more are ignored. _(proposal)_ */
export const MAX_PAIRS = 4;
/** At most this many strokes make a patch; more are refused with `stroke-limit`. _(proposal)_ */
export const MAX_STROKES = 2000;
/** A tap's surface normal: the triangles within this distance of the point... _(proposal)_ */
export const TAP_NORMAL_RADIUS_MM = 1;
/** A tap takes triangles whose surface lies within this distance of the point... _(proposal)_ */
export const TAP_REACH_MM = 3;
/** ...whose normal is within this angle of the surface's normal at the point... _(proposal)_ */
export const TAP_CONE_DEG = 30;
/** ...and within this angle of the triangle it is reached from, across a shared edge. _(proposal)_ */
export const TAP_CREASE_DEG = 40;
/** A flat-face tap accepts connected triangles within this angle of the seed normal... _(proposal)_ */
export const FLAT_FACE_ANGLE_DEG = 8;
/** ...and whose three corners lie within this distance of the seed triangle's plane. _(proposal)_ */
export const FLAT_FACE_PLANE_MM = 0.25;
/** Maximum seam gap (mm) bridged across touching assembled parts for flat-face and tap strokes (#212). _(proposal)_ */
export const SEAM_BRIDGE_MM = 0.5;

const TAP_CONE_COS = Math.cos((TAP_CONE_DEG * Math.PI) / 180);
const TAP_CREASE_COS = Math.cos((TAP_CREASE_DEG * Math.PI) / 180);
const FLAT_FACE_COS = Math.cos((FLAT_FACE_ANGLE_DEG * Math.PI) / 180);

const unitNormal = (positions: Float32Array, indices: Uint32Array, t: number): Vec3 =>
  normalise(areaNormal(positions, indices, t));

/**
 * The surface's normal at a point (§5.2 step 2): the area-weighted mean of the triangles within
 * `TAP_NORMAL_RADIUS_MM` whose normal is within `TAP_NORMAL_CONE_DEG` of the nearest triangle's,
 * the nearest always among them. Null for a mesh without triangles.
 */
function surfaceAt(
  mesh: IndexedMesh,
  tree: TriangleBvh,
  point: Vec3,
): { seed: number; normal: Vec3 } | null {
  const hit = tree.closest(
    { triangle: -1, u: 0, v: 0, w: 0, distanceSquared: Infinity },
    point[0],
    point[1],
    point[2],
    Infinity,
  );
  const seed = hit.triangle;
  if (seed < 0) return null;
  const { positions, indices } = mesh;
  const own = unitNormal(positions, indices, seed);
  const near: number[] = [];
  tree.within(point[0], point[1], point[2], TAP_NORMAL_RADIUS_MM, (t) => near.push(t));
  near.sort((a, b) => a - b);
  const seedArea = areaNormal(positions, indices, seed);
  let sx = seedArea[0];
  let sy = seedArea[1];
  let sz = seedArea[2];
  for (const t of near) {
    if (t === seed) continue;
    const n = areaNormal(positions, indices, t);
    const length = Math.sqrt(dot(n, n));
    if (length > 0 && dot(n, own) >= CONE_COS * length) {
      sx += n[0];
      sy += n[1];
      sz += n[2];
    }
  }
  const normal = normalise([sx, sy, sz]);
  return { seed, normal: dot(normal, normal) > 0 ? normal : own };
}

/** Which triangles use each vertex, and a mark per triangle for a walk: built once per mesh. */
interface SurfaceIndex {
  /** `list[offsets[v]]` to `list[offsets[v + 1]]`: the triangles that use vertex `v`. */
  offsets: Uint32Array;
  list: Uint32Array;
  /** The walk a triangle was last taken by. */
  stamp: Uint32Array;
  walk: number;
}

const surfaceIndexes = new WeakMap<IndexedMesh, SurfaceIndex>();

/**
 * The vertex-to-triangle index of a mesh, built on its first tap and kept with it: a tap walks
 * from triangle to triangle through it, so its cost follows the patch it takes, not everything
 * within reach (61 000 triangles within 3 mm on a dense 1.25 M-triangle sculpt).
 */
/** Releases a mesh's tap index: the pipeline drops it with the trees, before the size step. */
export function dropSurfaceIndex(mesh: IndexedMesh): void {
  surfaceIndexes.delete(mesh);
}

export function surfaceIndexOf(mesh: IndexedMesh): SurfaceIndex {
  const known = surfaceIndexes.get(mesh);
  if (known) return known;
  const { positions, indices } = mesh;
  const vertices = positions.length / 3;
  const offsets = new Uint32Array(vertices + 1);
  for (let i = 0; i < indices.length; i++) offsets[indices[i]! + 1]!++;
  for (let v = 0; v < vertices; v++) offsets[v + 1]! += offsets[v]!;
  const list = new Uint32Array(indices.length);
  const fill = offsets.slice(0, vertices);
  for (let i = 0; i < indices.length; i++) list[fill[indices[i]!]!++] = (i / 3) | 0;
  const index = {
    offsets,
    list,
    stamp: new Uint32Array(indices.length / 3),
    walk: 0,
  };
  surfaceIndexes.set(mesh, index);
  return index;
}

/** Walks connected triangles from `seed` across shared edges while `accept(next, fromNormal)` holds. */
function walkSharedEdges(
  mesh: IndexedMesh,
  seed: number,
  accept: (next: number, fromNormal: Vec3) => boolean,
): number[] {
  const { positions, indices } = mesh;
  const index = surfaceIndexOf(mesh);
  if (index.walk === 0xffffffff) {
    index.stamp.fill(0);
    index.walk = 0;
  }
  const walk = ++index.walk;
  const uses = (t: number, v: number): boolean =>
    indices[t * 3] === v || indices[t * 3 + 1] === v || indices[t * 3 + 2] === v;
  const taken = [seed];
  index.stamp[seed] = walk;
  for (let at = 0; at < taken.length; at++) {
    const from = taken[at]!;
    const fromNormal = unitNormal(positions, indices, from);
    for (let k = 0; k < 3; k++) {
      const a = indices[from * 3 + k]!;
      const b = indices[from * 3 + ((k + 1) % 3)]!;
      // The triangles across edge a–b: those of vertex a that use b too.
      for (let i = index.offsets[a]!; i < index.offsets[a + 1]!; i++) {
        const next = index.list[i]!;
        if (next === from || index.stamp[next] === walk || !uses(next, b)) continue;
        if (!accept(next, fromNormal)) continue;
        index.stamp[next] = walk;
        taken.push(next);
      }
    }
  }
  return taken;
}

/**
 * The triangles a tap takes (§5.2): from the nearest, across shared edges, those whose surface
 * lies within reach and that face the same way. A triangle refused from one neighbour may still
 * join from another: the result is the closure, whatever the order of the walk.
 */
function tapTriangles(mesh: IndexedMesh, tree: TriangleBvh, point: Vec3): number[] {
  const surface = surfaceAt(mesh, tree, point);
  if (!surface) return [];
  const { positions, indices } = mesh;
  const [px, py, pz] = point;
  const reach2 = TAP_REACH_MM * TAP_REACH_MM;
  return walkSharedEdges(mesh, surface.seed, (next, fromNormal) => {
    if (tree.distanceSquaredTo(next, px, py, pz) > reach2) return false;
    const n = unitNormal(positions, indices, next);
    return dot(n, surface.normal) >= TAP_CONE_COS && dot(n, fromNormal) >= TAP_CREASE_COS;
  });
}

function flatFaceFromSeed(
  mesh: IndexedMesh,
  seed: number,
  seedNormal: Vec3,
  planeD: number,
): number[] {
  const { positions, indices } = mesh;
  return walkSharedEdges(mesh, seed, (next) => {
    const n = unitNormal(positions, indices, next);
    if (dot(n, seedNormal) < FLAT_FACE_COS) return false;
    for (let k = 0; k < 3; k++) {
      const i = indices[next * 3 + k]! * 3;
      const d =
        seedNormal[0] * positions[i]! +
        seedNormal[1] * positions[i + 1]! +
        seedNormal[2] * positions[i + 2]!;
      if (Math.abs(d - planeD) > FLAT_FACE_PLANE_MM) return false;
    }
    return true;
  });
}

/**
 * The coplanar flat face containing `point`: walks across shared edges without a radius limit,
 * keeping triangles whose normal stays within `FLAT_FACE_ANGLE_DEG` of the seed triangle and whose
 * three corners lie within `FLAT_FACE_PLANE_MM` of its plane. Excludes side walls, pegs, and recesses.
 */
function flatFaceTriangles(mesh: IndexedMesh, tree: TriangleBvh, point: Vec3): number[] {
  const hit = tree.closest(
    { triangle: -1, u: 0, v: 0, w: 0, distanceSquared: Infinity },
    point[0],
    point[1],
    point[2],
    Infinity,
  );
  const seed = hit.triangle;
  if (seed < 0) return [];
  const { positions, indices } = mesh;
  const seedNormal = unitNormal(positions, indices, seed);
  if (dot(seedNormal, seedNormal) === 0) return [seed];
  const va = indices[seed * 3]! * 3;
  const planeD =
    seedNormal[0] * positions[va]! +
    seedNormal[1] * positions[va + 1]! +
    seedNormal[2] * positions[va + 2]!;
  return flatFaceFromSeed(mesh, seed, seedNormal, planeD);
}

/** Applies one stroke to a patch's triangles (§5.1): a brush drag costs one stroke at a time. */
export function applyStroke(
  mesh: IndexedMesh,
  tree: TriangleBvh,
  set: Set<number>,
  stroke: Stroke,
): void {
  if ('tap' in stroke) {
    for (const t of tapTriangles(mesh, tree, stroke.tap)) set.add(t);
    return;
  }
  if ('flat' in stroke) {
    for (const t of flatFaceTriangles(mesh, tree, stroke.flat)) set.add(t);
    return;
  }
  if ('erase' in stroke) {
    const [x, y, z] = stroke.erase;
    tree.within(x, y, z, stroke.radiusMm, (t) => set.delete(t));
    return;
  }
  const surface = surfaceAt(mesh, tree, stroke.brush);
  if (!surface) return;
  const { positions, indices } = mesh;
  const [x, y, z] = stroke.brush;
  // Facing the way the surface does: the other side of a thin wall stays out.
  tree.within(x, y, z, stroke.radiusMm, (t) => {
    if (dot(areaNormal(positions, indices, t), surface.normal) > 0) set.add(t);
  });
}

/** Area, centre, mean normal and flatness of a set of triangles (§3.1), in the mesh's coordinates. */
export function summarise(file: number, mesh: IndexedMesh, triangles: Uint32Array): Patch {
  const { positions, indices } = mesh;
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (const t of triangles) {
    const n = areaNormal(positions, indices, t);
    const twice = Math.sqrt(dot(n, n));
    const a = indices[t * 3]! * 3;
    const b = indices[t * 3 + 1]! * 3;
    const c = indices[t * 3 + 2]! * 3;
    twiceArea += twice;
    cx += (twice * (positions[a]! + positions[b]! + positions[c]!)) / 3;
    cy += (twice * (positions[a + 1]! + positions[b + 1]! + positions[c + 1]!)) / 3;
    cz += (twice * (positions[a + 2]! + positions[b + 2]! + positions[c + 2]!)) / 3;
    nx += n[0];
    ny += n[1];
    nz += n[2];
  }
  const sum: Vec3 = [nx, ny, nz];
  return {
    file,
    triangles,
    areaMm2: twiceArea / 2,
    centre: twiceArea > 0 ? [cx / twiceArea, cy / twiceArea, cz / twiceArea] : [0, 0, 0],
    normal: normalise(sum),
    flatness: twiceArea > 0 ? Math.sqrt(dot(sum, sum)) / twiceArea : 0,
  };
}

/** A patch resolved on its file's welded mesh (§5.1): the strokes in order, at most `MAX_STROKES`. */
export function resolvePatch(mesh: IndexedMesh, tree: TriangleBvh, pick: PatchPick): Patch {
  const set = new Set<number>();
  for (const stroke of pick.strokes.slice(0, MAX_STROKES)) applyStroke(mesh, tree, set, stroke);
  return summarise(pick.file, mesh, Uint32Array.from([...set].sort((a, b) => a - b)));
}

const sameVec3 = (a: Vec3, b: Vec3): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

function sameStroke(a: Stroke, b: Stroke): boolean {
  if (a === b) return true;
  if ((a.file ?? -1) !== (b.file ?? -1)) return false;
  if ('tap' in a) return 'tap' in b && sameVec3(a.tap, b.tap);
  if ('flat' in a) return 'flat' in b && sameVec3(a.flat, b.flat);
  if ('brush' in a) return 'brush' in b && a.radiusMm === b.radiusMm && sameVec3(a.brush, b.brush);
  return 'erase' in b && a.radiusMm === b.radiusMm && sameVec3(a.erase, b.erase);
}

function isStrokePrefix(prefix: readonly Stroke[], full: readonly Stroke[]): boolean {
  if (prefix.length > full.length) return false;
  for (let i = 0; i < prefix.length; i++) if (!sameStroke(prefix[i]!, full[i]!)) return false;
  return true;
}

/** An already-placed assembled file, with its transform into the assembly's anchor frame (#212). */
export interface PlacedFile {
  file: number;
  mesh: IndexedMesh;
  tree: TriangleBvh;
  rotation: Rotation;
  translation: Vec3;
}

/** A resolved multi-file patch across assembled parts, summarised in the anchor frame (#212). */
export interface ResolvedMultiPatch {
  byFile: Map<number, Uint32Array>;
  summary: PatchSummary;
}

const toAnchorPoint = (pf: PlacedFile, p: Vec3): Vec3 => {
  const turned = apply(pf.rotation, p);
  return [
    turned[0] + pf.translation[0],
    turned[1] + pf.translation[1],
    turned[2] + pf.translation[2],
  ];
};

const toLocalPoint = (pf: PlacedFile, p: Vec3): Vec3 =>
  apply(invert(pf.rotation), [
    p[0] - pf.translation[0],
    p[1] - pf.translation[1],
    p[2] - pf.translation[2],
  ]);

function distSqSegSeg(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): number {
  const d1x = q1[0] - p1[0];
  const d1y = q1[1] - p1[1];
  const d1z = q1[2] - p1[2];
  const d2x = q2[0] - p2[0];
  const d2y = q2[1] - p2[1];
  const d2z = q2[2] - p2[2];
  const rx = p1[0] - p2[0];
  const ry = p1[1] - p2[1];
  const rz = p1[2] - p2[2];
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s: number;
  let t: number;
  if (a <= 1e-12 && e <= 1e-12) return rx * rx + ry * ry + rz * rz;
  if (a <= 1e-12) {
    s = 0;
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-12) {
      t = 0;
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom !== 0 ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }
  const cx = rx + d1x * s - d2x * t;
  const cy = ry + d1y * s - d2y * t;
  const cz = rz + d1z * s - d2z * t;
  return cx * cx + cy * cy + cz * cz;
}

/** Boundary segments of `triangles` on `pf` in anchor frame, plus their expanded AABB. */
function boundarySegmentsInAnchor(
  pf: PlacedFile,
  triangles: readonly number[],
  pad: number,
): {
  segments: { a: Vec3; b: Vec3 }[];
  vertices: Vec3[];
  box: { min: Vec3; max: Vec3 };
} | null {
  const { positions, indices } = pf.mesh;
  const vertexCount = positions.length / 3;
  const counts = new Map<number, number>();
  const edgeMap = new Map<number, [number, number]>();
  for (const t of triangles) {
    const verts = [indices[t * 3]!, indices[t * 3 + 1]!, indices[t * 3 + 2]!] as const;
    for (let k = 0; k < 3; k++) {
      const u = verts[k]!;
      const v = verts[(k + 1) % 3]!;
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
      const key = lo * vertexCount + hi;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (!edgeMap.has(key)) edgeMap.set(key, [u, v]);
    }
  }
  const segments: { a: Vec3; b: Vec3 }[] = [];
  const vertAnchor = new Map<number, Vec3>();
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const pointOf = (idx: number): Vec3 => {
    let p = vertAnchor.get(idx);
    if (!p) {
      p = toAnchorPoint(pf, [
        positions[idx * 3]!,
        positions[idx * 3 + 1]!,
        positions[idx * 3 + 2]!,
      ]);
      vertAnchor.set(idx, p);
      for (let k = 0; k < 3; k++) {
        if (p[k]! < min[k]!) min[k] = p[k]!;
        if (p[k]! > max[k]!) max[k] = p[k]!;
      }
    }
    return p;
  };
  for (const [key, count] of counts) {
    if (count !== 1) continue;
    const [u, v] = edgeMap.get(key)!;
    segments.push({ a: pointOf(u), b: pointOf(v) });
  }
  if (segments.length === 0) return null;
  return {
    segments,
    vertices: [...vertAnchor.values()],
    box: {
      min: [min[0] - pad, min[1] - pad, min[2] - pad],
      max: [max[0] + pad, max[1] + pad, max[2] + pad],
    },
  };
}

function localBoxFromAnchor(
  pf: PlacedFile,
  box: { min: Vec3; max: Vec3 },
): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let mask = 0; mask < 8; mask++) {
    const corner = toLocalPoint(pf, [
      mask & 1 ? box.max[0] : box.min[0],
      mask & 2 ? box.max[1] : box.min[1],
      mask & 4 ? box.max[2] : box.min[2],
    ]);
    for (let k = 0; k < 3; k++) {
      if (corner[k]! < min[k]!) min[k] = corner[k]!;
      if (corner[k]! > max[k]!) max[k] = corner[k]!;
    }
  }
  return { min, max };
}

function triangleTouchesBoundary(
  otherPf: PlacedFile,
  t: number,
  boundary: { segments: { a: Vec3; b: Vec3 }[]; vertices: Vec3[] },
  localVertices: readonly Vec3[],
  bridge2: number,
): boolean {
  const { positions, indices } = otherPf.mesh;
  const triAnchor: [Vec3, Vec3, Vec3] = [0, 1, 2].map((k) => {
    const idx = indices[t * 3 + k]! * 3;
    return toAnchorPoint(otherPf, [positions[idx]!, positions[idx + 1]!, positions[idx + 2]!]);
  }) as [Vec3, Vec3, Vec3];
  for (let k = 0; k < 3; k++) {
    const p2 = triAnchor[k]!;
    const q2 = triAnchor[(k + 1) % 3]!;
    for (const seg of boundary.segments) {
      if (distSqSegSeg(seg.a, seg.b, p2, q2) <= bridge2) return true;
    }
  }
  for (const v of localVertices) {
    if (otherPf.tree.distanceSquaredTo(t, v[0], v[1], v[2]) <= bridge2) return true;
  }
  return false;
}

function applyMultiStroke(
  files: ReadonlyMap<number, PlacedFile>,
  sets: Map<number, Set<number>>,
  stroke: Stroke,
  pickFile: number,
): void {
  const seedFile = stroke.file ?? pickFile;
  const seedPf = files.get(seedFile);
  if (!seedPf) return;
  let seedSet = sets.get(seedFile);
  if (!seedSet) {
    seedSet = new Set<number>();
    sets.set(seedFile, seedSet);
  }
  if (files.size <= 1) {
    applyStroke(seedPf.mesh, seedPf.tree, seedSet, stroke);
    return;
  }
  if ('erase' in stroke) {
    const pA = toAnchorPoint(seedPf, stroke.erase);
    for (const pf of files.values()) {
      const set = sets.get(pf.file);
      if (!set || set.size === 0) continue;
      const pL = toLocalPoint(pf, pA);
      pf.tree.within(pL[0], pL[1], pL[2], stroke.radiusMm, (t) => set.delete(t));
    }
    return;
  }
  if ('brush' in stroke) {
    const surface = surfaceAt(seedPf.mesh, seedPf.tree, stroke.brush);
    if (!surface) return;
    const pA = toAnchorPoint(seedPf, stroke.brush);
    const nA = apply(seedPf.rotation, surface.normal);
    for (const pf of files.values()) {
      const pL = toLocalPoint(pf, pA);
      const nL = apply(invert(pf.rotation), nA);
      let set = sets.get(pf.file);
      if (!set) {
        set = new Set<number>();
        sets.set(pf.file, set);
      }
      const { positions, indices } = pf.mesh;
      pf.tree.within(pL[0], pL[1], pL[2], stroke.radiusMm, (t) => {
        if (dot(areaNormal(positions, indices, t), nL) > 0) set!.add(t);
      });
    }
    return;
  }
  if ('flat' in stroke) {
    const hit = seedPf.tree.closest(
      { triangle: -1, u: 0, v: 0, w: 0, distanceSquared: Infinity },
      stroke.flat[0],
      stroke.flat[1],
      stroke.flat[2],
      Infinity,
    );
    const seed = hit.triangle;
    if (seed < 0) return;
    const { positions, indices } = seedPf.mesh;
    const seedNormalLocal = unitNormal(positions, indices, seed);
    const va = indices[seed * 3]! * 3;
    const seedPointLocal: Vec3 = [positions[va]!, positions[va + 1]!, positions[va + 2]!];
    const seedTris =
      dot(seedNormalLocal, seedNormalLocal) === 0
        ? [seed]
        : flatFaceFromSeed(
            seedPf.mesh,
            seed,
            seedNormalLocal,
            dot(seedNormalLocal, seedPointLocal),
          );
    const visited = new Map<number, Set<number>>([[seedFile, new Set(seedTris)]]);
    for (const t of seedTris) seedSet.add(t);
    if (dot(seedNormalLocal, seedNormalLocal) === 0) return;
    const seedNormalA = apply(seedPf.rotation, seedNormalLocal);
    const seedPointA = toAnchorPoint(seedPf, seedPointLocal);
    const bridge2 = SEAM_BRIDGE_MM * SEAM_BRIDGE_MM;
    const wave: { file: number; tris: number[] }[] = [{ file: seedFile, tris: seedTris }];
    while (wave.length > 0) {
      const current = wave.shift()!;
      const srcPf = files.get(current.file)!;
      const boundary = boundarySegmentsInAnchor(srcPf, current.tris, SEAM_BRIDGE_MM);
      if (!boundary) continue;
      for (const otherPf of files.values()) {
        if (otherPf.file === current.file) continue;
        const otherNormal = apply(invert(otherPf.rotation), seedNormalA);
        const otherPoint = toLocalPoint(otherPf, seedPointA);
        const otherPlaneD = dot(otherNormal, otherPoint);
        const lBox = localBoxFromAnchor(otherPf, boundary.box);
        const candidates: number[] = [];
        otherPf.tree.withinBox(
          lBox.min[0],
          lBox.min[1],
          lBox.min[2],
          lBox.max[0],
          lBox.max[1],
          lBox.max[2],
          (t) => candidates.push(t),
        );
        if (candidates.length === 0) continue;
        let otherVisited = visited.get(otherPf.file);
        if (!otherVisited) {
          otherVisited = new Set<number>();
          visited.set(otherPf.file, otherVisited);
        }
        let otherSet = sets.get(otherPf.file);
        if (!otherSet) {
          otherSet = new Set<number>();
          sets.set(otherPf.file, otherSet);
        }
        const localVertices = boundary.vertices.map((v) => toLocalPoint(otherPf, v));
        const { positions: op, indices: oi } = otherPf.mesh;
        for (const t of candidates) {
          if (otherVisited.has(t)) continue;
          const n = unitNormal(op, oi, t);
          if (dot(n, otherNormal) < FLAT_FACE_COS) continue;
          let coplanar = true;
          for (let k = 0; k < 3; k++) {
            const idx = oi[t * 3 + k]! * 3;
            const d =
              otherNormal[0] * op[idx]! +
              otherNormal[1] * op[idx + 1]! +
              otherNormal[2] * op[idx + 2]!;
            if (Math.abs(d - otherPlaneD) > FLAT_FACE_PLANE_MM) {
              coplanar = false;
              break;
            }
          }
          if (!coplanar || !triangleTouchesBoundary(otherPf, t, boundary, localVertices, bridge2))
            continue;
          const grown = flatFaceFromSeed(otherPf.mesh, t, otherNormal, otherPlaneD);
          const added: number[] = [];
          for (const u of grown) {
            if (otherVisited.has(u)) continue;
            otherVisited.add(u);
            otherSet.add(u);
            added.push(u);
          }
          if (added.length > 0) wave.push({ file: otherPf.file, tris: added });
        }
      }
    }
    return;
  }
  // 'tap' in stroke
  const surface = surfaceAt(seedPf.mesh, seedPf.tree, stroke.tap);
  if (!surface) return;
  const seedTris = tapTriangles(seedPf.mesh, seedPf.tree, stroke.tap);
  for (const t of seedTris) seedSet.add(t);
  const visited = new Map<number, Set<number>>([[seedFile, new Set(seedTris)]]);
  const tapA = toAnchorPoint(seedPf, stroke.tap);
  const normalA = apply(seedPf.rotation, surface.normal);
  const reach2 = TAP_REACH_MM * TAP_REACH_MM;
  const bridge2 = SEAM_BRIDGE_MM * SEAM_BRIDGE_MM;
  const wave: { file: number; tris: number[] }[] = [{ file: seedFile, tris: seedTris }];
  while (wave.length > 0) {
    const current = wave.shift()!;
    const srcPf = files.get(current.file)!;
    const boundary = boundarySegmentsInAnchor(srcPf, current.tris, SEAM_BRIDGE_MM);
    if (!boundary) continue;
    for (const otherPf of files.values()) {
      if (otherPf.file === current.file) continue;
      const otherTap = toLocalPoint(otherPf, tapA);
      const otherNormal = apply(invert(otherPf.rotation), normalA);
      const candidates: number[] = [];
      otherPf.tree.within(otherTap[0], otherTap[1], otherTap[2], TAP_REACH_MM, (t) =>
        candidates.push(t),
      );
      if (candidates.length === 0) continue;
      let otherVisited = visited.get(otherPf.file);
      if (!otherVisited) {
        otherVisited = new Set<number>();
        visited.set(otherPf.file, otherVisited);
      }
      let otherSet = sets.get(otherPf.file);
      if (!otherSet) {
        otherSet = new Set<number>();
        sets.set(otherPf.file, otherSet);
      }
      const localVertices = boundary.vertices.map((v) => toLocalPoint(otherPf, v));
      const { positions: op, indices: oi } = otherPf.mesh;
      for (const t of candidates) {
        if (otherVisited.has(t)) continue;
        const tn = unitNormal(op, oi, t);
        if (dot(tn, otherNormal) < TAP_CONE_COS) continue;
        if (!triangleTouchesBoundary(otherPf, t, boundary, localVertices, bridge2)) continue;
        const grown = walkSharedEdges(otherPf.mesh, t, (next, fromNormal) => {
          if (otherPf.tree.distanceSquaredTo(next, otherTap[0], otherTap[1], otherTap[2]) > reach2)
            return false;
          const n = unitNormal(op, oi, next);
          return dot(n, otherNormal) >= TAP_CONE_COS && dot(n, fromNormal) >= TAP_CREASE_COS;
        });
        const added: number[] = [];
        for (const u of grown) {
          if (otherVisited.has(u)) continue;
          otherVisited.add(u);
          otherSet.add(u);
          added.push(u);
        }
        if (added.length > 0) wave.push({ file: otherPf.file, tris: added });
      }
    }
  }
}

function summariseInAnchor(
  pickFile: number,
  files: ReadonlyMap<number, PlacedFile>,
  sets: ReadonlyMap<number, ReadonlySet<number>>,
): ResolvedMultiPatch {
  const byFile = new Map<number, Uint32Array>();
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (const [file, set] of sets) {
    if (set.size === 0) continue;
    const tris = Uint32Array.from([...set].sort((a, b) => a - b));
    byFile.set(file, tris);
    const pf = files.get(file)!;
    const m = toMatrix(pf.rotation);
    const [tx, ty, tz] = pf.translation;
    const { positions, indices } = pf.mesh;
    for (const t of tris) {
      const ia = indices[t * 3]! * 3;
      const ib = indices[t * 3 + 1]! * 3;
      const ic = indices[t * 3 + 2]! * 3;
      const ax =
        m[0]! * positions[ia]! + m[1]! * positions[ia + 1]! + m[2]! * positions[ia + 2]! + tx;
      const ay =
        m[3]! * positions[ia]! + m[4]! * positions[ia + 1]! + m[5]! * positions[ia + 2]! + ty;
      const az =
        m[6]! * positions[ia]! + m[7]! * positions[ia + 1]! + m[8]! * positions[ia + 2]! + tz;
      const bx =
        m[0]! * positions[ib]! + m[1]! * positions[ib + 1]! + m[2]! * positions[ib + 2]! + tx;
      const by =
        m[3]! * positions[ib]! + m[4]! * positions[ib + 1]! + m[5]! * positions[ib + 2]! + ty;
      const bz =
        m[6]! * positions[ib]! + m[7]! * positions[ib + 1]! + m[8]! * positions[ib + 2]! + tz;
      const qx =
        m[0]! * positions[ic]! + m[1]! * positions[ic + 1]! + m[2]! * positions[ic + 2]! + tx;
      const qy =
        m[3]! * positions[ic]! + m[4]! * positions[ic + 1]! + m[5]! * positions[ic + 2]! + ty;
      const qz =
        m[6]! * positions[ic]! + m[7]! * positions[ic + 1]! + m[8]! * positions[ic + 2]! + tz;
      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = qx - ax;
      const vy = qy - ay;
      const vz = qz - az;
      const n0 = uy * vz - uz * vy;
      const n1 = uz * vx - ux * vz;
      const n2 = ux * vy - uy * vx;
      const twice = Math.sqrt(n0 * n0 + n1 * n1 + n2 * n2);
      twiceArea += twice;
      cx += (twice * (ax + bx + qx)) / 3;
      cy += (twice * (ay + by + qy)) / 3;
      cz += (twice * (az + bz + qz)) / 3;
      nx += n0;
      ny += n1;
      nz += n2;
    }
  }
  const sum: Vec3 = [nx, ny, nz];
  return {
    byFile,
    summary: {
      file: pickFile,
      areaMm2: twiceArea / 2,
      centre: twiceArea > 0 ? [cx / twiceArea, cy / twiceArea, cz / twiceArea] : [0, 0, 0],
      normal: normalise(sum),
      flatness: twiceArea > 0 ? Math.sqrt(dot(sum, sum)) / twiceArea : 0,
    },
  };
}

/** Resolves a patch across all already-placed assembled files, bridging coplanar seams (#212). */
export function resolveAssembledPatch(
  files: ReadonlyMap<number, PlacedFile>,
  pick: PatchPick,
): ResolvedMultiPatch {
  const sets = new Map<number, Set<number>>();
  for (const stroke of pick.strokes.slice(0, MAX_STROKES)) {
    applyMultiStroke(files, sets, stroke, pick.file);
  }
  return summariseInAnchor(pick.file, files, sets);
}

/** Incremental cache for multi-file assembled patches while a `parts` meet question is open (#212). */
export function createAssembledPatchCache(
  files: ReadonlyMap<number, PlacedFile>,
  maxEntries = 32,
): { resolve(pick: PatchPick): ResolvedMultiPatch; clear(): void; size(): number } {
  interface Entry {
    file: number;
    strokes: Stroke[];
    sets: Map<number, Set<number>>;
    result: ResolvedMultiPatch;
  }
  const entries: Entry[] = [];
  const promote = (index: number): Entry => {
    const [entry] = entries.splice(index, 1);
    entries.push(entry!);
    return entry!;
  };
  return {
    resolve(pick) {
      const capped = pick.strokes.slice(0, MAX_STROKES);
      let bestIndex = -1;
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i]!;
        if (entry.file !== pick.file || !isStrokePrefix(entry.strokes, capped)) continue;
        if (entry.strokes.length === capped.length) return promote(i).result;
        if (bestIndex < 0 || entry.strokes.length > entries[bestIndex]!.strokes.length)
          bestIndex = i;
      }
      const start = bestIndex >= 0 ? entries[bestIndex]!.strokes.length : 0;
      const sets = new Map<number, Set<number>>();
      if (bestIndex >= 0) {
        for (const [f, s] of entries[bestIndex]!.sets) sets.set(f, new Set(s));
      }
      for (let i = start; i < capped.length; i++)
        applyMultiStroke(files, sets, capped[i]!, pick.file);
      const result = summariseInAnchor(pick.file, files, sets);
      if (maxEntries > 0) {
        entries.push({ file: pick.file, strokes: capped, sets, result });
        while (entries.length > maxEntries) entries.shift();
      }
      return result;
    },
    clear() {
      entries.length = 0;
    },
    size() {
      return entries.length;
    },
  };
}

/**
 * Bounded incremental cache for resolving patches while a meet question is open: avoids O(N²)
 * full replay as brush strokes are appended and evicts old entries at `maxEntries`.
 */
export function createPatchCache(
  meshes: readonly IndexedMesh[],
  treeOf: (file: number) => TriangleBvh,
  maxEntries = 32,
): { resolve(pick: PatchPick): Patch; clear(): void; size(): number } {
  interface Entry {
    file: number;
    strokes: Stroke[];
    set: Set<number>;
    patch: Patch;
  }
  const entries: Entry[] = [];
  const promote = (index: number): Entry => {
    const [entry] = entries.splice(index, 1);
    entries.push(entry!);
    return entry!;
  };
  return {
    resolve(pick) {
      const capped = pick.strokes.slice(0, MAX_STROKES);
      let bestIndex = -1;
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i]!;
        if (entry.file !== pick.file || !isStrokePrefix(entry.strokes, capped)) continue;
        if (entry.strokes.length === capped.length) return promote(i).patch;
        if (bestIndex < 0 || entry.strokes.length > entries[bestIndex]!.strokes.length)
          bestIndex = i;
      }
      const mesh = meshes[pick.file]!;
      const tree = treeOf(pick.file);
      const start = bestIndex >= 0 ? entries[bestIndex]!.strokes.length : 0;
      const set = bestIndex >= 0 ? new Set(entries[bestIndex]!.set) : new Set<number>();
      for (let i = start; i < capped.length; i++) applyStroke(mesh, tree, set, capped[i]!);
      const patch = summarise(pick.file, mesh, Uint32Array.from([...set].sort((a, b) => a - b)));
      if (maxEntries > 0) {
        entries.push({ file: pick.file, strokes: capped, set, patch });
        while (entries.length > maxEntries) entries.shift();
      }
      return patch;
    },
    clear() {
      entries.length = 0;
    },
    size() {
      return entries.length;
    },
  };
}

/**
 * A proposed patch made editable (PM decision 2026-10-01, after the rework): brush dabs that
 * cover it, so it is recorded as strokes like any patch. Greedy over its triangles in ascending
 * order, a dab at each triangle's centroid not yet within a dab's radius of another. The radius
 * grows with the area so a large contact stays within `COVER_STROKES`; the brush may take a rim
 * of up to one radius around the patch.
 */
export function strokesCovering(mesh: IndexedMesh, tree: TriangleBvh, patch: Patch): Stroke[] {
  const radiusMm = Math.min(
    COVER_MAX_RADIUS_MM,
    Math.max(COVER_MIN_RADIUS_MM, Math.sqrt(patch.areaMm2 / (COVER_SHARE * COVER_STROKES))),
  );
  const { positions, indices } = mesh;
  const inPatch = new Set(patch.triangles);
  const covered = new Set<number>();
  const strokes: Stroke[] = [];
  for (const t of patch.triangles) {
    if (covered.has(t)) continue;
    if (strokes.length >= COVER_STROKES) break;
    const a = indices[t * 3]! * 3;
    const b = indices[t * 3 + 1]! * 3;
    const c = indices[t * 3 + 2]! * 3;
    const centre: Vec3 = [
      (positions[a]! + positions[b]! + positions[c]!) / 3,
      (positions[a + 1]! + positions[b + 1]! + positions[c + 1]!) / 3,
      (positions[a + 2]! + positions[b + 2]! + positions[c + 2]!) / 3,
    ];
    strokes.push({ brush: centre, radiusMm });
    covered.add(t);
    tree.within(centre[0], centre[1], centre[2], radiusMm, (u) => {
      if (inPatch.has(u)) covered.add(u);
    });
  }
  return strokes;
}

/** A proposal's patch is covered by dabs at least this wide... _(proposal)_ */
export const COVER_MIN_RADIUS_MM = 0.75;
/** ...and at most this wide... _(proposal)_ */
export const COVER_MAX_RADIUS_MM = 3;
/** ...so that a patch takes about this share of `COVER_STROKES` dabs. _(proposal)_ */
export const COVER_SHARE = 0.4;
/**
 * At most this many dabs cover a proposal: the stroke limit before #202 raised `MAX_STROKES`,
 * kept so a proposal made editable is the same strokes as before. _(proposal)_
 */
export const COVER_STROKES = 400;

/** A patch without its triangles. */
export const summaryOf = ({
  file,
  areaMm2,
  centre,
  normal,
  flatness,
}: PatchSummary): PatchSummary => ({ file, areaMm2, centre, normal, flatness });
/** A pair while it is marked: a side not marked yet is null. */
export interface DraftPair {
  on: PatchPick | null;
  of: PatchPick | null;
}

/** What the person adjusted of one part at the final view: the figure's body at the base question. */
export interface Nudge {
  part: number;
  liftMm: number;
  turnDeg: number;
  moveMm?: Vec3;
  rotate?: Rotation;
  turn?: 'keep' | 'free';
}

/** The person's marks at a meet question. */
export interface MeetDraft {
  pairs: DraftPair[];
  nudges: Nudge[];
}

/** A meet question's state, owned by the worker (§5.6). */
export interface MeetState {
  stage: 'pairs' | 'fitted';
  /** The person's marks; null while the proposal stands. */
  draft: MeetDraft | null;
  /** The base question: the automatic placement's move, lift, turn and rotation (#70, #205), nudged at the final view. */
  automatic: {
    moveMm: [number, number];
    liftMm: number;
    turnDeg: number;
    rotate?: Rotation;
    nudged: boolean;
  };
  /** Earlier drafts, the last first out: one per marking action. */
  history: (MeetDraft | null)[];
}

/** Who is who at a meet question. */
export type MeetContext = {
  baseFile: number | null;
  /** The figure's parts, the body first. */
  figureFiles: readonly number[];
} & (
  | { about: 'base' }
  | {
      about: 'parts';
      /** Sequential 1-by-1 assembly step (#204): attach `next` onto one part of `assembled`. */
      step: { assembled: readonly number[]; next: number };
    }
);

/** A point on a file a finger hit. */
export interface Hit {
  file: number;
  point: Vec3;
}

/** What a finger did at the pairs stop, its targets resolved to files (null where it missed) (§5.6). */
export type MarkingAction =
  | { do: 'tap'; hit: Hit | null; pair: number; flat?: boolean }
  | {
      do: 'brush';
      hits: (Hit | null)[];
      pair: number;
      radiusMm: number;
      erase?: boolean;
    }
  | { do: 'clear'; pair?: number }
  | { do: 'undo' }
  | { do: 'set'; marks: Meeting | PartJoint[] | null }
  | {
      do: 'nudge';
      liftMm?: number;
      turnDeg?: number;
      moveMm?: Vec3;
      rotate?: Rotation;
      reset?: boolean;
      axis?: Vec3;
      turn?: 'keep' | 'free' | null;
    };

/** Why an action did not do what it asked. */
export type MeetNote = 'missed' | 'full' | 'stroke-limit';

/** At most this many earlier drafts are kept for Undo. */
export const UNDO_DEPTH = 50;

const isZeroVec3 = (v: Vec3): boolean =>
  Math.abs(v[0]) < 1e-6 && Math.abs(v[1]) < 1e-6 && Math.abs(v[2]) < 1e-6;

/** A meet question's state before anything was done: the marks the conversion came with, at the pairs stop. */
export function startMeeting(
  marks: Meeting | PartJoint[] | null,
  automatic: {
    moveMm?: [number, number];
    liftMm?: number;
    turnDeg?: number;
    rotate?: Rotation;
  },
  context: MeetContext,
): MeetState {
  return {
    stage: 'pairs',
    draft: draftOf(marks, context),
    automatic: {
      moveMm: automatic.moveMm ? [...automatic.moveMm] : [0, 0],
      liftMm: automatic.liftMm ?? 0,
      turnDeg: automatic.turnDeg ?? 0,
      ...(automatic.rotate &&
        !isIdentityRotation(automatic.rotate) && { rotate: [...automatic.rotate] }),
      nudged: false,
    },
    history: [],
  };
}

/** Whether both sides of a pair are marked. */
export const complete = (pair: DraftPair): pair is PatchPair =>
  pair.on !== null && pair.of !== null;

const copyPick = (pick: PatchPick | null): PatchPick | null =>
  pick && { file: pick.file, strokes: pick.strokes.slice() };

function copyDraft(draft: MeetDraft): MeetDraft {
  return {
    pairs: draft.pairs.map((pair) => ({
      on: copyPick(pair.on),
      of: copyPick(pair.of),
    })),
    nudges: draft.nudges.map((nudge) => ({
      ...nudge,
      ...(nudge.moveMm && { moveMm: [...nudge.moveMm] as Vec3 }),
      ...(nudge.rotate && { rotate: [...nudge.rotate] as Rotation }),
    })),
  };
}

/** A recorded meeting or joints as a draft: null (the proposal) for none. */
export function draftOf(
  marks: Meeting | PartJoint[] | null,
  context: MeetContext,
): MeetDraft | null {
  if (marks === null) return null;
  const nudgeOf = (part: number, meeting: Meeting): Nudge[] =>
    meeting.liftMm ||
    meeting.turnDeg ||
    (meeting.moveMm && !isZeroVec3(meeting.moveMm)) ||
    (meeting.rotate && !isIdentityRotation(meeting.rotate)) ||
    meeting.turn
      ? [
          {
            part,
            liftMm: meeting.liftMm ?? 0,
            turnDeg: meeting.turnDeg ?? 0,
            ...(meeting.moveMm &&
              !isZeroVec3(meeting.moveMm) && { moveMm: [...meeting.moveMm] as Vec3 }),
            ...(meeting.rotate &&
              !isIdentityRotation(meeting.rotate) && { rotate: [...meeting.rotate] as Rotation }),
            ...(meeting.turn && { turn: meeting.turn }),
          },
        ]
      : [];
  if (Array.isArray(marks)) {
    const step = context.about === 'parts' ? context.step : null;
    const isAssembledPick = (pick: PatchPick): boolean =>
      step!.assembled.includes(pick.file) &&
      pick.strokes.every((s) => s.file === undefined || step!.assembled.includes(s.file));
    const filtered = step
      ? marks.filter(
          (joint) =>
            joint.part === step.next &&
            step.assembled.includes(joint.onto) &&
            (joint.ontoFiles === undefined ||
              joint.ontoFiles.every((f) => step.assembled.includes(f))) &&
            joint.pairs.every((pair) => isAssembledPick(pair.on)),
        )
      : marks;
    if (filtered.length === 0) return null;
    return copyDraft({
      pairs: filtered.flatMap((joint) => joint.pairs.slice(0, MAX_PAIRS)),
      nudges: filtered.flatMap((joint) => nudgeOf(joint.part, joint)),
    });
  }
  if (marks.pairs.length === 0) return null;
  return copyDraft({
    pairs: marks.pairs.slice(0, MAX_PAIRS),
    nudges: nudgeOf(context.figureFiles[0]!, marks),
  });
}

/** A meeting's lift, turn, free tweaks and turn mode from a nudge, only what is set. */
function nudgeFields(
  nudge: Nudge | undefined,
): Pick<Meeting, 'liftMm' | 'turnDeg' | 'moveMm' | 'rotate' | 'turn'> {
  if (!nudge) return {};
  return {
    ...(nudge.liftMm !== 0 && { liftMm: nudge.liftMm }),
    ...(nudge.turnDeg !== 0 && { turnDeg: nudge.turnDeg }),
    ...(nudge.moveMm && !isZeroVec3(nudge.moveMm) && { moveMm: [...nudge.moveMm] as Vec3 }),
    ...(nudge.rotate &&
      !isIdentityRotation(nudge.rotate) && { rotate: [...nudge.rotate] as Rotation }),
    ...(nudge.turn && { turn: nudge.turn }),
  };
}

/**
 * The marks of a draft as recorded (§3.1): the base question's meeting, or the parts' joints (a
 * part's pairs grouped, in the order its first pair was marked). Pairs with a side not marked are
 * left out. Null while the proposal stands; for the base, also when no pair is complete.
 */
export function marksOf(
  draft: MeetDraft | null,
  context: MeetContext,
): Meeting | PartJoint[] | null {
  if (!draft) return null;
  const pairs = draft.pairs.filter(complete);
  if (context.about === 'base') {
    if (pairs.length === 0) return null;
    const body = context.figureFiles[0]!;
    return {
      pairs,
      ...nudgeFields(draft.nudges.find((nudge) => nudge.part === body)),
    };
  }
  const ontoFiles = context.step.assembled.length > 1 ? context.step.assembled.slice() : undefined;
  const joints: PartJoint[] = [];
  for (const pair of pairs) {
    const part = pair.of.file;
    const joint = joints.find((entry) => entry.part === part);
    if (joint) joint.pairs.push(pair);
    else
      joints.push({
        part,
        onto: pair.on.file,
        ...(ontoFiles && { ontoFiles }),
        pairs: [pair],
        ...nudgeFields(draft.nudges.find((nudge) => nudge.part === part)),
      });
  }
  return joints;
}

/**
 * Puts a stroke on the side of pair `k` that `file` belongs to (§5.6, without a mode): the side
 * already on that file; else a free side (the base and any part already assembled are `on`, a
 * figure part and the step's next part are `of`). At `parts`, all already-assembled files act as
 * one target object: any pair or stroke on `on` may target any file in `assembled` (#212).
 * Changes `draft` only when it returns null.
 */
function addStroke(
  draft: MeetDraft,
  k: number,
  file: number,
  stroke: Stroke,
  context: MeetContext,
): MeetNote | null {
  if (k >= MAX_PAIRS) return 'full';
  const index = Math.min(k, draft.pairs.length);
  const existing = draft.pairs[index];
  const pair: DraftPair = existing
    ? { on: copyPick(existing.on), of: copyPick(existing.of) }
    : { on: null, of: null };
  const keep = (): null => {
    draft.pairs[index] = pair;
    return null;
  };
  const add = (pick: PatchPick, item: Stroke = stroke): MeetNote | null => {
    if (pick.strokes.length >= MAX_STROKES) return 'stroke-limit';
    pick.strokes.push(item);
    return keep();
  };
  if (context.about === 'base') {
    if (pair.on?.file === file) return add(pair.on);
    if (pair.of?.file === file) return add(pair.of);
    // An eraser only takes away from a side already marked.
    if ('erase' in stroke) return 'missed';
    const side: PatchPick = { file, strokes: [stroke] };
    if (file === context.baseFile) {
      if (pair.on) return 'full';
      pair.on = side;
    } else if (context.figureFiles.includes(file)) {
      if (pair.of) return 'full';
      pair.of = side;
    } else return 'missed';
    return keep();
  }
  const { assembled, next } = context.step;
  if (file === next) {
    if (pair.of) return add(pair.of);
    if ('erase' in stroke) return 'missed';
    pair.of = { file, strokes: [stroke] };
    return keep();
  }
  if (assembled.includes(file)) {
    if (pair.on) {
      const tagged = file === pair.on.file ? stroke : { ...stroke, file };
      return add(pair.on, tagged);
    }
    if ('erase' in stroke) return 'missed';
    pair.on = { file, strokes: [stroke] };
    return keep();
  }
  return 'missed';
}

/**
 * One marking action applied to a meet question's state (§5.6): pure, the state given is not
 * changed. To edit a proposal the caller seeds it as a draft first (`strokesCovering`, PM
 * decision 2026-10-01), so this function only sees a draft or none: on none, a tap starts the
 * person's own marks. `clear` without a pair brings the proposal back; `undo` takes back one
 * action. Returns the new state and why the action did not do what it asked, if it did not.
 */
export function applyMeetAction(
  state: MeetState,
  action: MarkingAction,
  context: MeetContext,
): { state: MeetState; note: MeetNote | null } {
  const remember = (draft: MeetDraft | null): MeetState => ({
    ...state,
    draft,
    history: [state.draft, ...state.history].slice(0, UNDO_DEPTH),
  });
  const fresh = (): MeetDraft => (state.draft ? copyDraft(state.draft) : { pairs: [], nudges: [] });
  switch (action.do) {
    case 'tap': {
      if (!action.hit) return { state, note: 'missed' };
      const draft = fresh();
      const stroke: Stroke = action.flat ? { flat: action.hit.point } : { tap: action.hit.point };
      const note = addStroke(draft, action.pair, action.hit.file, stroke, context);
      return note ? { state, note } : { state: remember(draft), note: null };
    }
    case 'brush': {
      const hits = action.hits.filter((hit): hit is Hit => hit !== null);
      if (hits.length === 0) return { state, note: 'missed' };
      // One drag paints one side: at `parts`, any file in `assembled` counts as the same target side (#212).
      const firstFile = hits[0]!.file;
      const sameSide = (f: number): boolean =>
        context.about === 'parts'
          ? firstFile === context.step.next
            ? f === context.step.next
            : context.step.assembled.includes(firstFile) && context.step.assembled.includes(f)
          : f === firstFile;
      const draft = fresh();
      let note: MeetNote | null = null;
      let changed = false;
      for (const hit of hits) {
        if (!sameSide(hit.file)) continue;
        const stroke: Stroke = action.erase
          ? { erase: hit.point, radiusMm: action.radiusMm }
          : { brush: hit.point, radiusMm: action.radiusMm };
        const refused = addStroke(draft, action.pair, hit.file, stroke, context);
        if (!refused) changed = true;
        // A dab beside the patch is not worth a word while others land.
        else if (refused !== 'missed' || !note) note = refused;
      }
      return changed ? { state: remember(draft), note } : { state, note: note ?? 'missed' };
    }
    case 'clear': {
      if (action.pair === undefined) {
        if (!state.draft) return { state, note: null };
        return { state: remember(null), note: null };
      }
      if (!state.draft?.pairs[action.pair]) return { state, note: null };
      const draft = copyDraft(state.draft);
      draft.pairs.splice(action.pair, 1);
      return { state: remember(draft), note: null };
    }
    case 'undo': {
      if (state.history.length === 0) return { state, note: null };
      const [draft, ...history] = state.history;
      return { state: { ...state, draft: draft ?? null, history }, note: null };
    }
    case 'set':
      return { state: remember(draftOf(action.marks, context)), note: null };
    case 'nudge': {
      const composeRotation = (
        currentRotate: Rotation | undefined,
        currentTurnDeg: number,
        axis: Vec3 | undefined,
        deltaRotate: Rotation | undefined,
        deltaTurnDeg: number | undefined,
      ): { rotate?: Rotation; turnDeg: number } => {
        let rotate = currentRotate;
        let turnDeg = currentTurnDeg;
        if (deltaRotate && !isIdentityRotation(deltaRotate)) {
          let base = rotate ?? IDENTITY;
          if (turnDeg !== 0 && axis) {
            base = multiply(fromAxisAngle(axis, turnDeg), base);
            turnDeg = 0;
          }
          const composed = normaliseRotation(multiply(deltaRotate, base));
          rotate = isIdentityRotation(composed) ? undefined : composed;
        }
        if (deltaTurnDeg && deltaTurnDeg !== 0) {
          if (rotate && axis) {
            const composed = normaliseRotation(multiply(fromAxisAngle(axis, deltaTurnDeg), rotate));
            rotate = isIdentityRotation(composed) ? undefined : composed;
          } else {
            turnDeg += deltaTurnDeg;
          }
        }
        return { ...(rotate && { rotate }), turnDeg };
      };
      if (!state.draft || !state.draft.pairs.some(complete)) {
        // The automatic placement: #70's move, lift, turn and free rotation (#205, base only).
        if (context.about !== 'base') return { state, note: null };
        if (action.reset) {
          return {
            state: {
              ...state,
              automatic: { moveMm: [0, 0], liftMm: 0, turnDeg: 0, nudged: false },
            },
            note: null,
          };
        }
        const { automatic } = state;
        const [dx, dy, dz] = action.moveMm ?? [0, 0, 0];
        const rot = composeRotation(
          automatic.rotate,
          automatic.turnDeg,
          [0, 1, 0],
          action.rotate,
          action.turnDeg,
        );
        return {
          state: {
            ...state,
            automatic: {
              moveMm: [automatic.moveMm[0] + dx, automatic.moveMm[1] + dz],
              liftMm: automatic.liftMm + (action.liftMm ?? 0) + dy,
              turnDeg: rot.turnDeg,
              ...(rot.rotate && { rotate: rot.rotate }),
              nudged: true,
            },
          },
          note: null,
        };
      }
      const part = context.about === 'base' ? context.figureFiles[0]! : context.step.next;
      const draft = copyDraft(state.draft);
      let nudge = draft.nudges.find((entry) => entry.part === part);
      if (action.reset) {
        if (nudge) {
          nudge.liftMm = 0;
          nudge.turnDeg = 0;
          delete nudge.moveMm;
          delete nudge.rotate;
        }
        return { state: { ...state, draft }, note: null };
      }
      if (!nudge) {
        nudge = { part, liftMm: 0, turnDeg: 0 };
        draft.nudges.push(nudge);
      }
      nudge.liftMm += action.liftMm ?? 0;
      if (action.moveMm) {
        const base = nudge.moveMm ?? [0, 0, 0];
        const next: Vec3 = [
          base[0] + action.moveMm[0],
          base[1] + action.moveMm[1],
          base[2] + action.moveMm[2],
        ];
        if (isZeroVec3(next)) delete nudge.moveMm;
        else nudge.moveMm = next;
      }
      const rot = composeRotation(
        nudge.rotate,
        nudge.turnDeg,
        action.axis,
        action.rotate,
        action.turnDeg,
      );
      nudge.turnDeg = rot.turnDeg;
      if (rot.rotate) nudge.rotate = rot.rotate;
      else delete nudge.rotate;
      if (action.turn === null) delete nudge.turn;
      else if (action.turn) nudge.turn = action.turn;
      return { state: { ...state, draft }, note: null };
    }
  }
}
