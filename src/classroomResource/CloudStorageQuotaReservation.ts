import RedisService from "../thirdPartyService/RedisService";
import { RedisKey } from "../utils/Redis";

export async function reserveCloudStorageUpload(
    userUUID: string,
    fileUUID: string,
    usedBytes: number,
    fileSize: number,
    quotaBytes: number,
    ttlSeconds = 1200,
): Promise<boolean> {
    const ttl = Number.isSafeInteger(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : 1200;
    const script = `
        local values = redis.call('HVALS', KEYS[1])
        local reserved = 0
        for _, value in ipairs(values) do reserved = reserved + tonumber(value) end
        local previous = tonumber(redis.call('HGET', KEYS[1], ARGV[1]) or '0')
        reserved = reserved - previous
        if tonumber(ARGV[2]) + reserved + tonumber(ARGV[3]) > tonumber(ARGV[4]) then return 0 end
        redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
        redis.call('EXPIRE', KEYS[1], ARGV[5])
        return 1
    `;
    const accepted = await RedisService.client.eval(
        script,
        1,
        RedisKey.cloudStorageUploadReservations(userUUID),
        fileUUID,
        String(usedBytes),
        String(fileSize),
        String(quotaBytes),
        String(ttl),
    );
    return Number(accepted) === 1;
}

export async function releaseCloudStorageUpload(userUUID: string, fileUUID: string): Promise<void> {
    await RedisService.client.hdel(RedisKey.cloudStorageUploadReservations(userUUID), fileUUID);
}
