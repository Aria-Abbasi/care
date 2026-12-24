"""Exercise only the remote shell body, inside an empty sandbox with fake Compose."""
from pathlib import Path
import os
import sqlite3
import subprocess
import tempfile

script = Path("scripts/deploy.sh").read_text().split("<<'REMOTE'\n", 1)[1].split("\nREMOTE", 1)[0]
subprocess.run(["bash", "-n"], input=script, text=True, check=True)
# Never execute the SSH wrapper or a real container command.
stub = r'''
priv() { :; }
docker() {
  echo "$*" >> "$HOME/events"
  case "$*" in
    *project.working_dir*) echo "$HOME/app";;
    *Mounts*data*) echo "$HOME/app/data";;
    *Mounts*uploads*) echo "$HOME/app/uploads";;
    inspect*) echo old;;
    "compose stop"*) [[ "$failure" != stop ]];;
    "compose -f"*) touch restored;;
    "compose up"*)
      python3 -c 'import sqlite3; c=sqlite3.connect("data/care.db"); c.execute("insert into History values (2)"); c.commit()'
      [[ "$failure" != start ]];;
  esac
}
curl() {
  if [[ -f restored ]]; then echo '{"status":"ok"}'
  elif [[ "$failure" == health ]]; then echo '{"status":"ok","version":"2.5.5","hr":{"ready":false}}'
  else echo '{"status":"ok","version":"2.5.5","hr":{"ready":true}}'; fi
}
'''
assert script.count('log_stage "Inspecting') == 1
script = script.replace('log_stage "Inspecting', stub + '\nlog_stage "Inspecting')
for failure in ["prerequisite", "stop", "migration", "start", "health", "success"]:
    with tempfile.TemporaryDirectory() as root:
        app = Path(root, "app")
        stage = Path(root, "release")
        (stage / "scripts").mkdir(parents=True)
        (stage / "Dockerfile").write_text("FROM scratch\n")
        (stage / "scripts/verify_migration.py").write_text("")
        (stage / "scripts/migrate_v2.py").write_text("raise SystemExit(1)" if failure == "migration" else "")
        (app / "data").mkdir(parents=True)
        (app / "uploads").mkdir()
        for directory in [stage, app]:
            (directory / "docker-compose.yml").write_text("services:\n  care-app:\n")
        with sqlite3.connect(app / "data/care.db") as db:
            db.executescript("CREATE TABLE History(n INTEGER); INSERT INTO History VALUES(1);")
            if failure == "prerequisite":
                db.executescript("CREATE TABLE BankAccount(id TEXT); INSERT INTO BankAccount VALUES('test');")
        result = subprocess.run(["bash", "-s", "--", str(stage), "candidate", "2.5.5"],
            input=script, text=True, cwd=root, capture_output=True,
            env={"HOME": root, "failure": failure, "PATH": os.environ["PATH"]})
        events = Path(root, "events").read_text()
        assert (result.returncode == 0) == (failure == "success"), result.stderr
        assert ("compose stop" in events) == (failure != "prerequisite"), result.stderr
        assert (app / "restored").exists() == (failure not in ("prerequisite", "success")), result.stderr
        if failure in ("start", "health", "success"):
            assert "CARE_BANK_KEY=" in (app / ".env").read_text()
            with sqlite3.connect(app / "data/care.db") as db:
                assert db.execute("SELECT * FROM History").fetchall() == [(1,), (2,)]
        print("Mock deployment passed", failure)
