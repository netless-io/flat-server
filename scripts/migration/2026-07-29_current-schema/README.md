# Current flat-server schema

`schema.sql` is generated from the current TypeORM entities and includes the
classroom-resource dual-channel fields, recording channel snapshots, indexes,
and confirmation outbox. The generator preserves explicit per-column character
sets and collations, including the case-sensitive recording resource ID.
Because this schema is only for a new empty database, it embeds the RTC channel
expand migration followed immediately by its contract migration. Existing
production databases must instead follow the rolling gates in
[`../2026-08-18_provider-migration-hardening/README.md`](../2026-08-18_provider-migration-hardening/README.md).

Run it only after selecting a newly created, empty flat-server database:

```sql
SOURCE /absolute/path/to/schema.sql;
```

For a historical migration rehearsal, restore the approved, sanitized legacy
schema and data into a separate target before applying the staged migrations.
Raw legacy rows lack the required binding and channel columns in this final
schema. Confirm the historical profile with the source operator before running
the binding migration. There is no implicit legacy profile:

```sql
SET @legacy_classroom_resource_profile_key = '<approved-profile-key>';
SOURCE ../2026-07-28_classroom-resource-profiles/migration.sql;
```

The migration pins that operator decision, refuses a different key on later
runs, and fails unless every room, periodic template/instance, and recording
has a consistent immutable binding. The server repeats the same binding audit
at startup and also rejects keys that are absent from runtime configuration.

Regenerate after changing an entity:

```bash
npx ts-node --transpile-only scripts/migration/generate-current-schema.ts \
  > scripts/migration/2026-07-29_current-schema/schema.sql
```

## Synthetic historical migration rehearsal

With MySQL 8.0 binaries on PATH, run the command from the Flat Server repository.

```bash
python3 scripts/migration/rehearse-historical-room-slice.py
```

The command creates its own temporary MySQL database and connects only over
its private Unix socket. It installs the current schema, loads synthetic
records and runs the existing profile binding, room history and recording
snapshot migrations twice. The assertions check historical window
boundaries, a series template older than the window, participant relations,
deleted-room tombstones and immutable recording references. The profile
migration must reject a recording without a corresponding room. Select rooms by the original `rooms.created_at` value. The rehearsal uses
a UTC snapshot and a half-open window from six calendar months before
the snapshot (inclusive) to the snapshot (exclusive). Keep appointments
created in that window even when the lesson is in the future. Opening a
lesson in that window does not qualify a room created earlier. Retain the
original timestamp, linked series templates, members and recording references
even when the dependencies predate the window.

### Verify restored entry points

Use Node with this checkout's dependencies installed, MySQL 8.0 client tools
including mysqldump, and Redis. Run from the repository root.

```bash
python3 scripts/migration/rehearse-historical-room-slice.py --entrypoints
```

The optional pass uses private Unix sockets and synthetic provider profiles.
It restores a synthetic snapshot to a separate MySQL schema and transfers
the two invitation keys to a second Redis database. It checks both login
methods, rejects wrong passwords and a missing mapping, and calls the
actual list, series-detail and join controllers. JWT signing is a test
boundary. No real credentials, media connections or third-party services
are required.

Preserve both the series membership and original per-occurrence membership
including removal flags. The series-detail endpoint and the periodic tab
query different tables. Validate the list before rejoining, since a join can
create a missing member row. Do not grant membership from the template alone.
After signing back in, enter a still-open room from the list or its
original invitation and compare the canonical UUID with the source room.
The history tab returns stopped rooms. Verify their original whiteboard
and recording references through replay. A stopped room must reject a live
join, and an open room must not be returned as a completed recording.
The synthetic manifest check does not establish that old media is playable.

For a real QA rehearsal, the operator needs an approved export with the old
DDL and masked rows, a snapshot instant and source timestamp convention, and the
historical resource mapping. Record selection by business identifiers and
dependency counts before import, then compare room, recurrence, user and
recording facts after each pass. Confirm that both an authorized viewer and
a viewer without a grant receive the intended result from Billing, and
verify the historical media object with an approved QA reference. A Flat
Server history marker preserves the history list entry. Billing separately
enforces replay access and counts attendance. The synthetic rehearsal
exercises Flat Server database migrations; live Billing, media objects and
actual exports require an integrated QA environment.

# 历史迁移说明

全新空库直接使用上述最终 schema。旧数据演练先把经授权、脱敏的旧库结构和样本恢复到隔离目标，再按阶段执行显式绑定和完整性校验。按实际历史资源归属核对绑定。旧录制的原始频道仅从可核验的历史记录取得。
