"""Exercise the historical room migrations on a new, socket-only MySQL 8.0 instance."""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time


MIGRATIONS = Path(__file__).resolve().parent
DATABASE = "flat_history_qa"

FIXTURE = """
CREATE TEMPORARY TABLE qa_source_rooms (
    created_at DATETIME(3) NOT NULL,
    room_uuid VARCHAR(40) PRIMARY KEY, periodic_uuid VARCHAR(40) NOT NULL,
    whiteboard_room_uuid VARCHAR(40) NOT NULL, bound_profile_key VARCHAR(64) NOT NULL,
    begin_time DATETIME(3) NOT NULL, end_time DATETIME(3) NOT NULL,
    room_status ENUM('Idle','Stopped') NOT NULL, is_delete TINYINT NOT NULL
);
INSERT INTO qa_source_rooms (created_at, room_uuid, periodic_uuid, whiteboard_room_uuid, bound_profile_key,
    begin_time, end_time, room_status, is_delete)
VALUES
    ('2026-06-29 21:00:00', 'before-window', '', 'board-before', '', '2026-06-29 22:00:00', '2026-06-29 23:00:00', 'Stopped', 0),
    ('2026-06-29 22:30:00', 'ends-at-cutoff', '', 'board-ends', '', '2026-06-29 23:00:00', '2026-06-30 00:00:00', 'Stopped', 0),
    ('2026-06-29 23:54:59', 'crosses-cutoff', '', 'board-crosses', '', '2026-06-29 23:55:00', '2026-06-30 00:05:00', 'Stopped', 0),
    ('2026-06-30 00:00:00', 'starts-at-cutoff', '', 'board-starts', '', '2026-06-30 00:00:00', '2026-06-30 01:00:00', 'Stopped', 0),
    ('2026-07-02 14:00:00', 'periodic-instance', 'old-series', 'original-board-a', '', '2026-12-01 10:00:00', '2026-12-01 11:00:00', 'Stopped', 0),
    ('2026-08-10 04:00:00', 'prebound-instance', 'prebound-series', 'original-board-b', 'fixture-existing-profile',
     '2026-12-01 12:00:00', '2026-12-01 13:00:00', 'Stopped', 0),
    ('2026-12-01 14:00:00', 'deleted-in-window', '', 'board-deleted', '', '2026-12-02 10:00:00', '2026-12-02 11:00:00', 'Stopped', 1),
    ('2026-06-29 23:59:59.999', 'created-too-early', '', 'board-early', '',
     '2026-12-28 10:00:00', '2026-12-28 11:00:00', 'Stopped', 0),
    ('2026-12-30 00:00:00', 'created-at-snapshot', '', 'board-later', '',
     '2027-01-02 09:00:00', '2027-01-02 10:00:00', 'Idle', 0),
    ('2026-12-29 23:59:59.999', 'future-appointment', 'old-series', 'board-future', '', '2026-12-30 00:00:00', '2026-12-30 01:00:00', 'Idle', 0);

INSERT INTO users (version, user_uuid, user_name, user_password, avatar_url, is_delete) VALUES
    (1, 'teacher', 'Fixture teacher', '', '', 0),
    (1, 'member', 'Fixture member', '', '', 0),
    (1, 'removed-member', 'Fixture removed member', '', '', 0),
    (1, 'outsider', 'Fixture outsider', '', '', 0);

-- A fixed UTC snapshot lets the test exercise both millisecond boundaries.
-- Keep future bookings created within the window, regardless of the lesson date.
SET @as_of = CAST('2026-12-30 00:00:00' AS DATETIME(3));
SET @cutoff = DATE_SUB(@as_of, INTERVAL 6 MONTH);
INSERT INTO rooms
    (created_at, version, room_uuid, periodic_uuid, owner_uuid, title, room_type, room_status, begin_time,
     end_time, region, whiteboard_room_uuid, rtc_channel_name, classroom_resource_profile_key,
     resource_binding_source, resource_bound_at, is_delete, has_record)
SELECT created_at, 1, room_uuid, periodic_uuid, 'teacher', room_uuid, 'OneToOne', room_status, begin_time,
    end_time, 'cn-hz', whiteboard_room_uuid,
    IF(room_uuid = 'periodic-instance', 'current-fixture-channel', room_uuid),
    bound_profile_key, IF(bound_profile_key = '', 'migration_backfill', 'periodic_inherited'),
    begin_time, is_delete, room_uuid = 'periodic-instance'
FROM qa_source_rooms
WHERE created_at >= @cutoff AND created_at < @as_of;

INSERT INTO room_periodic_configs
    (created_at, version, periodic_uuid, owner_uuid, title, room_origin_begin_time,
     room_origin_end_time, weeks, rate, end_time, room_type, periodic_status, region,
     classroom_resource_profile_key, resource_binding_source, resource_bound_at)
SELECT '2026-04-01', 1, source.periodic_uuid, 'teacher', 'Fixture series', '2026-04-01 10:00:00',
    '2026-04-01 11:00:00', '1', 1, '2027-02-01', 'OneToOne', 'Started', 'cn-hz',
    source.bound_profile_key, IF(source.bound_profile_key = '', 'migration_backfill', 'user_assignment'),
    '2026-04-01'
FROM (
    SELECT 'old-series' AS periodic_uuid, '' AS bound_profile_key
    UNION ALL SELECT 'prebound-series', 'fixture-existing-profile'
) AS source
WHERE EXISTS (SELECT 1 FROM rooms WHERE rooms.periodic_uuid = source.periodic_uuid);
INSERT INTO room_periodic (version, periodic_uuid, fake_room_uuid, begin_time, end_time, room_status)
SELECT 1, periodic_uuid, room_uuid, begin_time, end_time, room_status
FROM rooms WHERE periodic_uuid <> '';
INSERT INTO room_periodic_users (version, periodic_uuid, user_uuid)
SELECT 1, periodic_uuid, 'member' FROM room_periodic_configs;

-- Keep occurrence membership as a separate source fact. Membership in the
-- parent series alone must not give access to every occurrence.
CREATE TEMPORARY TABLE qa_source_members LIKE room_users;
INSERT INTO qa_source_members (version, room_uuid, user_uuid, rtc_uid, is_delete) VALUES
    (1, 'future-appointment', 'member', '104', 0),
    (1, 'future-appointment', 'removed-member', '105', 1),
    (1, 'created-too-early', 'member', '106', 0),
    (1, 'periodic-instance', 'member', '101', 0),
    (1, 'periodic-instance', 'removed-member', '102', 1),
    (1, 'deleted-in-window', 'member', '103', 0);
INSERT INTO room_users (version, room_uuid, user_uuid, rtc_uid, is_delete)
SELECT m.version, m.room_uuid, m.user_uuid, m.rtc_uid, m.is_delete
FROM qa_source_members m JOIN rooms r ON r.room_uuid = m.room_uuid;
INSERT INTO room_records
    (version, room_uuid, begin_time, end_time, agora_sid, recording_channel_name,
     classroom_resource_profile_key, agora_resource_id, recording_status,
     recording_storage_bucket, recording_storage_prefix)
SELECT 1, room_uuid, begin_time, end_time, 'fixture-sid', 'original-fixture-channel',
    '', 'FixtureResourceId', 'legacy', 'fixture-bucket', 'fixtures/original'
FROM rooms WHERE room_uuid = 'periodic-instance';
"""

