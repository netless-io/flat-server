import { DataSource, EntityManager } from "typeorm";
import { ClassroomResourceProfile, getClassroomResourceProfile } from "./Registry";
import {
    AgoraChannelControlOptions,
    confirmAgoraRoomEmpty,
    disconnectAgoraChannel,
    disconnectRTCSourceChannel,
    isAgoraRoomJoinBan,
    listAgoraKickingRules,
} from "./AgoraChannelControl";
import { providerMigrationRTCChannelName } from "./RTCChannel";

export type BindingMigrationRequest = {
    operationID: string;
    expectedProfileKey: string;
    targetProfileKey: string;
    reason: string;
    operatorUUID: string;
};

export type BindingMigrationResult = {
    operationID: string;
    roomUUID: string;
    sourceProfileKey: string;
    targetProfileKey: string;
    status: "completed";
    duplicate: boolean;
    migratedAt: Date;
    rtcChannelName: string;
};

export type BindingMigrationDependencies = {
    disconnectSource?: (
        profile: Parameters<typeof disconnectRTCSourceChannel>[0],
        roomUUID: string,
    ) => Promise<unknown>;
    agoraOptions?: AgoraChannelControlOptions;
};

type RoomBindingRow = {
    roomUUID: string;
    profileKey: string;
    bindingSource: string;
    rtcChannelName: string;
};

type MigrationRow = {
    operationID: string;
    roomUUID: string;
    sourceProfileKey: string;
    targetProfileKey: string;
    targetRTCChannelName: string | null;
    reason: string;
    operatorUUID: string;
    status: "switching" | "completed" | "rolled_back";
    migratedAt: Date;
    sourcePreexistingRuleIDs: string | null;
    sourceDisconnectRuleIDs: string | null;
};

function required(value: string, field: string): string {
    const normalized = String(value || "").trim();
    if (!normalized) {
        throw new Error(`${field} is required`);
    }
    return normalized;
}

async function existingMigration(
    manager: EntityManager,
    operationID: string,
): Promise<MigrationRow | undefined> {
    const rows = (await manager.query(
        `SELECT operation_id AS operationID, room_uuid AS roomUUID,
                source_profile_key AS sourceProfileKey,
                target_profile_key AS targetProfileKey,
                target_rtc_channel_name AS targetRTCChannelName, reason,
                operator_uuid AS operatorUUID, status,
                migrated_at AS migratedAt,
                source_preexisting_rule_ids AS sourcePreexistingRuleIDs,
                source_disconnect_rule_ids AS sourceDisconnectRuleIDs
           FROM classroom_resource_binding_migrations
          WHERE operation_id = ?
          LIMIT 1
          FOR UPDATE`,
        [operationID],
    )) as MigrationRow[];
    return rows[0];
}

function completedMigrationResult(
    migration: MigrationRow,
    roomUUID: string,
    operationID: string,
): BindingMigrationResult {
    return {
        operationID: migration.operationID,
        roomUUID: migration.roomUUID,
        sourceProfileKey: migration.sourceProfileKey,
        targetProfileKey: migration.targetProfileKey,
        status: "completed",
        duplicate: true,
        migratedAt: migration.migratedAt,
        rtcChannelName:
            migration.targetRTCChannelName ||
            providerMigrationRTCChannelName(roomUUID, operationID),
    };
}

