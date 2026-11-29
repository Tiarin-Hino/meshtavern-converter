---
title: Set up Antigravity instructions, rules and skill wrappers alongside Claude Code
date: 2026-11-29
phase: 2
issues: []
prs: [199]
topics: [workflow, tooling]
---

## What we did

Antigravity was set up alongside Claude Code in its own worktree (`chore/antigravity-setup`) without duplicating `CLAUDE.md` or `.claude/skills/`:

- `AGENTS.md`: workspace entry file pointing to `@CLAUDE.md` and `@CONTRIBUTING.md`, with standing session defaults (English replies, isolated worktrees outside `.claude/`, GitHub noreply email checks, Node 20.19+, and the single canonical copy of the Antigravity workflow translations, including overriding the canonical skills' Fable/Opus model-family stop checks and forbidding Claude attribution).
- `CLAUDE.md` and `CONTRIBUTING.md`: aligned with the PM's 2026-11-29 workflow decisions (Antigravity orchestrator as main builder, Gemini 4 Carbon for planning and `/review-pr`, continuing straight from a design-pass draft PR into building, Claude Fable 5.2 automatic reviews with Antigravity applying findings, and `astra-review` instead of `carbon-review` for critical PRs).
- `.agents/rules/guardrails.md` and `.agents/rules/data-privacy.md`: always-on workspace rules covering git/GitHub safety, worktree junction safety, the local `corpus/` privacy boundary, and the client-side promise.
- `.agents/skills/<name>/SKILL.md`: nine thin wrappers referencing `.claude/skills/<name>/SKILL.md` in place (`continue-pr`, `continue-pr-quiet`, `fix-bug`, `implement`, `implement-quiet`, `open-pr`, `review-pr`, `test`, `verify-3d`), each pointing directly at its canonical procedure, `AGENTS.md`, and the rule files without repeating workflow prose.
- `.github/workflows/ci.yml`: added `.agents/` and `AGENTS.md` to the `DOCS_ONLY` scope pattern so agent-config and doc PRs take the format-check fast path just like `.claude/` and `CLAUDE.md`.

## Why

The PM is transitioning builds to Antigravity while keeping Claude (Fable 5.2) as the automatic PR reviewer. Pointing `AGENTS.md` and `.agents/skills/` at `CLAUDE.md` and `.claude/skills/` keeps one canonical instruction and procedure set for both agents and CI without risking drift between copies.

## How

Antigravity discovers root `AGENTS.md` (without YAML frontmatter), `.agents/rules/*.md` (`trigger: always_on`), and `.agents/skills/*/SKILL.md` (which also registers `/<name>` slash commands). Rather than inlining `CLAUDE.md` (~71 KB) with `@[...](...)`—which would exceed Antigravity's 24 KB per-rule-file limit—`AGENTS.md` uses `@CLAUDE.md` pointers. After Round 1 of automatic review pointed out that the new workflow split conflicted with `CLAUDE.md`, `CONTRIBUTING.md`, and the canonical skills' model checks—and that repeating the workflow notes across all nine wrappers risked drift—and after the automated `fix` job stripped the new split because it did not have the PM's chat decisions, we restored the 2026-11-29 workflow decisions cleanly in `CLAUDE.md`, `CONTRIBUTING.md`, and a single section in `AGENTS.md`, and kept the nine wrappers as minimal pointers.

## Problems and how we solved them

- **Reparse-point check before pruning merged worktrees:** Auditing old Claude worktrees before cleanup turned up an active Windows junction to `corpus/` (plus `node_modules`) inside an already-merged worktree (`objective-cerf-93a9f5`). Moving its `out/corpus/` reports to the main checkout and unlinking both junctions with `rmdir` before running `git worktree remove` avoided touching the main `corpus/` directory.
- **Formatting scope:** Unlike the private app repo, `meshtavern-converter` runs Prettier over Markdown and YAML files, so `ci.yml`'s `DOCS_ONLY` path check was updated alongside formatting all new files with Prettier.
- **Automated `fix` job lacking chat context:** Because `pr-review.yml` still runs an automatic Claude `fix` job on `changes-requested`, that job pushed `7ca2fd2` removing the PM's 2026-11-29 decisions rather than updating `CLAUDE.md` and `CONTRIBUTING.md`. Fetching first, preserving the deduplicated wrappers, and updating `CLAUDE.md`, `CONTRIBUTING.md`, `AGENTS.md`, and the wrappers resolved the contradiction coherently.

## Still open

- Retiring the automatic Claude `fix` job from `.github/workflows/pr-review.yml` belongs in its own PR so the review workflow change is isolated.

## Story angle

Sharing one instruction set across two coding agents without duplicating files—and catching a hidden worktree junction before cleanup.
