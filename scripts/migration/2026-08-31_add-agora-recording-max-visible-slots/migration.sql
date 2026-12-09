SET @ddl = IF(
  EXISTS(
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE()
      AND table_name = 'room_records'
      AND column_name = 'max_visible_slots'
  ),
  'DO 0',
  'ALTER TABLE `room_records` ADD COLUMN `max_visible_slots` SMALLINT NULL AFTER `agora_resource_id`'
);
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;
