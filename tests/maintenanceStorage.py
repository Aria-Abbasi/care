"""Isolated test suite for scripts/maintenance-storage.sh and storage configs.

Covers all mandatory scenarios using temporary fixtures and a stateful mocked
Docker CLI (never touches the host Docker daemon or production files).
"""
from __future__ import annotations

import configparser
import fcntl
import json
import os
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPT = REPO_ROOT / "scripts" / "maintenance-storage.sh"
COMPOSE_FILE = REPO_ROOT / "docker-compose.yml"
JOURNAL_CONF = REPO_ROOT / "deploy" / "90-care-storage.conf"

MOCK_DOCKER_PY = r'''#!/usr/bin/env python3
import json
import os
import sys
from pathlib import Path

STATE_FILE = Path(os.environ["MOCK_DOCKER_STATE"])
LOG_FILE = Path(os.environ["MOCK_DOCKER_LOG"])

def load_state():
    return json.loads(STATE_FILE.read_text(encoding="utf-8"))

def save_state(state):
    STATE_FILE.write_text(json.dumps(state, indent=2), encoding="utf-8")

def log_call(args):
    with LOG_FILE.open("a", encoding="utf-8") as f:
        f.write(json.dumps(args) + "\n")

def resolve_image(state, ref):
    for iid, obj in state["images"].items():
        if ref == iid or ref in (obj.get("RepoTags") or []):
            return iid, obj
    return None, None

def resolve_container(state, ref):
    for cid, obj in state["containers"].items():
        name = (obj.get("Name") or "").lstrip("/")
        if ref == cid or ref == name:
            return cid, obj
    return None, None

def main():
    args = sys.argv[1:]
    log_call(args)
    state = load_state()

    if not args:
        sys.exit(1)

    if args[0] == "ps":
        cids = list(state["containers"].keys())
        print("\n".join(cids))
        sys.exit(0)

    if args[0] == "inspect":
        if "-f" in args:
            fi = args.index("-f")
            fmt = args[fi + 1]
            target = args[fi + 2]
            cid, cobj = resolve_container(state, target)
            if not cobj:
                sys.stderr.write(f"No such container: {target}\n")
                sys.exit(1)
            if fmt == "{{.Id}}|{{.Image}}|{{.State.Running}}":
                running = "true" if (cobj.get("State") or {}).get("Running") else "false"
                print(f"{cid}|{cobj['Image']}|{running}")
                sys.exit(0)
            print(cid)
            sys.exit(0)
        targets = [a for a in args[1:] if not a.startswith("-")]
        out = []
        for t in targets:
            _, cobj = resolve_container(state, t)
            if not cobj:
                sys.stderr.write(f"No such container: {t}\n")
                sys.exit(1)
            out.append(cobj)
        print(json.dumps(out))
        sys.exit(0)

    if args[0] == "image" and len(args) >= 2:
        sub = args[1]
        if sub == "ls":
            dangling_only = "dangling=true" in args
            ids = []
            for iid, obj in state["images"].items():
                if obj.get("_hidden_parent"):
                    continue
                tags = [t for t in (obj.get("RepoTags") or []) if t and t != "<none>:<none>"]
                if dangling_only:
                    if not tags:
                        ids.append(iid)
                else:
                    if tags:
                        ids.append(iid)
            print("\n".join(ids))
            sys.exit(0)

        if sub == "inspect":
            targets = [a for a in args[2:] if not a.startswith("-")]
            out = []
            for t in targets:
                _, obj = resolve_image(state, t)
                if not obj:
                    sys.stderr.write(f"No such image: {t}\n")
                    sys.exit(1)
                clean = {k: v for k, v in obj.items() if not k.startswith("_")}
                out.append(clean)
            print(json.dumps(out))
            sys.exit(0)

        if sub == "rm":
            if "-f" in args or "--force" in args:
                sys.stderr.write("FORBIDDEN_FORCE_REMOVAL\n")
                sys.exit(99)
            targets = [a for a in args[2:] if not a.startswith("-")]
            for t in targets:
                if t in (state.get("fail_rm_refs") or []):
                    sys.stderr.write(f"simulated removal failure for {t}\n")
                    sys.exit(1)
                iid, obj = resolve_image(state, t)
                if not obj:
                    sys.stderr.write(f"No such image: {t}\n")
                    sys.exit(1)
                # Trigger simulated state change after N removals if configured
                mutate_after = state.get("mutate_after_rm_count")
                if mutate_after is not None:
                    state["rm_count"] = state.get("rm_count", 0) + 1
                    if state["rm_count"] == mutate_after:
                        for c in state["containers"].values():
                            if (c.get("Name") or "").lstrip("/") == "care-web-app":
                                c["Image"] = "sha256:9999999999999999999999999999999999999999999999999999999999999999"
                tags = list(obj.get("RepoTags") or [])
                if t in tags:
                    tags.remove(t)
                    obj["RepoTags"] = tags
                    print(f"Untagged: {t}")
                    if not tags:
                        parent = obj.get("_parent_id")
                        del state["images"][iid]
                        print(f"Deleted: {iid}")
                        if parent and parent in state["images"]:
                            state["images"][parent]["_hidden_parent"] = False
                else:
                    if tags:
                        sys.stderr.write(f"conflict: unable to delete {iid} (referenced by multiple tags)\n")
                        sys.exit(1)
                    parent = obj.get("_parent_id")
                    del state["images"][iid]
                    print(f"Deleted: {iid}")
                    if parent and parent in state["images"]:
                        state["images"][parent]["_hidden_parent"] = False
            save_state(state)
            sys.exit(0)

    if args[0] == "builder" and len(args) >= 2 and args[1] == "prune":
        if "-a" in args or "--all" in args:
            sys.stderr.write("FORBIDDEN_UNRESTRICTED_PRUNE\n")
            sys.exit(99)
        print("Total reclaimed space: 123MB")
        sys.exit(0)

    sys.stderr.write(f"Unsupported mock docker command: {args}\n")
    sys.exit(1)

if __name__ == "__main__":
    main()
'''


