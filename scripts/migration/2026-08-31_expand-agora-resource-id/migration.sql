-- Agora Cloud Recording resource IDs are opaque and can exceed the legacy
-- 128-character projection. Keep equality case-sensitive and preserve the
-- existing lookup index while widening the durable value.
SET @resource_id_length = (
  SELECT character_maximum_length
  FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'room_records'
    AND column_name = 'agora_resource_id'
  LIMIT 1
);

SET @ddl = IF(
  @resource_id_length IS NULL,
  'ALTER TABLE `room_records` ADD COLUMN `agora_resource_id` VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT ''''',
  IF(
    @resource_id_length < 512,
    'ALTER TABLE `room_records` MODIFY COLUMN `agora_resource_id` VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT ''''',
    'DO 0'
  )
);
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;
