import { FastifySchema, Response, ResponseError } from "../../../../types/Server";
import { Status } from "../../../../constants/Project";
import { ErrorCode } from "../../../../ErrorCode";
import { RoomDAO, RoomRecordDAO } from "../../../../dao";
import { roomIsRunning } from "../utils/RoomStatus";
import { Controller } from "../../../../decorator/Controller";
import { assertBillingInternalRequest } from "../../../../classroomResource/BillingInternalRequest";
import { AbstractController } from "../../../../abstract/controller";
import { getClassroomResourceProfile } from "../../../../classroomResource/Registry";
import { isRecordingProvider } from "../../../../classroomResource/RecordingProvider";

@Controller<RequestType, ResponseType>({
    method: "post",
    // Legacy Agora behavior: both routes only refresh the persisted end time.
    // The actual Agora worker stop is handled by room/record/agora/stopped or
    // room/update-status/stopped, exactly as it was before the RTC split.
    path: ["room/record/stopped", "room/record/update-end-time"],
    auth: true,
})
export class RecordStopped extends AbstractController<RequestType, ResponseType> {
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
        assertBillingInternalRequest(this.req);
        const { roomUUID } = this.body;
        const userUUID = this.userUUID;

        const roomInfo = await RoomDAO().findOne(
            ["room_status", "classroom_resource_profile_key"],
            {
                room_uuid: roomUUID,
                owner_uuid: userUUID,
            },
        );

        if (roomInfo === undefined) {
            return {
                status: Status.Failed,
                code: ErrorCode.RoomNotFound,
            };
        }

        if (
            !isRecordingProvider(
                getClassroomResourceProfile(roomInfo.classroom_resource_profile_key),
                "agora",
            )
        ) {
            return { status: Status.Failed, code: ErrorCode.RecordNotFound };
        }

        if (!roomIsRunning(roomInfo.room_status)) {
            return {
                status: Status.Failed,
                code: ErrorCode.RoomNotIsRunning,
            };
        }

        await RoomRecordDAO().update(
            {
                end_time: new Date(),
            },
            {
                room_uuid: roomUUID,
            },
            ["created_at", "DESC"],
            1,
        );

        return {
            status: Status.Success,
            data: {},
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

interface ResponseType {}