def mk_sha(prefix: str) -> str:
    return (prefix * 40)[:40]


def mk_img_id(prefix: str) -> str:
    return "sha256:" + (prefix * 64)[:64]


def make_fixture(root: Path, state: dict, release_sha: str | None = None):
    app_dir = root / "app"
    backup_dir = root / "backups"
    app_dir.mkdir(parents=True, exist_ok=True)
    backup_dir.mkdir(parents=True, exist_ok=True)
    if release_sha is not None:
        (app_dir / ".care-release").write_text(release_sha + "\n", encoding="utf-8")

    mock_bin = root / "mock-docker"
    mock_bin.write_text(MOCK_DOCKER_PY, encoding="utf-8")
    mock_bin.chmod(0o755)
    state_file = root / "state.json"
    state_file.write_text(json.dumps(state, indent=2), encoding="utf-8")
    log_file = root / "docker.log"
    log_file.write_text("", encoding="utf-8")
    lock_file = root / "care-ops.lock"
    return app_dir, backup_dir, mock_bin, state_file, log_file, lock_file


def run_maint(
    app_dir: Path,
    backup_dir: Path,
    mock_bin: Path,
    state_file: Path,
    log_file: Path,
    lock_file: Path,
    extra_args: list[str],
):
    env = os.environ.copy()
    env["MOCK_DOCKER_STATE"] = str(state_file)
    env["MOCK_DOCKER_LOG"] = str(log_file)
    env["CARE_DOCKER_BIN"] = str(mock_bin)
    cmd = [
        "bash",
        str(SCRIPT),
        "--app-dir",
        str(app_dir),
        "--backup-dir",
        str(backup_dir),
        "--lock-file",
        str(lock_file),
        *extra_args,
    ]
    return subprocess.run(cmd, text=True, capture_output=True, env=env)


def read_calls(log_file: Path) -> list[list[str]]:
    return [json.loads(l) for l in log_file.read_text(encoding="utf-8").splitlines() if l.strip()]


