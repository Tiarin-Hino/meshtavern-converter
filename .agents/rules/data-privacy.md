---
trigger: always_on
description: 'Prevent licensed STL files, real corpus names, user data, or non-technical private topics from entering this public repository or external calls.'
---

# Public Repository & Data Privacy Rules

## Local Test Corpus & Licensed Files

- **Never commit, attach, upload, quote, or name** any licensed STL file, creator name, bundle name, or entry from the git-ignored local `corpus/` (`corpus/NAMES.md`) or `out/` anywhere — including git commits, code, tests, fixtures, journal entries, GitHub issues, pull requests, web searches, or any external tool or service call.
- **Generic identifiers only:** When reporting corpus figures, use only generic `<kind>/<kind>-NN.stl` identifiers. Unit tests and regression cases use synthetic or generated meshes only.
- **No third-party IP** (such as Games Workshop or closed-book game terms) in code, tests, examples, docs, or marketing copy.

## Public MIT Repository Boundary

- `Tiarin-Hino/meshtavern-converter` is **public (MIT)**. Keep this repository strictly technical: never copy or reference business plans, pricing, licensing strategy, legal counsel notes, or partner discussions here (those stay in the private `meshtavern` repository).
- **Preserve the client-side promise:** User STL files never leave the browser (`e2e/promise.spec.ts`). Never add analytics, external fonts, CDN scripts, or off-origin requests to the converter page.