PERIODIC_BINDINGS = """
    SELECT GROUP_CONCAT(CONCAT_WS(':', r.room_uuid, p.fake_room_uuid, c.periodic_uuid,
        r.whiteboard_room_uuid, r.classroom_resource_profile_key, c.classroom_resource_profile_key)
        ORDER BY r.room_uuid SEPARATOR ',')
    FROM rooms r
    JOIN room_periodic p ON p.fake_room_uuid = r.room_uuid AND p.periodic_uuid = r.periodic_uuid
    JOIN room_periodic_configs c ON c.periodic_uuid = p.periodic_uuid
"""
EXPECTED_PERIODIC_BINDINGS = (
    "future-appointment:future-appointment:old-series:board-future:fixture-legacy-profile:fixture-legacy-profile,"
    "periodic-instance:periodic-instance:old-series:original-board-a:fixture-legacy-profile:fixture-legacy-profile,"
    "prebound-instance:prebound-instance:prebound-series:original-board-b:fixture-existing-profile:fixture-existing-profile"
)

EXPECTED = (
    ("created-at window includes both the first instant and a future appointment", """
        SELECT GROUP_CONCAT(room_uuid ORDER BY room_uuid SEPARATOR ',') FROM rooms
    """, "deleted-in-window,future-appointment,periodic-instance,prebound-instance,starts-at-cutoff"),
    ("exclude older bookings even when their classes overlap or start inside the window", """
        SELECT COUNT(*) FROM rooms
        WHERE room_uuid IN ('before-window', 'ends-at-cutoff', 'crosses-cutoff', 'created-too-early', 'created-at-snapshot')
    """, "0"),
    ("retain exact creation timestamps and the pending appointment for its series member", """
        SELECT COUNT(*) FROM rooms r
        JOIN room_periodic p ON p.fake_room_uuid = r.room_uuid AND p.periodic_uuid = r.periodic_uuid
        JOIN room_periodic_users m ON m.periodic_uuid = p.periodic_uuid
        WHERE r.room_uuid = 'future-appointment' AND r.created_at = '2026-12-29 23:59:59.999'
          AND p.begin_time = '2026-12-30 00:00:00' AND p.room_status = 'Idle'
          AND p.is_delete = 0 AND m.user_uuid = 'member' AND m.is_delete = 0
    """, "1"),
    ("only retained rooms get their original occurrence members and removal flags", """
        SELECT GROUP_CONCAT(CONCAT(room_uuid, ':', user_uuid, ':', rtc_uid, ':', is_delete)
            ORDER BY user_uuid SEPARATOR ',')
        FROM room_users WHERE room_uuid IN ('future-appointment','created-too-early')
    """, "future-appointment:member:104:0,future-appointment:removed-member:105:1"),
    ("older series, instance, teacher and member still join", """
        SELECT COUNT(*) FROM rooms r
        JOIN room_periodic p ON p.fake_room_uuid = r.room_uuid AND p.periodic_uuid = r.periodic_uuid
        JOIN room_periodic_configs c ON c.periodic_uuid = p.periodic_uuid
        JOIN room_periodic_users m ON m.periodic_uuid = c.periodic_uuid
        JOIN users tutor ON tutor.user_uuid = c.owner_uuid AND tutor.user_uuid = r.owner_uuid
        JOIN users member ON member.user_uuid = m.user_uuid
        WHERE c.created_at < '2026-06-30' AND r.room_uuid = 'periodic-instance'
          AND r.classroom_resource_profile_key = c.classroom_resource_profile_key
    """, "1"),
    ("historical recording keeps the profile, storage reference and original channel", """
        SELECT COUNT(*) FROM room_records rec
        JOIN rooms r ON r.room_uuid = rec.room_uuid
        WHERE rec.room_uuid = 'periodic-instance'
          AND rec.classroom_resource_profile_key = 'fixture-legacy-profile'
          AND r.classroom_resource_profile_key = rec.classroom_resource_profile_key
          AND rec.recording_channel_name = 'original-fixture-channel'
          AND r.rtc_channel_name = 'current-fixture-channel'
          AND rec.agora_sid = 'fixture-sid' AND rec.agora_resource_id = 'FixtureResourceId'
          AND rec.recording_storage_bucket = 'fixture-bucket'
          AND rec.recording_storage_prefix = 'fixtures/original'
    """, "1"),
    ("history session backfill is scoped and retry-safe", """
        SELECT GROUP_CONCAT(CONCAT(r.room_uuid, ':', s.user_uuid, ':', s.status, ':', s.source)
            ORDER BY s.id SEPARATOR ',') FROM room_user_sessions s
        JOIN rooms r ON r.room_uuid = s.room_uuid
    """, "periodic-instance:member:left:legacy_room_user_backfill"),
    ("the deleted classroom remains a tombstone", """
        SELECT is_delete FROM rooms WHERE room_uuid = 'deleted-in-window'
    """, "1"),
    ("room, periodic and whiteboard IDs keep both historical profile bindings",
     PERIODIC_BINDINGS, EXPECTED_PERIODIC_BINDINGS),
)


