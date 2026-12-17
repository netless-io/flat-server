import test from "ava";
import { v4 } from "uuid";
import { ControllerClassParams } from "../../../../../abstract/controller";
import { reserveCloudStorageUpload } from "../../../../../classroomResource/CloudStorageQuotaReservation";
import RedisService from "../../../../../thirdPartyService/RedisService";
import { RedisKey } from "../../../../../utils/Redis";
import { UploadCancel } from "../cancel";

function cancel(userUUID: string, fileUUIDs?: string[]): UploadCancel {
    return new UploadCancel({
        req: { user: { userUUID }, body: { fileUUIDs } },
    } as ControllerClassParams);
}

test("cancels the selected upload ticket and quota reservation only", async t => {
    const owner = v4();
    const otherOwner = v4();
    const first = v4();
    const second = v4();
    const retry = v4();
    const firstTicket = RedisKey.cloudStorageFileInfo(owner, first);
    const secondTicket = RedisKey.cloudStorageFileInfo(owner, second);
    const otherTicket = RedisKey.cloudStorageFileInfo(otherOwner, first);
    const ledger = RedisKey.cloudStorageUploadReservations(owner);
    const otherLedger = RedisKey.cloudStorageUploadReservations(otherOwner);

    try {
        await RedisService.client.set(firstTicket, "pending", "EX", 60);
        await RedisService.client.set(secondTicket, "pending", "EX", 60);
        await RedisService.client.set(otherTicket, "pending", "EX", 60);
        t.true(await reserveCloudStorageUpload(owner, first, 0, 60, 100));
        t.true(await reserveCloudStorageUpload(owner, second, 0, 40, 100));
        t.true(await reserveCloudStorageUpload(otherOwner, first, 0, 5, 100));

        await cancel(owner, [first]).execute();
        t.is(await RedisService.client.exists(firstTicket), 0);
        t.is(await RedisService.client.hget(ledger, first), null);
        t.is(await RedisService.client.exists(secondTicket), 1);
        t.is(await RedisService.client.hget(ledger, second), "40");
        t.is(await RedisService.client.exists(otherTicket), 1);
        t.is(await RedisService.client.hget(otherLedger, first), "5");
        t.true(await reserveCloudStorageUpload(owner, retry, 0, 60, 100));
        const retryTicket = RedisKey.cloudStorageFileInfo(owner, retry);
        await RedisService.client.set(retryTicket, "pending", "EX", 60);

        await cancel(owner).execute();
        t.is(await RedisService.client.exists(secondTicket), 0);
        t.is(await RedisService.client.hget(ledger, second), null);
        t.is(await RedisService.client.exists(retryTicket), 0);
        t.is(await RedisService.client.hget(ledger, retry), null);
        t.is(await RedisService.client.hget(otherLedger, first), "5");
    } finally {
        await RedisService.client.del(
            firstTicket,
            secondTicket,
            otherTicket,
            RedisKey.cloudStorageFileInfo(owner, retry),
            ledger,
            otherLedger,
        );
    }
});
