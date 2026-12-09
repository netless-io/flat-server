import { Status } from "../../../../constants/Project";
import { FastifySchema, Response, ResponseError } from "../../../../types/Server";
import { getRTCToken } from "../../../utils/AgoraToken";
import { ErrorCode } from "../../../../ErrorCode";
import { RoomDAO, RoomUserDAO } from "../../../../dao";
import { AbstractController } from "../../../../abstract/controller";
import { Controller } from "../../../../decorator/Controller";
import { getClassroomResourceProfile } from "../../../../classroomResource/Registry";
import { isStableRTCTokenBinding } from "../../../../classroomResource/RTCChannel";

@Controller<RequestType, ResponseType>({
    method: "post",
    path: "agora/token/generate/rtc",
    auth: true,
})
export class GenerateRTC extends AbstractController<RequestType, ResponseType> {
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
        const { roomUUID } = this.body;

        const roomUserInfo = await RoomUserDAO().findOne(["rtc_uid"], {
            room_uuid: roomUUID,
            user_uuid: this.userUUID,
        });

        if (roomUserInfo === undefined) {
            return {
                status: Status.Failed,
                code: ErrorCode.RoomNotFound,
            };
        }

        const room = await RoomDAO().findOne(
            ["classroom_resource_profile_key", "resource_binding_source", "rtc_channel_name"],
            {
                room_uuid: roomUUID,
            },
        );
        if (!room) {
            return { status: Status.Failed, code: ErrorCode.RoomNotFound };
        }
        if (!isStableRTCTokenBinding(room, room, roomUUID)) {
            return { status: Status.Failed, code: ErrorCode.ServerFail };
        }
        const rtcChannelName = room.rtc_channel_name || roomUUID;
        const token = await getRTCToken(
            rtcChannelName,
            Number(roomUserInfo.rtc_uid),
            getClassroomResourceProfile(room.classroom_resource_profile_key),
        );

        // Do not release a token minted across the migration-fence race.
        const authoritative = await RoomDAO().findOne(
            ["classroom_resource_profile_key", "resource_binding_source", "rtc_channel_name"],
            { room_uuid: roomUUID },
        );
        if (!authoritative || !isStableRTCTokenBinding(room, authoritative, roomUUID)) {
            return { status: Status.Failed, code: ErrorCode.ServerFail };
        }

        return {
            status: Status.Success,
            data: {
                token,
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
    token: string;
}
