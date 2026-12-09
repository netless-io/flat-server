import cryptoRandomString from "crypto-random-string";
import { v4 as uuidv4 } from "uuid";
import { Status } from "../../../../constants/Project";
import { createWhiteboardRoomToken } from "../../../../utils/NetlessToken";
import { RoomStatus } from "../../../../model/room/Constants";
import { ResponseType } from "./Type";
import { getRTCToken, getRTMToken } from "../../../utils/AgoraToken";
import { ErrorCode } from "../../../../ErrorCode";
import { Response } from "../../../../types/Server";
import { RoomDAO, RoomUserDAO, RoomUserSessionDAO, UserDAO } from "../../../../dao";
import { RoomUserSessionStatus } from "../../../../model/room/RoomUserSession";
import { showGuide } from "./Utils";
import { AGORA_SHARE_SCREEN_UID } from "../../../../constants/Agora";
import { Server } from "../../../../constants/Config";
import {
    getClassroomResourceProfile,
    getClassroomResourcePublicConfig,
} from "../../../../classroomResource/Registry";

export const joinOrdinary = async (
    roomUUID: string,
    userUUID: string,
): Promise<Response<ResponseType>> => {
    const roomInfo = await RoomDAO().findOne(
        [
            "title",
            "room_status",
            "whiteboard_room_uuid",
            "periodic_uuid",
            "room_type",
            "owner_uuid",
            "region",
            "begin_time",
            "classroom_resource_profile_key",
            "resource_binding_source",
            "rtc_channel_name",
        ],
        {
            room_uuid: roomUUID,
        },
    );

    if (roomInfo === undefined) {
        return {
            status: Status.Failed,
            code: ErrorCode.RoomNotFound,
        };
    }

    if (roomInfo.room_status === RoomStatus.Stopped) {
        return {
            status: Status.Failed,
            code: ErrorCode.RoomIsEnded,
        };
    }

    if (roomInfo.resource_binding_source === "provider_migration_switching") {
        return {
            status: Status.Failed,
            code: ErrorCode.ServerFail,
            message: "RTC provider migration is in progress; retry joining shortly",
        };
    }

    const local = await UserDAO().findOne(["id", "user_name", "avatar_url"], {
        user_uuid: userUUID,
    });

    const wasOnList = await RoomUserDAO().findOne(["id"], {
        room_uuid: roomUUID,
        user_uuid: userUUID,
    });

    // Either user is joining a new room or rejoining a (maybe deleted) room.
    await RoomUserDAO().insert(
        {
            room_uuid: roomUUID,
            user_uuid: userUUID,
            rtc_uid: cryptoRandomString({ length: 6, type: "numeric" }),
        },
        {
            orUpdate: {
                is_delete: false,
            },
        },
    );

    if (roomInfo.begin_time.getTime() - Date.now() > Server.joinEarly * 60 * 1000) {
        const ownerInfo = await UserDAO().findOne(["user_name"], {
            user_uuid: roomInfo.owner_uuid,
        });

        return {
            status: Status.Failed,
            code: !local || wasOnList ? ErrorCode.RoomNotBegin : ErrorCode.RoomNotBeginAndAddList,
            message: `room(${roomUUID}) is not ready, it will start at ${roomInfo.begin_time.toISOString()}`,
            detail: {
                title: roomInfo.title,
                beginTime: roomInfo.begin_time.getTime(),
                uuid: roomUUID,
                ownerUUID: roomInfo.owner_uuid,
                ownerName: ownerInfo?.user_name,
            },
        };
    }

    const { whiteboard_room_uuid: whiteboardRoomUUID } = roomInfo;
    const profile = getClassroomResourceProfile(roomInfo.classroom_resource_profile_key);

    const roomUserInfo = await RoomUserDAO().findOne(["rtc_uid"], {
        room_uuid: roomUUID,
        user_uuid: userUUID,
    });

    let rtcUID: string;
    if (roomUserInfo !== undefined) {
        rtcUID = roomUserInfo.rtc_uid;
    } else {
        return {
            status: Status.Failed,
            code: ErrorCode.CurrentProcessFailed,
        };
    }

    const usesAgoraRTC = profile.rtcProvider === "agora";
    const rtcChannelName = roomInfo.rtc_channel_name || roomUUID;

    // Generate every external resource before persisting the admission fact. A failed
    // token/resource request must not make the room appear in the user's history.
    const roomSessionUUID = uuidv4();
    const rtcToken = usesAgoraRTC ? await getRTCToken(rtcChannelName, Number(rtcUID), profile) : "";
    const rtcShareScreenToken = usesAgoraRTC
        ? await getRTCToken(rtcChannelName, AGORA_SHARE_SCREEN_UID, profile)
        : "";
    const rtmToken = await getRTMToken(userUUID, profile);
    const whiteboardRoomToken = createWhiteboardRoomToken(whiteboardRoomUUID, { profile });

    await RoomUserSessionDAO().insert({
        session_uuid: roomSessionUUID,
        room_uuid: roomUUID,
        periodic_uuid: roomInfo.periodic_uuid,
        user_uuid: userUUID,
        status: RoomUserSessionStatus.Admitted,
        source: "live_join",
        admitted_at: new Date(),
    });

    return {
        status: Status.Success,
        data: {
            roomSessionUUID,
            roomType: roomInfo.room_type,
            roomUUID: roomUUID,
            rtcChannelName,
            ownerUUID: roomInfo.owner_uuid,
            whiteboardRoomToken,
            whiteboardRoomUUID: whiteboardRoomUUID,
            rtcUID: Number(rtcUID),
            rtcToken,
            rtcShareScreen: {
                uid: AGORA_SHARE_SCREEN_UID,
                token: rtcShareScreenToken,
            },
            rtmToken,
            region: roomInfo.region,
            showGuide: roomInfo.owner_uuid === userUUID && (await showGuide(userUUID, roomUUID)),
            participant: {
                userUUID,
                name: local?.user_name || userUUID,
                avatarURL: local?.avatar_url || "",
            },
            classroomResource: getClassroomResourcePublicConfig(profile.key),
        },
    };
};
