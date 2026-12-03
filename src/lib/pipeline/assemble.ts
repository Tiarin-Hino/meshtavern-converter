/**
 * A figure shipped in several files, put together before anything else (issue #93, design notes
 * docs/design/marks-where-parts-meet.md §4.2 and docs/design/patches-where-parts-meet.md §5.5):
 * every part where its file puts it, or where its pairs of patches fit it against a part already
 * placed. The union is one mesh in the body's file frame, the body first, then the other parts in
 * file order; the parts stay separate surfaces, as a figure and its base do after #70.
 */
import type { Vec3 } from './base';
import { TriangleBvh } from './bvh';
import { contactPatches } from './contact';
import {
  outlineOfPatch,
  transformOutline,
  extractPlanarFaces,
  facePairRank,
  matchMirroredOutlines,
  type FlatCutOutline,
  type PlanarFace,
} from './flat-cut';
import { fitMeeting, isZeroVec, nudged, type Fit, type FitPair } from './fit';
import {
  MAX_PAIRS,
  resolveAssembledPatch,
  resolvePatch,
  summarise,
  summaryOf,
  surfaceIndexOf,
  type Patch,
  type PartJoint,
  type PatchSummary,
  type PlacedFile,
  type ResolvedMultiPatch,
  type Stroke,
} from './marks';
import type { IndexedMesh } from './mesh';
import { ConversionProblem } from './problems';
import { apply, IDENTITY, isIdentityRotation, toMatrix, type Rotation } from './rotation';

/** At most this many files make one mini: a figure's parts and its base. _(proposal, the issue's number)_ */
export const MAX_PARTS = 6;

/** How a figure's parts are put together. */
export interface PartsOptions {
  /** One joint per part that is not where its file puts it; a part without one stays where its file puts it. */
  joints: PartJoint[];
  /** Starting anchor part in `figureFiles`; left out, `figureFiles[0]` (the body). (#204) */
  anchor?: number;
  /** Chosen rotation of the assembled figure in `parts` assembly, file -> scene (#212). */
  rotation?: Rotation;
}

/** A pair of patches as resolved, without their triangles. */
export interface PairSummary {
  on: PatchSummary;
  of: PatchSummary;
}

/** One part of a figure as it was put together. */
export interface PartResult {
  file: number;
  /** `files`: where its file puts it. `marked`: a joint. `body`: the body itself. */
  source: 'body' | 'files' | 'marked';
  /** The part's file coordinates to the body's file frame. Identity for `body` and `files`. */
  rotation: Rotation;
  translation: Vec3;
  /** Its joint as resolved, in the body's frame: the pairs as they ended. Only for `marked`. */
  joint?: {
    onto: number;
    pairs: PairSummary[];
    liftMm: number;
    turnDeg: number;
    moveMm?: Vec3;
    rotate?: Rotation;
    fit: Fit;
  };
  /** Its triangles in the merged mesh: the figure lists the body first, then the parts in file order, then the base. */
  triangles: number;
}

/** A file's search tree, built once per conversion when a patch is first resolved on it. */
export type TreeOf = (file: number) => TriangleBvh;

/** Search trees built on demand over these meshes, kept. */
export function treesOver(meshes: readonly IndexedMesh[]): TreeOf {
  const trees = new Map<number, TriangleBvh>();
  return (file) => {
    let tree = trees.get(file);
    if (!tree) {
      tree = new TriangleBvh(meshes[file]!);
      trees.set(file, tree);
    }
    return tree;
  };
}

/** A transform: file coordinates to the body's file frame, `rotation · p + translation`. */
interface Transform {
  rotation: Rotation;
  translation: Vec3;
}

const HOLD: Transform = { rotation: IDENTITY, translation: [0, 0, 0] };

const placePoint = ({ rotation, translation }: Transform, p: Vec3): Vec3 => {
  const turned = apply(rotation, p);
  return [turned[0] + translation[0], turned[1] + translation[1], turned[2] + translation[2]];
};

/** A patch summary carried by a transform: its centre placed, its normal turned. */
export const placeSummary = (
  transform: { rotation: Rotation; translation: Vec3 },
  summary: PatchSummary,
): PatchSummary => ({
  ...summaryOf(summary),
  centre: placePoint(transform, summary.centre),
  normal: apply(transform.rotation, summary.normal),
});