def check_entrypoints(workdir, env):
    socket = workdir / "redis.sock"
    process = subprocess.Popen([
        "redis-server", "--port", "0", "--unixsocket", str(socket),
        "--dir", str(workdir), "--appendonly", "no", "--save", "",
    ], stdout=subprocess.DEVNULL, env=env)
    try:
        for _ in range(60):
            if socket.exists():
                break
            time.sleep(0.05)
        else:
            raise RuntimeError("Redis socket not ready")
        subprocess.run(["node", str(MIGRATIONS / "check-room-transfer.cjs"), str(workdir)],
                       env={**env, "NODE_PATH": os.environ.get("NODE_PATH", "")},
                       check=True, timeout=60)
    finally:
        process.terminate()
        process.wait(timeout=10)


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument("--entrypoints", action="store_true")
    args = parser.parse_args()
    binaries = {name: shutil.which(name) for name in ("mysqld", "mysql", "mysqladmin")}
    if not all(binaries.values()):
        raise SystemExit("Install MySQL 8.0 and put mysqld, mysql and mysqladmin on PATH.")

    with tempfile.TemporaryDirectory(prefix="flat-history-qa-", dir="/tmp") as work:
        workdir = Path(work)
        socket = workdir / "server.sock"
        env = {
            "PATH": os.environ.get("PATH", os.defpath),
            "TZ": "UTC",
            "MYSQL_TEST_LOGIN_FILE": str(workdir / "absent-login.cnf"),
        }
        server_options = [
            str(Path(binaries["mysqld"]).resolve()), "--no-defaults",
            f"--datadir={workdir / 'data'}", "--innodb-buffer-pool-size=32M",
        ]
        client_options = ["--no-defaults", "--protocol=socket", f"--socket={socket}", "--user=root"]
        mysql = [binaries["mysql"], *client_options, "--batch", "--skip-column-names"]
        admin = [binaries["mysqladmin"], *client_options]

        def execute(sql, database=True):
            command = [*mysql, DATABASE] if database else mysql
            result = subprocess.run(command, input=sql, text=True, capture_output=True, env=env, timeout=20)
            if result.returncode:
                raise RuntimeError(result.stderr.strip())
            return result.stdout.strip()

        with (workdir / "server.log").open("w+") as log:
            subprocess.run([*server_options, "--initialize-insecure"], env=env,
                           stdout=log, stderr=log, check=True, timeout=90)
            process = subprocess.Popen(
                [*server_options, "--skip-networking", "--mysqlx=OFF", "--skip-log-bin",
                 f"--socket={socket}", f"--pid-file={workdir / 'server.pid'}"],
                env=env, stdout=log, stderr=log,
            )
            try:
                for _ in range(80):
                    if subprocess.run([*admin, "ping"], env=env, capture_output=True, timeout=2).returncode == 0:
                        break
                    if process.poll() is not None:
                        raise RuntimeError("Isolated MySQL exited during startup.")
                    time.sleep(0.2)
                else:
                    raise RuntimeError("Isolated MySQL did not become ready.")

                execute(f"CREATE DATABASE {DATABASE};", database=False)
                execute((MIGRATIONS / "2026-07-29_current-schema/schema.sql").read_text())
                execute(FIXTURE)
                scripts = (
                    ("2026-07-28_classroom-resource-profiles/migration.sql",
                     "SET @legacy_classroom_resource_profile_key = 'fixture-legacy-profile';\n"),
                    ("2026-08-15_room-user-sessions/migration.sql", ""),
                    ("2026-09-12_recording-channel-snapshot/migration.sql", ""),
                )
                for attempt in range(1, 3):
                    for path, prefix in scripts:
                        execute(prefix + (MIGRATIONS / path).read_text())
                    for scenario, query, expected in EXPECTED:
                        actual = execute(query)
                        if actual != expected:
                            raise AssertionError(f"{scenario}: expected {expected!r}, got {actual!r}")
                        print(f"PASS run {attempt}: {scenario}")

                if args.entrypoints:
                    check_entrypoints(workdir, env)

                profile_path, profile_prefix = scripts[0]
                profile_migration = (MIGRATIONS / profile_path).read_text()

                def expect_profile_migration_failure(prefix, failure):
                    try:
                        execute(prefix + profile_migration)
                    except RuntimeError as error:
                        if "Column 'assertion_passed' cannot be null" not in str(error):
                            raise
                    else:
                        raise AssertionError(failure)

                expect_profile_migration_failure(
                    "SET @legacy_classroom_resource_profile_key = 'fixture-new-default';\n",
                    "A new default profile must never overwrite the pinned historical profile.",
                )
                if execute(PERIODIC_BINDINGS) != EXPECTED_PERIODIC_BINDINGS:
                    raise AssertionError("The rejected profile migration changed historical bindings.")
                print("PASS new default cannot replace the pinned profile")

                execute("""
                    INSERT INTO room_records
                        (version, room_uuid, begin_time, end_time, classroom_resource_profile_key)
                    VALUES (1, 'missing-room', '2026-12-01 10:00:00',
                            '2026-12-01 11:00:00', 'fixture-legacy-profile');
                """)
                expect_profile_migration_failure(
                    profile_prefix, "An imported recording without a room must block migration."
                )
                print("PASS orphan recording rejected by the profile migration")
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait(timeout=5)


if __name__ == "__main__":
    run()
