import { Repository } from "typeorm";
import { RoomRecordModel } from "../model/room/RoomRecord";
import { RoomModel } from "../model/room/Room";
import { RoomStatus } from "../model/room/Constants";
import { isLegacyRecordingReady, LegacyRecordingReadinessFact } from "./legacyRecordingReadiness";

export interface LegacyRecordingStatusRow extends LegacyRecordingReadinessFact {
    roomUUID: string;
    profileKey: string;
}

// Keep SQL limited to room scope and deletion. Readiness belongs to the Agora
// adapter below, shared with replay details; do not pre-filter by Egress-like
// lifecycle statuses here. Legacy room-end may leave status = recording.
export function legacyRecordingStatusQuery(
    repository: Repository<RoomRecordModel>,
    roomUUIDs: string[],
) {
    return repository
        .createQueryBuilder("recording")
        .innerJoin(RoomModel, "room", "room.room_uuid = recording.room_uuid")
        .select("recording.room_uuid", "roomUUID")
        .addSelect("recording.agora_sid", "sid")
        .addSelect("recording.recording_status", "status")
        .addSelect("recording.classroom_resource_profile_key", "profileKey")
        .addSelect("recording.begin_time", "beginTime")
        .addSelect("recording.end_time", "endTime")
        .where("recording.room_uuid IN (:...roomUUIDs)", { roomUUIDs })
        .andWhere("recording.is_delete = false")
        .andWhere("room.is_delete = false")
        .andWhere("room.room_status = :roomStatus", { roomStatus: RoomStatus.Stopped })
        .orderBy("recording.id", "DESC");
}

export function legacyRecordingStatuses(
    roomUUIDs: string[],
    rows: LegacyRecordingStatusRow[],
    recordingProvider: (profileKey: string) => string,
): Record<string, boolean> {
    const statuses = Object.fromEntries(roomUUIDs.map(roomUUID => [roomUUID, false]));
    for (const row of rows) {
        if (
            Object.prototype.hasOwnProperty.call(statuses, row.roomUUID) &&
            recordingProvider(row.profileKey) === "agora" &&
            isLegacyRecordingReady(row)
        ) {
            statuses[row.roomUUID] = true;
        }
    }
    return statuses;
}