/** The pairs of a meeting resolved on their files; a pair with a side that marks nothing is left out. */
export function resolvePairs(
  meshes: readonly IndexedMesh[],
  treeOf: TreeOf,
  pairs: PartJoint['pairs'],
): { on: Patch; of: Patch }[] {
  return pairs
    .slice(0, MAX_PAIRS)
    .map(({ on, of }) => ({
      on: resolvePatch(meshes[on.file]!, treeOf(on.file), on),
      of: resolvePatch(meshes[of.file]!, treeOf(of.file), of),
    }))
    .filter(({ on, of }) => on.triangles.length > 0 && of.triangles.length > 0);
}

/** All assembled file indices referenced by a joint's `onto`, `ontoFiles`, and `on` strokes (#212). */
function jointDependencies(joint: PartJoint): number[] {
  const seen = new Set<number>([joint.onto]);
  if (joint.ontoFiles) for (const file of joint.ontoFiles) seen.add(file);
  for (const { on } of joint.pairs) {
    seen.add(on.file);
    for (const stroke of on.strokes) {
      if (stroke.file !== undefined) seen.add(stroke.file);
    }
  }
  return [...seen];
}

const SEAM_WELD_TOL_MM = 0.05;
const SEAM_TJUNC_TOL_MM = 0.5;

/**
 * Welds a multi-file `on` patch (plus its 1-ring non-patch neighbor triangles per file) into a
 * temporary anchor-frame mesh, splits cross-file seam T-junctions so open edges share endpoints,
 * and runs `outlineOfPatch` so internal seams cancel while outer boundary creases and interior
 * peg/recess wall heights survive (#212).
 */
