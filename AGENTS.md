# Project: Aviolog

PPL flight log — markdown files in git, serverless PWA on GitHub Pages.
EASA Part-FCL (AMC1 FCL.050) data schema. Schema and usage: README.md; project
status lives in git history.

## Rules

- Record decisions in commit messages; the README documents schema and architecture.
- Flight data lives in `flights/` as one markdown file per flight; frontmatter schema
  follows the README's "Flight schema" section. Never hand-edit generated summaries —
  they are derived from frontmatter.
- Git history is the audit trail: corrections are new commits, never rewrites.