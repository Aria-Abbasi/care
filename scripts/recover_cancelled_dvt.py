"""Controlled, idempotent historical recovery of accidentally cancelled DVT timers.

This script NEVER embeds production IDs or patient data. Callers must provide
an explicit allowlist of timer IDs at runtime via --allowlist-file or --timer-ids.
By default it runs in --dry-run mode; pass --apply to execute in a single
atomic SQLite transaction (BEGIN IMMEDIATE).
"""
import argparse
import json
import sqlite3
import sys
import time
import uuid
from pathlib import Path

PERSIAN_DIGITS = str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹")
MAX_DVT_SECONDS = 4 * 60 * 60  # 14400 seconds


def to_persian(value: int) -> str:
    return str(value).translate(PERSIAN_DIGITS)


def format_duration_fa(total_seconds: int) -> str:
    safe = max(0, int(total_seconds))
    if safe == 0:
        return "۰ ثانیه"
    hours = safe // 3600
    minutes = (safe % 3600) // 60
    seconds = safe % 60
    parts = []
    if hours > 0:
        parts.append(f"{to_persian(hours)} ساعت")
    if minutes > 0:
        parts.append(f"{to_persian(minutes)} دقیقه")
    if seconds > 0:
        parts.append(f"{to_persian(seconds)} ثانیه")
    return " و ".join(parts) if parts else "۰ ثانیه"


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:20]}"


def load_allowlist(allowlist_file: Path | None, timer_ids_arg: str | None) -> list[str]:
    ids: list[str] = []
    if allowlist_file:
        raw = allowlist_file.read_text(encoding="utf-8").strip()
        if raw.startswith("["):
            parsed = json.loads(raw)
            if not isinstance(parsed, list):
                raise ValueError("Allowlist JSON must be an array of timerId strings")
            ids.extend(str(x).strip() for x in parsed if str(x).strip())
        else:
            for line in raw.splitlines():
                line = line.strip()
                if line and not line.startswith("#"):
                    ids.append(line)
    if timer_ids_arg:
        ids.extend(x.strip() for x in timer_ids_arg.split(",") if x.strip())
    deduped = list(dict.fromkeys(ids))
    if not deduped:
        raise ValueError("Allowlist is empty. Provide --allowlist-file or --timer-ids.")
    return deduped


def parse_ms(val) -> int:
    if isinstance(val, (int, float)):
        return int(val)
    if isinstance(val, str) and val.isdigit():
        return int(val)
    raise ValueError(f"Unsupported non-millisecond timestamp value: {val!r}")