function mergedMultiPatchOutline(
  files: ReadonlyMap<number, PlacedFile>,
  multi: ResolvedMultiPatch,
): FlatCutOutline | null {
  const cell = SEAM_WELD_TOL_MM;
  const tol2 = cell * cell;
  const grid = new Map<string, number[]>();
  const ownerFile: number[] = [];
  const positionsArr: number[] = [];
  const indicesArr: number[] = [];
  const triFile: number[] = [];
  const patchTris: number[] = [];

  const weldVertex = (file: number, x: number, y: number, z: number): number => {
    const cx = Math.round(x / cell);
    const cy = Math.round(y / cell);
    const cz = Math.round(z / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!bucket) continue;
          for (const idx of bucket) {
            if (ownerFile[idx] === file) continue;
            const ddx = positionsArr[idx * 3]! - x;
            const ddy = positionsArr[idx * 3 + 1]! - y;
            const ddz = positionsArr[idx * 3 + 2]! - z;
            if (ddx * ddx + ddy * ddy + ddz * ddz <= tol2) return idx;
          }
        }
      }
    }
    const idx = ownerFile.length;
    ownerFile.push(file);
    positionsArr.push(x, y, z);
    const key = `${cx},${cy},${cz}`;
    const list = grid.get(key);
    if (list) list.push(idx);
    else grid.set(key, [idx]);
    return idx;
  };

  const orderedFiles = [...multi.byFile.keys()].sort((a, b) => a - b);
  for (const file of orderedFiles) {
    const tris = multi.byFile.get(file)!;
    if (tris.length === 0) continue;
    const pf = files.get(file)!;
    const { positions, indices } = pf.mesh;
    const sIdx = surfaceIndexOf(pf.mesh);
    const patchSet = new Set<number>(tris);
    const keepTris = new Set<number>(tris);
    for (const t of tris) {
      for (let k = 0; k < 3; k++) {
        const v = indices[t * 3 + k]!;
        for (let i = sIdx.offsets[v]!; i < sIdx.offsets[v + 1]!; i++) {
          keepTris.add(sIdx.list[i]!);
        }
      }
    }
    const localToWelded = new Map<number, number>();
    const m = toMatrix(pf.rotation);
    const [tx, ty, tz] = pf.translation;
    const mapVert = (v: number): number => {
      let w = localToWelded.get(v);
      if (w !== undefined) return w;
      const vx = positions[v * 3]!;
      const vy = positions[v * 3 + 1]!;
      const vz = positions[v * 3 + 2]!;
      w = weldVertex(
        file,
        m[0]! * vx + m[1]! * vy + m[2]! * vz + tx,
        m[3]! * vx + m[4]! * vy + m[5]! * vz + ty,
        m[6]! * vx + m[7]! * vy + m[8]! * vz + tz,
      );
      localToWelded.set(v, w);
      return w;
    };
    const sortedKeep = [...keepTris].sort((a, b) => a - b);
    for (const t of sortedKeep) {
      const a = mapVert(indices[t * 3]!);
      const b = mapVert(indices[t * 3 + 1]!);
      const c = mapVert(indices[t * 3 + 2]!);
      if (a === b || b === c || c === a) continue;
      const outIdx = indicesArr.length / 3;
      indicesArr.push(a, b, c);
      triFile.push(file);
      if (patchSet.has(t)) patchTris.push(outIdx);
    }
  }
  if (patchTris.length === 0) return null;

  // Split cross-file seam T-junctions across up to 3 passes so open edges cancel cleanly.
  const bridge2 = SEAM_TJUNC_TOL_MM * SEAM_TJUNC_TOL_MM;
  const edgeKey = (u: number, w: number): string => `${u}:${w}`;
  for (let pass = 0; pass < 3; pass++) {
    const directed = new Set<string>();
    for (const t of patchTris) {
      const v0 = indicesArr[t * 3]!;
      const v1 = indicesArr[t * 3 + 1]!;
      const v2 = indicesArr[t * 3 + 2]!;
      directed.add(edgeKey(v0, v1));
      directed.add(edgeKey(v1, v2));
      directed.add(edgeKey(v2, v0));
    }
    const vertBoundaryFiles = new Map<number, Set<number>>();
    const noteBoundaryVert = (v: number, f: number): void => {
      let set = vertBoundaryFiles.get(v);
      if (!set) {
        set = new Set<number>();
        vertBoundaryFiles.set(v, set);
      }
      set.add(f);
    };
    for (const t of patchTris) {
      const f = triFile[t]!;
      const v0 = indicesArr[t * 3]!;
      const v1 = indicesArr[t * 3 + 1]!;
      const v2 = indicesArr[t * 3 + 2]!;
      if (!directed.has(edgeKey(v1, v0))) {
        noteBoundaryVert(v0, f);
        noteBoundaryVert(v1, f);
      }
      if (!directed.has(edgeKey(v2, v1))) {
        noteBoundaryVert(v1, f);
        noteBoundaryVert(v2, f);
      }
      if (!directed.has(edgeKey(v0, v2))) {
        noteBoundaryVert(v2, f);
        noteBoundaryVert(v0, f);
      }
    }
    let changed = false;
    const countBefore = patchTris.length;
    for (let i = 0; i < countBefore; i++) {
      const t = patchTris[i]!;
      const f = triFile[t]!;
      const verts: [number, number, number] = [
        indicesArr[t * 3]!,
        indicesArr[t * 3 + 1]!,
        indicesArr[t * 3 + 2]!,
      ];
      for (let e = 0; e < 3; e++) {
        const u = verts[e]!;
        const w = verts[(e + 1) % 3]!;
        const opp = verts[(e + 2) % 3]!;
        if (directed.has(edgeKey(w, u))) continue;
        const ux = positionsArr[u * 3]!;
        const uy = positionsArr[u * 3 + 1]!;
        const uz = positionsArr[u * 3 + 2]!;
        const dx = positionsArr[w * 3]! - ux;
        const dy = positionsArr[w * 3 + 1]! - uy;
        const dz = positionsArr[w * 3 + 2]! - uz;
        const len2 = dx * dx + dy * dy + dz * dz;
        if (len2 <= 1e-12) continue;
        const wx = positionsArr[w * 3]!;
        const wy = positionsArr[w * 3 + 1]!;
        const wz = positionsArr[w * 3 + 2]!;
        const splits: { p: number; s: number }[] = [];
        for (const [p, filesAtP] of vertBoundaryFiles) {
          if (p === u || p === w || p === opp) continue;
          let otherFile = false;
          for (const pf of filesAtP) {
            if (pf !== f) {
              otherFile = true;
              break;
            }
          }
          if (!otherFile) continue;
          const px = positionsArr[p * 3]!;
          const py = positionsArr[p * 3 + 1]!;
          const pz = positionsArr[p * 3 + 2]!;
          const s = ((px - ux) * dx + (py - uy) * dy + (pz - uz) * dz) / len2;
          if (s <= 0 || s >= 1) continue;
          const qx = ux + dx * s - px;
          const qy = uy + dy * s - py;
          const qz = uz + dz * s - pz;
          if (qx * qx + qy * qy + qz * qz > bridge2) continue;
          const du = (px - ux) * (px - ux) + (py - uy) * (py - uy) + (pz - uz) * (pz - uz);
          const dw = (px - wx) * (px - wx) + (py - wy) * (py - wy) + (pz - wz) * (pz - wz);
          if (du <= 1e-6 || dw <= 1e-6) continue;
          splits.push({ p, s });
        }
        if (splits.length === 0) continue;
        splits.sort((a, b) => a.s - b.s);
        indicesArr[t * 3] = u;
        indicesArr[t * 3 + 1] = splits[0]!.p;
        indicesArr[t * 3 + 2] = opp;
        let prev = splits[0]!.p;
        for (let k = 1; k < splits.length; k++) {
          const nextIdx = indicesArr.length / 3;
          indicesArr.push(prev, splits[k]!.p, opp);
          triFile.push(f);
          patchTris.push(nextIdx);
          prev = splits[k]!.p;
        }
        const tailIdx = indicesArr.length / 3;
        indicesArr.push(prev, w, opp);
        triFile.push(f);
        patchTris.push(tailIdx);
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }

  const mergedMesh: IndexedMesh = {
    positions: new Float32Array(positionsArr),
    indices: new Uint32Array(indicesArr),
  };
  return outlineOfPatch(mergedMesh, {
    ...multi.summary,
    triangles: Uint32Array.from(patchTris),
  });
}

/**
 * The transform a joint gives its part (patches design note §5.5): its pairs resolved on their
 * files, the `on` patches carried into the body's frame by `onto`'s transform (or across multiple
 * assembled files via `resolveAssembledPatch`, #212), the `of` patches as the part's file puts
 * them; the least change that fits (`fitMeeting`, without an up), then the person's lift and turn
 * about the `on` patches' normal. Null when no pair marks anything.
 */
export function jointTransform(
  meshes: readonly IndexedMesh[],
  treeOf: TreeOf,
  ontoTransform: Transform | ((file: number) => Transform),
  joint: PartJoint,
): { transform: Transform; pairs: PairSummary[]; fit: Fit; axis: Vec3; pivot: Vec3 } | null {
  const getTransform = typeof ontoTransform === 'function' ? ontoTransform : () => ontoTransform;
  const deps = jointDependencies(joint);
  let pairs: FitPair[];
  if (deps.length <= 1) {
    const onto = getTransform(deps[0] ?? joint.onto);
    const resolved = resolvePairs(meshes, treeOf, joint.pairs);
    if (resolved.length === 0) return null;
    pairs = resolved.map(({ on, of }) => ({
      on: placeSummary(onto, on),
      of: summaryOf(of),
    }));
    if (resolved.length === 1) {
      const onOutline = outlineOfPatch(meshes[resolved[0]!.on.file]!, resolved[0]!.on);
      const ofOutline = outlineOfPatch(meshes[resolved[0]!.of.file]!, resolved[0]!.of);
      if (onOutline && ofOutline) {
        pairs[0]!.onOutline = transformOutline(onto, onOutline);
        pairs[0]!.ofOutline = ofOutline;
      }
    }
  } else {
    const placedFiles = new Map<number, PlacedFile>();
    for (const file of deps) {
      const tr = getTransform(file);
      placedFiles.set(file, {
        file,
        mesh: meshes[file]!,
        tree: treeOf(file),
        rotation: tr.rotation,
        translation: tr.translation,
      });
    }
    const resolved: { on: ResolvedMultiPatch; of: Patch }[] = [];
    for (const { on, of } of joint.pairs.slice(0, MAX_PAIRS)) {
      const multiOn = resolveAssembledPatch(placedFiles, on);
      const resolvedOf = resolvePatch(meshes[of.file]!, treeOf(of.file), of);
      if (
        multiOn.byFile.size > 0 &&
        multiOn.summary.areaMm2 > 0 &&
        resolvedOf.triangles.length > 0
      ) {
        resolved.push({ on: multiOn, of: resolvedOf });
      }
    }
    if (resolved.length === 0) return null;
    pairs = resolved.map(({ on, of }) => ({
      on: on.summary,
      of: summaryOf(of),
    }));
    if (resolved.length === 1) {
      const multiOn = resolved[0]!.on;
      const resolvedOf = resolved[0]!.of;
      const ofOutline = outlineOfPatch(meshes[resolvedOf.file]!, resolvedOf);
      if (ofOutline) {
        if (multiOn.byFile.size === 1) {
          const [onFile, onTris] = [...multiOn.byFile.entries()][0]!;
          const pf = placedFiles.get(onFile)!;
          const onPatch = summarise(onFile, pf.mesh, onTris);
          const onOutline = outlineOfPatch(pf.mesh, onPatch);
          if (onOutline) {
            pairs[0]!.onOutline = transformOutline(pf, onOutline);
            pairs[0]!.ofOutline = ofOutline;
          }
        } else {
          const onOutline = mergedMultiPatchOutline(placedFiles, multiOn);
          if (onOutline) {
            pairs[0]!.onOutline = onOutline;
            pairs[0]!.ofOutline = ofOutline;
          }
        }
      }
    }
  }
  const fitted = fitMeeting(pairs, joint.turn ? { turn: joint.turn } : {});
  const transform = nudged(
    fitted,
    pairs,
    joint.liftMm ?? 0,
    joint.turnDeg ?? 0,
    [0, 1, 0],
    joint.moveMm,
    joint.rotate,
  );
  return {
    transform: { rotation: transform.rotation, translation: transform.translation },
    pairs: pairs.map(({ on, of }) => ({ on, of: placeSummary(transform, of) })),
    fit: fitted.fit,
    axis: transform.axis,
    pivot: transform.movedPivot,
  };
}

/** A part's positions carried into the body's frame. */
function transformed(positions: Float32Array, { rotation, translation }: Transform): Float32Array {
  const m = toMatrix(rotation);
  const [tx, ty, tz] = translation;
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    out[i] = m[0]! * x + m[1]! * y + m[2]! * z + tx;
    out[i + 1] = m[3]! * x + m[4]! * y + m[5]! * z + ty;
    out[i + 2] = m[6]! * x + m[7]! * y + m[8]! * z + tz;
  }
  return out;
}

