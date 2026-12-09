import { getRTCToken } from "../../../utils/AgoraToken";
import { ClassroomResourceProfile } from "../../../../classroomResource/Registry";
import { RoomDAO } from "../../../../dao";

export const getCloudRecordData = async <T extends boolean>(
    roomUUID: string,
    hasToken: T,
    profile: ClassroomResourceProfile,
): Promise<T extends true ? CloudRecordDataToken : CloudRecordData> => {
    const room = await RoomDAO().findOne(
        ["classroom_resource_profile_key", "resource_binding_source", "rtc_channel_name"],
        { room_uuid: roomUUID },
    );
    if (
        !room ||
        room.resource_binding_source === "provider_migration_switching" ||
        room.classroom_resource_profile_key !== profile.key
    ) {
        throw new Error("RTC room binding is switching or inconsistent");
    }
    const rtcChannelName = room.rtc_channel_name || roomUUID;
    if (hasToken === true) {
        // @ts-ignore
        return {
            uid: "1",
            cname: rtcChannelName,
            token: await getRTCToken(rtcChannelName, 1, profile),
        };
    }

    // @ts-ignore
    return {
        uid: "1",
        cname: rtcChannelName,
    };
};

interface CloudRecordData {
    uid: "1";
    cname: string;
}

interface CloudRecordDataToken extends CloudRecordData {
    token: string;
}
