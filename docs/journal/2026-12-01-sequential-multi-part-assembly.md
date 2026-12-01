---
title: Sequential one-by-one multi-part assembly (#204)
date: 2026-12-01
phase: 2
issues: [204]
prs: [208]
topics: [pipeline, ui, testing]
---

# Sequential one-by-one multi-part assembly (#204)

## What we did

We replaced the all-parts-at-once `parts` marking screen with a sequential 1-by-1 assembly flow across the pipeline (`assemble.ts`, `ask.ts`, `marks.ts`, `run.ts`) and the question view (`src/lib/questions/`, `src/page/main.ts`). Instead of showing every part at once and fitting all joints together at the end, multi-part figures now advance one connection at a time: each step shows only the already-assembled group plus the next part to attach, verifies or tweaks that seam at `fitted`, and commits it before moving on, with controls to pick the starting anchor part on step 1, choose which remaining part comes next, or step back to the previous part.

## Why

Multi-part kits with several large or flat-sliced pieces cluttered the viewport when every part appeared simultaneously, obscuring interior seams and forcing the user to verify every connection in one pass. Breaking assembly into focused two-part interactions (`assembled` + `next`) keeps each seam legible and builds directly on #203's flat-cut matching.

## How

1. **Custom starting anchor (`assemble.ts`, `run.ts`):** `PartsOptions.anchor` and `assembleFigure(..., anchor)` let any figure file serve as the root (`source: 'body'`) while preserving `figureFiles` order in the merged mesh and `PartResult[]` so default `anchor = figureFiles[0]` remains bit-identical. Selecting a new anchor on step 1 (`select-start`) re-roots `proposedJoints` and `up` orientation at that file and records `anchor` in `choices.parts` when it differs from `bodyFile`.
2. **Per-step marking and state machine (`ask.ts`, `marks.ts`, `run.ts`):** `MeetQuestion.assembly` (`AssemblyProgress`: `assembled`, `next`, `remaining`, `step`, `totalSteps`, `proposedFlat`) tracks progress, while `MeetContext.step` scopes `draftOf`, `addStroke` (up to `MAX_PAIRS = 4` pairs targeting a single `on` file in `assembled`), and `nudge` to the active step. `askParts` is an outer loop over the steps that calls `askMeeting` once per step (its `context`, `proposal`, `place`, `scene` and `skipFinal` the step's; `askMeeting` hands `select-start`, `select-part` and `prev-step` back, and takes a starting `MeetState` for `prev-step`), recomputes `apart` only for `next` beside the `assembled` bounding box, fits only `[...assembled, next]` at `fitted` (skipping `fitted` only when `inPlace && !marked && !proposedFlat`), and restores saved drafts on `prev-step`.
3. **Question view UI and replay (`questions/`, `main.ts`, `scripts/lib/answer-up.mjs`):** Added `#meet-step` (`describeAssemblyStep`), `#meet-start` (step 1 when `totalSteps > 1`), `#meet-next` (when `remaining.length > 1`), `#meet-prev` (step 2+), waiting status in `#meet-parts` (`describePart(..., waiting)`), and `Yes, next part` on intermediate steps. `answer-up.mjs` replays `select-start` and `select-part` alongside per-step `set` calls.

## Problems and how we solved them

- **Custom anchor preservation across reconversions:** `main.ts` only forwarded `choices.parts` when `joints.length > 0` and rebuilt `parts` in `removeBase()` without `anchor`. Updated both sites so a custom `anchor` persists across reconversions and base removal.
- **3-part flat-cut chain test ordering:** A naive stacked-slab fixture with identical outer square faces matched top-to-bottom across outer squares before the middle piece; switching the test fixture to stepped asymmetric L-prisms (`0 -> 1 -> 2`) verified sequential `proposedFlat` step progression and untouched replay cleanly.

- **Two meeting loops (review):** the first build gave `askParts` its own copy of `askMeeting`'s loop (the question, the hit test, the PM's 2026-10-01 rule that a proposal becomes editable first and Undo goes straight back to it, every action), to keep `askMeeting` untouched. The automatic review asked for one loop, so #205's changes to `fitted` land once: `askMeeting` now returns `{ state, placed }` or `{ state, step }` with its tries and start, the callers record `asked`. The all-parts-at-once path it replaced went too: `pulledApart`, `laidInARow`, `pairsAllowed` (`MAX_PAIRS` per question now), the non-step side rules of `addStroke`, the nudge's `part`, `MeetUi.part` and `QUESTION_COPY.markEveryPart`; `MeetContext.step` is required at the parts question.

## Dead ends

Showing all parts dimmed or wireframed while marking one joint was considered but dropped in favour of omitting waiting parts from the 3D scene altogether (`shown` / `apart.shown` contain only `assembled` + `next`), eliminating visual clutter completely.

## Numbers

- Machine: Development PC (Intel i7-11700F, NVIDIA RTX 3060, 64 GB RAM, Node `v20.19.2`, Docker `29.2.1`).
- Full check suite: `format:check`, `lint`, `typecheck`, `check:colours` (89 files), `npx vitest run --maxWorkers=4` (67 test files, 825 tests, 226.53s), and `npm run build` (529ms) all exited 0.
- Playwright e2e in Docker (4 of 12 cores, 8g memory): `e2e/parts.spec.ts` (5 tests) and `e2e/meet.spec.ts` (5 tests) — 10 passed in 2.2m.

## Still open

- Free 3D Move/Rotate gizmo and finer step tweaks at `fitted` (#205).
- Remaining full e2e suite runs on the self-hosted CI runner on PR #208.

## Story angle

Instead of wrestling a pile of detached mini limbs and terrain blocks all at once, multi-part assembly now snaps together like a real model kit — one piece onto the growing build at a time.
