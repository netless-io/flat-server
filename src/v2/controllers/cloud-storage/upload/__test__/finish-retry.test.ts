import test, { ExecutionContext } from "ava";
import axios from "axios";
import fastify from "fastify";
import { restore, stub, useFakeTimers } from "sinon";
import { EntitySubscriberInterface } from "typeorm";
import { v4 } from "uuid";
import { ErrorCode } from "../../../../../ErrorCode";
import { Status } from "../../../../../constants/Project";
import { FError } from "../../../../../error/ControllerError";
import { CloudStorageConfigsModel } from "../../../../../model/cloudStorage/CloudStorageConfigs";
import { CloudStorageFilesModel } from "../../../../../model/cloudStorage/CloudStorageFiles";
import { CloudStorageUserFilesModel } from "../../../../../model/cloudStorage/CloudStorageUserFiles";
import RedisService from "../../../../../thirdPartyService/RedisService";
import { dataSource } from "../../../../../thirdPartyService/TypeORMService";
import { RedisKey } from "../../../../../utils/Redis";
import { HelperAPI } from "../../../../__tests__/helpers/api";
import { initializeDataSource } from "../../../../__tests__/helpers/db/test-hooks";
import { ids } from "../../../../__tests__/helpers/fastify/ids";
import { HelperJWT } from "../../../../__tests__/helpers/jwt/create-jwt";
import * as serviceLocator from "../../../../service-locator";
import { CloudStorageUploadService } from "../../../../services/cloud-storage/upload";
import { CloudStorageUploadStartReturn } from "../../../../services/cloud-storage/upload.type";
import { AliOSSService } from "../../../../services/oss/ali-oss";
import { cloudStorageList } from "../../list";
import { cloudStorageRouters } from "../../routes";
import { cloudStorageUploadFinish } from "../finish";
import { cloudStorageUploadStart } from "../start";

initializeDataSource(test, "v2.controllers.cloudStorage.upload.finishRetry");

const fileName = "classroom.png";
const fileContent = "synthetic classroom upload";
const fileSize = Buffer.byteLength(fileContent);
const route = {
    start: "/v2/cloud-storage/upload/start",
    finish: "/v2/cloud-storage/upload/finish",
    list: "/v2/cloud-storage/list",
};

let api: HelperAPI;
let apiURL: string;
const storage = fastify();
const http = axios.create({ proxy: false, timeout: 5000 });
const objects = new Map<string, string>();
const checkedObjectPaths: string[] = [];
let beforeObjectCheck: (() => Promise<void>) | undefined;

test.before(async () => {
    storage.put("/*", (req, reply) => {
        objects.set(req.url, String(req.body));
        return reply.code(204).send();
    });
    storage.head("/*", (req, reply) => {
        checkedObjectPaths.push(req.url);
        return reply.code(objects.has(req.url) ? 200 : 404).send();
    });
    const storageURL = await storage.listen({ host: "127.0.0.1", port: 0 });

    stub(serviceLocator, "useOnceService").returns({
        assertTextNormal: async () => {},
        textNormal: async () => true,
    });
    const exists = async (key: string) => {
        const response = await http.head(`${storageURL}/${key}`, {
            validateStatus: status => status === 200 || status === 404,
        });
        return response.status === 200;
    };
    const locateService = serviceLocator.useOnceService as ReturnType<typeof stub>;
    const signer = new AliOSSService(ids());
    locateService.withArgs("oss").returns({
        policyTemplate: signer.policyTemplate.bind(signer),
        domain: storageURL,
        exists,
        assertExists: async (key: string) => {
            await beforeObjectCheck?.();
            if (!(await exists(key))) {
                throw new FError(ErrorCode.FileNotFound);
            }
        },
    });

    api = new HelperAPI();
    await api.import(cloudStorageRouters, cloudStorageUploadStart);
    await api.import(cloudStorageRouters, cloudStorageUploadFinish);
    await api.import(cloudStorageRouters, cloudStorageList);
    apiURL = await api.app.listen({ host: "127.0.0.1", port: 0 });
});

test.after.always(async () => {
    await Promise.all([storage.close(), api?.app.close()]);
    restore();
});

function request(userUUID: string, url: string, payload: object) {
    return api.injectAuth(userUUID, { method: "POST", url, payload });
}

