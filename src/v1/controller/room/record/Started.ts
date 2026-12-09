import { FastifySchema, Response, ResponseError } from "../../../../types/Server";
import { Status } from "../../../../constants/Project";
import { ErrorCode } from "../../../../ErrorCode";
import { RoomDAO, RoomRecordDAO } from "../../../../dao";
import { roomIsRunning } from "../utils/RoomStatus";
import { Controller } from "../../../../decorator/Controller";
import { assertBillingInternalRequest } from "../../../../classroomResource/BillingInternalRequest";
import { AbstractController } from "../../../../abstract/controller";
import { dataSource } from "../../../../thirdPartyService/TypeORMService";
import {
    RecordingFenceError,
    withRecordingStartFence,
} from "../../../../classroomResource/RecordingFence";

@Controller<RequestType, ResponseType>({
    method: "post",
    path: "room/record/started",
    auth: true,
})
export class RecordStarted extends AbstractController<RequestType, ResponseType> {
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

        try {
            return await withRecordingStartFence(
                dataSource,
                roomUUID,
                userUUID,
                async (manager, room) => {
                    if (!roomIsRunning(room.roomStatus)) {
                        throw new RecordingFenceError("not_running");
                    }
                    const currentTime = new Date();
                    await RoomRecordDAO(manager).insert({
                        room_uuid: roomUUID,
                        begin_time: currentTime,
                        end_time: currentTime,
                        classroom_resource_profile_key: room.profileKey,
                        recording_status: "started",
                    });
                    if (!room.hasRecord) {
                        await RoomDAO(manager).update(
                            { has_record: true },
                            { room_uuid: roomUUID },
                            ["id", "ASC"],
                            1,
                        );
                    }
                    return { status: Status.Success, data: {} };
                },
            );
        } catch (error) {
            if (error instanceof RecordingFenceError) {
                return {
                    status: Status.Failed,
                    code:
                        error.kind === "not_found"
                            ? ErrorCode.RoomNotFound
                            : error.kind === "not_running"
                              ? ErrorCode.RoomNotIsRunning
                              : ErrorCode.ServerFail,
                };
            }
            throw error;
        }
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