// migrateRoomBinding is deliberately internal-only. Provider changes are a
// control-plane operation, never an implicit join-time fallback.
export async function migrateRoomBinding(
    dataSource: DataSource,
    roomUUIDValue: string,
    request: BindingMigrationRequest,
    dependencies: BindingMigrationDependencies = {},
): Promise<BindingMigrationResult> {
    const roomUUID = required(roomUUIDValue, "roomUUID");
    const operationID = required(request.operationID, "operationID");
    const expectedProfileKey = required(request.expectedProfileKey, "expectedProfileKey");
    const targetProfileKey = required(request.targetProfileKey, "targetProfileKey");
    const reason = required(request.reason, "reason");
    const operatorUUID = required(request.operatorUUID, "operatorUUID");
    const sourceProfile = getClassroomResourceProfile(expectedProfileKey);
    getClassroomResourceProfile(targetProfileKey);
    const targetRTCChannelName = providerMigrationRTCChannelName(roomUUID, operationID);
    if (expectedProfileKey === targetProfileKey) {
        throw new Error("target profile must differ from the current profile");
    }

    const preflight = await dataSource.transaction(async manager => {
        const existing = await existingMigration(manager, operationID);
        if (existing) {
            if (
                existing.roomUUID !== roomUUID ||
                existing.sourceProfileKey !== expectedProfileKey ||
                existing.targetProfileKey !== targetProfileKey ||
                (existing.targetRTCChannelName != null &&
                    existing.targetRTCChannelName !== targetRTCChannelName) ||
                existing.reason !== reason ||
                existing.operatorUUID !== operatorUUID
            ) {
                throw new Error("migration operationID was already used with different parameters");
            }
            if (existing.status === "completed") {
                return {
                    duplicate: completedMigrationResult(existing, roomUUID, operationID),
                    sourceRTCChannelName: "",
                };
            }
            if (existing.status === "rolled_back") {
                throw new Error("migration operation was already rolled back");
            }
        }

        const competing = (await manager.query(
            `SELECT operation_id AS operationID
               FROM classroom_resource_binding_migrations
              WHERE room_uuid = ? AND status = 'switching' AND operation_id <> ?
              LIMIT 1
              FOR UPDATE`,
            [roomUUID, operationID],
        )) as Array<{ operationID: string }>;
        if (competing.length > 0) {
            throw new Error("another provider migration is already switching this room");
        }

        const rooms = (await manager.query(
            `SELECT room_uuid AS roomUUID,
                    classroom_resource_profile_key AS profileKey,
                    resource_binding_source AS bindingSource,
                    rtc_channel_name AS rtcChannelName
               FROM rooms
              WHERE room_uuid = ? AND is_delete = 0
              FOR UPDATE`,
            [roomUUID],
        )) as RoomBindingRow[];
        const room = rooms[0];
        if (!room) {
            throw new Error("room binding not found");
        }
        if (room.profileKey !== expectedProfileKey) {
            throw new Error(
                `room profile changed: current=${room.profileKey} expected=${expectedProfileKey}`,
            );
        }

        const activeRecordings = (await manager.query(
            `SELECT id
               FROM room_records
              WHERE room_uuid = ? AND is_delete = 0
                AND (
                  (recording_status IN ('started', 'start_unknown', 'recording', 'stop_failed')
                    AND updated_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 25 HOUR))
                  OR (recording_status = 'acquired'
                    AND updated_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 10 MINUTE))
                )
              FOR UPDATE`,
            [roomUUID],
        )) as Array<{ id: number }>;
        if (activeRecordings.length > 0) {
            throw new Error("active recording must be stopped before provider migration");
        }

        if (!existing) {
            const switchingAt = new Date();
            await manager.query(
                `INSERT INTO classroom_resource_binding_migrations
                    (operation_id, room_uuid, source_profile_key, target_profile_key, target_rtc_channel_name,
                     reason, operator_uuid, status, migrated_at, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 'switching', ?, ?)`,
                [
                    operationID,
                    roomUUID,
                    expectedProfileKey,
                    targetProfileKey,
                    targetRTCChannelName,
                    reason,
                    operatorUUID,
                    switchingAt,
                    switchingAt,
                ],
            );
            await manager.query(
                `UPDATE rooms
                    SET resource_binding_source = 'provider_migration_switching',
                        updated_at = ?
                  WHERE room_uuid = ? AND classroom_resource_profile_key = ?`,
                [switchingAt, roomUUID, expectedProfileKey],
            );
        } else {
            if (room.bindingSource !== "provider_migration_switching") {
                throw new Error("migration saga exists without its room admission fence");
            }
            if (existing.targetRTCChannelName == null) {
                await manager.query(
                    `UPDATE classroom_resource_binding_migrations
                        SET target_rtc_channel_name = ?
                      WHERE operation_id = ? AND status = 'switching'
                        AND target_rtc_channel_name IS NULL`,
                    [targetRTCChannelName, operationID],
                );
            }
        }

        return {
            duplicate: undefined,
            sourceRTCChannelName: room.rtcChannelName || roomUUID,
        };
    });
    if (preflight.duplicate) return preflight.duplicate;

    // This call is outside the SQL transaction: the Billing-side switching
    // fence is the admission lock, while this request can safely be retried if
    // the process dies between provider confirmation and the final DB commit.
    if (dependencies.disconnectSource) {
        await dependencies.disconnectSource(sourceProfile, preflight.sourceRTCChannelName);
    } else if (sourceProfile.rtcProvider === "agora") {
        await ensureAgoraSourceBan(
            dataSource,
            operationID,
            sourceProfile,
            preflight.sourceRTCChannelName,
            dependencies.agoraOptions,
        );
    } else {
        await disconnectRTCSourceChannel(sourceProfile, preflight.sourceRTCChannelName);
    }

    return dataSource.transaction(async manager => {
        const duplicate = await existingMigration(manager, operationID);
        if (duplicate) {
            if (
                duplicate.roomUUID !== roomUUID ||
                duplicate.sourceProfileKey !== expectedProfileKey ||
                duplicate.targetProfileKey !== targetProfileKey ||
                (duplicate.targetRTCChannelName != null &&
                    duplicate.targetRTCChannelName !== targetRTCChannelName) ||
                duplicate.reason !== reason ||
                duplicate.operatorUUID !== operatorUUID
            ) {
                throw new Error("migration operationID was already used with different parameters");
            }
            if (duplicate.status === "completed") {
                return completedMigrationResult(duplicate, roomUUID, operationID);
            }
            if (duplicate.status !== "switching") {
                throw new Error(`migration operation is terminal: ${duplicate.status}`);
            }
        } else {
            throw new Error("migration saga disappeared before final commit");
        }

        const rooms = (await manager.query(
            `SELECT room_uuid AS roomUUID,
                    classroom_resource_profile_key AS profileKey,
                    resource_binding_source AS bindingSource,
                    rtc_channel_name AS rtcChannelName
               FROM rooms
              WHERE room_uuid = ? AND is_delete = 0
              FOR UPDATE`,
            [roomUUID],
        )) as RoomBindingRow[];
        const room = rooms[0];
        if (!room) throw new Error("room binding not found");
        if (room.profileKey !== expectedProfileKey) {
            throw new Error(
                `room profile changed: current=${room.profileKey} expected=${expectedProfileKey}`,
            );
        }
        if (room.bindingSource !== "provider_migration_switching") {
            throw new Error("room provider migration admission fence is missing");
        }

        const activeRecordings = (await manager.query(
            `SELECT id
               FROM room_records
              WHERE room_uuid = ? AND is_delete = 0
                AND (
                  (recording_status IN ('started', 'start_unknown', 'recording', 'stop_failed')
                    AND updated_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 25 HOUR))
                  OR (recording_status = 'acquired'
                    AND updated_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 10 MINUTE))
                )
              FOR UPDATE`,
            [roomUUID],
        )) as Array<{ id: number }>;
        if (activeRecordings.length > 0) {
            throw new Error("active recording must be stopped before provider migration");
        }

        const migratedAt = new Date();
        await manager.query(
            `UPDATE rooms
                SET classroom_resource_profile_key = ?,
                    rtc_channel_name = ?,
                    resource_binding_source = 'provider_migration',
                    resource_bound_at = ?,
                    updated_at = ?
              WHERE room_uuid = ? AND classroom_resource_profile_key = ?`,
            [
                targetProfileKey,
                targetRTCChannelName,
                migratedAt,
                migratedAt,
                roomUUID,
                expectedProfileKey,
            ],
        );
        await manager.query(
            `UPDATE classroom_resource_binding_migrations
                SET status = 'completed', migrated_at = ?
              WHERE operation_id = ? AND status = 'switching'`,
            [migratedAt, operationID],
        );
        return {
            operationID,
            roomUUID,
            sourceProfileKey: expectedProfileKey,
            targetProfileKey,
            status: "completed",
            duplicate: false,
            migratedAt,
            rtcChannelName: targetRTCChannelName,
        };
    });
}

