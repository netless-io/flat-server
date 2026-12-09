import { FastifySchema, Response, ResponseError } from "../../../../types/Server";
import { Region, Status } from "../../../../constants/Project";
import { ErrorCode } from "../../../../ErrorCode";
import { ControllerError } from "../../../../error/ControllerError";
import { RoomDAO, RoomRecordDAO } from "../../../../dao";
import { RoomStatus, RoomType } from "../../../../model/room/Constants";
import { createWhiteboardRoomToken } from "../../../../utils/NetlessToken";
import { getRTMToken } from "../../../utils/AgoraToken";
import { AbstractController } from "../../../../abstract/controller";
import { Controller } from "../../../../decorator/Controller";
import {
    getClassroomResourceProfile,
    getClassroomResourcePublicConfig,
} from "../../../../classroomResource/Registry";
import { ClassroomResources } from "../../../../constants/Config";
import { buildAgoraReplay, ReplaySegmentError } from "../../../../classroomResource/AgoraReplay";
import { getAgoraPlaybackDirectory } from "../../../../classroomResource/AgoraPlaybackSource";

@Controller<RequestType, ResponseType>({
    method: "post",
    path: "room/record/info",
    auth: true,
})
export class RecordInfo extends AbstractController<RequestType, ResponseType> {
    public static readonly schema: FastifySchema<RequestType> = {
        body: {
            type: "object",
            required: ["roomUUID"],
            properties: {
                roomUUID: {
                    type: "string",
                },
            },
        },
    };

    public async execute(): Promise<Response<ResponseType>> {
        if (
            !ClassroomResources.billing_internal_token ||
            this.req.headers["x-internal-token"] !== ClassroomResources.billing_internal_token
        ) {
            throw new ControllerError(ErrorCode.NotPermission);
        }
        const { roomUUID } = this.body;
        const userUUID = this.userUUID;

        const roomInfo = await RoomDAO().findOne(
            [
                "room_status",
                "whiteboard_room_uuid",
                "room_type",
                "title",
                "owner_uuid",
                "region",
                "classroom_resource_profile_key",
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

        if (roomInfo.room_status !== RoomStatus.Stopped) {
            return {
                status: Status.Failed,
                code: ErrorCode.RoomNotIsEnded,
            };
        }

        const profile = getClassroomResourceProfile(roomInfo.classroom_resource_profile_key);
        const allRoomRecordInfo = await RoomRecordDAO().find(
            [
                "begin_time",
                "end_time",
                "agora_sid",
                "recording_channel_name",
                "recording_status",
                "max_visible_slots",
                "recording_storage_prefix",
                "recording_storage_bucket",
                "classroom_resource_profile_key",
            ],
            { room_uuid: roomUUID, is_delete: false },
        );
        const agoraReplay = buildAgoraReplay(roomUUID, allRoomRecordInfo, recording => {
            const recordingProfile = getClassroomResourceProfile(
                recording.classroom_resource_profile_key,
            );
            if (recordingProfile.recordingProvider !== "agora") {
                return null;
            }
            return getAgoraPlaybackDirectory(
                recordingProfile,
                {
                    bucket: recording.recording_storage_bucket,
                    prefix: recording.recording_storage_prefix,
                },
                recording.recording_status === "legacy",
            );
        });

        const {
            title,
            owner_uuid: ownerUUID,
            room_type: roomType,
            whiteboard_room_uuid: whiteboardRoomUUID,
            region,
        } = roomInfo;
        return {
            status: Status.Success,
            data: {
                title,
                ownerUUID,
                roomType,
                region,
                whiteboardRoomUUID,
                whiteboardRoomToken: createWhiteboardRoomToken(whiteboardRoomUUID, {
                    readonly: true,
                    profile,
                }),
                rtmToken: await getRTMToken(userUUID, profile),
                classroomResource: getClassroomResourcePublicConfig(profile.key),
                ...agoraReplay,
            },
        };
    }

    public errorHandler(error: Error): ResponseError {
        return this.autoHandlerError(error);
    }
}

interface RequestType {
    body: {
        roomUUID: string;
    };
}

interface ResponseType {
    title: string;
    ownerUUID: string;
    roomType: RoomType;
    region: Region;
    whiteboardRoomToken: string;
    whiteboardRoomUUID: string;
    rtmToken: string;
    classroomResource: {
        profileKey: string;
        rtcProvider: "agora" | "openflat_rtc";
        rtmProvider: "agora";
        recordingProvider: "agora" | "openflat_rtc";
        agoraAppID: string;
        rtcAppID: string;
        rtmAppID: string;
        whiteboardAppID: string;
        whiteboardRegion: Region;
    };
    recordingErrors: ReplaySegmentError[];
    recordInfo: Array<{
        beginTime: number;
        endTime: number;
        videoURL: string;
        resourcesURLPrefix: string;
        agoraSID: string;
        recordingID: string;
        recordingProvider: "agora";
        maxVisibleSlots: number | null;
    }>;
}