/**
 * The figure put together from its parts (design note §4.2, patches §5.5). The body
 * (`figureFiles[0]`) stays in its file frame; a part without a joint keeps its file coordinates,
 * bit for bit; a part with one goes where its pairs fit it against its `onto`, which is resolved
 * first whatever the order of the joints (a cycle, or a joint naming a file that is not a figure
 * part, is a bug of the caller: `unexpected`). A joint whose pairs mark nothing leaves its part
 * where its file puts it. The union lists the body, then the other parts in file order.
 *
 * @param meshes Every file's welded mesh, by file index; the base's, if any, is not read.
 * @param figureFiles The figure's parts by file index, the body first.
 * @param treeOf The files' search trees, kept by the caller across answers.
 */
export function assembleFigure(
  meshes: readonly IndexedMesh[],
  figureFiles: readonly number[],
  joints: readonly PartJoint[],
  treeOf: TreeOf = treesOver(meshes),
  anchor: number = figureFiles[0]!,
): {
  mesh: IndexedMesh;
  parts: PartResult[];
  jointFrames: Map<number, { axis: Vec3; pivot: Vec3 }>;
} {
  if (!figureFiles.includes(anchor)) {
    throw new ConversionProblem('unexpected', `anchor ${anchor} is not in figureFiles`);
  }
  const root = anchor;
  const isPart = (file: number): boolean => figureFiles.includes(file) && file !== root;
  const byPart = new Map<number, PartJoint>();
  for (const joint of joints) {
    const validOn = (file: number): boolean => figureFiles.includes(file) && file !== joint.part;
    const allowedOn = new Set<number>([joint.onto, ...(joint.ontoFiles ?? [])]);
    if (
      !isPart(joint.part) ||
      !validOn(joint.onto) ||
      (joint.ontoFiles !== undefined && joint.ontoFiles.some((file) => !validOn(file))) ||
      joint.pairs.some(
        ({ on, of }) =>
          !allowedOn.has(on.file) ||
          on.strokes.some((stroke) => stroke.file !== undefined && !allowedOn.has(stroke.file)) ||
          of.file !== joint.part,
      )
    ) {
      const sides = joint.pairs.map(({ on, of }) => `${on.file}/${of.file}`).join(', ');
      throw new ConversionProblem(
        'unexpected',
        `a joint of file ${joint.part} onto ${joint.onto} with pairs on ${sides}`,
      );
    }
    byPart.set(joint.part, joint);
  }

  const transforms = new Map<number, Transform>([[root, HOLD]]);
  const resolved = new Map<number, PartResult['joint']>();
  const jointFrames = new Map<number, { axis: Vec3; pivot: Vec3 }>();
  const resolving = new Set<number>();
  const transformOf = (file: number): Transform => {
    const known = transforms.get(file);
    if (known) return known;
    const joint = byPart.get(file);
    if (!joint) {
      transforms.set(file, HOLD);
      return HOLD;
    }
    if (resolving.has(file))
      throw new ConversionProblem('unexpected', `the joints of files ${[...resolving]} go round`);
    resolving.add(file);
    for (const dep of jointDependencies(joint)) transformOf(dep);
    const placed = jointTransform(meshes, treeOf, transformOf, joint);
    resolving.delete(file);
    if (!placed) {
      transforms.set(file, HOLD);
      return HOLD;
    }
    transforms.set(file, placed.transform);
    jointFrames.set(file, { axis: placed.axis, pivot: placed.pivot });
    resolved.set(file, {
      onto: joint.onto,
      pairs: placed.pairs,
      liftMm: joint.liftMm ?? 0,
      turnDeg: joint.turnDeg ?? 0,
      ...(joint.moveMm && !isZeroVec(joint.moveMm) && { moveMm: [...joint.moveMm] as Vec3 }),
      ...(joint.rotate &&
        !isIdentityRotation(joint.rotate) && { rotate: [...joint.rotate] as Rotation }),
      fit: placed.fit,
    });
    return placed.transform;
  };

  let vertexCount = 0;
  let indexCount = 0;
  for (const file of figureFiles) {
    vertexCount += meshes[file]!.positions.length;
    indexCount += meshes[file]!.indices.length;
  }
  const positions = new Float32Array(vertexCount);
  const indices = new Uint32Array(indexCount);
  const parts: PartResult[] = [];
  let at = 0;
  let atIndex = 0;
  for (const file of figureFiles) {
    const mesh = meshes[file]!;
    const transform = transformOf(file);
    const joint = resolved.get(file);
    positions.set(joint ? transformed(mesh.positions, transform) : mesh.positions, at);
    const offset = at / 3;
    for (let i = 0; i < mesh.indices.length; i++) indices[atIndex + i] = mesh.indices[i]! + offset;
    at += mesh.positions.length;
    atIndex += mesh.indices.length;
    parts.push({
      file,
      source: file === root ? 'body' : joint ? 'marked' : 'files',
      rotation: transform.rotation,
      translation: transform.translation,
      ...(joint && { joint }),
      triangles: mesh.indices.length / 3,
    });
  }
  return { mesh: { positions, indices }, parts, jointFrames };
}

