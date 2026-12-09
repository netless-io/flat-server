import type { DataSource, EntityManager } from "typeorm";
import { RoomStatus, RoomType } from "../model/room/Constants";

export const ACTIVE_RECORDING_STATUSES = [
    "started",
    "acquired",
    "start_unknown",
    "recording",
    "stop_failed",
] as const;

export type RecordingRoomFact = {
    roomStatus: RoomStatus;
    hasRecord: boolean;
    profileKey: string;
    bindingSource: string;
    rtcChannelName: string | null;
    roomType: RoomType;
};

export class RecordingFenceError extends Error {
    public constructor(
        public readonly kind:
            | "not_found"
            | "not_running"
            | "provider_migration"
            | "provider_mismatch"
            | "already_active",
    ) {
        super(kind);
    }
}

export async function withRecordingRoomLock<T>(
    dataSource: DataSource,
    roomUUID: string,
    ownerUUID: string,
    work: (manager: EntityManager, room: RecordingRoomFact) => Promise<T>,
): Promise<T> {
    return dataSource.transaction(async manager => {
        const rooms = (await manager.query(
            `SELECT room_status AS roomStatus, has_record AS hasRecord,
                    classroom_resource_profile_key AS profileKey,
                    resource_binding_source AS bindingSource,
                    rtc_channel_name AS rtcChannelName,
                    room_type AS roomType
               FROM rooms
              WHERE room_uuid = ? AND owner_uuid = ? AND is_delete = 0
              FOR UPDATE`,
            [roomUUID, ownerUUID],
        )) as RecordingRoomFact[];
        const room = rooms[0];
        if (!room) throw new RecordingFenceError("not_found");
        if (room.bindingSource === "provider_migration_switching") {
            throw new RecordingFenceError("provider_migration");
        }
        return work(manager, room);
    });
}

export async function withRecordingStartFence<T>(
    dataSource: DataSource,
    roomUUID: string,
    ownerUUID: string,
    work: (manager: EntityManager, room: RecordingRoomFact) => Promise<T>,
): Promise<T> {
    return withRecordingRoomLock(dataSource, roomUUID, ownerUUID, async (manager, room) => {
        const rows = (await manager.query(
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
        if (rows.length > 0) {
            throw new RecordingFenceError("already_active");
        }
        return work(manager, room);
    });
}
