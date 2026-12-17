"use strict";

const assert = require("node:assert/strict");
const { useFakeTimers } = require("sinon");

const { ErrorCode } = require("../../src/ErrorCode");
const { Status } = require("../../src/constants/Project");
const { dataSource } = require("../../src/thirdPartyService/TypeORMService");
const RedisService = require("../../src/thirdPartyService/RedisService").default;
const { RedisKey } = require("../../src/utils/Redis");
const { CloudStorageConfigsModel } = require("../../src/model/cloudStorage/CloudStorageConfigs");
const { CloudStorageFilesModel } = require("../../src/model/cloudStorage/CloudStorageFiles");
const {
    CloudStorageUserFilesModel,
} = require("../../src/model/cloudStorage/CloudStorageUserFiles");

const fileName = "qa-pixel.png";
const file = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jrZsAAAAASUVORK5CYII=",
    "base64",
);
const startRoute = "/v2/cloud-storage/upload/start";
const finishRoute = "/v2/cloud-storage/upload/finish";
const beforeMidnight = new Date(2026, 11, 17, 23, 58);
const afterMidnight = new Date(2026, 11, 18, 0, 1);
const qaHeader = { "X-OpenFlat-QA": "local" };

async function post(url, payload, headers) {
    const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    return response.json();
}

async function start(origin) {
    const { userUUID, token } = await post(origin + "/qa/session", {}, qaHeader);
    const auth = { authorization: "Bearer " + token };
    const response = await post(
        origin + startRoute,
        {
            fileName,
            fileSize: file.length,
            targetDirectoryPath: "/",
        },
        auth,
    );
    assert.equal(response.status, Status.Success);
    const ticket = response.data;
    assert.equal(ticket.ossDomain, origin + "/oss");
    const policy = JSON.parse(Buffer.from(ticket.policy, "base64").toString());
    assert.deepEqual(
        policy.conditions.find(condition => Array.isArray(condition) && condition[1] === "$key"),
        ["eq", "$key", ticket.ossFilePath],
    );
    return { ...ticket, auth, userUUID };
}

function upload(ticket, key = ticket.ossFilePath) {
    const form = new FormData();
    form.set("key", key);
    form.set("name", fileName);
    form.set("policy", ticket.policy);
    form.set("OSSAccessKeyId", ticket.ossAccessKeyID);
    form.set("success_action_status", "200");
    form.set("signature", ticket.signature);
    form.set(
        "Content-Disposition",
        'attachment; filename="' + fileName + "\"; filename*=UTF-8''" + fileName,
    );
    form.set("file", new Blob([file], { type: "image/png" }), fileName);
    return fetch(ticket.ossDomain, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(5000),
    });
}

async function verifyConfirmed(origin, ticket) {
    const list = await post(
        origin + "/v2/cloud-storage/list",
        { page: 1, directoryPath: "/" },
        ticket.auth,
    );
    assert.equal(list.status, Status.Success);
    assert.deepEqual(
        list.data.files.map(entry => entry.fileUUID),
        [ticket.fileUUID],
    );
    assert.equal(list.data.totalUsage, file.length);

    const fileWhere = { file_uuid: ticket.fileUUID };
    const files = await dataSource.getRepository(CloudStorageFilesModel).findBy(fileWhere);
    const expectedURL = ticket.ossDomain + "/" + ticket.ossFilePath;
    assert.deepEqual(
        files.map(item => item.file_url),
        [expectedURL],
    );
    assert.equal(
        await dataSource.getRepository(CloudStorageUserFilesModel).countBy({
            ...fileWhere,
            user_uuid: ticket.userUUID,
        }),
        1,
    );
    const config = await dataSource.getRepository(CloudStorageConfigsModel).findOneByOrFail({
        user_uuid: ticket.userUUID,
    });
    assert.equal(Number(config.total_usage), file.length);
    assert.equal(
        await RedisService.client.exists(
            RedisKey.cloudStorageFileInfo(ticket.userUUID, ticket.fileUUID),
        ),
        0,
    );
    assert.equal(
        await RedisService.client.hexists(
            RedisKey.cloudStorageUploadReservations(ticket.userUUID),
            ticket.fileUUID,
        ),
        0,
    );
    const downloaded = await fetch(expectedURL, { signal: AbortSignal.timeout(5000) });
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), file);
}

async function runChecks(origin, objectChecks) {
    const clock = useFakeTimers({ now: beforeMidnight, toFake: ["Date"] });
    try {
        const ordinary = await start(origin);
        assert.equal((await upload(ordinary)).status, 200);
        const result = await post(
            origin + finishRoute,
            { fileUUID: ordinary.fileUUID },
            ordinary.auth,
        );
        assert.equal(result.status, Status.Success);
        await verifyConfirmed(origin, ordinary);

        const crossDay = await start(origin);
        assert.match(crossDay.ossFilePath, /\/2026-12\/17\//);
        const nextDayKey = crossDay.ossFilePath.replace("/2026-12/17/", "/2026-12/18/");
        assert.equal((await upload(crossDay, nextDayKey)).status, 403);
        clock.setSystemTime(afterMidnight);
        assert.equal((await upload(crossDay)).status, 200);
        const beforeChecks = objectChecks.length;
        await assert.rejects(
            () =>
                post(
                    origin + "/qa/drop-confirm",
                    { fileUUID: crossDay.fileUUID },
                    {
                        ...crossDay.auth,
                        ...qaHeader,
                    },
                ),
            error => ["UND_ERR_SOCKET", "ECONNRESET"].includes(error.cause?.code),
        );
        await verifyConfirmed(origin, crossDay);
        const retry = await post(
            origin + finishRoute,
            { fileUUID: crossDay.fileUUID },
            crossDay.auth,
        );
        assert.equal(retry.status, Status.Success);
        await verifyConfirmed(origin, crossDay);
        assert.deepEqual(objectChecks.slice(beforeChecks), [crossDay.ossFilePath]);

        const expired = await start(origin);
        assert.equal((await upload(expired)).status, 200);
        await RedisService.expire(
            RedisKey.cloudStorageFileInfo(expired.userUUID, expired.fileUUID),
            0,
        );
        const expiredResult = await post(
            origin + finishRoute,
            { fileUUID: expired.fileUUID },
            expired.auth,
        );
        assert.deepEqual(expiredResult, { status: Status.Failed, code: ErrorCode.FileNotFound });
        assert.equal(
            await dataSource.getRepository(CloudStorageFilesModel).countBy({
                file_uuid: expired.fileUUID,
            }),
            0,
        );

        return {
            status: "PASS",
            sameDay: "PASS",
            wrongSignedKey: "PASS",
            crossDayWithDroppedResponseAndRetry: "PASS",
            expiredReservation: "PASS",
            checkedKey: crossDay.ossFilePath,
            fileUUID: crossDay.fileUUID,
            fileRows: 1,
            ownershipRows: 1,
            quotaBytes: file.length,
        };
    } finally {
        clock.restore();
    }
}

module.exports = { runChecks };
