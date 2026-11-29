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

- `AGENTS.md`: workspace entry file pointing to `@CLAUDE.md` and `@CONTRIBUTING.md`, with standing session defaults (English replies, isolated worktrees outside `.claude/`, GitHub noreply email checks, Node 20.19+, CLAUDE.md's workflow as written, and no Claude attribution).
- `.agents/rules/guardrails.md` and `.agents/rules/data-privacy.md`: always-on workspace rules covering git/GitHub safety, worktree junction safety, the local `corpus/` privacy boundary, and the client-side promise.
- `.agents/skills/<name>/SKILL.md`: nine thin wrappers referencing `.claude/skills/<name>/SKILL.md` in place (`continue-pr`, `continue-pr-quiet`, `fix-bug`, `implement`, `implement-quiet`, `open-pr`, `review-pr`, `test`, `verify-3d`), each a pure pointer to its canonical procedure, `AGENTS.md` and the rules.
- `.github/workflows/ci.yml`: added `.agents/` and `AGENTS.md` to the `DOCS_ONLY` scope pattern so agent-config and doc PRs take the format-check fast path just like `.claude/` and `CLAUDE.md`.

## Why

The PM is transitioning builds to Antigravity while keeping Claude (Fable 5.2) as the automatic PR reviewer. Pointing `AGENTS.md` and `.agents/skills/` at `CLAUDE.md` and `.claude/skills/` keeps one canonical instruction and procedure set for both agents and CI without risking drift between copies.

## How

Antigravity discovers root `AGENTS.md` (without YAML frontmatter), `.agents/rules/*.md` (`trigger: always_on`), and `.agents/skills/*/SKILL.md` (which also registers `/<name>` slash commands). Rather than inlining `CLAUDE.md` (~71 KB) with `@[...](...)`—which would exceed Antigravity's 24 KB per-rule-file limit—`AGENTS.md` uses `@CLAUDE.md` pointers. A first version also carried a new split of who builds, plans and reviews (and a design pass going straight into the build) inside the Antigravity files only; the automatic review found that it contradicted CLAUDE.md, CONTRIBUTING.md and the canonical skills' model checks, so it was taken out: the wrappers point at the canonical procedures, and `AGENTS.md` says CLAUDE.md's workflow applies as written until a change is made there.

## Problems and how we solved them

- **Reparse-point check before pruning merged worktrees:** Auditing old Claude worktrees before cleanup turned up an active Windows junction to `corpus/` (plus `node_modules`) inside an already-merged worktree (`objective-cerf-93a9f5`). Moving its `out/corpus/` reports to the main checkout and unlinking both junctions with `rmdir` before running `git worktree remove` avoided touching the main `corpus/` directory.
- **Formatting scope:** Unlike the private app repo, `meshtavern-converter` runs Prettier over Markdown and YAML files, so `ci.yml`'s `DOCS_ONLY` path check was updated alongside formatting all new files with Prettier.

## Still open

- Retiring the automatic Claude `fix` job from `.github/workflows/pr-review.yml` belongs in its own PR so the review workflow change is isolated.
- A new split of who builds, plans and reviews, if the PM wants one for Antigravity, goes into CLAUDE.md's Workflow section, CONTRIBUTING.md and the canonical skills' model checks in its own PR.

## Story angle

Sharing one instruction set across two coding agents without duplicating files—and catching a hidden worktree junction before cleanup.
