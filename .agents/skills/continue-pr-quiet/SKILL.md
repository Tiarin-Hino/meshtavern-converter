---
name: continue-pr-quiet
description: >-
  Continue a hand-over PR like /continue-pr, but without anything that loads the PC - no e2e, browser, corpus or measurement runs. Use when asked to continue or build a PR quietly, in the background, or while the PM is using the PC.
---

# /continue-pr-quiet (Antigravity Wrapper)

Follow the canonical MeshTavern Converter procedure in [`.claude/skills/continue-pr-quiet/SKILL.md`](../../../.claude/skills/continue-pr-quiet/SKILL.md):

1. Read `.claude/skills/continue-pr-quiet/SKILL.md` in full before acting, and execute its steps in order.
2. Apply the Antigravity translations:
   - **Model split & draft PR checkpoint (PM, 2026-11-29):** Antigravity's orchestrator is the main implementation specialist, with Gemini 4 Carbon (High) handling planning and `/review-pr`. When an issue needs a design pass, write `docs/design/<short-name>.md`, commit it, and open the draft PR first to document the design step, then continue straight into building on the same branch rather than stopping for `/continue-pr` (stop only when acceptance criteria are unclear or a `needs-human` / `needs-human-review` decision is owed).
   - **Reviews & second opinions (PM, 2026-11-29):** Claude (Fable 5.2) reviews ready PRs automatically; Antigravity applies or answers review findings; in `/open-pr`, suggest `astra-review` (GPT Astra) rather than `carbon-review` when a critical or high-risk change warrants an extra model family.
   - **Attribution:** Do not add Claude `Co-Authored-By` commit trailers or Claude PR footers.
3. Keep all guard rails in `.agents/rules/guardrails.md` and `.agents/rules/data-privacy.md`.
