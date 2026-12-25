# CARE v2.5.8 Release Notes

**Release Scope:** Client Feedback Resolution, Least-Privilege Nurse Clinical Reporting Access, Global Today Date Defaults, Administrator User Role & Safe Password Management, Performance Report 11-Field Order / Timing / DVT Clock Duration, and Global Typography & Spacing Refinement.
**Previous Production Version:** `v2.5.7` (`f4d5d9c3b984748402713789e198563f7eb5f11d`)
**Schema Changes:** Additive, rollback-safe `UserRoleAudit` table (`prisma/schema.prisma`, `scripts/migrate_v2.py`); zero modifications to existing clinical, medication, HR, or banking tables.

---

## 1. Implemented Changes

1. **Least-Privilege Nurse Access to Dashboard & Performance Report (Items 37 & 41)**
   - Granted `NURSE` accounts read-only access to `/dashboard` and `/performance`, backed by `/api/admin/analytics`, `/api/admin/performance`, and active clinical photos on `/api/admin/clinical-photos`.
   - Enforced strict server-side purchase isolation (`canViewPurchases = user.role === "ADMIN"`): for `NURSE` (and `VIEWER`), purchase records, category counters, autocomplete title options, summaries, and `?kind=purchase` queries (`403`) are excluded server-side.
   - Blocked `NURSE` access to admin-only screens (`/users`, `/backups`, `/system-health`, `/medical-documents`, `/schedules`, `/medications`, `/recipes`, `/report`) and mutations (`401`/`403`), while preserving legitimate nurse clinical workflows (timeline, DVT timers, vitals, clinical notes, nurse medication restocking, and own HR self-service).
   - Preserved `VIEWER` permissions unchanged.
   - Hardened `src/app/nurse/layout.tsx` to redirect invalidated sessions to `/login`.

2. **Nurse Header & Portal Navigation Refinement**
   - Replaced the top DVT button in `src/components/nurse/NurseHeader.tsx` with a single clean `داشبورد` button (`LayoutDashboard` icon -> `/dashboard`), removing duplicate dashboard buttons.
   - Updated `src/components/admin/LegacyPortalNav.tsx` (nurse portal shell) with concise navigation: `داشبورد`, `گزارش عملکرد`, `مراقبت DVT`, `پرسنل و حقوق`, and `بازگشت به صفحه پرستار`.
   - Returning to `/nurse/timeline` preserves active DVT timers without resetting server state.

3. **Administrator User Role Management & Safe Password Controls (Item 39)**
   - Added `تغییر سطح دسترسی` workflow on `/users` supporting `ADMIN` (مدیر), `NURSE` (پرستار), and `VIEWER` (مشاهده‌گر) with full name, username, current/new role badges, Persian role descriptions, explicit ADMIN promotion security warning, and required confirmation checkbox.
   - Strengthened `PUT /api/admin/users` with write-first transactional concurrency protection (`LastAdminError` rollback + `P2034` retry) so simultaneous requests can never remove the last active administrator.
   - Strictly bumped `updatedAt` on role/password/status mutations so downgraded sessions immediately lose elevated privileges.
   - Added persistent role-change auditing (`UserRoleAudit` + `HrAudit` when a `Personnel` profile exists + structured non-sensitive stdout event). Existing User IDs, clinical history, and HR/payroll/banking records remain intact even when a user transitions to `VIEWER`.
   - Preserved existing password setting/changing and eye-icon visibility toggles while adding a cryptographically secure random password generator (`crypto.getRandomValues`) and one-click copy button exclusively during password entry. Previous passwords are never stored in plaintext, never retrieved, and never returned in API payloads.

4. **Global Today Default Across Temporal Filters (Item 28)**
   - Updated all applicable day-based temporal filters (frontend initial state, filter resets, and backend API defaults) to default to **Today (`Asia/Tehran` midnight-to-midnight)** while keeping historical ranges accessible, honoring explicit URL deep-links, preserving user-selected historical ranges across page refresh, and automatically rolling over across Tehran midnight when left open.
   - Preserved non-temporal / intrinsic semantics (HR monthly payroll periods, employment/birth dates, active medication lists, active schedules, 30-day printable doctor summary `/report`, and active medical document registry).

