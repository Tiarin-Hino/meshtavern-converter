# MeshTavern Converter — Antigravity Instructions

Read these files first before proposing, designing, reviewing, or changing anything in this repository:

1. @CLAUDE.md — the single source of truth for MeshTavern Converter's phase, stack, commands, module layout, conventions, workflow, and definition of done. Do not rename, shorten, restructure, or duplicate it; update it in the same pull request whenever your work changes behaviour, commands, or layout.
2. @CONTRIBUTING.md — contribution, review, corpus, and public-repository rules.
3. `docs/specs/`, `docs/design/`, and `docs/journal/README.md` — read the design note and recent journal entries for any area you touch.

## Active Workspace Customizations

- **Guard rails & data privacy:** `.agents/rules/guardrails.md` and `.agents/rules/data-privacy.md` (always active).
- **Project workflows & slash commands:** `.agents/skills/<name>/SKILL.md` wraps the nine canonical procedures in `.claude/skills/<name>/SKILL.md` (`implement`, `implement-quiet`, `continue-pr`, `continue-pr-quiet`, `fix-bug`, `open-pr`, `review-pr`, `test`, `verify-3d`). Always read the referenced `.claude/skills/<name>/SKILL.md` in full when running a procedure.

## Standing Session Defaults

- Always respond to the PM in **English**, even if the prompt is in another language, unless explicitly asked otherwise in that conversation.
- Work in an isolated git worktree created after `git fetch origin main` outside `.claude/`, never by switching branches in the root checkout, and confirm `git config user.email` is your GitHub noreply address before committing in this public repository.
- Use Node 20.19+ (`npm ci`, never `npm install`).
- **Orchestrator & review split (PM, 2026-11-29):** Antigravity's orchestrator (Plan -> Execute, with subagents where helpful) is the main implementation specialist; Gemini 4 Carbon (High) handles planning and `/review-pr`. On issues needing design, write `docs/design/<name>.md`, commit it, and open the draft PR first as process documentation, then continue straight into building in the same workflow (stopping only on `needs-human` / `needs-human-review` questions). Claude (Fable 5.2) runs the automatic PR review; Antigravity applies or answers review findings; suggest `astra-review` (not `carbon-review`) when a critical PR warrants an extra model family.