def assert_no_forbidden_docker_calls(calls: list[list[str]]):
    for call in calls:
        assert not (call[:2] in (["system", "prune"], ["image", "prune"], ["volume", "prune"], ["container", "prune"])), f"Forbidden prune: {call}"
        if call[:2] == ["image", "rm"]:
            assert "-f" not in call and "--force" not in call, f"Forbidden force rm: {call}"
        if call[:2] == ["builder", "prune"]:
            assert "-a" not in call and "--all" not in call, f"Forbidden builder prune -a: {call}"


def standard_state():
    sha_active = mk_sha("a")  # Note: deliberately lexicographically SMALLER than older SHAs!
    sha_prev1 = mk_sha("f")
    sha_prev2 = mk_sha("e")
    sha_old1 = mk_sha("d")
    sha_old2 = mk_sha("c")

    id_active = mk_img_id("1")
    id_prev1 = mk_img_id("2")
    id_prev2 = mk_img_id("3")
    id_old1 = mk_img_id("4")
    id_old2 = mk_img_id("5")
    id_base = mk_img_id("6")
    id_deps_new = mk_img_id("7")
    id_builder_old = mk_img_id("8")
    id_interm = mk_img_id("9")
    id_unknown_dangling = mk_img_id("b")
    id_unrelated = mk_img_id("u")
    id_stopped_dep = mk_img_id("s")
    id_shared_unrelated_container = mk_img_id("x")

    images = {
        id_active: {
            "Id": id_active,
            "RepoTags": [f"care-web:{sha_active}"],
            "Created": "2026-12-24T16:50:00Z",
            "Size": 468000000,
            "Config": {"WorkingDir": "/app", "Labels": {"com.docker.compose.project": "care-app", "org.care.owned": "true"}},
        },
        id_prev1: {
            "Id": id_prev1,
            "RepoTags": [f"care-web:{sha_prev1}", f"care-rollback:{sha_active}"],
            "Created": "2026-12-23T22:50:00Z",
            "Size": 468000000,
            "Config": {"WorkingDir": "/app", "Labels": {"com.docker.compose.project": "care-app"}},
        },
        id_prev2: {
            "Id": id_prev2,
            "RepoTags": [f"care-web:{sha_prev2}", f"care-rollback:{sha_prev1}"],
            "Created": "2026-12-23T22:19:00Z",
            "Size": 468000000,
            "Config": {"WorkingDir": "/app", "Labels": {"com.docker.compose.project": "care-app"}},
        },
        id_old1: {
            "Id": id_old1,
            "RepoTags": [f"care-web:{sha_old1}", f"care-rollback:{sha_prev2}"],
            "Created": "2026-12-20T22:16:00Z",
            "Size": 468000000,
            "Config": {"WorkingDir": "/app", "Labels": {"com.docker.compose.project": "care-app"}},
        },
        id_old2: {
            "Id": id_old2,
            "RepoTags": [f"care-web:{sha_old2}", f"care-rollback:{sha_old1}"],
            "Created": "2026-12-19T17:20:00Z",
            "Size": 468000000,
            "Config": {"WorkingDir": "/app", "Labels": {"com.docker.compose.project": "care-app"}},
        },
        id_base: {
            "Id": id_base,
            "RepoTags": ["care-app-care-app:latest", f"care-rollback:{sha_old2}", "care-app-deploy-20261215_v2:latest"],
            "Created": "2026-12-16T00:51:00Z",
            "Size": 422000000,
            "Config": {"WorkingDir": "/app", "Labels": {"com.docker.compose.project": "care-app"}},
        },
        id_deps_new: {
            "Id": id_deps_new,
            "RepoTags": [],
            "Created": "2026-12-24T16:41:00Z",
            "Size": 835000000,
            "Config": {"WorkingDir": "/build", "Env": ["NODE_VERSION=22.23.5", "NEXT_TELEMETRY_DISABLED=1"], "Labels": {"com.docker.compose.project": "care-app"}},
        },
        id_builder_old: {
            "Id": id_builder_old,
            "RepoTags": [],
            "Created": "2026-12-20T22:15:00Z",
            "Size": 722000000,
            "Config": {"WorkingDir": "/build", "Env": ["NEXT_TELEMETRY_DISABLED=1", "NODE_OPTIONS=--max-old-space-size=1536"], "Labels": {"com.docker.compose.project": "care-app"}},
            "_parent_id": id_interm,
        },
        id_interm: {
            "Id": id_interm,
            "RepoTags": [],
            "Created": "2026-12-20T22:10:00Z",
            "Size": 631000000,
            "Config": {"WorkingDir": "/build", "Env": ["NEXT_TELEMETRY_DISABLED=1", "NODE_OPTIONS=--max-old-space-size=1536"], "Labels": {"com.docker.compose.project": "care-app"}},
            "_hidden_parent": True,
        },
        id_unknown_dangling: {
            "Id": id_unknown_dangling,
            "RepoTags": [],
            "Created": "2026-12-10T00:00:00Z",
            "Size": 100000000,
            "Config": {"WorkingDir": "/tmp", "Labels": {}},
        },
        id_unrelated: {
            "Id": id_unrelated,
            "RepoTags": ["postgres:16-alpine"],
            "Created": "2026-12-01T00:00:00Z",
            "Size": 250000000,
            "Config": {"WorkingDir": "/", "Labels": {}},
        },
        id_stopped_dep: {
            "Id": id_stopped_dep,
            "RepoTags": [f"care-web:{mk_sha('7')}"],
            "Created": "2026-12-18T00:00:00Z",
            "Size": 450000000,
            "Config": {"WorkingDir": "/app", "Labels": {"com.docker.compose.project": "care-app"}},
        },
        id_shared_unrelated_container: {
            "Id": id_shared_unrelated_container,
            "RepoTags": [f"care-web:{mk_sha('8')}"],
            "Created": "2026-12-18T00:00:00Z",
            "Size": 450000000,
            "Config": {"WorkingDir": "/app", "Labels": {"com.docker.compose.project": "care-app"}},
        },
    }

    containers = {
        "cid_active": {
            "Id": "cid_active",
            "Name": "/care-web-app",
            "Image": id_active,
            "Config": {"Image": f"care-web:{sha_active}"},
            "State": {"Running": True, "Status": "running"},
        },
        "cid_stopped": {
            "Id": "cid_stopped",
            "Name": "/care-debug-stopped",
            "Image": id_stopped_dep,
            "Config": {"Image": f"care-web:{mk_sha('7')}"},
            "State": {"Running": False, "Status": "exited"},
        },
        "cid_unrelated": {
            "Id": "cid_unrelated",
            "Name": "/other-service",
            "Image": id_shared_unrelated_container,
            "Config": {"Image": f"care-web:{mk_sha('8')}"},
            "State": {"Running": True, "Status": "running"},
        },
    }

    return (
        {"images": images, "containers": containers},
        {
            "sha_active": sha_active,
            "sha_prev1": sha_prev1,
            "sha_prev2": sha_prev2,
            "sha_old1": sha_old1,
            "sha_old2": sha_old2,
            "id_active": id_active,
            "id_prev1": id_prev1,
            "id_prev2": id_prev2,
            "id_old1": id_old1,
            "id_old2": id_old2,
            "id_base": id_base,
            "id_deps_new": id_deps_new,
            "id_builder_old": id_builder_old,
            "id_interm": id_interm,
            "id_unknown_dangling": id_unknown_dangling,
            "id_unrelated": id_unrelated,
            "id_stopped_dep": id_stopped_dep,
            "id_shared_unrelated_container": id_shared_unrelated_container,
        },
    )


