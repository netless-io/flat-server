import test from "ava";
import { agoraStorageRegion } from "./AgoraStorageRegion";
import { recordingStorageConfig } from "./RecordingStorageConfig";

test("numeric storage region codes keep their original meaning", t => {
    for (const vendor of [1, 2, 3, 5, 6, 7, 8, 11]) {
        t.is(agoraStorageRegion(vendor, 0), 0);
        t.is(agoraStorageRegion(vendor, "3"), 3);
    }
});

test("Alibaba SDK identifiers map to the documented Agora enum, independent of deployment", t => {
    t.is(agoraStorageRegion(2, "oss-cn-hangzhou"), 0);
    t.is(agoraStorageRegion(2, "cn-shanghai"), 1);
    t.is(agoraStorageRegion(2, "CN_Beijing"), 3);
    t.is(agoraStorageRegion(2, "oss-ap-southeast-1"), 10);
});

test("unknown regions never turn into null or silently use region zero", t => {
    for (const value of ["", "unknown", "https://example.test", -1, NaN]) {
        t.throws(() => agoraStorageRegion(2, value));
    }
    t.throws(() => agoraStorageRegion(1, "oss-cn-hangzhou"));
});

test("profile conversion normalizes only the Agora API region, retaining its OSS fields", t => {
    const oss = {
        vendor: 2,
        region: "oss-cn-beijing",
        bucket: "synthetic-bucket",
        access_id: "synthetic-id",
        access_secret: "synthetic-secret",
        folder: "archive",
        prefix: "https://example.test",
    };
    const converted = recordingStorageConfig({ recording_provider: "agora", agora: { oss } });
    t.deepEqual(converted, { ...oss, region: 3 });
    t.is(oss.region, "oss-cn-beijing");
});
