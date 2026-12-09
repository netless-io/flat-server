import test from "ava";
import { dataSource } from "../../../../../thirdPartyService/TypeORMService";
import { v4 } from "uuid";
import { createRoom, createRoomUser, createUsersRequest } from "./helpers/createUsersRequest";
import { Status } from "../../../../../constants/Project";

const namespace = "[api][api-v1][api-v1-room][api-v1-room-info][api-v1-room-info-user]";

test.before(`${namespace} - initialize dataSource`, async () => {
    await dataSource.initialize();
});

test.after(`${namespace} - destroy dataSource`, async () => {
    await dataSource.destroy();
});

test(`${namespace} - show specify user info`, async ava => {
    const [roomUUID] = [v4()];

    const [ownerUUID, ...usersUUID] = await createRoomUser(roomUUID, 5);

    await createRoom(ownerUUID, roomUUID);

    const specifyUsers = usersUUID.splice(-2);

    const userRequest = createUsersRequest(
        {
            roomUUID,
            usersUUID: specifyUsers,
        },
        ownerUUID,
    );

    const result = await userRequest.execute();

    ava.is(result.status, Status.Success);

    const data = (result as any).data;

    ava.is(Object.keys(data).length, 2);

    ava.not(data[specifyUsers[0]], undefined);
});

test(`${namespace} - show all user info`, async ava => {
    const [roomUUID] = [v4()];

    const [ownerUUID] = await createRoomUser(roomUUID, 4);

    await createRoom(ownerUUID, roomUUID);

    const userRequest = createUsersRequest(
        {
            roomUUID,
        },
        ownerUUID,
    );

    const result = await userRequest.execute();

    ava.is(result.status, Status.Success);

    const data = (result as any).data;

    ava.is(Object.keys(data).length, 4);
});

test(`${namespace} - ignore provider identities mixed with Flat users`, async ava => {
    const roomUUID = v4();
    const [ownerUUID, userUUID] = await createRoomUser(roomUUID, 2);
    await createRoom(ownerUUID, roomUUID);

    const userRequest = createUsersRequest(
        {
            roomUUID,
            usersUUID: ["EG_recording-bot", "244", userUUID],
        },
        ownerUUID,
    );

    const result = await userRequest.execute();
    ava.is(result.status, Status.Success);
    const data = (result as any).data;
    ava.deepEqual(Object.keys(data), [userUUID]);
});

test(`${namespace} - return empty users for provider identities only`, async ava => {
    const roomUUID = v4();
    const [ownerUUID] = await createRoomUser(roomUUID, 1);
    await createRoom(ownerUUID, roomUUID);

    const result = await createUsersRequest(
        { roomUUID, usersUUID: ["EG_recording-bot", "244"] },
        ownerUUID,
    ).execute();

    ava.is(result.status, Status.Success);
    ava.deepEqual((result as any).data, {});
});
