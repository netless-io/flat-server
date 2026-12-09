SET @ddl = IF(
  EXISTS(
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE()
      AND table_name = 'room_records'
      AND column_name = 'recording_channel_name'
  ),
  'DO 0',
  'ALTER TABLE `room_records` ADD COLUMN `recording_channel_name` VARCHAR(64) NOT NULL DEFAULT '''' AFTER `agora_sid`'
);
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;
