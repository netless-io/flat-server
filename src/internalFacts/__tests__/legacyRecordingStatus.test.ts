import test from "ava";
import { DataSource } from "typeorm";
import { RoomRecordModel } from "../../model/room/RoomRecord";
import { RoomModel } from "../../model/room/Room";
import { legacyRecordingStatusQuery, legacyRecordingStatuses } from "../legacyRecordingStatus";

const row = {
    roomUUID: "room",
    profileKey: "agora",
    status: "recording",
    sid: "sid",
    beginTime: "2026-09-05T03:51:00Z",
    endTime: "2026-09-05T03:51:45Z",
};

test("batch SQL does not discard valid Agora recording rows before readiness", async t => {
    // Build real TypeORM metadata and SQL without connecting or loading runtime
    // configuration. No database or protected YAML is needed for this test.
    const source = new DataSource({
        type: "mysql",
        database: "test",
        entities: [RoomRecordModel, RoomModel],
    });
    await (source as any).buildMetadatas();
    const query = legacyRecordingStatusQuery(source.getRepository(RoomRecordModel), ["room"]);
    const [sql, params] = query.getQueryAndParameters();
    const where = sql.slice(sql.indexOf("WHERE"));
    t.false(where.includes("recording_status"));
    t.true(where.includes("room_status"));
    t.true(where.includes("is_delete"));
    t.deepEqual(params, ["room", "Stopped"]);
});

test("batch replay status preserves ended Agora segments despite old stop timeouts", t => {
    t.deepEqual(
        legacyRecordingStatuses(["room", "empty"], [row], key => key),
        { room: true, empty: false },
    );
    t.deepEqual(
        legacyRecordingStatuses(["room"], [{ ...row, status: "legacy" }], key => key),
        { room: true },
    );
});

test("OpenFlat and invalid Agora facts cannot make an Agora replay ready", t => {
    for (const invalid of [
        { ...row, profileKey: "openflat_rtc" },
        { ...row, sid: "" },
        { ...row, status: "failed" },
        { ...row, status: "acquired" },
        { ...row, status: "start_unknown" },
        { ...row, endTime: row.beginTime },
    ]) {
        t.deepEqual(
            legacyRecordingStatuses(["room"], [invalid], key => key),
            { room: false },
        );
    }
});