5. **Performance Report 11-Field Priority, Timing Differences, Groups/Subgroups & Exact DVT Clock Format (Item 40 & Item 29)**
   - Reordered every `/performance` row into the exact approved 11-field priority:
     1. ساعت · 2. تاریخ · 3. تأخیر یا تعجیل انجام · 4. گروه فعالیت · 5. زیرگروه · 6. نام فعالیت · 7. توضیحات · 8. مقدار · 9. نوع ثبت · 10. نتیجه · 11. ثبت‌کننده
   - Implemented `computePerformanceTiming` in `src/lib/performance.ts`: computes both early (`زودتر`), on-time (`به‌موقع`), and late (`تأخیر`) completion in Asia/Tehran minutes for all scheduled activity types using historical `occurrenceTime` + `occurrenceKey` day anchor (using actual session `startedAt` for DVT, supporting overnight/midnight boundaries and corrected timer starts, and never inventing timing for ad-hoc or incomplete legacy records).
   - Updated scheduled write endpoints (`tasks/complete`, `vitals`, `dvt-timer`) to record `isOffSchedule` and `offScheduleMinutes` across all scheduled activity types.
   - Added exact digital clock duration formatting (`formatTimerClockFa` in `src/lib/duration.ts`): `MM:SS` below 1 hour (`۰۰:۰۵`, `۰۱:۰۵`, `۱۲:۳۴`, `۴۵:۰۰`, `۵۹:۵۹`) and `HH:MM:SS` for 1 hour or longer (`۰۱:۰۰:۰۰`, `۰۱:۱۵:۱۰`) rendered with RTL directional isolation (`<bdi dir="ltr">`).
   - Structured group/subgroup mappings from database metadata (`دارو` + `کد ۲۷`, `DVT` + `پای راست/پای چپ`, `سنجش بالینی` + `قند خون / فشار خون / وزن`, `تغذیه` + meal slot, `ملین` + laxative name) without free-text guessing or repeating identical text.
   - Updated fluid intake & urine output units in performance report to `میلی‌لیتر` and added optional laxative quantity & unit capture (`QuickActionFAB.tsx`, `digestiveNotes.ts`) so recorded laxative quantities are stored and displayed cleanly (Item 29).

6. **Global Typography & Spacing Refinement**
   - Refined oversized headings (`24px` -> `20–21px`), heavy section/container padding (`p-5 sm:p-6` -> `p-3.5 sm:p-5`), and excessive vertical gaps (`space-y-6` -> `space-y-4`) across dashboard, performance, DVT, users, medications, schedules, recipes, HR, backup, and system health screens while preserving accessible touch targets (`min-h-10`/`min-h-11`), clinical value emphasis, dark mode contrast, and RTL layout.
   - Reconciled clean Persian date labels (removing redundant `(شمسی)` / `به وقت ایران` clutter).

---

## 2. Access-Control Matrix

| Route / Capability | Anonymous | VIEWER | NURSE | ADMIN |
|---|---|---|---|---|
| `/nurse/timeline` & clinical bedside writes | Denied (307/401) | View + DVT timer only | Full clinical workflow | Full clinical workflow |
| `/dashboard` & `/api/admin/analytics` | Denied (307/401) | Read-only (no purchases) | Read-only (no purchases) | Full (incl. purchases) |
| `/performance` & `/api/admin/performance` | Denied (307/401) | Denied (307/403) | Read-only (no purchases, `kind=purchase` -> 403) | Full (incl. purchases) |
| `/dvt` & `/api/dvt/*` (read + measurements) | Denied (307/401) | Read-only | Read + timers + measurements (no manual/recover) | Full (incl. manual/recover) |
| `/api/admin/clinical-photos` (active / deleted / DELETE) | 401 | Active only / 403 / 403 | Active only / 403 / 403 | Full |
| `/hr` & `/api/hr` | Denied (307/401) | Denied (307/403) | Own profile only (no bank, no other employees) | Full HR, payroll & audited bank reveal |
| `/schedules`, `/medications`, `/recipes`, `/report` UI | Denied (307) | Read-only | Redirected to `/nurse/timeline` | Full management |
| `/users`, `/backups`, `/system-health`, `/medical-documents` | Denied (307/401) | Denied (307/403) | Denied (307/403) | Full |

