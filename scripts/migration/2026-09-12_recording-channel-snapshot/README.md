# Recording channel snapshot

Apply migration.sql to the Flat Server database before deploying this code. The additive migration is idempotent and preserves all existing rows.

New Agora recordings persist the channel actually supplied to start. Playback uses that immutable channel for the filename and keeps the business room UUID for the upload directory. This covers provider migration and channel rotation without consulting the room's current channel.

Empty legacy values retain the original room UUID filename convention. Already-recorded migrated/rotated channels predating this column require backfill from trusted migration/provider records; do not copy the room's current channel into every historical row. No historical backfill is performed automatically.
