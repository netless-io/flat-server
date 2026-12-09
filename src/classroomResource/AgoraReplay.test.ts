import test from "ava";
import { AgoraReplayFact, buildAgoraReplay } from "./AgoraReplay";
import { resolveAgoraPlaybackDirectory } from "./AgoraPlaybackURL";

const fact: AgoraReplayFact = {
    begin_time: new Date(1000),
    end_time: new Date(4000),
    agora_sid: "sid",
    recording_status: "recording",
    recording_storage_prefix: "",
    recording_storage_bucket: "",
    classroom_resource_profile_key: "agora",
    max_visible_slots: null,
};

test("a bad Agora source cannot hide other segments or invalidate common replay context", t => {
    const result = buildAgoraReplay("CN-room", [fact, { ...fact, agora_sid: "bad" }], row => {
        if (row.agora_sid === "bad") throw Error("private configuration must never reach clients");
        return "https://agora.example.test/recording";
    });
    t.is(result.recordInfo.length, 1);
    t.is(
        result.recordInfo[0].videoURL,
        "https://agora.example.test/recording/CNroom/sid_CN-room.m3u8",
    );
    t.deepEqual(result.recordingErrors, [
        {
            beginTime: 1000,
            endTime: 4000,
            recordingID: "bad",
            recordingProvider: "agora",
            code: "source_unavailable",
        },
    ]);
});

test("Agora readiness keeps ended recording rows but excludes failed starts and other providers", t => {
    const result = buildAgoraReplay(
        "room",
        [
            fact,
            { ...fact, agora_sid: "failed", recording_status: "failed" },
            { ...fact, agora_sid: "openflat" },
        ],
        row => (row.agora_sid === "openflat" ? null : "https://agora.example.test"),
    );
    t.is(result.recordInfo.length, 1);
    t.deepEqual(result.recordingErrors, []);
});

test("legacy environment snapshots and new folder snapshots produce playable Agora rows", t => {
    const source = {
        profileKey: "agora",
        vendor: 2,
        region: 6,
        bucket: "synthetic-recordings",
        prefix: "prod",
        folder: "recording",
    };
    const rows = ["prod/recording", "recording"].map((prefix, index) => ({
        ...fact,
        agora_sid: `sid-${index}`,
        recording_status: "stopped",
        recording_storage_bucket: source.bucket,
        recording_storage_prefix: prefix,
    }));
    const result = buildAgoraReplay("CN-room", rows, row =>
        resolveAgoraPlaybackDirectory(source, {
            bucket: row.recording_storage_bucket,
            prefix: row.recording_storage_prefix,
        }),
    );
    t.deepEqual(result.recordingErrors, []);
    t.deepEqual(
        result.recordInfo.map(row => row.videoURL),
        [
            "https://synthetic-recordings.oss-cn-shenzhen.aliyuncs.com/recording/CNroom/sid-0_CN-room.m3u8",
            "https://synthetic-recordings.oss-cn-shenzhen.aliyuncs.com/recording/CNroom/sid-1_CN-room.m3u8",
        ],
    );
});

test("recording filenames use their captured channel after provider migration", t => {
    const migrated = { ...fact, recording_channel_name: "migrated-channel" };
    const result = buildAgoraReplay(
        "CN-room",
        [migrated],
        () => "https://recordings.example.test/recording",
    );
    t.is(
        result.recordInfo[0].videoURL,
        "https://recordings.example.test/recording/CNroom/sid_migrated-channel.m3u8",
    );
});