def inspect_and_recover(
    db_path: Path,
    allowlist: list[str],
    operator_id: str,
    reason: str,
    apply_changes: bool,
) -> dict:
    mode = "rw" if apply_changes else "ro"
    con = sqlite3.connect(f"{db_path.resolve(strict=True).as_uri()}?mode={mode}", uri=True)
    con.row_factory = sqlite3.Row
    cur = con.cursor()

    if not apply_changes:
        cur.execute("PRAGMA query_only = ON;")

    if [tuple(r) for r in cur.execute("PRAGMA integrity_check").fetchall()] != [("ok",)]:
        con.close()
        raise RuntimeError("Database failed PRAGMA integrity_check before recovery")

    operator = cur.execute('SELECT id, role, isActive FROM "User" WHERE id = ?', (operator_id,)).fetchone()
    if not operator:
        con.close()
        raise RuntimeError(f"Recovery operator user not found: {operator_id}")

    recovery_now_ms = int(time.time() * 1000)
    plan: list[dict] = []
    skipped_already: list[dict] = []
    discrepancies: list[dict] = []

    for timer_id in allowlist:
        active = cur.execute('SELECT id FROM "ActiveTimer" WHERE id = ?', (timer_id,)).fetchone()
        if active:
            discrepancies.append({"timerId": timer_id, "reason": "Timer is still active in ActiveTimer"})
            continue

        events = cur.execute(
            'SELECT * FROM "TimerEvent" WHERE timerId = ? ORDER BY createdAt ASC',
            (timer_id,),
        ).fetchall()
        by_action = {e["action"]: dict(e) for e in events}

        existing_task = cur.execute('SELECT id, durationSeconds, completedAt FROM "TaskLog" WHERE timerId = ?', (timer_id,)).fetchone()
        if "RECOVER" in by_action and existing_task:
            skipped_already.append({
                "timerId": timer_id,
                "status": "ALREADY_RECOVERED",
                "taskLogId": existing_task["id"],
                "durationSeconds": existing_task["durationSeconds"],
            })
            continue
        if "STOP" in by_action or existing_task:
            discrepancies.append({
                "timerId": timer_id,
                "reason": "Existing STOP or TaskLog already present without RECOVER marker",
            })
            continue

        start_ev = by_action.get("START")
        cancel_ev = by_action.get("CANCEL")
        if not start_ev or not cancel_ev:
            discrepancies.append({
                "timerId": timer_id,
                "reason": f"Missing START/CANCEL pair (found actions: {sorted(by_action.keys())})",
            })
            continue

        leg_side = cancel_ev["legSide"] or start_ev["legSide"]
        if leg_side not in ("left", "right") or (start_ev["legSide"] and cancel_ev["legSide"] and start_ev["legSide"] != cancel_ev["legSide"]):
            discrepancies.append({"timerId": timer_id, "reason": f"Invalid or mismatched legSide: start={start_ev['legSide']} cancel={cancel_ev['legSide']}"})
            continue

        started_ms = parse_ms(start_ev["startedAt"])
        cancelled_ms = parse_ms(cancel_ev["createdAt"])
        if cancelled_ms <= started_ms:
            discrepancies.append({"timerId": timer_id, "reason": "CANCEL timestamp is not after START timestamp"})
            continue

        # Exact millisecond difference floored to seconds (matches src/lib/timers.ts secondsSince)
        diff_ms = cancelled_ms - started_ms
        duration_seconds = max(1, diff_ms // 1000)
        if duration_seconds > MAX_DVT_SECONDS:
            discrepancies.append({"timerId": timer_id, "reason": f"Duration exceeds 4h bound: {duration_seconds}s"})
            continue

        starter_id = start_ev["starterId"] or start_ev["actorId"]
        finisher_id = cancel_ev["actorId"]
        for uid_label, uid in (("starter", starter_id), ("finisher", finisher_id)):
            if not cur.execute('SELECT id FROM "User" WHERE id = ?', (uid,)).fetchone():
                discrepancies.append({"timerId": timer_id, "reason": f"Original {uid_label} user missing"})
                uid_missing = True
                break
        else:
            uid_missing = False
        if uid_missing:
            continue

        photo_note_id = cancel_ev["photoNoteId"] or start_ev["photoNoteId"]
        photo_note = None
        if photo_note_id:
            photo_note = cur.execute(
                'SELECT id, timerId, taskLogId, legSide, deletedAt, photoUrl FROM "ClinicalNote" WHERE id = ?',
                (photo_note_id,),
            ).fetchone()
            if not photo_note:
                discrepancies.append({"timerId": timer_id, "reason": f"Linked ClinicalNote missing: {photo_note_id}"})
                continue
            if photo_note["deletedAt"] is not None:
                discrepancies.append({"timerId": timer_id, "reason": f"Linked ClinicalNote is soft-deleted: {photo_note_id}"})
                continue
            if photo_note["timerId"] not in (None, timer_id):
                discrepancies.append({"timerId": timer_id, "reason": "ClinicalNote linked to different timerId"})
                continue
            if photo_note["taskLogId"] is not None:
                discrepancies.append({"timerId": timer_id, "reason": "ClinicalNote already linked to a TaskLog"})
                continue

        existing_vital = cur.execute(
            'SELECT id FROM "VitalLog" WHERE type = \'dvt_timer\' AND extraData LIKE ?',
            (f'%"timerId":"{timer_id}"%',),
        ).fetchone()
        if existing_vital:
            discrepancies.append({"timerId": timer_id, "reason": "Existing VitalLog already references timerId"})
            continue

        schedule_id = cancel_ev["scheduleId"] or start_ev["scheduleId"]
        if schedule_id:
            if not cur.execute('SELECT id FROM "Schedule" WHERE id = ?', (schedule_id,)).fetchone():
                schedule_id = None

        task_title = cancel_ev["taskTitle"] or start_ev["taskTitle"] or ("مراقبت DVT پای چپ" if leg_side == "left" else "مراقبت DVT پای راست")
        duration_fa = format_duration_fa(duration_seconds)
        leg_fa = "پای چپ" if leg_side == "left" else "پای راست"
        notes_text = f"مراقبت DVT: {duration_fa} بالا بردن {leg_fa} (بازیابی‌شده از لغو تصادفی با تأیید ادمین)"

        plan.append({
            "timerId": timer_id,
            "legSide": leg_side,
            "taskTitle": task_title,
            "scheduleId": schedule_id,
            "templateId": cancel_ev["templateId"] or start_ev["templateId"],
            "occurrenceTime": cancel_ev["occurrenceTime"] or start_ev["occurrenceTime"],
            "starterId": starter_id,
            "finisherId": finisher_id,
            "startedAtMs": started_ms,
            "completedAtMs": cancelled_ms,
            "diffMs": diff_ms,
            "durationSeconds": duration_seconds,
            "durationFa": duration_fa,
            "photoNoteId": photo_note_id,
            "emergencyReason": cancel_ev["emergencyReason"] or start_ev["emergencyReason"],
            "notes": notes_text,
            "taskLogId": new_id("rec_tl"),
            "vitalLogId": new_id("rec_vl"),
            "recoverEventId": new_id("rec_te"),
        })

    applied = []
    if apply_changes and plan:
        # Check whether TaskLog has recoveredAt/recoveredById/recoveryReason columns
        tl_cols = {r[1] for r in cur.execute('PRAGMA table_info("TaskLog")').fetchall()}
        te_cols = {r[1] for r in cur.execute('PRAGMA table_info("TimerEvent")').fetchall()}
        has_tl_recovery = {"recoveredAt", "recoveredById", "recoveryReason"}.issubset(tl_cols)
        has_te_notes = "notes" in te_cols

        with con:
            cur.execute("BEGIN IMMEDIATE")
            for item in plan:
                if has_tl_recovery:
                    cur.execute(
                        """INSERT INTO "TaskLog" (
                            "id", "scheduleId", "taskTitle", "nurseId", "completedAt", "status",
                            "notes", "createdAt", "templateId", "occurrenceTime", "isOffSchedule",
                            "legSide", "timerId", "startedById", "startedAt", "durationSeconds",
                            "emergencyReason", "recoveredAt", "recoveredById", "recoveryReason"
                        ) VALUES (?, ?, ?, ?, ?, 'DONE', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            item["taskLogId"],
                            item["scheduleId"],
                            item["taskTitle"],
                            item["finisherId"],
                            item["completedAtMs"],
                            item["notes"],
                            recovery_now_ms,
                            item["templateId"],
                            item["occurrenceTime"],
                            item["legSide"],
                            item["timerId"],
                            item["starterId"],
                            item["startedAtMs"],
                            item["durationSeconds"],
                            item["emergencyReason"],
                            recovery_now_ms,
                            operator_id,
                            reason,
                        ),
                    )
                else:
                    cur.execute(
                        """INSERT INTO "TaskLog" (
                            "id", "scheduleId", "taskTitle", "nurseId", "completedAt", "status",
                            "notes", "createdAt", "templateId", "occurrenceTime", "isOffSchedule",
                            "legSide", "timerId", "startedById", "startedAt", "durationSeconds",
                            "emergencyReason"
                        ) VALUES (?, ?, ?, ?, ?, 'DONE', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)""",
                        (
                            item["taskLogId"],
                            item["scheduleId"],
                            item["taskTitle"],
                            item["finisherId"],
                            item["completedAtMs"],
                            item["notes"],
                            recovery_now_ms,
                            item["templateId"],
                            item["occurrenceTime"],
                            item["legSide"],
                            item["timerId"],
                            item["starterId"],
                            item["startedAtMs"],
                            item["durationSeconds"],
                            item["emergencyReason"],
                        ),
                    )

                extra = json.dumps(
                    {
                        "timerId": item["timerId"],
                        "taskLogId": item["taskLogId"],
                        "legSide": item["legSide"],
                        "startedById": item["starterId"],
                        "recoveredFromCancel": True,
                        "recoveredAt": recovery_now_ms,
                        "recoveredById": operator_id,
                        "recoveryReason": reason,
                    },
                    ensure_ascii=False,
                )
                cur.execute(
                    """INSERT INTO "VitalLog" (
                        "id", "nurseId", "recordedAt", "type", "valueNum", "valueText", "extraData", "createdAt"
                    ) VALUES (?, ?, ?, 'dvt_timer', ?, ?, ?, ?)""",
                    (
                        item["vitalLogId"],
                        item["finisherId"],
                        item["completedAtMs"],
                        float(item["durationSeconds"]),
                        item["durationFa"],
                        extra,
                        recovery_now_ms,
                    ),
                )

                if item["photoNoteId"]:
                    cur.execute(
                        'UPDATE "ClinicalNote" SET "taskLogId" = ?, "timerId" = ? WHERE "id" = ?',
                        (item["taskLogId"], item["timerId"], item["photoNoteId"]),
                    )

                if has_te_notes:
                    cur.execute(
                        """INSERT INTO "TimerEvent" (
                            "id", "timerId", "action", "actorId", "starterId", "startedAt", "createdAt",
                            "taskTitle", "scheduleId", "templateId", "occurrenceTime", "legSide",
                            "photoNoteId", "emergencyReason", "notes", "durationSeconds", "taskLogId", "vitalLogId"
                        ) VALUES (?, ?, 'RECOVER', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            item["recoverEventId"],
                            item["timerId"],
                            operator_id,
                            item["starterId"],
                            item["startedAtMs"],
                            recovery_now_ms,
                            item["taskTitle"],
                            item["scheduleId"],
                            item["templateId"],
                            item["occurrenceTime"],
                            item["legSide"],
                            item["photoNoteId"],
                            item["emergencyReason"],
                            reason,
                            item["durationSeconds"],
                            item["taskLogId"],
                            item["vitalLogId"],
                        ),
                    )
                else:
                    cur.execute(
                        """INSERT INTO "TimerEvent" (
                            "id", "timerId", "action", "actorId", "starterId", "startedAt", "createdAt",
                            "taskTitle", "scheduleId", "templateId", "occurrenceTime", "legSide",
                            "photoNoteId", "emergencyReason", "durationSeconds", "taskLogId", "vitalLogId"
                        ) VALUES (?, ?, 'RECOVER', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            item["recoverEventId"],
                            item["timerId"],
                            operator_id,
                            item["starterId"],
                            item["startedAtMs"],
                            recovery_now_ms,
                            item["taskTitle"],
                            item["scheduleId"],
                            item["templateId"],
                            item["occurrenceTime"],
                            item["legSide"],
                            item["photoNoteId"],
                            item["emergencyReason"],
                            item["durationSeconds"],
                            item["taskLogId"],
                            item["vitalLogId"],
                        ),
                    )
                applied.append(item)

            if cur.execute("PRAGMA foreign_key_check").fetchone():
                raise RuntimeError("PRAGMA foreign_key_check failed after recovery inserts")

        if [tuple(r) for r in cur.execute("PRAGMA integrity_check").fetchall()] != [("ok",)]:
            con.close()
            raise RuntimeError("PRAGMA integrity_check failed after commit")

    con.close()
    return {
        "mode": "APPLY" if apply_changes else "DRY_RUN",
        "recoveryTimestampMs": recovery_now_ms,
        "operatorId": operator_id,
        "plannedCount": len(plan),
        "appliedCount": len(applied),
        "alreadyRecoveredCount": len(skipped_already),
        "discrepancyCount": len(discrepancies),
        "planned": plan,
        "alreadyRecovered": skipped_already,
        "discrepancies": discrepancies,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("--allowlist-file", type=Path, default=None)
    parser.add_argument("--timer-ids", type=str, default=None)
    parser.add_argument("--operator-id", type=str, required=True)
    parser.add_argument("--reason", type=str, default="بازیابی کنترل‌شده جلسات تاییدشده پس از لغو تصادفی")
    parser.add_argument("--apply", action="store_true", help="Execute changes atomically (default is dry-run)")
    args = parser.parse_args()

    allowlist = load_allowlist(args.allowlist_file, args.timer_ids)
    result = inspect_and_recover(
        db_path=args.database,
        allowlist=allowlist,
        operator_id=args.operator_id,
        reason=args.reason,
        apply_changes=args.apply,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if result["discrepancyCount"] > 0:
        sys.exit(2)


if __name__ == "__main__":
    main()