async function ensureAgoraSourceBan(
    dataSource: DataSource,
    operationID: string,
    profile: ClassroomResourceProfile,
    roomUUID: string,
    options: AgoraChannelControlOptions | undefined,
): Promise<void> {
    let migration = await loadMigration(dataSource, operationID);
    if (migration.sourcePreexistingRuleIDs == null) {
        const existingRules = (await listAgoraKickingRules(profile, options)).filter(rule =>
            isAgoraRoomJoinBan(rule, profile, roomUUID),
        );
        await dataSource.transaction(async manager => {
            const current = await existingMigration(manager, operationID);
            if (!current || current.status !== "switching") {
                throw new Error("migration is no longer switching while snapshotting Agora rules");
            }
            if (current.sourcePreexistingRuleIDs == null) {
                await manager.query(
                    `UPDATE classroom_resource_binding_migrations
                        SET source_preexisting_rule_ids = ?
                      WHERE operation_id = ? AND status = 'switching'
                        AND source_preexisting_rule_ids IS NULL`,
                    [JSON.stringify(existingRules.map(rule => rule.id)), operationID],
                );
            }
        });
        migration = await loadMigration(dataSource, operationID);
    }

    const preexisting = new Set(parseRuleIDs(migration.sourcePreexistingRuleIDs));
    let owned = parseRuleIDs(migration.sourceDisconnectRuleIDs);
    if (owned.length === 0) {
        const discovered = (await listAgoraKickingRules(profile, options))
            .filter(
                rule => isAgoraRoomJoinBan(rule, profile, roomUUID) && !preexisting.has(rule.id),
            )
            .map(rule => rule.id);
        if (discovered.length > 0) {
            owned = await mergeDisconnectRuleIDs(dataSource, operationID, discovered);
            await confirmAgoraRoomEmpty(profile, roomUUID, options);
        } else {
            const ruleID = await disconnectAgoraChannel(profile, roomUUID, options);
            owned = await mergeDisconnectRuleIDs(dataSource, operationID, [ruleID]);
        }
    } else {
        await confirmAgoraRoomEmpty(profile, roomUUID, options);
    }

    // Recover duplicate rules created when a previous POST succeeded but its
    // response/persistence was lost. Persist every owned ID for retry/audit;
    // old-channel bans intentionally remain until all old tokens expire.
    const recovered = (await listAgoraKickingRules(profile, options))
        .filter(rule => isAgoraRoomJoinBan(rule, profile, roomUUID) && !preexisting.has(rule.id))
        .map(rule => rule.id);
    if (recovered.length > 0) {
        await mergeDisconnectRuleIDs(dataSource, operationID, [...owned, ...recovered]);
    }
}

