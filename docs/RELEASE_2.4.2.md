# Care 2.4.1 audit and 2.4.2 measurements

Read-only inspection found clean main, tracking ref, remote main and healthy running image at d1ed1ec98b2e1b626bb37d654548f090482b488f. Public health returned 2.4.1, DB up (3 ms). Remote image listing showed 1.9 GB. Local Docker absent, remote buildx unconfirmed. Prior 619 s build, 628 s deploy and ~8 s downtime remain historical. No release was attempted.

Deployment stages a Git archive (~3.97 MB tracked before exclusions), tags rollback, builds before stopping, rehearses migration, copies uploads twice, checks SQLite backup and upload equivalence, migrates and verifies health. Retain this sequence. Existing fallback bases can inherit old layers. The new cache mount is conditional on buildx like npm's mount. Keep lockfile installation, prefer cached downloads, omit duplicate Prisma copy and exclude local tool state.

The portal layout resolves role server-side. Three page-level role probes duplicated it. Report loads analytics and medication history, dashboard defers photo archive, timeline polls visible tabs and aborts superseded calls. Performance uses paginated SQL with repeated event CTEs for counts, rows and titles. Existing indexes include event dates, schedule and nurse IDs. No representative evidence for new indexes, response caching or clinical query rewrites. Recharts is installed. Existing performance categories merge legacy care types. Active flags cannot distinguish archived prescriptions from temporarily inactive current versions. Schedule deletion can detach logs. DVT accepted an emergency string or a note without reading the stored file. Tests use per-suite temporary SQLite copies.

## Local benchmark

Node 24.11, identical seeded SQLite file, production Next, loopback Chromium, new context with service workers enabled. One navigation per page, then 30 timed HTTP requests per endpoint after one warmup. DB probe repeats the selected user lookup through Prisma. Times in milliseconds. These are smoke measurements, with no inference of statistically significant latency gain. First-input duration for a synthetic click is a proxy only. Field INP is unavailable. No image changes.

Cold npm run build (no .next, installed dependencies) was 63.60 s before and 61.22 s on the first optimization pass. Same-pass warm build 49.59 s. The initial role hook shared a module with navigation and added ~5 KB decoded per page, so the final variant separates the module. Docker build time, cache ratio, image delta and deployment measurements require an isolated Docker host.

Final incremental build 50.66 seconds. Each navigation removed one role lookup.

| Route | Before | After |
|---|---|---|
| dashboard | LCP 916 ms, CLS 0.103, first input 8 ms, JS 1687210 B | LCP 900 ms, CLS 0.059, first input 8 ms, JS 1687431 B |
| medications | LCP 324 ms, CLS 0.041, first input 8 ms, JS 1319573 B | LCP 328 ms, CLS 0.041, first input 0 ms, JS 1319795 B |
| dvt | LCP 248 ms, CLS 0.000, first input 8 ms, JS 1810628 B | LCP 232 ms, CLS 0.000, first input 8 ms, JS 1810853 B |
| admin/medications | 18.1 / 21.1 ms p50/p95 | 19.8 / 22.6 ms p50/p95 |
| admin/performance | 17.2 / 20.7 ms p50/p95 | 16.7 / 23.8 ms p50/p95 |
| nurse/timeline | 35.9 / 52.4 ms p50/p95 | 35.7 / 48.3 ms p50/p95 |
| auth/me | 10.9 / 14.0 ms p50/p95 | 10.6 / 11.9 ms p50/p95 |
| db | 1.0 / 1.5 ms p50/p95 | 1.1 / 1.6 ms p50/p95 |
