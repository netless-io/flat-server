import test, { TestFn } from "ava";
import { createSandbox, match } from "sinon";
import { v4 } from "uuid";
import { CloudStorage } from "../../../../constants/Config";
import { Status } from "../../../../constants/Project";
import { FError } from "../../../../error/ControllerError";
import { ErrorCode } from "../../../../ErrorCode";
import RedisService from "../../../../thirdPartyService/RedisService";
import { RedisKey } from "../../../../utils/Redis";
import { useTransaction } from "../../../__tests__/helpers/db/query-runner";
import { initializeDataSource } from "../../../__tests__/helpers/db/test-hooks";
import { ids } from "../../../__tests__/helpers/fastify/ids";
import { cloudStorageFilesDAO } from "../../../dao";
import { aliOSSClient } from "../../oss/ali-oss-client";
import { AliOSSService } from "../../oss/ali-oss";
import * as serviceLocator from "../../../service-locator";
import { CloudStorageUploadService } from "../upload";
import { CloudStorageUploadStartReturn } from "../upload.type";

const fileName = "courseware.pdf";
const beforeMidnight = new Date(2026, 11, 15, 23, 58);
const afterMidnight = new Date(2026, 11, 16, 0, 1);
const fileNotFound = {
    instanceOf: FError,
    message: `${Status.Failed}: ${ErrorCode.FileNotFound}`,
};

async function setupUpload() {
    const transaction = await useTransaction();
    const sandbox = createSandbox();
    const clock = sandbox.useFakeTimers({ now: beforeMidnight, toFake: ["Date"] });
    const oss = new AliOSSService(ids());
    sandbox.stub(serviceLocator, "useOnceService").withArgs("oss", match.any).returns(oss);
    const uploadedKeys = new Set<string>();
    const head = sandbox.stub(aliOSSClient, "head").callsFake(key => {
        if (!uploadedKeys.has(key)) {
            return Promise.reject(new Error(`Missing OSS object: ${key}`));
        }
        const response = { status: 200, headers: {}, size: 0, rt: 0 };
        return Promise.resolve({
            status: 200,
            meta: { uid: 0, pid: 0 },
            res: { ...response, res: response },
        });
    });
    const userUUID = v4();
    const start = () =>
        new CloudStorageUploadService(ids(), transaction.t, userUUID).start({
            fileName,
            fileSize: 20,
            targetDirectoryPath: "/",
        });
    const finish = (fileUUID: string) =>
        new CloudStorageUploadService(ids(), transaction.t, userUUID).finish({ fileUUID });
    const redisKey = (fileUUID: string) => RedisKey.cloudStorageFileInfo(userUUID, fileUUID);
    const readFile = (fileUUID: string) =>
        cloudStorageFilesDAO.findOne(transaction.t, "file_url", { file_uuid: fileUUID });
    const cleanup = async () => {
        sandbox.restore();
        await transaction.rollbackTransaction();
        await transaction.releaseRunner();
    };
    return { start, finish, redisKey, readFile, clock, uploadedKeys, head, cleanup };
}

type UploadFixture = Awaited<ReturnType<typeof setupUpload>>;
const testUpload = test as TestFn<UploadFixture>;
initializeDataSource(test, "cloud storage upload across midnight");
testUpload.beforeEach(async t => {
    t.context = await setupUpload();
});
testUpload.afterEach.always(async t => {
    await t.context?.cleanup();
});

function putWithTicket(ticket: CloudStorageUploadStartReturn, uploadedKeys: Set<string>) {
    const policy = JSON.parse(Buffer.from(ticket.policy, "base64").toString()) as {
        expiration: string;
        conditions: Array<unknown>;
    };
    if (new Date(policy.expiration).getTime() <= Date.now()) {
        throw new Error("OSS upload policy expired");
    }
    const keyRule = policy.conditions.find(rule => Array.isArray(rule) && rule[1] === "$key");
    if (!Array.isArray(keyRule) || keyRule[0] !== "eq" || keyRule[2] !== ticket.ossFilePath) {
        throw new Error("Upload key does not match the signed OSS policy");
    }
    uploadedKeys.add(ticket.ossFilePath);
}

testUpload.serial("confirms the exact signed and uploaded key across midnight", async t => {
    const { start, finish, clock, uploadedKeys, head, readFile } = t.context;
    const ticket = await start();
    const expectedKey = `${CloudStorage.prefixPath}/2026-12/15/${ticket.fileUUID}/${ticket.fileUUID}.pdf`;
    t.is(ticket.ossFilePath, expectedKey);

    clock.setSystemTime(afterMidnight);
    putWithTicket(ticket, uploadedKeys);
    await finish(ticket.fileUUID);

    t.deepEqual([...uploadedKeys], [expectedKey]);
    t.deepEqual(head.args, [[expectedKey]]);
    t.is((await readFile(ticket.fileUUID)).file_url, `${ticket.ossDomain}/${expectedKey}`);
});

testUpload.serial("confirms a live pre-update reservation across midnight", async t => {
    const { start, finish, clock, uploadedKeys, head, redisKey, readFile } = t.context;
    const ticket = await start();
    // The preceding release wrote the same reservation without this field.
    await RedisService.client.hdel(redisKey(ticket.fileUUID), "ossFilePath");
    putWithTicket(ticket, uploadedKeys);

    clock.setSystemTime(afterMidnight);
    await finish(ticket.fileUUID);

    const nextDayKey = ticket.ossFilePath.replace("/2026-12/15/", "/2026-12/16/");
    t.deepEqual(head.args, [[nextDayKey], [ticket.ossFilePath]]);
    t.is((await readFile(ticket.fileUUID)).file_url, `${ticket.ossDomain}/${ticket.ossFilePath}`);
});

testUpload.serial("rejects a next-day object in place of the signed key", async t => {
    const { start, finish, clock, uploadedKeys, head, readFile } = t.context;
    const ticket = await start();
    clock.setSystemTime(afterMidnight);
    uploadedKeys.add(ticket.ossFilePath.replace("/2026-12/15/", "/2026-12/16/"));

    await t.throwsAsync(() => finish(ticket.fileUUID), fileNotFound);
    t.deepEqual(head.args, [[ticket.ossFilePath]]);
    t.is((await readFile(ticket.fileUUID)).file_url, undefined);
});

testUpload.serial("rejects an expired reservation even if the signed object exists", async t => {
    const { start, finish, clock, uploadedKeys, head, redisKey } = t.context;
    const ticket = await start();
    putWithTicket(ticket, uploadedKeys);

    clock.setSystemTime(new Date(2026, 11, 16, 0, 19));
    await RedisService.expire(redisKey(ticket.fileUUID), 0);

    await t.throwsAsync(() => finish(ticket.fileUUID), fileNotFound);
    t.false(head.called);
});