async function loadMigration(dataSource: DataSource, operationID: string): Promise<MigrationRow> {
    const migration = await dataSource.transaction(manager =>
        existingMigration(manager, operationID),
    );
    if (!migration) throw new Error("provider migration saga not found");
    return migration;
}

async function mergeDisconnectRuleIDs(
    dataSource: DataSource,
    operationID: string,
    ruleIDs: number[],
): Promise<number[]> {
    return dataSource.transaction(async manager => {
        const migration = await existingMigration(manager, operationID);
        if (!migration || migration.status !== "switching") {
            throw new Error("migration is no longer switching while persisting Agora rule IDs");
        }
        const merged = [
            ...new Set([
                ...parseRuleIDs(migration.sourceDisconnectRuleIDs),
                ...ruleIDs.filter(ruleID => Number.isSafeInteger(ruleID) && ruleID > 0),
            ]),
        ].sort((a, b) => a - b);
        await manager.query(
            `UPDATE classroom_resource_binding_migrations
                SET source_disconnect_rule_ids = ?
              WHERE operation_id = ? AND status = 'switching'`,
            [JSON.stringify(merged), operationID],
        );
        return merged;
    });
}

function parseRuleIDs(value: string | null | undefined): number[] {
    if (!value) return [];
    try {
        const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
        return Array.isArray(parsed)
            ? parsed.map(Number).filter(item => Number.isSafeInteger(item) && item > 0)
            : [];
    } catch {
        return [];
    }
}
