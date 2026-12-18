"""Read-only DVT consistency diagnostic tool.

Checks:
- Missing TaskLog links on COMPLETED/RECOVERED sessions
- Missing VitalLog links on COMPLETED/RECOVERED sessions
- Orphaned DVT images (dvt_leg ClinicalNote with photoUrl and no DvtSession/TaskLog)
- Duplicate session records
- Inconsistent durations between DvtSession, TaskLog and VitalLog
- Missing or conflicting legSide across linked records
"""
import argparse
import json
import sqlite3
from pathlib import Path


def run_diagnostic(db_path: Path) -> dict:
    con = sqlite3.connect(f"{db_path.resolve(strict=True).as_uri()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    cur = con.cursor()
    cur.execute("PRAGMA query_only = ON;")

    ic = [tuple(r) for r in cur.execute("PRAGMA integrity_check").fetchall()]
    fk = [tuple(r) for r in cur.execute("PRAGMA foreign_key_check").fetchall()]

    sessions = [dict(r) for r in cur.execute('SELECT * FROM "DvtSession"').fetchall()]
    task_map = {r["id"]: dict(r) for r in cur.execute('SELECT * FROM "TaskLog"').fetchall()}
    vital_map = {r["id"]: dict(r) for r in cur.execute('SELECT * FROM "VitalLog" WHERE type = \'dvt_timer\'').fetchall()}
    note_map = {r["id"]: dict(r) for r in cur.execute('SELECT * FROM "ClinicalNote" WHERE category = \'dvt_leg\'').fetchall()}

    missing_task_links = []
    missing_vital_links = []
    inconsistent_durations = []
    conflicting_leg_sides = []
    unknown_leg_sides = []
    linked_note_ids = set()

    for s in sessions:
        if s["photoNoteId"]:
            linked_note_ids.add(s["photoNoteId"])
        if s["legSide"] not in ("left", "right"):
            unknown_leg_sides.append({"sessionId": s["id"], "legSide": s["legSide"], "isLegacy": bool(s["isLegacy"])})
        if s["status"] in ("COMPLETED", "RECOVERED"):
            if not s["taskLogId"] or s["taskLogId"] not in task_map:
                missing_task_links.append({"sessionId": s["id"], "status": s["status"], "isLegacy": bool(s["isLegacy"])})
            if not s["vitalLogId"] or s["vitalLogId"] not in vital_map:
                missing_vital_links.append({"sessionId": s["id"], "status": s["status"], "isLegacy": bool(s["isLegacy"])})

        tl = task_map.get(s["taskLogId"]) if s["taskLogId"] else None
        vl = vital_map.get(s["vitalLogId"]) if s["vitalLogId"] else None
        cn = note_map.get(s["photoNoteId"]) if s["photoNoteId"] else None

        if tl and tl.get("durationSeconds") is not None and s["durationSeconds"] is not None:
            if int(tl["durationSeconds"]) != int(s["durationSeconds"]):
                inconsistent_durations.append({
                    "sessionId": s["id"], "sessionDuration": s["durationSeconds"], "taskLogDuration": tl["durationSeconds"],
                })
        if vl and vl.get("valueNum") is not None and s["durationSeconds"] is not None:
            if int(round(vl["valueNum"])) != int(s["durationSeconds"]):
                inconsistent_durations.append({
                    "sessionId": s["id"], "sessionDuration": s["durationSeconds"], "vitalLogDuration": vl["valueNum"],
                })
        for src_name, rec in (("TaskLog", tl), ("ClinicalNote", cn)):
            if rec and rec.get("legSide") in ("left", "right") and s["legSide"] in ("left", "right"):
                if rec["legSide"] != s["legSide"]:
                    conflicting_leg_sides.append({
                        "sessionId": s["id"], "sessionLeg": s["legSide"], "source": src_name, "sourceLeg": rec["legSide"],
                    })

    orphaned_images = []
    for nid, n in note_map.items():
        if n["photoUrl"] and n["deletedAt"] is None and nid not in linked_note_ids:
            orphaned_images.append({"noteId": nid, "legSide": n["legSide"], "createdAt": n["createdAt"]})

    dup_timers = [dict(r) for r in cur.execute(
        'SELECT timerId, COUNT(*) as cnt FROM "DvtSession" WHERE timerId IS NOT NULL GROUP BY timerId HAVING cnt > 1'
    ).fetchall()]

    con.close()
    return {
        "integrityOk": ic == [("ok",)],
        "foreignKeyIssues": len(fk),
        "totalSessions": len(sessions),
        "counts": {
            "missingTaskLinks": len(missing_task_links),
            "missingVitalLinks": len(missing_vital_links),
            "orphanedImages": len(orphaned_images),
            "duplicateTimerSessions": len(dup_timers),
            "inconsistentDurations": len(inconsistent_durations),
            "conflictingLegSides": len(conflicting_leg_sides),
            "unknownLegSides": len(unknown_leg_sides),
        },
        "details": {
            "missingTaskLinks": missing_task_links[:25],
            "missingVitalLinks": missing_vital_links[:25],
            "orphanedImages": orphaned_images[:25],
            "duplicateTimerSessions": dup_timers,
            "inconsistentDurations": inconsistent_durations[:25],
            "conflictingLegSides": conflicting_leg_sides[:25],
        },
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    args = parser.parse_args()
    print(json.dumps(run_diagnostic(args.database), ensure_ascii=False, indent=2))
