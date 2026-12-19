"""Aggregate-only historical review for Care. Run against a consistent SQLite snapshot.

Usage: python3 scripts/audit_clinical.py /path/to/snapshot.db
Counters may overlap. A nonzero count identifies a review candidate, not proof
of a clinical error. Deleted records without surviving references cannot be
reconstructed. No patient data, identifiers, free text or filenames are emitted.
"""
import argparse
import json
import re
import sqlite3
from collections import Counter
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo


def tehran_time(value):
    try:
        if isinstance(value, (int, float)):
            # Prisma DateTime in SQLite uses milliseconds since the Unix epoch.
            dt = datetime.fromtimestamp(value / 1000, timezone.utc)
        else:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(ZoneInfo("Asia/Tehran"))
    except (ValueError, TypeError, AttributeError, OSError, OverflowError):
        return None


def rows(db, table, fields):
    # Only constant table/field names below form SQL. Legacy optional columns
    # are projected as NULL, so missing markers remain unknown.
    columns = {r[1] for r in db.execute(f'PRAGMA table_info("{table}")')}
    projection = ", ".join(f'"{c}"' if c in columns else f'NULL AS "{c}"'
                           for c in fields.split())
    return db.execute(f'SELECT {projection} FROM "{table}"')


def audit(db):
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA query_only = ON")
    db.execute("PRAGMA trusted_schema = OFF")
    db.execute("BEGIN")
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if not {"TaskLog", "VitalLog", "Medication", "Schedule"} <= tables:
        raise ValueError("unsupported schema")

    counts = Counter()
    counts.update({key: 0 for key in """
        medication_slots_without_day_or_hour medication_logs_unknown_deduction
        medication_logs_missing_drug medication_logs_conflicting_deduction
        vitals_bad_metadata vitals_without_task_reference vitals_missing_task
        vitals_wrong_actor vitals_wrong_schedule vitals_wrong_timer
        dvt_missing_task dvt_missing_vital dvt_duration_conflict dvt_side_conflict
        dvt_link_conflict dvt_missing_photo dvt_invalid_interval
        undone_sessions_retaining_links undo_events_with_live_records
        undo_events_with_nonundone_session
    """.split()})
    counts["integrity_errors"] = sum(r[0] != "ok" for r in db.execute("PRAGMA integrity_check"))
    counts["foreign_key_errors"] = sum(1 for _ in db.execute("PRAGMA foreign_key_check"))
    meds = {r["id"] for r in rows(db, "Medication", "id")}
    schedules = {r["id"]: r for r in rows(db, "Schedule", "id intervalUnit medicationId")}
    tasks = {r["id"]: r for r in rows(db, "TaskLog",
        "id nurseId scheduleId medicationId status completedAt occurrenceTime stockDeducted timerId durationSeconds legSide")}
    counts["tasks"] = len(tasks)
    counts["negative_stock"] = db.execute('SELECT COUNT(*) FROM Medication WHERE stockCount < 0').fetchone()[0]
    slots = Counter()
    for t in tasks.values():
        mid = t["medicationId"]
        schedule = schedules.get(t["scheduleId"])
        if t["stockDeducted"] and (not mid or t["status"] != "DONE"):
            counts["medication_logs_conflicting_deduction"] += 1
        if t["status"] != "DONE" or not (mid or (schedule and schedule["medicationId"])):
            continue
        counts["medication_logs_unknown_deduction"] += t["stockDeducted"] is None
        counts["medication_logs_missing_drug"] += mid not in meds
        if not schedule:
            continue
        completed = tehran_time(t["completedAt"])
        day = completed.date() if completed else None
        hourly = schedule["intervalUnit"] == "HOURS"
        slot = t["occurrenceTime"] if hourly else "daily"
        if not day or (hourly and not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", str(slot))):
            counts["medication_slots_without_day_or_hour"] += 1
            continue
        slots[t["scheduleId"], day, slot] += 1
    counts["duplicate_medication_slot_groups"] = sum(n > 1 for n in slots.values())
    counts["duplicate_medication_excess_completions"] = sum(n - 1 for n in slots.values())

    vitals = {}
    references = Counter()
    for v in rows(db, "VitalLog", "id type nurseId valueNum extraData"):
        try:
            meta = json.loads(v["extraData"]) if v["extraData"] else {}
            if not isinstance(meta, dict):
                raise ValueError
        except (ValueError, TypeError, RecursionError):
            counts["vitals_bad_metadata"] += 1
            meta = {}
        tid = meta.get("taskLogId")
        vitals[v["id"]] = (v, meta)
        if not isinstance(tid, str) or not tid:
            counts["vitals_without_task_reference"] += 1
            continue
        references[tid] += 1
        t = tasks.get(tid)
        if not t:
            counts["vitals_missing_task"] += 1
            continue
        counts["vitals_wrong_actor"] += v["nurseId"] != t["nurseId"]
        for key, issue in (("timerId", "vitals_wrong_timer"), ("scheduleId", "vitals_wrong_schedule")):
            if meta.get(key) and meta[key] != t[key]:
                counts[issue] += 1
    counts["vitals"] = len(vitals)
    counts["tasks_referenced_by_multiple_vitals"] = sum(n > 1 for n in references.values())

    counts["missing_dvt_table"] = int("DvtSession" not in tables)
    counts["missing_timer_event_table"] = int("TimerEvent" not in tables)
    photos = {r["id"]: r for r in rows(db, "ClinicalNote", "id legSide timerId taskLogId")} if "ClinicalNote" in tables else {}
    session_states = {}
    linked_vitals = set()
    counts["dvt_sessions"] = 0
    if "DvtSession" in tables:
        for s in rows(db, "DvtSession", "timerId taskLogId vitalLogId photoNoteId status legSide durationSeconds startedAt endedAt"):
            counts["dvt_sessions"] += 1
            if s["timerId"]:
                session_states[s["timerId"]] = s["status"]
            if s["status"] == "UNDONE" and (s["taskLogId"] or s["vitalLogId"]):
                counts["undone_sessions_retaining_links"] += 1
            if s["status"] not in ("COMPLETED", "RECOVERED"):
                continue
            t = tasks.get(s["taskLogId"])
            v, meta = vitals.get(s["vitalLogId"], (None, {}))
            linked_vitals.add(s["vitalLogId"])
            photo = photos.get(s["photoNoteId"])
            counts["dvt_missing_task"] += t is None
            counts["dvt_missing_vital"] += v is None or v["type"] != "dvt_timer"
            counts["dvt_missing_photo"] += bool(s["photoNoteId"] and not photo)
            start, end = tehran_time(s["startedAt"]), tehran_time(s["endedAt"])
            if not start or not end or end <= start or not s["durationSeconds"] or s["durationSeconds"] < 1:
                counts["dvt_invalid_interval"] += 1
            if any(d is not None and d != s["durationSeconds"] for d in
                   (t and t["durationSeconds"], v and v["valueNum"])):
                counts["dvt_duration_conflict"] += 1
            if any(side in ("left", "right") and side != s["legSide"] for side in
                   (t and t["legSide"], photo and photo["legSide"], meta.get("legSide"))):
                counts["dvt_side_conflict"] += 1
            if any(r and r[k] and r[k] != s[k] for r, k in
                   ((t, "timerId"), (photo, "timerId"), (photo, "taskLogId"))) or any(
                       meta.get(k) and meta[k] != s[k] for k in ("timerId", "taskLogId")):
                counts["dvt_link_conflict"] += 1
    counts["dvt_vitals_without_completed_session"] = sum(
        v["type"] == "dvt_timer" and vid not in linked_vitals for vid, (v, _) in vitals.items())
    counts["undo_events"] = 0
    if "TimerEvent" in tables:
        for event in rows(db, "TimerEvent", "action timerId taskLogId vitalLogId"):
            if event["action"] != "UNDO":
                continue
            counts["undo_events"] += 1
            tid = event["taskLogId"]
            if tid in tasks or references[tid] or event["vitalLogId"] in vitals:
                counts["undo_events_with_live_records"] += 1
            if session_states.get(event["timerId"]) != "UNDONE":
                counts["undo_events_with_nonundone_session"] += 1
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    args = parser.parse_args()
    try:
        uri = args.database.resolve(strict=True).as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True)) as connection:
            result = audit(connection)
        print(json.dumps(result, indent=2, sort_keys=True))
    except (OSError, sqlite3.Error, ValueError, TypeError, KeyError):
        parser.exit(2, "Clinical audit incomplete. Check database format, schema and access.\n")
