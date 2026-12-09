CREATE TABLE IF NOT EXISTS `room_user_sessions` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  `version` int NOT NULL,
  `session_uuid` varchar(36) NOT NULL,
  `room_uuid` varchar(40) NOT NULL,
  `periodic_uuid` varchar(40) NOT NULL DEFAULT '',
  `user_uuid` varchar(40) NOT NULL,
  `status` enum('admitted','left','failed') NOT NULL DEFAULT 'admitted',
  `source` varchar(32) NOT NULL DEFAULT 'live_join',
  `admitted_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `left_at` datetime(3) DEFAULT NULL,
  `last_seen_at` datetime(3) DEFAULT NULL,
  `is_delete` tinyint NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `room_user_sessions_session_uuid_uindex` (`session_uuid`),
  KEY `room_user_sessions_room_uuid_index` (`room_uuid`),
  KEY `room_user_sessions_periodic_uuid_index` (`periodic_uuid`),
  KEY `room_user_sessions_user_uuid_index` (`user_uuid`),
  KEY `room_user_sessions_status_index` (`status`),
  KEY `room_user_sessions_admitted_at_index` (`admitted_at`),
  KEY `room_user_sessions_is_delete_index` (`is_delete`),
  KEY `room_user_sessions_history_index` (`user_uuid`, `status`, `is_delete`, `room_uuid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Compatibility backfill: preserve the rooms old clients already saw in
-- history. This row is explicitly marked as legacy roster evidence and must
-- never be interpreted as Billing attendance or replay authorization.
INSERT INTO `room_user_sessions` (
  `created_at`, `updated_at`, `version`, `session_uuid`, `room_uuid`,
  `periodic_uuid`, `user_uuid`, `status`, `source`, `admitted_at`, `is_delete`
)
SELECT
  ru.`created_at`, ru.`updated_at`, 1, UUID(), ru.`room_uuid`,
  COALESCE(r.`periodic_uuid`, ''), ru.`user_uuid`, 'left',
  'legacy_room_user_backfill', ru.`created_at`, 0
FROM `room_users` ru
INNER JOIN `rooms` r
  ON r.`room_uuid` COLLATE utf8mb4_unicode_ci = ru.`room_uuid` COLLATE utf8mb4_unicode_ci
LEFT JOIN `room_user_sessions` rus
  ON rus.`room_uuid` = ru.`room_uuid` COLLATE utf8mb4_unicode_ci
 AND rus.`user_uuid` = ru.`user_uuid` COLLATE utf8mb4_unicode_ci
 AND rus.`is_delete` = 0
WHERE ru.`is_delete` = 0
  AND r.`is_delete` = 0
  AND r.`room_status` = 'stopped'
  AND rus.`id` IS NULL;
