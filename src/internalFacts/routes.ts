import { timingSafeEqual } from "crypto";
import { FastifyReply, FastifyRequest } from "fastify";
import { In, MoreThanOrEqual } from "typeorm";
import { ClassroomResources } from "../constants/Config";
import { RoomStatus } from "../model/room/Constants";
import { RoomModel } from "../model/room/Room";
import { RoomPeriodicConfigModel } from "../model/room/RoomPeriodicConfig";
import { RoomRecordModel } from "../model/room/RoomRecord";
import { UserModel } from "../model/user/User";
import { UserPhoneModel } from "../model/user/Phone";
import { dataSource } from "../thirdPartyService/TypeORMService";
import { FastifyInstance } from "../types/Server";
import {
    legacyRecordingStatusQuery,
    legacyRecordingStatuses,
    LegacyRecordingStatusRow,
} from "./legacyRecordingStatus";
import { getClassroomResourceProfile } from "../classroomResource/Registry";

const MAX_BATCH_SIZE = 100;
const MAX_HISTORY_PAGE_SIZE = 50;

const authorized = (request: FastifyRequest): boolean => {
    const configuredToken = ClassroomResources?.billing_internal_token;
    const requestToken = request.headers["x-internal-token"];
    if (!configuredToken || typeof requestToken !== "string") {
        return false;
    }

    const expected = Buffer.from(configuredToken);
    const actual = Buffer.from(requestToken);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
};

const requireInternalToken = (request: FastifyRequest, reply: FastifyReply): boolean => {
    if (authorized(request)) {
        return true;
    }
    void reply.code(401).send({ status: 1, message: "unauthorized" });
    return false;
};

const roomFact = (room: RoomModel) => ({
    roomUUID: room.room_uuid,
    periodicUUID: room.periodic_uuid || null,
    ownerUUID: room.owner_uuid,
    title: room.title,
    roomType: room.room_type,
    roomStatus: room.room_status,
    beginTime: room.begin_time.valueOf(),
    endTime: room.end_time.valueOf(),
    region: room.region,
});

const userFact = (user: UserModel, phoneByUser: Map<string, string>) => ({
    userUUID: user.user_uuid,
    name: user.user_name,
    avatarURL: user.avatar_url,
    phone: phoneByUser.get(user.user_uuid) || "",
    deleted: user.is_delete,
});

const userFacts = async (users: UserModel[]) => {
    if (users.length === 0) {
        return [];
    }
    const phones = await dataSource.getRepository(UserPhoneModel).find({
        where: { user_uuid: In(users.map(user => user.user_uuid)), is_delete: false },
    });
    const phoneByUser = new Map(phones.map(phone => [phone.user_uuid, phone.phone_number]));
    return users.map(user => userFact(user, phoneByUser));
};

const periodicFact = (periodic: RoomPeriodicConfigModel) => ({
    periodicUUID: periodic.periodic_uuid,
    ownerUUID: periodic.owner_uuid,
    title: periodic.title,
    roomType: periodic.room_type,
    periodicStatus: periodic.periodic_status,
    beginTime: periodic.room_origin_begin_time.valueOf(),
    endTime: periodic.end_time.valueOf(),
    region: periodic.region,
});

