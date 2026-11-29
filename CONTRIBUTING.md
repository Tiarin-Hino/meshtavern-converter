# Contributing

This project is built by a small team together with coding agents (Antigravity and Claude Code). Humans and the agents follow the same workflow.

## Filing work

- Use the issue forms: **Epic**, **User story**, **Task**, **Bug**.
- A user story needs acceptance criteria that can be checked (numbers, visible behaviour). "Looks good" is not a criterion; "100 minis at ≥30 fps on the reference laptop" is.
- Labels: `type:*`, `area:*`, `priority:*`.
  - `ready-for-agent` — the PM has reviewed the issue; the agent (or a human) may pick it up.
  - `needs-human` — blocked on a decision or on something the agent cannot judge (usually visuals).
  - `release-blocker` — must be done before the page is released on its own domain (#47); the GitHub Pages test address is not the release.
  - `cloud-ok` — can be finished in a Claude Code cloud session: no GPU, no reference device, no file from `corpus/`, no locally built WebAssembly.

## Doing work

1. Branch from `main`: `feat/<issue>-<short-name>`.
2. Commit with Conventional Commits.
3. Add an entry to `docs/journal/` (see its `README.md`): what you did, why, what went wrong and how you solved it, with numbers.
4. Open a PR with `Closes #<issue>` and fill in the checklist.
5. CI must be green. A PR that changes only the docs and the files that steer the agents and the reviews gets the format check alone (the list is `DOCS_ONLY` in `.github/workflows/ci.yml`); every other PR and every push to `main` get the whole run. A human reviews; only the PM squash-merges. Nobody pushes to `main`.

## Running the checks in a container

`npm run docker:check` and `npm run docker:e2e` run `npm run check` and the e2e tests in a throwaway Linux container (Docker Desktop must be running). The container gets 4 cores and 8 GB by default (`MT_TEST_CPUS`, `MT_TEST_MEMORY`), so the PC stays usable. It has its own network, so several worktrees can test at once without sharing port 4173. Nothing is left behind except the reports in `out/docker-test/`. The image holds `node_modules` and Chromium and is built once per `package-lock.json`, so a fresh worktree needs no `npm ci` and no `playwright install` to be tested. It is Linux like CI, so the reference screens are compared with the committed Linux set.

## WebAssembly we build ourselves

Both WebAssembly modules in the critical path are built by this project from pinned sources and committed, so `npm ci && npm run dev` needs no toolchain: `wasm/xatlas/xatlas.wasm` (the unwrapper) and `wasm/basis-encoder/basis_encoder.wasm` (the KTX2 encoder). Rebuilding one or bumping its library or Emscripten needs Docker: `npm run xatlas:build` or `npm run basis:build` (from Git Bash or WSL on Windows); how to bump is in the folder's `README.md`. The `xatlas build` and `basis encoder build` workflows rebuild them on every PR that touches their folder and fail if one byte differs from the committed file.

## Automatic reviews

On PRs from branches of this repo (not forks, not drafts), Claude (Fable 5.2, or Opus 5.5 while Fable's usage limit is reached) reviews the change: one pass looks for bugs, another checks that the solution is as simple as the problem and fits the rest of the codebase (instructions in `.github/pr-review.md`, read from `main`). When a maintainer adds the `carbon-review` label, Gemini 4 Carbon reviews with the same instructions too, and GPT Astra with `astra-review`, used for a third opinion now and then and instead of `carbon-review` on critical Antigravity/Gemini-built PRs; every review that runs must pass. If no reviewer finds anything blocking, the PR gets `ready-for-human-review`. If one does, the PR gets `changes-requested` (Antigravity applies or answers findings on its PRs, while the workflow's automatic Claude `fix` job remains active until retired in its own PR) and the next push is reviewed again; after three rounds the PR gets `needs-human`, which a later pass removes. The labels are advice: a human still reviews and merges.

## Reviewing an agent PR

1. Read the acceptance criteria in the issue, then the PR description.
2. Open the Playwright report artifact on the CI run and look at the screenshots.
3. For visual or interaction changes, check out the branch and try it (`npm run dev`).
4. Request changes in plain language; mention `@claude` to have Claude act on them (owner, members and collaborators only).

## Test minis

STLs are licensed files. Never commit them and never attach them to issues.

- Keep your corpus in a folder outside the repo (or in `corpus/`, which is git-ignored).
- Sort it into folders by kind: `humanoid`, `large-creature`, `quadruped`, `flying` (also minis on a stand), `mounted`, `swarm`, `terrain`. `npm run corpus` reports which kinds are still missing, how many files came Y-up and Z-up, and how many have a base.
- A figure that comes with a separate base file: put the base next to it as `<name>-base.stl` (`humanoid/humanoid-09.stl` and `humanoid/humanoid-09-base.stl`). `npm run corpus` converts the two as a pair and lists them under "Base files"; every other script converts the figure alone. Add `"spot": "hole" | "recess" | "flat" | "registered" | "centred" | "marked"` for the figure in `scripts/corpus-index.json` to have the spot checked, and `"placementNote"` for how it should sit.
- A figure whose parts ship in files of their own (wings, a head, a weapon): put them next to it as `<name>-part-<label>.stl` (`flying/flying-05.stl`, `flying/flying-05-base.stl`, `flying/flying-05-part-wing-left.stl`); at most six files in all. `npm run corpus` converts them together, the base second and the parts after it in label order, and lists the parts in the "Base files" table.
- To mark where parts and bases meet, run `npm run feedback -- --mark`: it opens every corpus group (a figure with its `<name>-base.stl`, its `<name>-part-<label>.stl` files, or both) one after the other in Chrome, baked, with every question left to you; groups that already have a record in `out/feedback/marks/` are skipped (`--redo` opens them again, `--only <text>` and `--from <key>` narrow the list). A figure of one file is not a group: its up is in `scripts/corpus-index.json`. The keys go to the page, not the terminal. At the pairs stop confirm the proposed pairs, change one (a tap or the brush adds to it, the eraser takes away, × drops it), or mark your own where the two touch on both: the base and the figure, or a part in place and the part that goes there; one pair per place they touch, Add a pair for the next. Right-click a spot (or hold a finger on it) to turn the view about it, or use Look at. Then put them together, raise, lower, turn or let it tilt at the final view, confirm, and press S (or R when the proposal was right). At the end (also after Escape, and for groups saved in an earlier session that stopped early) the session writes what you marked into `scripts/corpus-placements.json`; `npm run corpus -- --up index` and `npm run score-placements` then put those minis together and place them as marked, without asking. Commit the file.
- To judge how figures sit on their bases, run `npm run feedback`: it opens each pair in Chrome; use the page's controls (up axis, Move by hand, Raise, Lower, Turn, Swap) and press R when the automatic placement is right, S to save your placement (no need to press Apply), K to skip, Escape to stop. Records and sheets go to `out/feedback/` and stay on your machine; to keep a corpus pair's record for everyone, copy its `orientation`, `verdict` and `placed` into `scripts/corpus-placements.json` (corpus keys only, never a product name). `npm run score-placements` then shows how the current code scores against the records.
- After a pipeline change, run `npm run corpus` and read `out/corpus/results.md`: it lists every figure that moved since the last run. The sheets and results stay on your machine.
- "Right without correction" in `results.md` (#101) says for every mini whether the up direction, the scale and the base size came out as `scripts/corpus-index.json` expects with every question confirmed as detected, and gives the rate over the corpus with the failures by kind. A mini counts when the index has its `up` and its `size`; the units are expected to be mm unless its entry says `"units": "in"` or `"m"`. Corpus keys are neutral names (`humanoid/humanoid-03`), so the section can be quoted; a run with `-- --up index` does not measure it.
- Every file stops at the question which way is up after the orient step (#92). `npm run corpus` answers it by itself: as detected by default, or with `-- --up index` as `scripts/corpus-index.json` says (`up` for the figure, and optionally `rotation`, a quaternion, for a mini the six ways cannot stand up, and `baseUp` for a base file); `results.md` has a "Time to the question" table. `npm run feedback` leaves the question to you on the page; `-- --up detected` or `-- --up index` answers it the same way, and a pair in a `--pairs` list may carry `up`, `rotation` and `baseUp`. `--options "?ask=off"` converts without the question, as before.
- Record in the issue only the file name, triangle count and file size.
- For shared test files the team uses the project Google Drive folder.
