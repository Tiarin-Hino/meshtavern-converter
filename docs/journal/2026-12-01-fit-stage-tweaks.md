---
title: Free movement and finer rotation tweaks at the fit stage (#205)
date: 2026-12-01
phase: 2
issues: [205]
prs: [209]
topics: [placement, ui, testing]
---

# Free movement and finer rotation tweaks at the fit stage (#205)

## What we did

At the `fitted` review stop—after parts or a figure and its base are put together, right before conversion—users previously only had two coarse controls: Raise/Lower by `0.5 mm` along the patch normal and Turn by `±15°` around it. We added an interactive 3D Move/Rotate gizmo (`TransformControls` from `three`, toggleable between `Off`, `Move`, and `Rotate`, and between `Cut plane` and `World` axes), finer step selectors (`0.1 / 0.5 / 2 mm` moves including four in-plane slide directions, and `1° / 5° / 15°` turns), and a one-click `Reset to fit` button. Every free translation (`moveMm`) and rotation (`rotate`) is persisted in `Meeting`, `PlacementOptions`, and `UpChoices` so saved choices and `.mtpaint` paint files reproduce the exact placement. This updates the 2026-10-01 decision 4 in `docs/design/patches-where-parts-meet.md`.

## Why

Automatic contact fitting, mirrored flat-cut snapping (#203), and sequential one-by-one assembly (#204) often land parts within a fraction of a millimetre or a few degrees of the best seam. Sending the user back to repaint patches when a wing tip or foot just needs a 0.2 mm slide along the cut surface or a 2° tilt broke flow. Giving direct 3D gizmo control and fine steps at `fitted` solves those micro-adjustments without re-marking.

## How

1. **Exact group action (`fit.ts`, `marks.ts`):** `nudged()` now applies `liftMm * axis + moveMm` and composes `rotate * W` (`W = fromAxisAngle(axis, turnDeg)`) around the fitted `pivot`, returning `movedPivot = pivot + shift`. Left-multiplying any 3D gizmo rotation delta `ΔQ` about `movedPivot` and adding translation delta `Δt` is algebraically identical to updating `moveMm` and `rotate` in the worker, so live 60 fps dragging matches worker recomputation with zero drift. When `moveMm` and `rotate` are omitted, the fast path stays bit-identical.
2. **Right-handed cut-plane frame and Z-up conjugation (`fit.ts`, `ask.ts`, `run.ts`):** `cutPlaneBasis(normal)` builds a right-handed orthonormal basis `(u, n, v)` (`u × n = v`, determinant `+1`). Because `about: 'parts'` draws meshes stood up by `up` (`standShown`), `askMeeting` conjugates `action.rotate` (`inv(up) · Q · up`) and rotates `action.moveMm` (`inv(up) · t`) between scene coordinates and the target file frame, exposing the result on `MeetQuestion.fitFrame`.
3. **Interactive gizmo and step controls (`questions/scene.ts`, `mount.ts`, `copy.ts`):** `QuestionScene.setFitGizmo` binds one `TransformControls` instance (mutually exclusive with the up-question turn gizmo) to a `tweakGroup` at `fitFrame.pivot` aligned to `(u, normal, v)`. Pointer dragging updates the moving `QuestionFile` objects at 60 fps and commits one net `nudge` action on release.

## Problems and how we solved them

- **Pointer lock and camera conflicts on `fitted` drags:** `wireCanvas()` in `mount.ts` called `setPointerCapture` on left-button presses during marking. On `fitted`, that intercepted drags meant for `TransformControls`. Gating pointer capture to `stage === 'pairs'` left orbit and gizmo drags clean. A first version also dropped every left-button and touch press at `fitted`, which took away the finger held still that turns the view about a spot on a phone (review); the press is kept now, and the hold does nothing while the gizmo drags (its own `pointerdown` listener, added later, runs after the view's, so the check is made when the hold fires).
- **Choices that lost the new fields (review):** Adjust → Base → Apply rebuilt `choices.placement` from move, lift and turn only, dropping a rotation made with the gizmo, and `fromChoices` (`scripts/lib/answer-up.mjs`) replayed only a lift and a turn. Apply keeps `rotate`, and `fromChoices` replays the move and the rotation too.
- **Synchronous `confirmMeet()` timing in E2E:** In `e2e/parts.spec.ts`, reading `window.__mt.state.question.serial` after `confirmMeet()` threw `null` because confirming the final step clears `state.question` before the `up` question arrives. Capturing `serial` before calling `confirmMeet()` fixed the test.

## Dead ends

Recomputing the full fit in the Web Worker on every `pointermove` during a 3D gizmo drag would lag behind interactive manipulation on multi-part meshes; updating only the Three.js meshes on `objectChange` and sending the accumulated delta on `dragging-changed = false` kept dragging smooth while preserving pure worker ownership.

## Numbers

- **Device:** Development PC (Intel i7-11700F, RTX 3060, 64 GB RAM, Node `v20.19.2`) running Playwright in Linux Docker containers (`4` CPU cores, `8g` memory, Chromium software WebGL rendering).
- Targeted Docker E2E runs: `e2e/parts.spec.ts` (6 tests passed in 1.7m) and `e2e/meet.spec.ts` (6 tests passed in 2.3m), including desktop and phone viewports and synthetic-mesh screenshots in `docs/design/fit-stage-tweaks/`.
- Full `npm run docker:check` on the PR's final commit: 67 Vitest files, 827 tests passed (`baseline.test.ts` without drift), colour check and build clean.
- Full `npm run docker:e2e` (2 workers): 155 of 156 passed; `e2e/feedback.spec.ts` timed out at 180 s on its sixth conversion under CPU contention and passed alone in 1.4 min.

## Still open

- Interactive touch-device testing of `TransformControls` handles, and of the held finger beside them, on a phone.

## Story angle

Instead of bouncing back to repaint contact patches when a joint lands a hair off, builders can now grab an on-model 3D gizmo or nudge in 0.1 mm and 1° steps right before export.
