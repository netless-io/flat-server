// Isolated companion to rehearse-historical-room-slice.py. Never read local service settings.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const Module = require("node:module");
const dir = process.argv[2];
assert.match(dir, /^\/tmp\/flat-history-qa-[\w-]+$/);
const socket = name => path.join(dir, name + ".sock");
for (const name of ["server", "redis"]) assert(fs.statSync(socket(name)).isSocket());
require("reflect-metadata");
require("ts-node/register/transpile-only");
const settings = require("../synthetic-rtc-profiles.cjs");
Object.assign(settings, {
    isTest: true,
    defaultAvatar: () => "https://example.test/avatar",
    Server: { env: "test", joinEarly: 15 },
    Salt: crypto.randomBytes(32).toString("hex"),
    MySQL: { user: "root", db: "qa_restored", host: "127.0.0.1", port: 1 },
    Redis: { host: "127.0.0.1", port: 1 },
});
// The rehearsal uses a synthetic recording origin. Only check the returned
// playlist reference, never fetch third-party media.
const fixture = settings.ClassroomResources.profiles[0];
settings.ClassroomResources.profiles.push({
    ...fixture,
    key: "fixture-legacy-profile",
    channel_code: "fixture-legacy",
    recording_storage_source: "profile",
    cloud_recording: {
        ...fixture.agora.oss,
        bucket: "fixture-bucket",
        folder: "fixtures/original",
    },
});
const Redis = require("ioredis");
const originalLoad = Module._load;
const logger = { debug() {}, info() {}, warn() {}, error() {} };
Module._load = function (request, parent, isMain) {
    if (request === "ioredis" && parent.filename.endsWith("/RedisService.ts"))
        return class extends Redis {
            constructor() {
                super(socket("redis"));
            }
        };
    if (request.endsWith("/logger"))
        return { loggerServer: logger, createLoggerService: () => logger, parseError: e => e.name };
    // Sign-in does not use email, SMS, registration or CAPTCHA providers.
    if (
        parent.filename.includes("/v2/services/user/") &&
        [
            "./utils",
            "../../../utils/SMS",
            "../../../utils/Email",
            "../captcha/ali-captcha-client",
        ].includes(request)
    )
        return {};
    return originalLoad.call(this, request, parent, isMain);
};
const { dataSource: db } = require("../../src/thirdPartyService/TypeORMService");
db.options.extra.socketPath = socket("server");
const redis = require("../../src/thirdPartyService/RedisService").default;
const { RedisKey } = require("../../src/utils/Redis");
const { List } = require("../../src/v1/controller/room/list");
const { PeriodicInfo } = require("../../src/v1/controller/room/info/Periodic");
const { RecordInfo } = require("../../src/v1/controller/room/record/Info");
const { JoinRoom } = require("../../src/v1/controller/room/join");
const { ErrorCode } = require("../../src/ErrorCode");
const { loginEmail } = require("../../src/v2/controllers/login/email");
const { loginPhone } = require("../../src/v2/controllers/login/phone");
const { hash } = require("../../src/utils/Hash");
const { getClassroomResourcePublicConfig } = require("../../src/classroomResource/Registry");
const { DataSource } = require("typeorm");
const originalRedis = new Redis({ path: socket("redis"), db: 1 });
const password = crypto.randomBytes(12).toString("hex");
const email = "member@example.test",
    phone = "+12025550123";
