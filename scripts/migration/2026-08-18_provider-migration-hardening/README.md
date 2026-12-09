# RTC channel generation migration

`rooms.rtc_channel_name` is a writer-owned generation identifier. Its
constraint must be deployed in two phases on an existing production database.

## Rolling production deployment: expand → server writers → contract

1. Disable provider migrations. Pausing room creation makes the rollout
   simplest; if writes must continue, monitor NULL rows throughout the mixed
   version window.
2. Run `migration.sql` (the **expand** phase). It adds the nullable column,
   backfills existing rooms, and creates the unique index. It is safe to rerun.
3. Roll out the new Flat Server writer to every replica before contract. An old
   replica may still insert NULL during this phase; the new server's startup
   reconciliation repairs NULL/empty rows using the room's provider-specific
   initial channel. Rerun expand as often as needed during the rollout. Do not
   run contract while an old image, worker, queue consumer, or rollback target
   can still insert a room without `rtc_channel_name`.
4. Rerun the expand migration. Verify all of the following gates:

   - every Flat Server writer is the new release;
   - room creation by the new release persists a non-empty channel;
   - `SELECT COUNT(*) FROM rooms WHERE rtc_channel_name IS NULL OR TRIM(rtc_channel_name) = '';`
     returns `0`;
   - `rooms_rtc_channel_name_uindex` exists and is unique.

5. Run `../2026-08-18_rtc-channel-contract/migration.sql`. It repeats the
   backfill, checks the gates that SQL can prove, and changes the column to
   `NOT NULL`.
6. Only after the contract succeeds may provider migrations and room creation
   be re-enabled. Keep an old binary out of the rollback set after this point.

The expand migration and application must be deployed before the contract.
Running the contract first is an availability incident: old replicas will fail
all room inserts because they do not supply the new non-null column.

## Empty database and local setup

There are no old writers on an empty database, so setup tooling may execute the
expand and contract migrations consecutively. The generated current schema and
the Billing empty-target cutover runner intentionally do this.