def test_dry_run_audit_and_apply_idempotent():
    """Tests active protection, 2 rollbacks (non-lexicographic order), multi-tag base,
    stopped container dep, unrelated container/image, unknown dangling, dry-run no-delete,
    intermediate peeling, idempotency, dashboard-json redaction, and zero prune/force."""
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        state, ids = standard_state()
        app_dir, backup_dir, mock_bin, state_file, log_file, lock_file = make_fixture(
            root, state, release_sha=ids["sha_active"]
        )

        # 1. Default --audit and --dry-run must perform ZERO removals
        for flags in ([], ["--dry-run", "--json"]):
            res = run_maint(app_dir, backup_dir, mock_bin, state_file, log_file, lock_file, flags)
            assert res.returncode == 0, res.stderr
        calls = read_calls(log_file)
        assert not any(c[:2] == ["image", "rm"] for c in calls), "Audit/dry-run must never delete"
        assert_no_forbidden_docker_calls(calls)

        # 2. Redacted --dashboard-json must omit host paths
        dash_res = run_maint(app_dir, backup_dir, mock_bin, state_file, log_file, lock_file, ["--audit", "--dashboard-json"])
        assert dash_res.returncode == 0, dash_res.stderr
        dash = json.loads(dash_res.stdout)
        assert str(app_dir) not in dash_res.stdout
        assert dash["releases"]["rollbackAvailableCount"] == 2
        assert dash["releases"]["activeHealthy"] is True

        # 3. --apply cleans ONLY obsolete Care releases, obsolete alias tags on base, and Care dangling/intermediates
        res_apply = run_maint(app_dir, backup_dir, mock_bin, state_file, log_file, lock_file, ["--apply", "--json"])
        assert res_apply.returncode == 0, res_apply.stderr
        rep = json.loads(res_apply.stdout)
        after_state = json.loads(state_file.read_text(encoding="utf-8"))
        rem_imgs = after_state["images"]

        # Protected images MUST remain
        for keep_key in (
            "id_active",
            "id_prev1",
            "id_prev2",
            "id_base",
            "id_deps_new",
            "id_unknown_dangling",
            "id_unrelated",
            "id_stopped_dep",
            "id_shared_unrelated_container",
        ):
            assert ids[keep_key] in rem_imgs, f"Protected image {keep_key} was deleted!"

        # Base image kept its protected tag and untagged obsolete aliases
        assert rem_imgs[ids["id_base"]]["RepoTags"] == ["care-app-care-app:latest"]

        # Obsolete Care releases + old builder + newly exposed intermediate MUST be gone
        for gone_key in ("id_old1", "id_old2", "id_builder_old", "id_interm"):
            assert ids[gone_key] not in rem_imgs, f"Obsolete image {gone_key} was not deleted!"
        assert ids["id_interm"] in rep["applied"]["deletedIntermediateIds"]

        # 4. Repeated --apply is idempotent (0 deletions, exit 0)
        res_repeat = run_maint(app_dir, backup_dir, mock_bin, state_file, log_file, lock_file, ["--apply", "--json"])
        assert res_repeat.returncode == 0, res_repeat.stderr
        rep2 = json.loads(res_repeat.stdout)
        assert rep2["applied"]["deletedRefs"] == []
        assert rep2["applied"]["deletedIntermediateIds"] == []

        assert_no_forbidden_docker_calls(read_calls(log_file))
        print("PASS: core protection, multi-tag, unrelated/unknown, dry-run, peeling, idempotency")


