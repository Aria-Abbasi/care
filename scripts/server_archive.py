"""Private server archive helper. Includes configuration, unlike .carebak."""
import hashlib
import io
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile

from portable_backup import EncryptedWriter, decrypt, require

HEADER = b"CARE-SERVER-1\n"


def validate(db):
    require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)])
    require(db.execute("PRAGMA foreign_key_check").fetchone() is None)


def pack(app, out, password, work):
    dbfile = work / "care.db"
    with sqlite3.connect((app / "data/care.db").resolve().as_uri()+"?mode=ro", uri=True) as src, sqlite3.connect(dbfile) as dst:
        src.backup(dst)
        validate(dst)
    src.close()
    dst.close()
    paths = [(dbfile, "care.db")]
    for name in ["docker-compose.yml", ".env", ".care-release", "uploads", "public/uploads"]:
        folder = app / name
        require(not folder.is_symlink())
        if not folder.exists():
            continue
        for file in (folder.rglob("*") if folder.is_dir() else [folder]):
            require(not file.is_symlink())
            if not file.is_dir():
                require(file.is_file())
                paths.append((file, file.relative_to(app).as_posix()))
    with out.open("xb") as target:
        target.write(HEADER)
        writer = EncryptedWriter(target, password)
        sums = []
        with tarfile.open(fileobj=writer, mode="w|gz") as tar:
            for file, name in paths:
                require(not any(c in name for c in "\n\r\\"))
                with file.open("rb") as f:
                    digest = hashlib.sha256()
                    while chunk := f.read(1024*1024):
                        digest.update(chunk)
                    sums.append(f"{digest.hexdigest()}  ./"+name+"\n")
                    f.seek(0)
                    info = tar.gettarinfo(arcname=name, fileobj=f)
                    require(info.isfile())
                    tar.addfile(info, f)
            manifest="".join(sums).encode()
            entry=tarfile.TarInfo("SHA256SUMS")
            entry.size=len(manifest)
            tar.addfile(entry,io.BytesIO(manifest))
        # The archive is verified from its authenticated contents before publication.
        writer.finish()
    dbfile.unlink()
    return "".join(sums).encode()


def verify(file, key, password, target, expected=None):
    with file.open("rb") as src, tempfile.TemporaryFile(dir=target.parent) as stream:
        if src.read(len(HEADER)) == HEADER:
            decrypt(src, password, stream)
        else:
            require(expected is None)
            # Legacy input only. Require an independently trusted checksum.
            subprocess.run(["openssl","enc","-d","-aes-256-cbc","-pbkdf2","-iter","200000",
                            "-pass",f"file:{key}","-in",str(file)],stdout=stream,check=True)
        stream.seek(0)
        with tarfile.open(fileobj=stream,mode="r:gz") as tar:
            for item in tar:
                require(item.isdir() or item.isfile())
                name=Path(item.name)
                require(not name.is_absolute() and ".." not in name.parts)
                if item.isdir():
                    continue
                require(name.as_posix() in ("care.db","docker-compose.yml",".env",".care-release","SHA256SUMS")
                        or name.is_relative_to("uploads") or name.is_relative_to("public/uploads"))
                dest=target/name
                dest.parent.mkdir(parents=True,exist_ok=True)
                with tar.extractfile(item) as data, dest.open("xb") as f:
                    shutil.copyfileobj(data,f)
    if expected is not None:
        require((target/"SHA256SUMS").read_bytes()==expected)
    manifest = (target/"SHA256SUMS").read_text().splitlines()
    checked=set()
    for line in manifest:
        checksum, name = line.split("  ",1)
        path=Path(name)
        require(not path.is_absolute() and ".." not in path.parts)
        digest=hashlib.sha256()
        with (target/path).open("rb") as f:
            while chunk := f.read(1024*1024):
                digest.update(chunk)
        require(digest.hexdigest()==checksum)
        checked.add(path)
    require(checked == {p.relative_to(target) for p in target.rglob("*") if p.is_file()} - {Path("SHA256SUMS")})
    with sqlite3.connect((target/"care.db").resolve().as_uri()+"?mode=ro",uri=True) as db:
        validate(db)
    db.close()


if __name__ == "__main__":
    action, source, dest, key = sys.argv[1:]
    source, dest, key = map(Path,(source,dest,key))
    password=key.read_bytes().splitlines()[0]
    require(not dest.exists() and not dest.is_symlink())
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        work=Path(tmp)
        staging=work/"extracted"
        staging.mkdir(mode=0o700)
        if action=="create":
            require(len(password)>=12)
            out=work/"encrypted"
            sums=pack(source,out,password,work)
            verify(out,key,password,staging,sums)
            os.link(out,dest)
        elif action=="restore":
            digest=hashlib.sha256()
            with source.open("rb") as f:
                while chunk := f.read(1024*1024):
                    digest.update(chunk)
            require(digest.hexdigest()==Path(str(source)+".sha256").read_text().split()[0])
            verify(source,key,password,staging)
            dest.mkdir(mode=0o700)
            try:
                staging.rename(dest)
            except BaseException:
                dest.rmdir()
                raise
        else:
            raise ValueError("Unknown command")
