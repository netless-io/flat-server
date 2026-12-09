import test from "ava";
import { recordingStorageConfig, RecordingStorageConfig } from "./RecordingStorageConfig";

const legacy: RecordingStorageConfig = {
    vendor: 2,
    region: 0,
    bucket: "synthetic-cloud-bucket",
    access_id: "synthetic-id",
    access_secret: "synthetic-secret",
    folder: "agoraCloudRecording",
    prefix: "https://recordings.example.test",
};
const local: RecordingStorageConfig = {
    vendor: 2,
    region: 0,
    bucket: "local-test-only",
    access_id: "local-test-only",
    access_secret: "local-test-only",
    folder: "recording",
    prefix: "local-test",
};

test("Agora upload and playback use its referenced OSS config even in a local test profile", t => {
    const storage = recordingStorageConfig({
        recording_provider: "agora",
        agora: { oss: legacy },
        cloud_recording: local,
    });
    t.deepEqual(storage, legacy);
    t.is(storage.folder, "agoraCloudRecording");
    t.is(storage.prefix, "https://recordings.example.test");
});

test("an explicit new Agora revision overrides the historical source selector", t => {
    const old = {
        recording_provider: "agora" as const,
        recording_storage_source: "profile" as const,
        agora: { oss: legacy },
        cloud_recording: local,
    };
    t.is(recordingStorageConfig(old), local);
    t.deepEqual(recordingStorageConfig({ ...old, recording_storage_source: "agora" }), legacy);
});

test("OpenFlat uses its own storage and never consumes the referenced Agora OSS", t => {
    t.is(
        recordingStorageConfig({
            recording_provider: "openflat_rtc",
            agora: { oss: legacy },
            cloud_recording: local,
        }),
        local,
    );
    t.deepEqual(
        recordingStorageConfig({ recording_provider: "openflat_rtc", agora: { oss: legacy } }),
        {},
    );
});

test("missing Agora OSS cannot silently fall back to test placeholders", t => {
    t.throws(
        () => recordingStorageConfig({ recording_provider: "agora", cloud_recording: local }),
        {
            message: "Agora recording requires OSS configuration in the referenced Agora account",
        },
    );
});

test("an operator-confirmed recording region leaves the referenced OSS account intact", t => {
    const storage = recordingStorageConfig({
        recording_provider: "agora",
        recording_region: 6,
        recording_vendor: 2,
        agora: { oss: { ...legacy, vendor: 0, region: "deployment-specific-region" } },
    });
    t.deepEqual(storage, { ...legacy, region: 6 });
});