const room = "00000000-0000-4000-8000-000000000031";
const code = "10001234567";
const series = "old-series";
const source = new DataSource({ ...db.options, database: "flat_history_qa" });
async function login(database) {
    const results = [];
    for (const [handler, identity] of [
        [loginEmail, { email }],
        [loginPhone, { phone }],
    ]) {
        const req = { ids: {}, body: { ...identity, password }, DBTransaction: database.manager };
        const reply = {
            jwtSign: async ({ userUUID }) => {
                assert.equal(userUUID, "member");
                return "fixture-signature";
            },
        };
        const res = await handler(req, reply);
        assert.equal(res.status, 0);
        results.push(res.data.userUUID);
        await assert.rejects(
            handler({ ...req, body: { ...identity, password: "wrong" } }, reply),
            e => e.errorCode === ErrorCode.UserOrPasswordIncorrect,
        );
    }
    assert.deepEqual(results, ["member", "member"]);
    return results;
}
async function run() {
    await source.initialize();
    await source.query(
        "UPDATE users SET user_password=?,avatar_url='https://example.test/avatar' WHERE user_uuid='member'",
        [hash(password)],
    );
    await source.query(
        "INSERT INTO user_email(version,user_uuid,user_email) VALUES(1,'member',?)",
        [email],
    );
    await source.query(
        "INSERT INTO user_phone(version,user_uuid,user_name,phone_number) VALUES(1,'member','Fixture member',?)",
        [phone],
    );
    await source.query(
        "INSERT INTO rooms (version,room_uuid,periodic_uuid,owner_uuid,title,room_type,room_status,begin_time,end_time,region,whiteboard_room_uuid,rtc_channel_name,classroom_resource_profile_key,resource_binding_source,resource_bound_at) VALUES(1,?,'','teacher','QA room','OneToOne','Started',UTC_TIMESTAMP(),DATE_ADD(UTC_TIMESTAMP(),INTERVAL 1 HOUR),'cn-hz','qa-board','qa-original-channel','synthetic_agora_v2','user_assignment',UTC_TIMESTAMP())",
        [room],
    );
    await source.query(
        "INSERT INTO room_users(version,room_uuid,user_uuid,rtc_uid) VALUES(1,?,'member',12345)",
        [room],
    );
    const mapping = [RedisKey.roomInviteCode(code), RedisKey.roomInviteCodeReverse(room)];
    await originalRedis.mset(mapping[0], room, mapping[1], code);
    const before = await login(source);
    const [previousRoom] = await source.query(
        "SELECT room_uuid,rtc_channel_name,classroom_resource_profile_key,whiteboard_room_uuid FROM rooms WHERE room_uuid=?",
        [room],
    );
    const profile = getClassroomResourcePublicConfig(previousRoom.classroom_resource_profile_key);
    assert.notEqual(profile.profileKey, settings.ClassroomResources.default_profile_key);
    assert.equal(profile.configVersion, 2);
    const args = [
        "--no-defaults",
        "--protocol=socket",
        "--socket=" + socket("server"),
        "--user=root",
    ];
    const snapshot = execFileSync("mysqldump", [
        ...args,
        "--single-transaction",
        "--set-gtid-purged=OFF",
        "flat_history_qa",
    ]);
    await source.query("CREATE DATABASE qa_restored");
    execFileSync("mysql", [...args, "qa_restored"], {
        input: snapshot,
        stdio: ["pipe", "ignore", "pipe"],
    });
    await db.initialize();
    for (const [table, expected] of Object.entries({
        users: 4,
        rooms: 6,
        room_records: 1,
        room_periodic_users: 2,
        room_users: 6,
    })) {
        for (const ds of [source, db]) {
            const [row] = await ds.query("SELECT COUNT(*) AS n FROM " + table);
            assert.equal(Number(row.n), expected, table);
        }
    }
    console.log(
        "PASS isolated snapshot source and target: 4 users, 6 rooms, 1 recording, 2 series memberships, 6 room memberships",
    );
    const after = await login(db);
    assert.deepEqual(after, before);
    console.log(
        "PASS email and phone sign-in preserve UUID; wrong passwords rejected on both databases",
    );
    const invoke = (Controller, body, userUUID = after[0], type = "all") =>
        new Controller({
            req: {
                user: { userUUID },
                body,
                headers: { "x-internal-token": settings.ClassroomResources.billing_internal_token },
                params: { type },
                query: { page: 1 },
            },
            reply: {},
            logger,
        }).execute();
    const list = async (user, type) => {
        const res = await invoke(List, {}, user, type);
        assert.equal(res.status, 0);
        return res.data;
    };
    const join = () => invoke(JoinRoom, { uuid: code });
    await assert.rejects(join(), e => e.errorCode === ErrorCode.RoomNotFound);
    for (const key of mapping) {
        await redis.client.restore(key, 0, await originalRedis.dumpBuffer(key));
    }
    assert.deepEqual(await redis.client.mget(...mapping), [room, code]);
    const restored = (await list(after[0], "all")).find(item => item.roomUUID === room);
    assert.equal(restored.inviteCode, code);
    const fromList = await invoke(JoinRoom, { uuid: restored.roomUUID });
    assert.equal(fromList.status, 0);
    assert.equal(fromList.data.roomUUID, previousRoom.room_uuid);
    const notEnded = await invoke(RecordInfo, { roomUUID: restored.roomUUID });
    assert.equal(notEnded.code, ErrorCode.RoomNotIsEnded);
    const response = await join();
    assert.equal(response.status, 0);
    assert.equal(response.data.rtcChannelName, previousRoom.rtc_channel_name);
    assert.equal(response.data.roomUUID, previousRoom.room_uuid);
    assert.equal(response.data.classroomResource.profileKey, profile.profileKey);
    assert.equal(response.data.classroomResource.configVersion, 2);
    assert.equal(response.data.whiteboardRoomUUID, previousRoom.whiteboard_room_uuid);
    console.log(
        "PASS missing invite mapping rejected; restored numeric code joins original UUID, profile v2 and original channel",
    );
    const history = await list(after[0], "history");
    assert.deepEqual(
        history.map(item => item.roomUUID),
        ["periodic-instance"],
    );
    const replay = await invoke(RecordInfo, { roomUUID: history[0].roomUUID });
    assert.equal(replay.status, 0);
    assert.equal(replay.data.whiteboardRoomUUID, "original-board-a");
    assert.deepEqual(replay.data.recordingErrors, []);
    assert.deepEqual(
        replay.data.recordInfo.map(item => item.videoURL),
        [
            "https://recordings.example.test/fixtures/original/periodicinstance/fixture-sid_original-fixture-channel.m3u8",
        ],
    );
    console.log(
        "PASS open room resolves by list and invite; history resolves original whiteboard and replay manifest",
    );
    const prior = (await list("teacher", "history")).find(r => r.roomUUID === "starts-at-cutoff");
    assert(prior);
    const ended = await invoke(JoinRoom, { uuid: prior.roomUUID }, "teacher");
    assert.equal(ended.code, ErrorCode.RoomIsEnded);
    console.log("PASS completed ordinary room is listed in history but rejects live re-entry");
    const details = await invoke(PeriodicInfo, { periodicUUID: series });
    assert.equal(details.status, 0);
    assert.deepEqual(
        details.data.rooms.map(r => r.roomUUID),
        ["future-appointment"],
    );
    for (const user of ["outsider", "removed-member"]) {
        assert.equal(
            (await invoke(PeriodicInfo, { periodicUUID: series }, user)).code,
            ErrorCode.PeriodicNotFound,
        );
        for (const type of ["history", "periodic"])
            assert.equal((await list(user, type)).length, 0);
    }
    console.log("PASS series details, history and non-member exclusions");
    assert.deepEqual(
        (await list(after[0], "periodic")).map(r => r.roomUUID),
        ["future-appointment"],
    );
    console.log("PASS original member can find the pending occurrence before rejoining");
}
run()
    .catch(err => {
        console.error(
            err.name,
            err.code,
            err.stack
                .split("\n")
                .filter(s => s.includes("check-room-transfer"))
                .slice(-2),
        );
        process.exitCode = 1;
    })
    .finally(async () => {
        await originalRedis.quit();
        await redis.client.quit();
        if (source.isInitialized) await source.destroy();
        if (db.isInitialized) await db.destroy();
    });
