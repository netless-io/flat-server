import test from "ava";
import { resolveAgoraPlaybackDirectory, agoraRecordingPlaybackPrefix } from "./AgoraPlaybackURL";

const source = {
    vendor: 2,
    region: 0,
    bucket: "synthetic-cloud",
    folder: "agoraCloudRecording",
    prefix: "https://recordings.example.test",
    profileKey: "agora-v3",
};

test("Agora upload folder and playback origin come from the same source without environment overrides", t => {
    const directory = resolveAgoraPlaybackDirectory(source);
    t.is(directory, "https://recordings.example.test/agoraCloudRecording");
    t.is(
        agoraRecordingPlaybackPrefix(directory, "CN-1234"),
        "https://recordings.example.test/agoraCloudRecording/CN1234",
    );
});

test("historical absolute snapshots retain their recorded origin and directory", t => {
    t.is(
        resolveAgoraPlaybackDirectory(source, {
            bucket: "historic",
            prefix: "https://historic.example.test/archive",
        }),
        "https://historic.example.test/archive",
    );
});

test("relative object folders require the same recorded storage source", t => {
    t.is(
        resolveAgoraPlaybackDirectory(source, { bucket: source.bucket, prefix: source.folder }),
        "https://recordings.example.test/agoraCloudRecording",
    );
    t.throws(() =>
        resolveAgoraPlaybackDirectory(source, { bucket: "different", prefix: source.folder }),
    );
    t.throws(() => resolveAgoraPlaybackDirectory(source, { prefix: "unknown/path" }));
});

test("failed historical test snapshots cannot be silently redirected to the online source", t => {
    t.throws(() =>
        resolveAgoraPlaybackDirectory(source, {
            bucket: "local-test-only",
            prefix: "local-test/recording",
        }),
    );
    t.throws(() =>
        resolveAgoraPlaybackDirectory(
            { ...source, prefix: "local-test" },
            { prefix: "local-test/agoraCloudRecording" },
        ),
    );
});

test("relative environment labels resolve to the recorded Alibaba bucket and region", t => {
    const current = {
        ...source,
        region: 6,
        bucket: "synthetic-recordings",
        folder: "recording",
        prefix: "prod",
    };
    const expected = "https://synthetic-recordings.oss-cn-shenzhen.aliyuncs.com/recording";
    t.is(
        resolveAgoraPlaybackDirectory(current, {
            bucket: current.bucket,
            prefix: "prod/recording",
        }),
        expected,
    );
    t.is(
        resolveAgoraPlaybackDirectory(current, { bucket: current.bucket, prefix: "recording" }),
        expected,
    );
    t.is(resolveAgoraPlaybackDirectory(current), expected);
    t.is(agoraRecordingPlaybackPrefix(expected, "CN-room"), expected + "/CNroom");
});

test("the OSS fallback never changes the source account or guesses unsupported storage", t => {
    const current = { ...source, prefix: "prod", folder: "recording" };
    t.throws(() =>
        resolveAgoraPlaybackDirectory(current, {
            bucket: "other-bucket",
            prefix: "prod/recording",
        }),
    );
    t.throws(() => resolveAgoraPlaybackDirectory({ ...current, vendor: 1 }));
    t.throws(() => resolveAgoraPlaybackDirectory({ ...current, region: 999 }));
    t.throws(() => resolveAgoraPlaybackDirectory({ ...current, bucket: "https://not-a-bucket" }));
    t.throws(() =>
        resolveAgoraPlaybackDirectory(current, {
            bucket: current.bucket,
            prefix: "unrelated/path",
        }),
    );
});

test("explicit legacy playback origins and absolute snapshots take precedence over inferred hosts", t => {
    t.is(
        resolveAgoraPlaybackDirectory({ ...source, region: 6 }),
        "https://recordings.example.test/agoraCloudRecording",
    );
    t.is(
        resolveAgoraPlaybackDirectory(
            { ...source, prefix: "prod", region: 6 },
            { bucket: "retired-source", prefix: "https://archive.example.test/original" },
        ),
        "https://archive.example.test/original",
    );
});

test("empty and nested upload folders preserve the actual object directory", t => {
    const current = { ...source, prefix: "prod", region: 10 };
    t.is(
        resolveAgoraPlaybackDirectory({ ...current, folder: "" }),
        "https://synthetic-cloud.oss-ap-southeast-1.aliyuncs.com",
    );
    t.is(
        resolveAgoraPlaybackDirectory({ ...current, folder: "recording/classes" }),
        "https://synthetic-cloud.oss-ap-southeast-1.aliyuncs.com/recording/classes",
    );
});
