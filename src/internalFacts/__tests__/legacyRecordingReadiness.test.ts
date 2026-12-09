import test from "ava";
import {
    isLegacyRecordingReady,
    readyLegacyRecordings,
    roomRecordingFactWhere,
} from "../legacyRecordingReadiness";

const completed = {
    status: "stopped",
    sid: "recording-sid",
    beginTime: "2026-09-03T04:00:00.000Z",
    endTime: "2026-09-03T04:00:12.000Z",
};

test("completed Agora recording is ready without probing storage", ava => {
    ava.true(isLegacyRecordingReady(completed));
    ava.true(isLegacyRecordingReady({ ...completed, status: "legacy" }));
});

test("legacy room-end recordings do not require the new lifecycle status", ava => {
    ava.true(isLegacyRecordingReady({ ...completed, status: "recording" }));
    ava.false(isLegacyRecordingReady({ ...completed, sid: "" }));
    ava.false(isLegacyRecordingReady({ ...completed, endTime: completed.beginTime }));
    ava.false(isLegacyRecordingReady({ ...completed, endTime: "invalid" }));
});

test("Agora replay rows exclude acquired, failed, empty and zero-duration attempts", ava => {
    const playable = { ...completed, id: "playable" };
    const rows = readyLegacyRecordings([
        playable,
        { ...completed, id: "acquired", status: "acquired" },
        { ...completed, id: "failed", status: "failed" },
        { ...completed, id: "empty-sid", sid: "" },
        { ...completed, id: "empty-duration", endTime: completed.beginTime },
    ]);

    ava.deepEqual(rows, [playable]);
});

test("binding facts never expose soft-deleted recording attempts", ava => {
    ava.deepEqual(roomRecordingFactWhere("room-1"), {
        room_uuid: "room-1",
        is_delete: false,
    });
});
