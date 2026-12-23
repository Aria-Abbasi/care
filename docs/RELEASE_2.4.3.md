# Care 2.4.3 local handoff

Base release 2.4.1 at d1ed1ec98b2e1b626bb37d654548f090482b488f. Technical changes at 178b1597be2583f6c07806729ab6270a325e2c1e. See [audit and benchmark](RELEASE_2.4.2.md).

## Additional browser benchmark for 2.4.2

Next standalone builds, Chromium, identical local seed, fresh context per build, three interactions per route. Next's bundled web-vitals library recorded the following lab samples. These are individual observations sensitive to machine load. Only the elimination of the three requests is a consistent demonstrated gain.

| Route | LCP ms before → after | INP ms before → after | CLS before → after |
|---|---|---|---|
| Dashboard | 532 → 540 | 32 → 48 | .103 → .059 |
| Medications | 172 → 172 | 40 → 40 | .041 → .041 |
| DVT | 92 → 88 | 24 → 32 | 0 → 0 |
| Performance | 76 → 96 | 48 → 24 | <.001 → <.001 |
| Report | 196 → 196 | 32 → 32 | 0 → 0 |
| Nurse timeline | 228 → 240 | 48 → 32 | .044 → .044 |

## Behavior

- The report keeps the original paginated filters and lists activities inline. The two independent measurement charts use actual VitalLog timestamps and values across filtered pages in chronological order. Each shows twelve readings initially. Unknown pressure components remain blank with a dash. All selected measurements are returned to the browser. Very long all-time queries may need further profiling.
- Schedules can store medical_care or hygiene_care. Exact stored codes and Persian equivalents are mapped in the report SQL. Generic routine and ambiguous legacy care remain general. No title-based assignment or historical rewrite.
- START requires an explicit DVT-start upload for the same account and side within 15 minutes. The note is claimed once, the private file is read and decoded, then timer, event and session are written atomically. A failed transaction rolls back the claim. Camera permission failure still allows gallery upload. Long delays require reselecting an image. Existing completed retrospective manual entries and historical emergency labels remain supported. Neither starts a live timer.
- The catalog and current prescription have separate statuses. New prescriptions supersede older ones regardless of their prescribed date. The default medications tab includes stopped medications. Archives appear in details and via the activity API with archive=1. Deleting the current prescription or its last non-archived schedule clears the reference. Stopping retains an inactive current version. Legacy unversioned schedules remain eligible only where no prescription exists. A new prescription retires those schedules.

## Migration and rollback

Use the established offline migration pathway. Rehearse with python3 -B scripts/verify_migration.py on an authorized copy before cutover. The verifier backs up to a disposable database, runs twice and compares original columns and foreign keys. Never use db push on a live database.

The additive migration adds Medication.currentPrescriptionId with a unique index and foreign key, Schedule.archivedAt, and ClinicalNote.pendingDvtStart. It uses latest creation time, ignores effective-date ordering and recognizes the existing final-schedule deletion marker. Ties at the latest timestamp, older active versions, active versions on stopped drugs and inconsistent active schedule links block migration. Existing null pointers are never backfilled again.

Synthetic dry run preserved 57 rows in 28 tables, ten unversioned medications. A separate four-medication fixture yielded two current, one deleted, one unversioned, zero ambiguous. Each of three intentionally inconsistent fixtures blocked as expected. No patient database was examined for version relationships.

Retain the deployment script's verified SQLite and upload backup, image tag, configuration and health checks. Before allowing writes on a rollback, account for older code ignoring the new pointer and photo requirement. If rollback is needed after writes, stop writes, preserve both snapshots and reconcile changes under clinical supervision. Restoring an old backup blindly can lose new records. Rehearse the older image against a copy first. Do not drop new columns.

## Verification and release gates

Run npx prisma validate, npx tsc --noEmit, bash scripts/test-isolated.sh, npm run build and git diff --check. The isolated suite skips one historical volume expectation on demo data. Browser regression uses bash scripts/test-browser.sh after building, with playwright-core available through Node resolution or PLAYWRIGHT_CORE_PATH and CHROMIUM_PATH for an alternate executable. It uses a disposable database, a random session secret and a simulated camera. Screenshots remain outside Git.

Hold deployment until the independent review, authorized migration rehearsal, Docker cold and warm measurements, rollback rehearsal and real camera checks on Safari and Android Chrome. Deployment timing and downtime require a separately authorized release.

The local production build, Prisma validation, TypeScript check, diff check and isolated suite passed. The last 5,000-row report test took 83 ms. Chromium covered 375, 390, 430, 768, 820, 1024, 1280, 1440 and 1920 px in both themes. No unexpected console or page errors, hydration failures or viewport overflow were observed. The matrix covers report rows, charts, empty results, filters, current medication and history, camera denial and available gallery. Gallery submission and simulated capture were exercised together at 1920 px. A separate fault-injection check interrupted the media track, returned a failed upload response, then forced one START 503. Retry used the same successfully uploaded note and left exactly one active timer. The forced 503 produced the expected console error.
