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

# 历史迁移说明

全新空库直接使用上述最终 schema。旧数据演练先把经授权、脱敏的旧库结构和样本恢复到隔离目标，再按阶段执行显式绑定和完整性校验。按实际历史资源归属核对绑定。旧录制的原始频道仅从可核验的历史记录取得。
