import { CloudStorage } from "../../../../constants/Config";
import { Status } from "../../../../constants/Project";
import { RedisKey } from "../../../../utils/Redis";
import RedisService from "../../../../thirdPartyService/RedisService";
import { FastifySchema, Response, ResponseError } from "../../../../types/Server";
import { AbstractController } from "../../../../abstract/controller";
import { Controller } from "../../../../decorator/Controller";
import { cancelCloudStorageUploads } from "../../../../classroomResource/CloudStorageQuotaReservation";

@Controller<RequestType, ResponseType>({
    method: "post",
    path: "cloud-storage/upload/cancel",
    auth: true,
})
export class UploadCancel extends AbstractController<RequestType, ResponseType> {
    public static readonly schema: FastifySchema<RequestType> = {
        body: {
            type: "object",
            required: [],
            properties: {
                fileUUIDs: {
                    type: "array",
                    items: {
                        type: "string",
                        format: "uuid-v4",
                    },
                    nullable: true,
                },
            },
        },
    };

    public async execute(): Promise<Response<ResponseType>> {
        const userUUID = this.userUUID;
        const prefix = RedisKey.cloudStorageFileInfo(userUUID, "");
        const fileUUIDs = this.body.fileUUIDs?.length
            ? this.body.fileUUIDs
            : (await RedisService.scan(prefix + "*", CloudStorage.concurrent + 1)).map(key =>
                  key.slice(prefix.length),
              );
        await cancelCloudStorageUploads(userUUID, fileUUIDs);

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
        fileUUIDs?: string[];
    };
}

interface ResponseType {}