/** A figure of one file: its body, where its file puts it. */
export const wholePart = (file: number, mesh: IndexedMesh): PartResult => ({
  file,
  source: 'body',
  rotation: IDENTITY,
  translation: [0, 0, 0],
  triangles: mesh.indices.length / 3,
});

/** At the parts question the parts are laid this share of the body's largest side apart... _(proposal)_ */
export const APART_SHARE = 0.15;
/** ...and at least this far. _(proposal)_ */
export const APART_MIN_GAP_MM = 10;
/** A part that lands on one moved before it is moved a gap further, at most this many times. */
const APART_MAX_STEPS = 50;

/** Where a part touches another: raw proximity contact, or a mirrored flat-cut face match. */
export interface ProposedJoint {
  part: number;
  onto: number;
  pairs: { on: Patch; of: Patch }[];
  source: 'contact' | 'flat-cut';
  strokes?: { on: Stroke[]; of: Stroke[] }[];
}

/**
 * Where each part touches the others where the files put them (patches §5.3), falling back to
 * mirrored planar cut-face matching (#203) for remaining parts (including print-plate layouts):
 * 1. When `!options.forPrint`, `contactPatches` checks proximity against every other part.
 * 2. Any part not yet placed is matched by `extractPlanarFaces` + `matchMirroredOutlines` in a
 *    maximum-rank spanning tree rooted at the body / already-placed parts.
 *
 * @param meshes Every file's welded mesh, by file index.
 * @param figureFiles The figure's parts by file index, the body first.
 */