export const registerInternalFactRoutes = (app: FastifyInstance): void => {
    app.post<{ Body: { roomUUIDs?: string[] } }>(
        "/v2/internal/rooms/batch-get",
        async (request, reply) => {
            if (!requireInternalToken(request, reply)) {
                return;
            }

            const roomUUIDs = Array.from(new Set(request.body?.roomUUIDs || []));
            if (roomUUIDs.length === 0 || roomUUIDs.length > MAX_BATCH_SIZE) {
                return reply.code(400).send({
                    status: 1,
                    message: `roomUUIDs must contain 1-${MAX_BATCH_SIZE} unique values`,
                });
            }

            const rooms = await dataSource.getRepository(RoomModel).find({
                where: {
                    room_uuid: In(roomUUIDs),
                    is_delete: false,
                },
            });
            return reply.send({ status: 0, data: rooms.map(roomFact) });
        },
    );

    app.get<{ Params: { roomUUID: string } }>(
        "/v2/internal/rooms/:roomUUID",
        async (request, reply) => {
            if (!requireInternalToken(request, reply)) {
                return;
            }

            const room = await dataSource.getRepository(RoomModel).findOne({
                where: {
                    room_uuid: request.params.roomUUID,
                    is_delete: false,
                },
            });
            if (!room) {
                return reply.code(404).send({ status: 1, message: "room not found" });
            }
            return reply.send({ status: 0, data: roomFact(room) });
        },
    );

    app.get<{
        Params: { teacherUUID: string };
        Querystring: { page?: string; pageSize?: string };
    }>("/v2/internal/teachers/:teacherUUID/history-rooms", async (request, reply) => {
        if (!requireInternalToken(request, reply)) {
            return;
        }

        const page = Math.max(1, Number.parseInt(request.query.page || "1", 10) || 1);
        const requestedPageSize =
            Number.parseInt(request.query.pageSize || String(MAX_HISTORY_PAGE_SIZE), 10) ||
            MAX_HISTORY_PAGE_SIZE;
        const pageSize = Math.min(MAX_HISTORY_PAGE_SIZE, Math.max(1, requestedPageSize));

        const [rooms, total] = await dataSource.getRepository(RoomModel).findAndCount({
            where: {
                owner_uuid: request.params.teacherUUID,
                room_status: RoomStatus.Stopped,
                is_delete: false,
            },
            order: { begin_time: "DESC" },
            skip: (page - 1) * pageSize,
            take: pageSize,
        });

        return reply.send({
            status: 0,
            data: {
                rooms: rooms.map(roomFact),
                page,
                pageSize,
                total,
            },
        });
    });

    app.get<{ Params: { periodicUUID: string } }>(
        "/v2/internal/periodics/:periodicUUID",
        async (request, reply) => {
            if (!requireInternalToken(request, reply)) {
                return;
            }

            const periodic = await dataSource.getRepository(RoomPeriodicConfigModel).findOne({
                where: {
                    periodic_uuid: request.params.periodicUUID,
                    is_delete: false,
                },
            });
            if (!periodic) {
                return reply.code(404).send({ status: 1, message: "periodic room not found" });
            }
            return reply.send({ status: 0, data: periodicFact(periodic) });
        },
    );

    app.post<{ Body: { periodicUUIDs?: string[] } }>(
        "/v2/internal/periodics/batch-get",
        async (request, reply) => {
            if (!requireInternalToken(request, reply)) {
                return;
            }

            const periodicUUIDs = Array.from(new Set(request.body?.periodicUUIDs || []));
            if (periodicUUIDs.length === 0 || periodicUUIDs.length > MAX_BATCH_SIZE) {
                return reply.code(400).send({
                    status: 1,
                    message: `periodicUUIDs must contain 1-${MAX_BATCH_SIZE} unique values`,
                });
            }

            const periodics = await dataSource.getRepository(RoomPeriodicConfigModel).find({
                where: {
                    periodic_uuid: In(periodicUUIDs),
                    is_delete: false,
                },
            });
            return reply.send({ status: 0, data: periodics.map(periodicFact) });
        },
    );

    // Transitional fact for recordings created by the legacy Agora provider.
    // It deliberately exposes only existence, never replay authorization or
    // object URLs. New OpenFlat RTC recordings remain owned by Billing.
    app.post<{ Body: { roomUUIDs?: string[] } }>(
        "/v2/internal/legacy-recordings/batch-status",
        async (request, reply) => {
            if (!requireInternalToken(request, reply)) {
                return;
            }
            const roomUUIDs = Array.from(new Set(request.body?.roomUUIDs || []));
            if (roomUUIDs.length === 0 || roomUUIDs.length > MAX_BATCH_SIZE) {
                return reply.code(400).send({
                    status: 1,
                    message: `roomUUIDs must contain 1-${MAX_BATCH_SIZE} unique values`,
                });
            }
            const rows = await legacyRecordingStatusQuery(
                dataSource.getRepository(RoomRecordModel),
                roomUUIDs,
            ).getRawMany<LegacyRecordingStatusRow>();
            const statuses = legacyRecordingStatuses(
                roomUUIDs,
                rows,
                profileKey => getClassroomResourceProfile(profileKey).recordingProvider,
            );
            return reply.send({ status: 0, data: { statuses } });
        },
    );

    app.post<{ Body: { roomUUID?: string } }>(
        "/v2/internal/legacy-recordings/current",
        async (request, reply) => {
            if (!requireInternalToken(request, reply)) {
                return;
            }
            const roomUUID = String(request.body?.roomUUID || "").trim();
            if (!roomUUID) {
                return reply.code(400).send({ status: 1, message: "roomUUID is required" });
            }
            const recording = await dataSource.getRepository(RoomRecordModel).findOne({
                where: {
                    room_uuid: roomUUID,
                    recording_status: In(["recording", "stop_failed"]),
                    is_delete: false,
                    updated_at: MoreThanOrEqual(new Date(Date.now() - 25 * 60 * 60 * 1_000)),
                },
                order: { id: "DESC" },
            });
            return reply.send({
                status: 0,
                data: {
                    recording: recording
                        ? {
                              roomUUID: recording.room_uuid,
                              resourceID: recording.agora_resource_id,
                              sid: recording.agora_sid,
                              maxVisibleSlots: recording.max_visible_slots,
                              startedAt: recording.begin_time.toISOString(),
                              updatedAt: recording.updated_at.toISOString(),
                          }
                        : null,
                },
            });
        },
    );

    app.post<{ Body: { userUUIDs?: string[] } }>(
        "/v2/internal/users/batch-get",
        async (request, reply) => {
            if (!requireInternalToken(request, reply)) {
                return;
            }

            const userUUIDs = Array.from(new Set(request.body?.userUUIDs || []));
            if (userUUIDs.length === 0 || userUUIDs.length > MAX_BATCH_SIZE) {
                return reply.code(400).send({
                    status: 1,
                    message: `userUUIDs must contain 1-${MAX_BATCH_SIZE} unique values`,
                });
            }

            // Include soft-deleted users so Billing can display a stable tombstone
            // instead of silently treating a deleted account as an unknown UUID.
            const users = await dataSource.getRepository(UserModel).find({
                where: { user_uuid: In(userUUIDs) },
                withDeleted: true,
            });
            return reply.send({ status: 0, data: await userFacts(users) });
        },
    );

    app.post<{ Body: { query?: string; limit?: number } }>(
        "/v2/internal/users/search",
        async (request, reply) => {
            if (!requireInternalToken(request, reply)) {
                return;
            }
            const query = String(request.body?.query || "").trim();
            const limit = Math.min(20, Math.max(1, Number(request.body?.limit) || 20));
            if (!query) {
                return reply.send({ status: 0, data: [] });
            }
            const users = await dataSource
                .getRepository(UserModel)
                .createQueryBuilder("u")
                .leftJoin(UserPhoneModel, "p", "p.user_uuid = u.user_uuid AND p.is_delete = false")
                .where("u.is_delete = false")
                .andWhere(
                    "(u.user_uuid = :query OR u.user_name LIKE :nameQuery OR p.phone_number = :query)",
                    { query, nameQuery: `%${query}%` },
                )
                .orderBy("u.updated_at", "DESC")
                .take(limit)
                .getMany();
            return reply.send({ status: 0, data: await userFacts(users) });
        },
    );
};
