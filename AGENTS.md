# Project: Aviolog

PPL flight log — markdown files in git, serverless PWA on GitHub Pages.
EASA Part-FCL (AMC1 FCL.050) data schema. Schema and usage: README.md; project
status lives in git history (PLAN.md was removed once all milestones landed).

## Rules

- **PLAN.md was removed** (2026-12-17) after every milestone was implemented — there
  is no plan file to keep up to date. Record decisions in commit messages; the README
  documents schema and architecture.
- Flight data lives in `flights/` as one markdown file per flight; frontmatter schema
  follows the README's "Flight schema" section. Never hand-edit generated summaries —
  they are derived from frontmatter.
- Git history is the audit trail: corrections are new commits, never rewrites.