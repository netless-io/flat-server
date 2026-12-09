import { createHash } from "crypto";
import type { DataSource } from "typeorm";
import type { ClassroomResourceProfile } from "./Registry";
import { getClassroomResourceProfile } from "./Registry";

const MAX_RTC_CHANNEL_BYTES = 64;

export function initialRTCChannelName(roomUUID: string, profile: ClassroomResourceProfile): string {
    return checkedRTCChannelName(
        profile.rtcProvider === "openflat_rtc" ? `openflat-${roomUUID}` : roomUUID,
    );
}

export function providerMigrationRTCChannelName(roomUUID: string, operationID: string): string {
    const digest = createHash("sha256")
        .update(`${roomUUID}\u0000${operationID.toLowerCase()}`)
        .digest("hex")
        .slice(0, 20);
    return checkedRTCChannelName(`openflat-m-${roomUUID.slice(0, 32)}-${digest}`);
}

export function effectiveRTCChannelName(
    value: string | null | undefined,
    roomUUID: string,
): string {
    return checkedRTCChannelName(String(value || "").trim() || roomUUID);
}

export type RTCTokenBindingSnapshot = {
    classroom_resource_profile_key: string;
    resource_binding_source: string;
    rtc_channel_name: string | null;
};

export function isStableRTCTokenBinding(
    before: RTCTokenBindingSnapshot,
    after: RTCTokenBindingSnapshot,
    roomUUID: string,
): boolean {
    return (
        before.resource_binding_source !== "provider_migration_switching" &&
        after.resource_binding_source !== "provider_migration_switching" &&
        before.classroom_resource_profile_key === after.classroom_resource_profile_key &&
        effectiveRTCChannelName(before.rtc_channel_name, roomUUID) ===
            effectiveRTCChannelName(after.rtc_channel_name, roomUUID)
    );
}

// SQL can safely backfill legacy rows to room_uuid, preserving every Agora
// channel. The runtime registry supplies the missing provider fact and upgrades
// only legacy OpenFlat RTC rows to their historical openflat-* room name.
export async function reconcileLegacyRTCChannelNames(dataSource: DataSource): Promise<void> {
    const rows = (await dataSource.query(
        `SELECT room_uuid AS roomUUID,
                classroom_resource_profile_key AS profileKey,
                rtc_channel_name AS rtcChannelName
           FROM rooms
          WHERE is_delete = 0
            AND (rtc_channel_name IS NULL
                 OR TRIM(rtc_channel_name) = ''
                 OR rtc_channel_name = room_uuid)`,
    )) as Array<{ roomUUID: string; profileKey: string; rtcChannelName: string | null }>;
    for (const row of rows) {
        const profile = getClassroomResourceProfile(row.profileKey);
        const channelName = initialRTCChannelName(row.roomUUID, profile);
        await dataSource.query(
            `UPDATE rooms SET rtc_channel_name = ?, updated_at = updated_at
              WHERE room_uuid = ?
                AND (rtc_channel_name IS NULL
                     OR TRIM(rtc_channel_name) = ''
                     OR rtc_channel_name = room_uuid)`,
            [channelName, row.roomUUID],
        );
    }
}

function checkedRTCChannelName(value: string): string {
    if (
        !value ||
        Buffer.byteLength(value, "utf8") > MAX_RTC_CHANNEL_BYTES ||
        !/^[0-9A-Za-z!#$%&()+\-:;<=>?@\[\]^_{|}~,.]+$/.test(value)
    ) {
        throw new Error("invalid RTC channel generation");
    }
    return value;
}
