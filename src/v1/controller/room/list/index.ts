import { FastifySchema, Response, ResponseError } from "../../../../types/Server";
import { In, SelectQueryBuilder } from "typeorm";
import { RoomUserModel } from "../../../../model/room/RoomUser";
import {
    RoomUserSessionModel,
    RoomUserSessionStatus,
} from "../../../../model/room/RoomUserSession";
import { RoomModel } from "../../../../model/room/Room";
import { UserModel } from "../../../../model/user/User";
import { ListType, RoomStatus, RoomType } from "../../../../model/room/Constants";
import { Region, Status } from "../../../../constants/Project";

import { AbstractController } from "../../../../abstract/controller";
import { Controller } from "../../../../decorator/Controller";
import RedisService from "../../../../thirdPartyService/RedisService";
import { RedisKey } from "../../../../utils/Redis";
import { generateAvatar } from "../../../../utils/Avatar";
import { dataSource } from "../../../../thirdPartyService/TypeORMService";
import { UserPmiDAO } from "../../../../dao";

@Controller<RequestType, ResponseType>({
    method: "post",
    path: "room/list/:type",
    auth: true,
})
export class List extends AbstractController<RequestType, ResponseType> {
    public static readonly schema: FastifySchema<RequestType> = {
        querystring: {
            type: "object",
            required: ["page"],
            properties: {
                page: {
                    type: "integer",
                    maximum: 50,
                    minimum: 1,
                },
            },
        },
        params: {
            type: "object",
            required: ["type"],
            properties: {
                type: {
                    type: "string",
                    enum: [ListType.All, ListType.Today, ListType.Periodic, ListType.History],
                },
            },
        },
    };

    public async execute(): Promise<Response<ResponseType>> {
        const rooms = await this.queryRoomsByType();

        const roomUUIDs = rooms.map(roomInfo => {
            return roomInfo.periodicUUID || roomInfo.roomUUID;
        });

        const inviteCodes = await RedisService.mget(roomUUIDs.map(RedisKey.roomInviteCodeReverse));

        const resp: ResponseType = rooms.map((room, index) => {
            return {
                roomUUID: room.roomUUID,
                periodicUUID: room.periodicUUID || null,
                ownerUUID: room.ownerUUID,
                ownerAvatarURL: this.resolveOwnerAvatarURL(room.ownerUUID, room.ownerAvatarURL),
                roomType: room.roomType,
                title: room.title,
                beginTime: room.beginTime.valueOf(),
                endTime: room.endTime.valueOf(),
                roomStatus: room.roomStatus,
                ownerName: room.ownerName,
                region: room.region,
                inviteCode: inviteCodes[index] || room.periodicUUID || room.roomUUID,
                isPmi: false,
            };
        });

        const ownerUUIDs = Array.from(new Set(resp.map(room => room.ownerUUID)));
        const pmiUsers = await UserPmiDAO().find(["pmi"], { user_uuid: In(ownerUUIDs) });
        const pmiSet = new Set(pmiUsers.map(user => user.pmi));
        resp.forEach(room => {
            room.isPmi = pmiSet.has(room.inviteCode);
        });

        return {
            status: Status.Success,
            data: resp,
        };
    }

    public errorHandler(error: Error): ResponseError {
        return this.autoHandlerError(error);
    }

    private resolveOwnerAvatarURL(userUUID: string, avatarURL: string | null): string {
        if (avatarURL) {
            try {
                const url = new URL(avatarURL);
                if (url.protocol === "http:" || url.protocol === "https:") {
                    return avatarURL;
                }
            } catch {
                // Legacy rows may contain an object ID rather than a displayable URL.
            }
        }

        return generateAvatar(userUUID);
    }