def test_missing_rollback_images():
    """Fewer than 2 rollback images -> refuses to delete any Care release images."""
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        state, ids = standard_state()
        # Keep only active + 1 rollback (remove prev2, old1, old2, and stopped/unrelated care-web containers)
        for k in ("id_prev2", "id_old1", "id_old2", "id_stopped_dep", "id_shared_unrelated_container"):
            del state["images"][ids[k]]
        del state["containers"]["cid_stopped"]
        del state["containers"]["cid_unrelated"]
        app_dir, backup_dir, mock_bin, state_file, log_file, lock_file = make_fixture(
            root, state, release_sha=ids["sha_active"]
        )
        res = run_maint(app_dir, backup_dir, mock_bin, state_file, log_file, lock_file, ["--apply", "--json"])
        assert res.returncode == 0, res.stderr
        rep = json.loads(res.stdout)
        assert any("previous usable rollback" in w for w in rep["warnings"]), rep["warnings"]
        after_imgs = json.loads(state_file.read_text(encoding="utf-8"))["images"]
        assert ids["id_active"] in after_imgs
        assert ids["id_prev1"] in after_imgs
        assert ids["id_base"] in after_imgs
        # Base alias tags must also be left untouched when rollback depth is incomplete
        assert len(after_imgs[ids["id_base"]]["RepoTags"]) == 3
        print("PASS: missing rollback images guard")


