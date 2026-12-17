#!/usr/bin/env python3
"""Run the cloud-upload QA services on the Mac's loopback interface."""
import argparse
from contextlib import ExitStack
import fcntl
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import time
from urllib.request import ProxyHandler, Request, build_opener

SCRIPT = Path(__file__).resolve()
ROOT = SCRIPT.parents[2]
STATE = Path(os.environ.get("OPENFLAT_CLOUD_QA_STATE", "~/.local/state/openflat-cloud-qa")).expanduser().resolve()
PORT = int(os.environ.get("OPENFLAT_CLOUD_QA_PORT", "18761"))
URL = f"http://127.0.0.1:{PORT}"
MYSQL = Path(os.environ.get("OPENFLAT_CLOUD_QA_MYSQL_BIN", "/opt/homebrew/opt/mysql@8.0/bin"))
HTTP = build_opener(ProxyHandler({}))


def free_ports():
    with socket.socket() as first, socket.socket() as second:
        for listener in (first, second):
            listener.bind(("127.0.0.1", 0))
        return first.getsockname()[1], second.getsockname()[1]


def source_commit():
    modified = subprocess.check_output(
        ["git", "status", "--porcelain", "--", "src"], cwd=ROOT, text=True
    )
    if modified.strip():
        raise RuntimeError("Commit or isolate src changes before starting QA.")
    return subprocess.check_output(
        ["git", "log", "-1", "--format=%H", "--", "src"], cwd=ROOT, text=True
    ).strip()


def wait_for(command, process):
    for _ in range(150):
        if process.poll() is not None:
            raise RuntimeError(f"{process.args[0]} exited with code {process.returncode}")
        if subprocess.run(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
            return
        time.sleep(0.2)
    raise RuntimeError(f"Service did not become ready: {command[0]}")


def terminate(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=20)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def serve():
    with ExitStack() as stack:
        lock = stack.enter_context((STATE / "lock").open("w"))
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        instance = secrets.token_hex(16)
        identity = STATE / "instance.json"
        identity.write_text(json.dumps({"pid": os.getpid(), "instance": instance}))
        stack.callback(identity.unlink, missing_ok=True)
        key = STATE / "local-key"
        if not key.exists():
            key.write_text(secrets.token_hex(32))

        mysql_dir = STATE / "mysql"
        if not mysql_dir.exists():
            bootstrap = Path(tempfile.mkdtemp(prefix="mysql-init-", dir=STATE))
            subprocess.run([MYSQL / "mysqld", "--no-defaults", "--initialize-insecure",
                            f"--datadir={bootstrap}"], check=True)
            bootstrap.rename(mysql_dir)
        mysql_port, redis_port = free_ports()
        mysql_socket = STATE / "mysql.sock"
        mysql = [MYSQL / "mysql", "--no-defaults", "-uroot", f"--socket={mysql_socket}"]
        mysql_process = subprocess.Popen([
            MYSQL / "mysqld", "--no-defaults", f"--datadir={mysql_dir}",
            f"--socket={mysql_socket}", f"--port={mysql_port}", "--bind-address=127.0.0.1",
            "--mysqlx=OFF", f"--pid-file={STATE / 'mysql.pid'}",
        ])
        stack.callback(terminate, mysql_process)
        wait_for(mysql + ["-e", "SELECT 1"], mysql_process)

        schema_marker = STATE / "schema"
        if schema_marker.exists():
            database = schema_marker.read_text().strip()
        else:
            database = "upload_qa_" + secrets.token_hex(6)
            subprocess.run(mysql + ["-e", f"CREATE DATABASE {database}"], check=True)
            schema = ROOT / "scripts/migration/2026-07-29_current-schema/schema.sql"
            with schema.open("rb") as sql:
                subprocess.run(mysql + [database], stdin=sql, check=True)
            schema_marker.write_text(database)

        redis_dir = STATE / "redis"
        redis_dir.mkdir(exist_ok=True)
        redis_process = subprocess.Popen([
            "redis-server", "--bind", "127.0.0.1", "--port", str(redis_port),
            "--dir", str(redis_dir), "--appendonly", "yes",
        ])
        stack.callback(terminate, redis_process)
        wait_for(["redis-cli", "-p", str(redis_port), "PING"], redis_process)

        env = dict(os.environ, TZ="Asia/Singapore", OPENFLAT_QA_INSTANCE=instance,
                   OPENFLAT_QA_SOURCE=source_commit(), OPENFLAT_QA_DATABASE=database,
                   OPENFLAT_QA_MYSQL_PORT=str(mysql_port), OPENFLAT_QA_REDIS_PORT=str(redis_port),
                   OPENFLAT_QA_SECRET=key.read_text().strip(), OPENFLAT_QA_ORIGIN=URL,
                   OPENFLAT_QA_DIR=str(STATE))
        app = subprocess.Popen(["node", str(SCRIPT.with_name("server.cjs"))], cwd=ROOT, env=env)
        stack.callback(terminate, app)
        while True:
            for process in (app, mysql_process, redis_process):
                if process.poll() is not None:
                    raise RuntimeError(f"{process.args[0]} exited with code {process.returncode}")
            time.sleep(0.5)


def health():
    try:
        with HTTP.open(URL + "/health-check", timeout=2) as response:
            status = json.load(response)
        identity = json.loads((STATE / "instance.json").read_text())
        if status["instance"] == identity["instance"]:
            return status, identity
    except (OSError, ValueError, KeyError):
        return None
    return None


def stop_signal(_number, _frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["start", "status", "check", "stop", "serve"])
    action = parser.parse_args().action
    os.umask(0o077)
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    if action == "serve":
        signal.signal(signal.SIGTERM, stop_signal)
        try:
            serve()
        except KeyboardInterrupt:
            return
    elif action == "start":
        if not health():
            with (STATE / "qa.log").open("ab") as log:
                process = subprocess.Popen([sys.executable, str(SCRIPT), "serve"], cwd=ROOT,
                                           stdin=subprocess.DEVNULL, stdout=log,
                                           stderr=subprocess.STDOUT, start_new_session=True)
            for _ in range(180):
                if health():
                    break
                if process.poll() is not None:
                    break
                time.sleep(0.25)
        current = health()
        if not current:
            raise SystemExit(f"QA did not start. See {STATE / 'qa.log'}")
        if current[0]["sourceCommit"] != source_commit():
            raise SystemExit("QA is serving another source commit. Stop it before starting this checkout.")
        print(json.dumps(current[0], indent=2))
    else:
        current = health()
        if not current:
            raise SystemExit(f"QA is unavailable at {URL}")
        if action == "status":
            print(json.dumps(current[0], indent=2))
        elif action == "stop":
            os.kill(current[1]["pid"], signal.SIGTERM)
            for _ in range(160):
                if not (STATE / "instance.json").exists():
                    print("QA stopped.")
                    break
                time.sleep(0.25)
            else:
                raise SystemExit(f"QA is still shutting down. See {STATE / 'qa.log'}")
        else:
            request = Request(URL + "/qa/check", method="POST", headers={"X-OpenFlat-QA": "local"})
            try:
                with HTTP.open(request, timeout=35) as response:
                    print(json.dumps(json.load(response), indent=2))
            except OSError as error:
                if hasattr(error, "read"):
                    print(error.read().decode(), file=sys.stderr)
                raise SystemExit("QA check failed.") from error


if __name__ == "__main__":
    main()
