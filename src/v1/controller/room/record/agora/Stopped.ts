import { FastifySchema, Response, ResponseError } from "../../../../../types/Server";
import { Status } from "../../../../../constants/Project";
import { ErrorCode } from "../../../../../ErrorCode";
import { RoomDAO, RoomRecordDAO } from "../../../../../dao";
import { roomNotRunning } from "../../utils/RoomStatus";
import {
    AgoraCloudRecordParamsType,
    AgoraCloudRecordStoppedResponse as ResponseType,
} from "../../../../utils/request/agora/Types";
import { agoraCloudRecordStoppedRequest } from "../../../../utils/request/agora/Agora";
import { getCloudRecordData } from "../../utils/Agora";
import { AbstractController } from "../../../../../abstract/controller";
import { Controller } from "../../../../../decorator/Controller";
import { timeExceedRedundancyOneMinute } from "../../utils/CheckTime";
import { dataSource } from "../../../../../thirdPartyService/TypeORMService";
import RedisService from "../../../../../thirdPartyService/RedisService";
import { RedisKey } from "../../../../../utils/Redis";
import { assertBillingInternalRequest } from "../../../../../classroomResource/BillingInternalRequest";
import { getClassroomResourceProfile } from "../../../../../classroomResource/Registry";
import { isRecordingProvider } from "../../../../../classroomResource/RecordingProvider";

@Controller<RequestType, ResponseType>({
    method: "post",
    path: "room/record/agora/stopped",
    auth: true,
})
export class RecordAgoraStopped extends AbstractController<RequestType, ResponseType> {
    public static readonly schema: FastifySchema<RequestType> = {
        body: {
            type: "object",
            required: ["roomUUID", "agoraParams"],
            properties: {
                roomUUID: {
                    type: "string",
                },
                agoraParams: {
                    type: "object",
                    required: ["resourceid", "mode", "sid"],
                    properties: {
                        resourceid: {
                            type: "string",
                        },
                        mode: {
                            type: "string",
                        },
                        sid: {
                            type: "string",
                        },
                    },
                },
            },
        },
    };

    public async execute(): Promise<Response<ResponseType>> {
        assertBillingInternalRequest(this.req);
        const { roomUUID, agoraParams } = this.body;
        const userUUID = this.userUUID;

        const roomInfo = await RoomDAO().findOne(
            ["room_status", "updated_at", "classroom_resource_profile_key"],
            { room_uuid: roomUUID, owner_uuid: userUUID },
        );

        if (roomInfo === undefined) {
            return {
                status: Status.Failed,
                code: ErrorCode.RoomNotFound,
            };
        }

        if (
            roomNotRunning(roomInfo.room_status) &&
            timeExceedRedundancyOneMinute(roomInfo.updated_at.valueOf())
        ) {
            return {
                status: Status.Failed,
                code: ErrorCode.RoomNotIsRunning,
            };
        }

        const profile = getClassroomResourceProfile(roomInfo.classroom_resource_profile_key);
        if (!isRecordingProvider(profile, "agora")) {
            return { status: Status.Failed, code: ErrorCode.RecordNotFound };
        }

        let agoraResponse: ResponseType;
        await dataSource.transaction(async t => {
            await RoomRecordDAO(t).update(
                {
                    end_time: new Date(),
                    recording_status: "stopped",
                },
                {
                    agora_sid: agoraParams.sid,
                },
            );

            const { uid, cname } = await getCloudRecordData(roomUUID, false, profile);

            agoraResponse = await agoraCloudRecordStoppedRequest(
                agoraParams,
                { uid, cname, clientRequest: {} },
                profile,
            );
        });

        await RedisService.del(RedisKey.record(roomUUID));

        return {
            status: Status.Success,
            // @ts-ignore
            data: agoraResponse,
        };
    }

    public errorHandler(error: Error): ResponseError {
        return this.autoHandlerError(error);
    }
}

interface RequestType {
    body: {
        roomUUID: string;
        agoraParams: AgoraCloudRecordParamsType;
    };
}
