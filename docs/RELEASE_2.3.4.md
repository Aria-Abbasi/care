# Care 2.3.4

- Validate scheduled completions against the current Tehran schedule, with atomic duplicate protection across completion routes and stable daily identities after meal changes. Reject mixed meal-relative and fixed-time groups, including conversions that would create mixed groups.
- Preserve completed and active timer timestamps during schedule changes. Retain unknown historical DVT sides, prevent conflicting photo reassignment and reject duplicate or future-dated DVT submissions.
- Show saved descriptions alongside linked structured measurements in completed activity cards, including zero measurements and unknown values. Preserve notes through edits and undo.
- Include activity and digestive histories and per-leg DVT totals in clinical reporting and printing. Refresh visible dashboards automatically and distinguish missing fluid measurements from recorded zero values.
- Rehearse the migration without repeating clinical backfill on existing DVT tables. No Prisma schema change.

Existing historical records lack a meal-label snapshot per execution. Their original recorded timestamps remain available; an earlier label cannot be reconstructed reliably after a meal name or association was changed.