async function upload(t: ExecutionContext) {
    const userUUID = v4();
    const response = await request(userUUID, route.start, {
        fileName,
        fileSize,
        targetDirectoryPath: "/",
    });
    t.is(response.json().status, Status.Success);
    const { fileUUID, ossDomain, ossFilePath, policy } = response.json()
        .data as CloudStorageUploadStartReturn;
    const signedPolicy = JSON.parse(Buffer.from(policy, "base64").toString()) as {
        expiration: string;
        conditions: unknown[];
    };
    t.true(new Date(signedPolicy.expiration).getTime() > Date.now());
    t.deepEqual(
        signedPolicy.conditions.find(rule => Array.isArray(rule) && rule[1] === "$key"),
        ["eq", "$key", ossFilePath],
    );
    const stored = await http.put(`${ossDomain}/${ossFilePath}`, fileContent, {
        headers: { "content-type": "text/plain" },
    });
    t.is(stored.status, 204);
    t.is(objects.get(`/${ossFilePath}`), fileContent);
    return { userUUID, fileUUID, ossURL: `${ossDomain}/${ossFilePath}`, ossFilePath };
}

type Upload = Awaited<ReturnType<typeof upload>>;

function confirm({ userUUID, fileUUID }: Upload) {
    return request(userUUID, route.finish, { fileUUID });
}

async function expectUploadState(t: ExecutionContext, upload: Upload, committed: boolean) {
    const { userUUID, fileUUID } = upload;
    const list = await request(userUUID, route.list, { page: 1, directoryPath: "/" });
    t.is(list.json().status, Status.Success);
    t.deepEqual(
        list.json().data.files.map((file: { fileUUID: string }) => file.fileUUID),
        committed ? [fileUUID] : [],
    );
    t.is(list.json().data.totalUsage, committed ? fileSize : 0);

    const files = dataSource.getRepository(CloudStorageFilesModel);
    const owners = dataSource.getRepository(CloudStorageUserFilesModel);
    const configs = dataSource.getRepository(CloudStorageConfigsModel);
    t.is(await files.countBy({ file_uuid: fileUUID }), committed ? 1 : 0);
    const file = await files.findOneBy({ file_uuid: fileUUID });
    t.is(file?.file_url, committed ? upload.ossURL : undefined);
    t.is(await owners.countBy({ file_uuid: fileUUID, user_uuid: userUUID }), committed ? 1 : 0);
    const config = await configs.findOneBy({ user_uuid: userUUID });
    t.is(config?.total_usage, committed ? String(fileSize) : undefined);
    t.is(
        await RedisService.client.exists(RedisKey.cloudStorageFileInfo(userUUID, fileUUID)),
        committed ? 0 : 1,
    );
    t.is(
        await RedisService.client.hget(RedisKey.cloudStorageUploadReservations(userUUID), fileUUID),
        committed ? null : String(fileSize),
    );
}

test.serial("normal upload confirms and appears exactly once", async t => {
    const entry = await upload(t);
    t.is((await confirm(entry)).json().status, Status.Success);
    await expectUploadState(t, entry, true);
});

async function expectRetryAfterDroppedResponse(t: ExecutionContext, entry: Upload) {
    const proxy = fastify();
    let upstreamStatus: Status | undefined;
    proxy.post(route.finish, async (req, reply) => {
        const upstream = await http.post(apiURL + route.finish, req.body, {
            headers: {
                authorization: req.headers.authorization!,
                "content-type": "application/json",
            },
        });
        upstreamStatus = upstream.data.status;
        reply.hijack();
        reply.raw.destroy();
    });

    try {
        const proxyURL = await proxy.listen({ host: "127.0.0.1", port: 0 });
        await t.throwsAsync(
            () =>
                http.post(
                    proxyURL + route.finish,
                    { fileUUID: entry.fileUUID },
                    {
                        headers: {
                            authorization: `Bearer ${HelperJWT.fixedUserUUID(entry.userUUID)}`,
                        },
                    },
                ),
            { code: "ECONNRESET" },
        );
        t.is(upstreamStatus, Status.Success);
        await expectUploadState(t, entry, true);
        t.is((await confirm(entry)).json().status, Status.Success);
        await expectUploadState(t, entry, true);
    } finally {
        await proxy.close();
    }
}