export function proposedJoints(
  meshes: readonly IndexedMesh[],
  figureFiles: readonly number[],
  treeOf: TreeOf = treesOver(meshes),
  options: { forPrint?: boolean } = {},
): ProposedJoint[] {
  const proposals: ProposedJoint[] = [];
  /** The parts proposed so far, each onto its neighbour: a proposal never makes two parts hang on each other. */
  const ontoOf = new Map<number, number>();
  const goesRound = (part: number, onto: number): boolean => {
    for (let at: number | undefined = onto; at !== undefined; at = ontoOf.get(at))
      if (at === part) return true;
    return false;
  };
  if (!options.forPrint) {
    for (const part of figureFiles.slice(1)) {
      let best: ProposedJoint | null = null;
      let bestArea = 0;
      for (const onto of figureFiles) {
        if (onto === part) continue;
        const pairs = contactPatches(
          { file: onto, mesh: meshes[onto]!, tree: treeOf(onto) },
          { file: part, mesh: meshes[part]!, positions: meshes[part]!.positions },
        );
        const area = pairs.reduce((sum, pair) => sum + pair.of.areaMm2, 0);
        if (area > bestArea) {
          bestArea = area;
          best = { part, onto, pairs, source: 'contact' };
        }
      }
      if (best && !goesRound(best.part, best.onto)) {
        ontoOf.set(best.part, best.onto);
        proposals.push(best);
      }
    }
  }

  // Stage 2: mirrored flat-cut spanning tree for parts not placed by contact (e.g. laid out for print).
  if (figureFiles.slice(1).some((part) => !ontoOf.has(part))) {
    const facesByFile = new Map<number, PlanarFace[]>(
      figureFiles.map((file) => [file, extractPlanarFaces(meshes[file]!, file)]),
    );
    const placed = new Set<number>(
      figureFiles.filter((file) => file === figureFiles[0]! || ontoOf.has(file)),
    );
    const usedFaces = new Set<string>();
    const faceKey = (file: number, idx: number): string => `${file}:${idx}`;
    const matchCache = new Map<string, number | null>();

    for (;;) {
      let best: {
        part: number;
        onto: number;
        onIdx: number;
        ofIdx: number;
        faceOn: PlanarFace;
        faceOf: PlanarFace;
        rank: number;
      } | null = null;

      for (const part of figureFiles.slice(1)) {
        if (ontoOf.has(part)) continue;
        const ofFaces = facesByFile.get(part)!;
        if (ofFaces.length === 0) continue;
        for (const onto of placed) {
          if (onto === part || goesRound(part, onto)) continue;
          const onFaces = facesByFile.get(onto)!;
          for (let onIdx = 0; onIdx < onFaces.length; onIdx++) {
            if (usedFaces.has(faceKey(onto, onIdx))) continue;
            const faceOn = onFaces[onIdx]!;
            for (let ofIdx = 0; ofIdx < ofFaces.length; ofIdx++) {
              if (usedFaces.has(faceKey(part, ofIdx))) continue;
              const faceOf = ofFaces[ofIdx]!;
              const pairKey = `${onto}:${onIdx}:${part}:${ofIdx}`;
              let rank = matchCache.get(pairKey);
              if (rank === undefined) {
                const match = matchMirroredOutlines(faceOn.outline, faceOf.outline);
                rank = match ? facePairRank(faceOn.outline, faceOf.outline, match) : null;
                matchCache.set(pairKey, rank);
              }
              if (rank === null) continue;
              if (!best || rank > best.rank) {
                best = { part, onto, onIdx, ofIdx, faceOn, faceOf, rank };
              }
            }
          }
        }
      }

      if (!best) break;
      usedFaces.add(faceKey(best.onto, best.onIdx));
      usedFaces.add(faceKey(best.part, best.ofIdx));
      ontoOf.set(best.part, best.onto);
      placed.add(best.part);
      proposals.push({
        part: best.part,
        onto: best.onto,
        pairs: [{ on: best.faceOn.patch, of: best.faceOf.patch }],
        source: 'flat-cut',
        strokes: [
          {
            on: best.faceOn.seeds.map((pt) => ({ flat: pt })),
            of: best.faceOf.seeds.map((pt) => ({ flat: pt })),
          },
        ],
      });
    }
  }

  return proposals;
}

