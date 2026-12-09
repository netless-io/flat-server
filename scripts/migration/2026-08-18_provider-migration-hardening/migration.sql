-- Expand phase for crash-safe provider migration.
--
-- rtc_channel_name deliberately remains nullable in this phase. That keeps
-- the DDL compatible with old Flat Server writers during a rolling deploy;
-- the contract migration may run only after every writer has been upgraded.
-- Re-running this file also backfills rows written by an old replica during
-- the mixed-version window.
SET @ddl = IF(
  EXISTS(
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'classroom_resource_binding_migrations'
       AND column_name = 'source_preexisting_rule_ids'
  ),
  'DO 0',
  'ALTER TABLE `classroom_resource_binding_migrations` ADD COLUMN `source_preexisting_rule_ids` TEXT NULL AFTER `status`'
);
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @ddl = IF(
  EXISTS(
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'classroom_resource_binding_migrations'
       AND column_name = 'source_disconnect_rule_ids'
  ),
  'DO 0',
  'ALTER TABLE `classroom_resource_binding_migrations` ADD COLUMN `source_disconnect_rule_ids` TEXT NULL AFTER `source_preexisting_rule_ids`'
);
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @ddl = IF(
  EXISTS(
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'classroom_resource_binding_migrations'
       AND column_name = 'target_rtc_channel_name'
  ),
  'DO 0',
  'ALTER TABLE `classroom_resource_binding_migrations` ADD COLUMN `target_rtc_channel_name` VARCHAR(64) NULL AFTER `target_profile_key`'
);
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

SET @ddl = IF(
  EXISTS(
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'rooms'
       AND column_name = 'rtc_channel_name'
  ),
  'DO 0',
  'ALTER TABLE `rooms` ADD COLUMN `rtc_channel_name` VARCHAR(64) NULL AFTER `whiteboard_room_uuid`'
);
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;

UPDATE `rooms`
   SET `rtc_channel_name` = `room_uuid`
 WHERE `rtc_channel_name` IS NULL OR TRIM(`rtc_channel_name`) = '';

SET @ddl = IF(
  EXISTS(
    SELECT 1 FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = 'rooms'
       AND index_name = 'rooms_rtc_channel_name_uindex'
  ),
  'DO 0',
  'ALTER TABLE `rooms` ADD UNIQUE KEY `rooms_rtc_channel_name_uindex` (`rtc_channel_name`)'
);
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;