test.serial("the same account can retry after the successful response is dropped", async t => {
    await expectRetryAfterDroppedResponse(t, await upload(t));
});

test.serial(
    "across midnight a dropped confirm response can be retried for the signed key",
    async t => {
        const clock = useFakeTimers({ now: new Date(2026, 11, 15, 23, 58), toFake: ["Date"] });
        try {
            const entry = await upload(t);
            t.true(entry.ossFilePath.includes("/2026-12/15/"));

            clock.setSystemTime(new Date(2026, 11, 16, 0, 1));
            const firstCheck = checkedObjectPaths.length;
            await expectRetryAfterDroppedResponse(t, entry);

            t.deepEqual(checkedObjectPaths.slice(firstCheck), [`/${entry.ossFilePath}`]);
        } finally {
            clock.restore();
        }
    },
);

test.serial("a failed MySQL commit keeps the ticket and reservation for retry", async t => {
    const entry = await upload(t);
    let failedCommit = false;
    const fault: EntitySubscriberInterface = {
        async beforeTransactionCommit({ manager }) {
            const inserted = await manager.getRepository(CloudStorageFilesModel).countBy({
                file_uuid: entry.fileUUID,
            });
            if (inserted) {
                failedCommit = true;
                throw new Error("QA commit failure");
            }
        },
    };
    dataSource.subscribers.push(fault);
    try {
        t.is((await confirm(entry)).json().status, Status.Failed);
        t.true(failedCommit);
    } finally {
        dataSource.subscribers.splice(dataSource.subscribers.indexOf(fault), 1);
    }
    await expectUploadState(t, entry, false);

    t.is((await confirm(entry)).json().status, Status.Success);
    await expectUploadState(t, entry, true);
});

test.serial("concurrent confirmations of the same file both succeed with one charge", async t => {
    const entry = await upload(t);
    let checks = 0;
    let releaseChecks!: () => void;
    const bothChecking = new Promise<void>(resolve => {
        releaseChecks = resolve;
    });
    beforeObjectCheck = async () => {
        if (++checks === 2) {
            releaseChecks();
        }
        await bothChecking;
    };
    try {
        const responses = await Promise.all([confirm(entry), confirm(entry)]);
        t.is(checks, 2);
        t.deepEqual(
            responses.map(response => response.json().status),
            [Status.Success, Status.Success],
        );
    } finally {
        beforeObjectCheck = undefined;
    }
    await expectUploadState(t, entry, true);
});

test.serial("an in-flight retry can recover after another request removes the ticket", async t => {
    const entry = await upload(t);
    let reachedTicketRead!: () => void;
    const waitingForTicket = new Promise<void>(resolve => {
        reachedTicketRead = resolve;
    });
    let resumeTicketRead!: () => void;
    const resume = new Promise<void>(resolve => {
        resumeTicketRead = resolve;
    });
    const getFileInfo = CloudStorageUploadService.prototype.getFileInfoByRedis;
    const pause = stub(CloudStorageUploadService.prototype, "getFileInfoByRedis").callThrough();
    pause.onFirstCall().callsFake(async function (this: CloudStorageUploadService, fileUUID) {
        reachedTicketRead();
        await resume;
        return await getFileInfo.call(this, fileUUID);
    });

    const pending = confirm(entry);
    try {
        await waitingForTicket;
        t.is((await confirm(entry)).json().status, Status.Success);
        await expectUploadState(t, entry, true);
    } finally {
        resumeTicketRead();
        await pending.finally(() => pause.restore());
    }
    t.is((await pending).json().status, Status.Success);
    await expectUploadState(t, entry, true);
});

test.serial("another account cannot confirm a file and an unknown ID stays missing", async t => {
    const entry = await upload(t);
    t.is((await confirm(entry)).json().status, Status.Success);
    const otherUser = { ...entry, userUUID: v4() };
    for (const attempt of [otherUser, { ...entry, fileUUID: v4() }]) {
        t.deepEqual((await confirm(attempt)).json(), {
            status: Status.Failed,
            code: ErrorCode.FileNotFound,
        });
    }
    await expectUploadState(t, entry, true);
});