/** An axis-aligned box in mm: what the apart rule moves. */
export interface Box {
  min: Vec3;
  max: Vec3;
}

/** The box of a mesh's vertices, moved by `by`. */
function boxOfMesh(positions: Float32Array, by: Vec3 = [0, 0, 0]): Box {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (positions[i + k]! < min[k]!) min[k] = positions[i + k]!;
      if (positions[i + k]! > max[k]!) max[k] = positions[i + k]!;
    }
  }
  return movedBox({ min, max }, by);
}

/** A box moved by `by`. */
export const movedBox = ({ min, max }: Box, by: Vec3): Box => ({
  min: [min[0] + by[0], min[1] + by[1], min[2] + by[2]],
  max: [max[0] + by[0], max[1] + by[1], max[2] + by[2]],
});

const overlap = (a: Box, b: Box, gap: number): boolean =>
  [0, 1, 2].every((k) => a.min[k]! < b.max[k]! + gap && b.min[k]! < a.max[k]! + gap);

/**
 * The apart rule over boxes, the first one the body's: each other box that comes within the gap
 * of the body's is moved along the line from the middle of the body's box to the middle of its
 * own, just far enough that it clears the body's box and those of the boxes moved before it by
 * `APART_SHARE` of the body's largest side (at least `APART_MIN_GAP_MM`). The body and boxes
 * already apart stay, at zero. One translation per box, in the boxes' order. `fixed` are boxes
 * that do not move but are kept clear of, as those moved before (the painter's groups already
 * pulled apart, when one more is). Shared by the next part at the parts question (#204, the
 * assembled group and the next part's boxes) and the painter's groups (`groupsApart`, #180).
 */
