# Project: Aviolog

PPL flight log — markdown files in git, self-hosted PWA on Raspberry Pi.
EASA Part-FCL (AMC1 FCL.050) data schema. See PLAN.md for the full plan.

## Rules

- **PLAN.md must be kept up to date.** Any change that affects architecture, decisions,
  or milestone status must update PLAN.md in the same task: tick the milestone checkbox
  when completed, add new milestones/open items as they arise. PLAN.md is the single
  source of truth for project status.
- Flight data lives in `flights/` as one markdown file per flight; frontmatter schema
  follows PLAN.md. Never hand-edit generated summaries — they are derived from frontmatter.
- Git history is the audit trail: corrections are new commits, never rewrites.