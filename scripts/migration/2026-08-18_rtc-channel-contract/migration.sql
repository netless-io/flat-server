-- Contract phase for rooms.rtc_channel_name.
--
-- DO NOT run this file while any old Flat Server writer is live. The old
-- binary does not populate rtc_channel_name and will fail every room INSERT
-- after the column becomes NOT NULL. Run the expand migration again first,
-- prove that all writers use the new schema, and only then run this contract.

UPDATE `rooms`
   SET `rtc_channel_name` = `room_uuid`
 WHERE `rtc_channel_name` IS NULL OR TRIM(`rtc_channel_name`) = '';

DROP PROCEDURE IF EXISTS `openflat_assert_rtc_channel_contract_ready`;
DELIMITER $$
CREATE PROCEDURE `openflat_assert_rtc_channel_contract_ready`()
BEGIN
  IF EXISTS (
    SELECT 1
      FROM `rooms`
     WHERE `rtc_channel_name` IS NULL OR TRIM(`rtc_channel_name`) = ''
     LIMIT 1
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'rtc_channel_name contract blocked: unresolved room channel';
  END IF;

  IF (
    SELECT COUNT(*)
      FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = 'rooms'
       AND index_name = 'rooms_rtc_channel_name_uindex'
       AND non_unique = 0
  ) <> 1 OR NOT EXISTS (
    SELECT 1
      FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = 'rooms'
       AND index_name = 'rooms_rtc_channel_name_uindex'
       AND non_unique = 0
       AND seq_in_index = 1
       AND column_name = 'rtc_channel_name'
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'rtc_channel_name contract blocked: unique index missing';
  END IF;
END$$
DELIMITER ;

CALL `openflat_assert_rtc_channel_contract_ready`();
DROP PROCEDURE IF EXISTS `openflat_assert_rtc_channel_contract_ready`;

SET @ddl = IF(
  EXISTS(
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'rooms'
       AND column_name = 'rtc_channel_name'
       AND is_nullable = 'NO'
  ),
  'DO 0',
  'ALTER TABLE `rooms` MODIFY COLUMN `rtc_channel_name` VARCHAR(64) NOT NULL'
);
PREPARE migration_stmt FROM @ddl;
EXECUTE migration_stmt;
DEALLOCATE PREPARE migration_stmt;