---

## 3. Global Date-Filter Defaults Inventory (Item 28)

| Interface / API | Before v2.5.8 | After v2.5.8 | Notes |
|---|---|---|---|
| `src/lib/dvt.ts` (`resolveTehranDateRange`, `buildDvtSummary`) | `7d` | `today` | Asia/Tehran midnight-to-midnight |
| `src/lib/dvt.ts` (`queryDvtHistory`) | `all` | `today` | Explicit `range` still honored |
| `GET /api/admin/analytics` | `7d` | `today` | Explicit `range` still honored |
| `GET /api/dvt/measurements` | `all` | `today` | Explicit `range` still honored |
| `/dashboard` (`dashboard/page.tsx`) | `7d` | `today` | URL sync + midnight rollover |
| `/performance` (`performance/page.tsx`) | `today` | `today` | Added URL sync + midnight rollover |
| DVT Overview (`DvtOverviewSection.tsx`) | `today` | `today` | Added URL sync + midnight rollover |
| DVT History (`DvtHistorySection.tsx` + Reset) | `30d` | `today` | Reset returns to `today` + URL sync |
| DVT Reports (`DvtReportsSection.tsx`) | `30d` | `today` | URL sync + midnight rollover |
| DVT Gallery (`DvtGalleryCompare.tsx`) | `all` (no filter) | `today` | Added full range selector + URL sync |
| DVT Measurements (`DvtMeasurementsSection.tsx`) | `all` (no filter) | `today` | Added full range selector + URL sync |
| Medical Document Reports (`MedicalDocumentReports.tsx`) | empty (all) | `today` | Added presets + reset to today; `selected` mode unaffected |
| `defaultCustomRange()` (`components/dvt/types.ts`) | last 7 days | `{ today, today }` | Asia/Tehran ISO day |

---

## 4. Deferred Item Confirmation

- **Item 38 (Medication Inventory Redesign — countable / packaged / volumetric / non-tracked 4-mode inventory):** Explicitly **NOT implemented** in v2.5.8 per approved product decision; marked `در انتظار تأیید`. Existing medication stock deduction logic and balances remain untouched.
- **v2.6.0 Dynamic Task Architecture:** Explicitly **NOT implemented**.

---

## 5. Verification Summary

- `prisma validate`, `tsc --noEmit`, `git diff --check`: **PASS**
- Complete isolated regression suite (`npm test` including new `tests/v258-release.ts` and all HR, DVT, medical docs, backup v2, storage maintenance, and host monitoring suites): **PASS**
- Production Next.js build (`npm run build`): **PASS**
- Real Chromium Browser QA (`tests/browserV258.cjs`) across 9 viewports (`375px`–`1920px`), light & dark themes, synthetic ADMIN & NURSE accounts: **PASS** (zero console/hydration errors, zero horizontal overflow)
- Candidate Docker build & isolated container health/startup check: **PASS**

---

## 6. Deployment & Rollback

- Deploy verified `main` SHA via `bash scripts/deploy.sh` (preserves v2.5.6 BuildKit/storage maintenance/host monitoring and v2.5.7 self-contained encrypted backups, plus takes a consistent pre-release SQLite + uploads backup and verifies `CARE_BANK_KEY` before stopping the container).
- Because `UserRoleAudit` is strictly additive, rolling back to `care-rollback:<v2.5.8-sha>` (v2.5.7 image) restores the previous application cleanly without overwriting any newly recorded clinical or financial data.