def test_missing_and_invalid_metadata():
    """Missing .care-release or malformed SHA must block --apply with exit code 2."""
    for label, sha_val in [("missing", None), ("invalid", "not-a-valid-sha")]:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            state, _ = standard_state()
            app_dir, backup_dir, mock_bin, state_file, log_file, lock_file = make_fixture(
                root, state, release_sha=sha_val
            )
            res = run_maint(app_dir, backup_dir, mock_bin, state_file, log_file, lock_file, ["--apply"])
            assert res.returncode == 2, f"Expected exit 2 for {label}, got {res.returncode}: {res.stderr}"
            calls = read_calls(log_file)
            assert not any(c[:2] == ["image", "rm"] for c in calls)
    print("PASS: missing and invalid deployment metadata blocked (exit 2)")


def test_concurrent_deployment_lock():
    """Holding the exclusive lock simulates concurrent deployment -> exit 3, zero deletions."""
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        state, ids = standard_state()
        app_dir, backup_dir, mock_bin, state_file, log_file, lock_file = make_fixture(
            root, state, release_sha=ids["sha_active"]
        )
        with lock_file.open("w") as lf:
            fcntl.flock(lf.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            res = run_maint(app_dir, backup_dir, mock_bin, state_file, log_file, lock_file, ["--apply"])
            fcntl.flock(lf.fileno(), fcntl.LOCK_UN)
        assert res.returncode == 3, f"Expected exit 3 on lock contention, got {res.returncode}"
        assert read_calls(log_file) == []
        print("PASS: concurrent deployment lock contention (exit 3)")


def test_interrupted_state_change_abort():
    """If production container image changes mid-cleanup, abort immediately (exit 4) and re-run safely."""
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        state, ids = standard_state()
        state["mutate_after_rm_count"] = 1
        app_dir, backup_dir, mock_bin, state_file, log_file, lock_file = make_fixture(
            root, state, release_sha=ids["sha_active"]
        )
        res = run_maint(app_dir, backup_dir, mock_bin, state_file, log_file, lock_file, ["--apply", "--json"])
        assert res.returncode == 4, f"Expected exit 4 on mid-run state change, got {res.returncode}"
        rep = json.loads(res.stdout)
        assert len(rep["applied"]["deletedRefs"]) == 1
        assert any("Production container state changed" in e for e in rep["errors"])

        # Restore consistent state and re-run to verify interrupted cleanup recovers idempotently
        st = json.loads(state_file.read_text(encoding="utf-8"))
        st["mutate_after_rm_count"] = None
        st["containers"]["cid_active"]["Image"] = ids["id_active"]
        state_file.write_text(json.dumps(st), encoding="utf-8")
        res2 = run_maint(app_dir, backup_dir, mock_bin, state_file, log_file, lock_file, ["--apply", "--json"])
        assert res2.returncode == 0, res2.stderr
        print("PASS: mid-run state change abort (exit 4) and safe recovery after interruption")


def test_docker_removal_failure_no_force():
    """Docker rm failure must return exit 5 and NEVER retry with -f or prune."""
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        state, ids = standard_state()
        state["fail_rm_refs"] = [f"care-web:{ids['sha_old1']}"]
        app_dir, backup_dir, mock_bin, state_file, log_file, lock_file = make_fixture(
            root, state, release_sha=ids["sha_active"]
        )
        res = run_maint(app_dir, backup_dir, mock_bin, state_file, log_file, lock_file, ["--apply", "--json"])
        assert res.returncode == 5, f"Expected exit 5 on rm failure, got {res.returncode}"
        rep = json.loads(res.stdout)
        assert len(rep["applied"]["failedRefs"]) == 1
        assert_no_forbidden_docker_calls(read_calls(log_file))
        print("PASS: docker rm failure exits 5 with no --force or prune fallback")


def test_insufficient_free_space_threshold():
    """Unreachable --min-free-kb must return exit 6."""
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        state, ids = standard_state()
        app_dir, backup_dir, mock_bin, state_file, log_file, lock_file = make_fixture(
            root, state, release_sha=ids["sha_active"]
        )
        res = run_maint(
            app_dir, backup_dir, mock_bin, state_file, log_file, lock_file,
            ["--audit", "--min-free-kb", "999999999999999"],
        )
        assert res.returncode == 6, f"Expected exit 6 on insufficient space, got {res.returncode}"
        print("PASS: insufficient free space returns exit 6")


def test_build_cache_isolation_guard():
    """--prune-build-cache must skip when unrelated images/containers exist, and run without -a when isolated."""
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        state, ids = standard_state()
        app_dir, backup_dir, mock_bin, state_file, log_file, lock_file = make_fixture(
            root, state, release_sha=ids["sha_active"]
        )
        # Host has unrelated postgres + other-service -> must SKIP build cache prune
        res = run_maint(app_dir, backup_dir, mock_bin, state_file, log_file, lock_file, ["--apply", "--prune-build-cache", "--json"])
        assert res.returncode == 0, res.stderr
        rep = json.loads(res.stdout)
        assert rep["applied"]["buildCachePruned"] is False
        assert any("unrelated containers or images" in w for w in rep["warnings"])

        # Remove unrelated container/images, while ADDING official node:22-alpine / care-base:node22 base image
        # Host must STILL be considered isolated for conservative build cache prune AND base must be protected!
        st = json.loads(state_file.read_text(encoding="utf-8"))
        del st["containers"]["cid_unrelated"]
        del st["containers"]["cid_stopped"]
        del st["images"][ids["id_unrelated"]]
        del st["images"][ids["id_shared_unrelated_container"]]
        del st["images"][ids["id_stopped_dep"]]
        id_node22 = mk_img_id("n")
        st["images"][id_node22] = {
            "Id": id_node22,
            "RepoTags": ["node:22-alpine", "care-base:node22"],
            "Created": "2026-12-24T00:00:00Z",
            "Size": 61557500,
            "Config": {"WorkingDir": "/", "Labels": {}},
        }
        state_file.write_text(json.dumps(st), encoding="utf-8")
        res2 = run_maint(app_dir, backup_dir, mock_bin, state_file, log_file, lock_file, ["--apply", "--prune-build-cache", "--json"])
        assert res2.returncode == 0, res2.stderr
        rep2 = json.loads(res2.stdout)
        assert rep2["applied"]["buildCachePruned"] is True
        after_st = json.loads(state_file.read_text(encoding="utf-8"))
        assert id_node22 in after_st["images"], "node:22-alpine / care-base:node22 must remain protected!"
        assert_no_forbidden_docker_calls(read_calls(log_file))
        print("PASS: conservative build cache isolation guard with node:22-alpine base (never uses -a)")


def test_journal_and_compose_configs():
    """Validate journald drop-in syntax and docker-compose.yml logging bounds without printing secrets."""
    cfg = configparser.ConfigParser()
    cfg.read(JOURNAL_CONF, encoding="utf-8")
    assert "Journal" in cfg
    assert cfg["Journal"]["SystemMaxUse"] == "500M"
    assert cfg["Journal"]["SystemKeepFree"] == "2G"
    assert cfg["Journal"]["SystemMaxFileSize"] == "50M"
    assert cfg["Journal"]["MaxRetentionSec"] == "30day"

    compose_text = COMPOSE_FILE.read_text(encoding="utf-8")
    assert 'driver: "json-file"' in compose_text
    assert 'max-size: "10m"' in compose_text
    assert 'max-file: "5"' in compose_text

    # Validate shell syntax of maintenance-storage.sh and deploy.sh
    for sh in (SCRIPT, REPO_ROOT / "scripts" / "deploy.sh"):
        subprocess.run(["bash", "-n", str(sh)], check=True)
    print("PASS: journald config, docker-compose logging bounds, and bash syntax")


def main():
    test_dry_run_audit_and_apply_idempotent()
    test_missing_rollback_images()
    test_missing_and_invalid_metadata()
    test_concurrent_deployment_lock()
    test_interrupted_state_change_abort()
    test_docker_removal_failure_no_force()
    test_insufficient_free_space_threshold()
    test_build_cache_isolation_guard()
    test_journal_and_compose_configs()
    print("ALL MAINTENANCE STORAGE TESTS PASSED")


if __name__ == "__main__":
    main()