export function apartTranslations(boxes: readonly Box[], fixed: readonly Box[] = []): Vec3[] {
  const body = boxes[0];
  if (!body) return [];
  const side = Math.max(...[0, 1, 2].map((k) => body.max[k]! - body.min[k]!));
  const gap = Math.max(APART_MIN_GAP_MM, APART_SHARE * side);
  const middle = (box: Box): Vec3 => [
    (box.min[0] + box.max[0]) / 2,
    (box.min[1] + box.max[1]) / 2,
    (box.min[2] + box.max[2]) / 2,
  ];
  const placed = [body, ...fixed];
  return boxes.map((own, k) => {
    if (k === 0 || !overlap(own, body, gap)) {
      if (k > 0) placed.push(own);
      return [0, 0, 0];
    }
    const from = middle(body);
    const to = middle(own);
    const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const length = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
    const away: Vec3 = length > 0 ? [d[0] / length, d[1] / length, d[2] / length] : [1, 0, 0];
    // The least move along `away` that clears the body's box on some axis.
    let t = Infinity;
    for (let axis = 0; axis < 3; axis++) {
      const a = away[axis]!;
      if (a > 1e-9) t = Math.min(t, (body.max[axis]! + gap - own.min[axis]!) / a);
      if (a < -1e-9) t = Math.min(t, (body.min[axis]! - gap - own.max[axis]!) / a);
    }
    if (!Number.isFinite(t) || t < 0) t = 0;
    const at = (s: number): Vec3 => [away[0] * s, away[1] * s, away[2] * s];
    // Further, a gap at a time, while it lands on a box moved before it.
    for (let step = 0; step < APART_MAX_STEPS; step++) {
      const moved = movedBox(own, at(t));
      if (!placed.some((other) => overlap(moved, other, gap))) break;
      t += gap;
    }
    const translation = at(t);
    placed.push(movedBox(own, translation));
    return translation;
  });
}

/**
 * A part file centred on the origin within this... _(proposal)_
 */
export const PRINT_CENTRE_MM = 2;
/** ...and resting on the origin's plane within this is laid out for print, on a plate of its own. _(proposal)_ */
export const PRINT_FLOOR_MM = 0.5;

/**
 * Whether a figure's part files are laid out for print, each on a plate of its own (#93, found on
 * the PM's kit `large-04`, 2026-10-01): every file centred on the origin across two axes and
 * resting on the origin's plane along the third, the same axis for all. Such files say nothing
 * about where the parts go: they all overlap at the origin. Parts exported in place share the
 * assembled figure's frame, and at least one of them (a wing, a raised head) is off the middle.
 */
export function laidOutForPrint(
  meshes: readonly IndexedMesh[],
  figureFiles: readonly number[],
): boolean {
  if (figureFiles.length < 2) return false;
  const boxes = figureFiles.map((file) => boxOfMesh(meshes[file]!.positions));
  return [0, 1, 2].some((floor) =>
    boxes.every(
      ({ min, max }) =>
        Math.abs(min[floor]!) <= PRINT_FLOOR_MM &&
        [0, 1, 2].every((k) => k === floor || Math.abs((min[k]! + max[k]!) / 2) <= PRINT_CENTRE_MM),
    ),
  );
}