    private basisQuery(): SelectQueryBuilder<RoomUserModel> {
        return dataSource
            .createQueryBuilder(RoomUserModel, "ru")
            .innerJoin(RoomModel, "r", "ru.room_uuid = r.room_uuid")
            .innerJoin(UserModel, "u", "u.user_uuid = r.owner_uuid")
            .addSelect("r.title", "title")
            .addSelect("r.room_uuid", "roomUUID")
            .addSelect("r.periodic_uuid", "periodicUUID")
            .addSelect("r.room_type", "roomType")
            .addSelect("r.begin_time", "beginTime")
            .addSelect("r.end_time", "endTime")
            .addSelect("r.owner_uuid", "ownerUUID")
            .addSelect("r.room_status", "roomStatus")
            .addSelect("r.region", "region")
            .addSelect("u.user_name", "ownerName")
            .addSelect("u.avatar_url", "ownerAvatarURL")
            .andWhere("ru.user_uuid = :userUUID", {
                userUUID: this.userUUID,
            })
            .andWhere("ru.is_delete = false")
            .andWhere("r.is_delete = false")
            .andWhere("u.is_delete = false")
            .orderBy({
                "r.begin_time": this.params.type === ListType.History ? "DESC" : "ASC",
            })
            .offset((this.querystring.page - 1) * 50)
            .limit(50);
    }

    private historyQuery(): SelectQueryBuilder<RoomModel> {
        const admittedStatuses = [RoomUserSessionStatus.Admitted, RoomUserSessionStatus.Left];

        return dataSource
            .createQueryBuilder(RoomModel, "r")
            .innerJoin(UserModel, "u", "u.user_uuid = r.owner_uuid")
            .addSelect("r.title", "title")
            .addSelect("r.room_uuid", "roomUUID")
            .addSelect("r.periodic_uuid", "periodicUUID")
            .addSelect("r.room_type", "roomType")
            .addSelect("r.begin_time", "beginTime")
            .addSelect("r.end_time", "endTime")
            .addSelect("r.owner_uuid", "ownerUUID")
            .addSelect("r.room_status", "roomStatus")
            .addSelect("r.region", "region")
            .addSelect("u.user_name", "ownerName")
            .addSelect("u.avatar_url", "ownerAvatarURL")
            .andWhere("r.room_status = :roomStatus", {
                roomStatus: RoomStatus.Stopped,
            })
            .andWhere(
                `(r.owner_uuid = :userUUID OR EXISTS (${dataSource
                    .createQueryBuilder(RoomUserSessionModel, "rus")
                    .select("1")
                    .where("rus.room_uuid = r.room_uuid")
                    .andWhere("rus.user_uuid = :userUUID")
                    .andWhere("rus.status IN (:...admittedStatuses)")
                    .andWhere("rus.is_delete = false")
                    .getQuery()}))`,
                {
                    userUUID: this.userUUID,
                    admittedStatuses,
                },
            )
            .andWhere("r.is_delete = false")
            .andWhere("u.is_delete = false")
            .orderBy("r.begin_time", "DESC")
            .offset((this.querystring.page - 1) * 50)
            .limit(50);
    }

    private async queryRoomsByType(): Promise<ResponseType> {
        if (this.params.type === ListType.History) {
            return (await this.historyQuery().getRawMany()) as ResponseType;
        }

        let queryBuilder = this.basisQuery();

        switch (this.params.type) {
            case ListType.All: {
                queryBuilder = queryBuilder.andWhere("r.room_status <> :notRoomStatus", {
                    notRoomStatus: RoomStatus.Stopped,
                });
                break;
            }
            case ListType.Today: {
                queryBuilder = queryBuilder
                    .andWhere("DATE(r.begin_time) = CURDATE()")
                    .andWhere("r.room_status <> :notRoomStatus", {
                        notRoomStatus: RoomStatus.Stopped,
                    });
                break;
            }
            case ListType.Periodic: {
                queryBuilder = queryBuilder
                    .andWhere("r.room_status <> :notRoomStatus", {
                        notRoomStatus: RoomStatus.Stopped,
                    })
                    .andWhere("length(r.periodic_uuid) <> 0");
                break;
            }
        }

        return (await queryBuilder.getRawMany()) as ResponseType;
    }
}

export interface RequestType {
    querystring: {
        page: number;
    };
    params: {
        type: ListType;
    };
}

export type ResponseType = Array<{
    roomUUID: string;
    periodicUUID: string | null;
    roomType: RoomType;
    ownerUUID: string;
    ownerAvatarURL: string;
    title: string;
    beginTime: number;
    endTime: number;
    roomStatus: RoomStatus;
    ownerName: string;
    region: Region;
    inviteCode: string;
    isPmi: boolean;
}>;
