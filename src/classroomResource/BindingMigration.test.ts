import test from "ava";
import { DataSource } from "typeorm";
import { AgoraHTTPRequest } from "./AgoraChannelControl";
import { providerMigrationRTCChannelName } from "./RTCChannel";
import { migrateRoomBinding } from "./BindingMigration";
import {
    getClassroomResourceProfile,
    getDefaultClassroomResourceProfile,
    listClassroomResourcePublicConfigs,
} from "./Registry";

test("explicit room binding migration is atomic and audited", async ava => {
    const source = getDefaultClassroomResourceProfile();
    const target = listClassroomResourcePublicConfigs().find(
        item => item.profileKey !== source.key,
    );
    if (!target) {
        ava.pass("test configuration has only one profile");
        return;
    }
    const writes: Array<{ sql: string; params: unknown[] }> = [];
    let migrationStatus: "switching" | "completed" | undefined;
    let bindingSource = "reservation";
    const manager = {
        query: async (sql: string, params: unknown[] = []): Promise<unknown[]> => {
            if (
                sql.includes("FROM classroom_resource_binding_migrations") &&
                sql.includes("WHERE operation_id")
            ) {
                return migrationStatus
                    ? [
                          {
                              operationID: params[0],
                              roomUUID: "room-migrate",
                              sourceProfileKey: source.key,
                              targetProfileKey: target.profileKey,
                              reason: "operator-confirmed incident failover",
                              operatorUUID: "admin-user",
                              status: migrationStatus,
                              migratedAt: new Date(),
                          },
                      ]
                    : [];
            }
            if (sql.includes("FROM classroom_resource_binding_migrations")) return [];
            if (sql.includes("FROM rooms")) {
                return [{ roomUUID: "room-migrate", profileKey: source.key, bindingSource }];
            }
            if (sql.includes("FROM room_records")) return [];
            writes.push({ sql, params });
            if (sql.includes("INSERT INTO classroom_resource_binding_migrations")) {
                migrationStatus = "switching";
            }
            if (sql.includes("provider_migration_switching")) {
                bindingSource = "provider_migration_switching";
            }
            if (
                sql.includes("UPDATE classroom_resource_binding_migrations") &&
                sql.includes("status = 'completed'")
            ) {
                migrationStatus = "completed";
            }
            return [];
        },
    };
    const dataSource = {
        transaction: async <T>(callback: (value: typeof manager) => Promise<T>): Promise<T> =>
            callback(manager),
    } as unknown as DataSource;

    const result = await migrateRoomBinding(
        dataSource,
        "room-migrate",
        {
            operationID: "36bda908-e6d7-4f08-85ee-3a2e5a629888",
            expectedProfileKey: source.key,
            targetProfileKey: target.profileKey,
            reason: "operator-confirmed incident failover",
            operatorUUID: "admin-user",
        },
        { disconnectSource: async () => undefined },
    );

    ava.false(result.duplicate);
    ava.is(result.sourceProfileKey, source.key);
    ava.is(result.targetProfileKey, target.profileKey);
    ava.is(
        result.rtcChannelName,
        providerMigrationRTCChannelName("room-migrate", "36bda908-e6d7-4f08-85ee-3a2e5a629888"),
    );
    ava.is(writes.length, 4);
    ava.true(writes[0].sql.includes("INSERT INTO classroom_resource_binding_migrations"));
    ava.true(writes[1].sql.includes("provider_migration_switching"));
    ava.true(writes[2].sql.includes("UPDATE rooms"));
    ava.is(writes[2].params[1], result.rtcChannelName);
    ava.true(writes[3].sql.includes("UPDATE classroom_resource_binding_migrations"));
});

test("same-AppID Agora profile migration is safe because it allocates a new channel", async ava => {
    const source = getDefaultClassroomResourceProfile();
    const target = listClassroomResourcePublicConfigs().find(
        item =>
            item.profileKey !== source.key &&
            item.rtcProvider === "agora" &&
            item.agoraAppID === source.agora.appId,
    );
    if (!target) {
        ava.fail("test configuration requires a same-AppID Agora target");
        return;
    }
    const operationID = "9e1879bb-6d1c-47bd-9693-4d6164fc7b4b";
    let status: "switching" | "completed" | undefined;
    let bindingSource = "reservation";
    let channel = "legacy-agora-channel";
    const manager = {
        query: async (sql: string, params: unknown[] = []): Promise<unknown[]> => {
            if (sql.includes("WHERE operation_id")) {
                return status
                    ? [
                          {
                              operationID,
                              roomUUID: "same-app-room",
                              sourceProfileKey: source.key,
                              targetProfileKey: target.profileKey,
                              targetRTCChannelName: providerMigrationRTCChannelName(
                                  "same-app-room",
                                  operationID,
                              ),
                              reason: "same account rotation",
                              operatorUUID: "admin-user",
                              status,
                              migratedAt: new Date(),
                          },
                      ]
                    : [];
            }
            if (sql.includes("FROM classroom_resource_binding_migrations")) return [];
            if (sql.includes("FROM rooms")) {
                return [
                    {
                        roomUUID: "same-app-room",
                        profileKey: source.key,
                        bindingSource,
                        rtcChannelName: channel,
                    },
                ];
            }
            if (sql.includes("FROM room_records")) return [];
            if (sql.includes("INSERT INTO classroom_resource_binding_migrations")) {
                status = "switching";
            } else if (sql.includes("provider_migration_switching")) {
                bindingSource = "provider_migration_switching";
            } else if (sql.includes("SET classroom_resource_profile_key = ?")) {
                channel = String(params[1]);
                bindingSource = "provider_migration";
            } else if (sql.includes("status = 'completed'")) {
                status = "completed";
            }
            return [];
        },
    };
    const dataSource = {
        transaction: async <T>(callback: (value: typeof manager) => Promise<T>): Promise<T> =>
            callback(manager),
    } as unknown as DataSource;
    let disconnectCalls = 0;
    const result = await migrateRoomBinding(
        dataSource,
        "same-app-room",
        {
            operationID,
            expectedProfileKey: source.key,
            targetProfileKey: target.profileKey,
            reason: "same account rotation",
            operatorUUID: "admin-user",
        },
        { disconnectSource: async () => void (disconnectCalls += 1) },
    );
    ava.is(result.targetProfileKey, target.profileKey);
    ava.not(result.rtcChannelName, "legacy-agora-channel");
    ava.is(disconnectCalls, 1);
});

test("migration rejects an active recording before changing the room", async ava => {
    const source = getDefaultClassroomResourceProfile();
    const target = listClassroomResourcePublicConfigs().find(
        item => item.profileKey !== source.key,
    );
    if (!target) {
        ava.pass("test configuration has only one profile");
        return;
    }
    let writeCount = 0;
    const manager = {
        query: async (sql: string): Promise<unknown[]> => {
            if (sql.includes("FROM classroom_resource_binding_migrations")) return [];
            if (sql.includes("FROM rooms")) {
                return [
                    {
                        roomUUID: "room-recording",
                        profileKey: source.key,
                        bindingSource: "reservation",
                    },
                ];
            }
            if (sql.includes("FROM room_records")) return [{ id: 1 }];
            writeCount += 1;
            return [];
        },
    };
    const dataSource = {
        transaction: async <T>(callback: (value: typeof manager) => Promise<T>): Promise<T> =>
            callback(manager),
    } as unknown as DataSource;

    const error = await ava.throwsAsync(() =>
        migrateRoomBinding(
            dataSource,
            "room-recording",
            {
                operationID: "2a5f2eb0-1417-45f2-bfa6-5a6812093fe0",
                expectedProfileKey: source.key,
                targetProfileKey: target.profileKey,
                reason: "incident",
                operatorUUID: "admin-user",
            },
            { disconnectSource: async () => undefined },
        ),
    );
    ava.regex(error?.message || "", /active recording/);
    ava.is(writeCount, 0);
});

test("migration never activates target when source disconnect is not confirmed", async ava => {
    const source = getDefaultClassroomResourceProfile();
    const target = listClassroomResourcePublicConfigs().find(
        item => item.profileKey !== source.key && item.rtcProvider !== source.rtcProvider,
    );
    if (!target) {
        ava.pass("test configuration has no cross-provider target");
        return;
    }
    let targetActivated = false;
    const manager = {
        query: async (sql: string): Promise<unknown[]> => {
            if (sql.includes("FROM classroom_resource_binding_migrations")) return [];
            if (sql.includes("FROM rooms")) {
                return [
                    {
                        roomUUID: "room-disconnect-failure",
                        profileKey: source.key,
                        bindingSource: "reservation",
                    },
                ];
            }
            if (sql.includes("FROM room_records")) return [];
            if (sql.includes("SET classroom_resource_profile_key = ?")) targetActivated = true;
            return [];
        },
    };
    const dataSource = {
        transaction: async <T>(callback: (value: typeof manager) => Promise<T>): Promise<T> =>
            callback(manager),
    } as unknown as DataSource;

    await ava.throwsAsync(
        migrateRoomBinding(
            dataSource,
            "room-disconnect-failure",
            {
                operationID: "c18aa892-8db3-43ee-8e72-7a02876ebc4f",
                expectedProfileKey: source.key,
                targetProfileKey: target.profileKey,
                reason: "incident",
                operatorUUID: "admin-user",
            },
            {
                disconnectSource: async () => {
                    throw new Error("source still online");
                },
            },
        ),
        { message: "source still online" },
    );
    ava.false(targetActivated);
});

test("replaying a completed operation does not disconnect the source twice", async ava => {
    const source = getDefaultClassroomResourceProfile();
    const target = listClassroomResourcePublicConfigs().find(
        item => item.profileKey !== source.key && item.rtcProvider !== source.rtcProvider,
    );
    if (!target) {
        ava.pass("test configuration has no cross-provider target");
        return;
    }
    const operationID = "7d5a2b79-f08b-4786-98b7-ddd032ad7e70";
    let migrationStatus: "switching" | "completed" | undefined;
    let bindingSource = "reservation";
    let disconnectCalls = 0;
    const manager = {
        query: async (sql: string): Promise<unknown[]> => {
            if (
                sql.includes("FROM classroom_resource_binding_migrations") &&
                sql.includes("WHERE operation_id")
            ) {
                return migrationStatus
                    ? [
                          {
                              operationID,
                              roomUUID: "room-idempotent",
                              sourceProfileKey: source.key,
                              targetProfileKey: target.profileKey,
                              reason: "incident",
                              operatorUUID: "admin-user",
                              status: migrationStatus,
                              migratedAt: new Date(),
                          },
                      ]
                    : [];
            }
            if (sql.includes("FROM classroom_resource_binding_migrations")) return [];
            if (sql.includes("FROM rooms")) {
                return [{ roomUUID: "room-idempotent", profileKey: source.key, bindingSource }];
            }
            if (sql.includes("FROM room_records")) return [];
            if (sql.includes("INSERT INTO classroom_resource_binding_migrations")) {
                migrationStatus = "switching";
            }
            if (sql.includes("provider_migration_switching")) {
                bindingSource = "provider_migration_switching";
            }
            if (
                sql.includes("UPDATE classroom_resource_binding_migrations") &&
                sql.includes("status = 'completed'")
            ) {
                migrationStatus = "completed";
            }
            return [];
        },
    };
    const dataSource = {
        transaction: async <T>(callback: (value: typeof manager) => Promise<T>): Promise<T> =>
            callback(manager),
    } as unknown as DataSource;
    const request = {
        operationID,
        expectedProfileKey: source.key,
        targetProfileKey: target.profileKey,
        reason: "incident",
        operatorUUID: "admin-user",
    };
    const dependencies = {
        disconnectSource: async () => {
            disconnectCalls += 1;
        },
    };

    const first = await migrateRoomBinding(dataSource, "room-idempotent", request, dependencies);
    const replay = await migrateRoomBinding(dataSource, "room-idempotent", request, dependencies);
    ava.false(first.duplicate);
    ava.true(replay.duplicate);
    ava.is(disconnectCalls, 1);
});

test("Agora migration persists its durable ban rule and replay does not create another", async ava => {
    const sourceConfig = listClassroomResourcePublicConfigs().find(
        item => item.rtcProvider === "agora",
    );
    if (!sourceConfig) {
        ava.pass("test configuration has no Agora source");
        return;
    }
    const source = getClassroomResourceProfile(sourceConfig.profileKey);
    const target = listClassroomResourcePublicConfigs().find(
        item => item.profileKey !== source.key && item.rtcProvider !== source.rtcProvider,
    );
    if (!target) {
        ava.pass("test configuration has no cross-provider target");
        return;
    }
    const operationID = "f6c12999-e6f2-4fc8-b017-62323875c97f";
    let migrationStatus: "switching" | "completed" | undefined;
    let bindingSource = "reservation";
    let profileKey = source.key;
    let preexistingRuleIDs: string | null = null;
    let disconnectRuleIDs: string | null = null;
    let kickCount = 0;
    const manager = {
        query: async (sql: string, params: unknown[] = []): Promise<unknown[]> => {
            if (
                sql.includes("FROM classroom_resource_binding_migrations") &&
                sql.includes("WHERE operation_id")
            ) {
                return migrationStatus
                    ? [
                          {
                              operationID,
                              roomUUID: "room-agora-evidence",
                              sourceProfileKey: source.key,
                              targetProfileKey: target.profileKey,
                              reason: "incident",
                              operatorUUID: "admin-user",
                              status: migrationStatus,
                              migratedAt: new Date(),
                              sourcePreexistingRuleIDs: preexistingRuleIDs,
                              sourceDisconnectRuleIDs: disconnectRuleIDs,
                              sourceDisconnectRulesReleasedAt: null,
                          },
                      ]
                    : [];
            }
            if (sql.includes("FROM classroom_resource_binding_migrations")) return [];
            if (sql.includes("FROM rooms")) {
                return [
                    {
                        roomUUID: "room-agora-evidence",
                        profileKey,
                        bindingSource,
                        rtcChannelName: "legacy-agora-generation",
                    },
                ];
            }
            if (sql.includes("FROM room_records")) return [];
            if (sql.includes("INSERT INTO classroom_resource_binding_migrations")) {
                migrationStatus = "switching";
            } else if (sql.includes("source_preexisting_rule_ids = ?")) {
                preexistingRuleIDs = String(params[0]);
            } else if (sql.includes("source_disconnect_rule_ids = ?")) {
                disconnectRuleIDs = String(params[0]);
            } else if (sql.includes("provider_migration_switching")) {
                bindingSource = "provider_migration_switching";
            } else if (sql.includes("SET classroom_resource_profile_key = ?")) {
                profileKey = String(params[0]);
                bindingSource = "provider_migration";
            } else if (sql.includes("status = 'completed'")) {
                migrationStatus = "completed";
            }
            return [];
        },
    };
    const dataSource = {
        transaction: async <T>(callback: (value: typeof manager) => Promise<T>): Promise<T> =>
            callback(manager),
    } as unknown as DataSource;
    const agoraRequest: AgoraHTTPRequest = async (url, init) => {
        if (url.includes("channel/user")) {
            return { status: 200, data: { success: true, data: { channel_exist: false } } };
        }
        if (init.method === "POST") {
            kickCount += 1;
            ava.is((init.data as { cname: string }).cname, "legacy-agora-generation");
            return { status: 200, data: { status: "success", id: 777 } };
        }
        return {
            status: 200,
            data: {
                status: "success",
                rules:
                    kickCount === 0
                        ? []
                        : [
                              {
                                  id: 777,
                                  appid: source.agora.appId,
                                  cname: "legacy-agora-generation",
                                  privileges: ["join_channel"],
                              },
                          ],
            },
        };
    };
    const request = {
        operationID,
        expectedProfileKey: source.key,
        targetProfileKey: target.profileKey,
        reason: "incident",
        operatorUUID: "admin-user",
    };
    const dependencies = {
        agoraOptions: {
            request: agoraRequest,
            origin: "https://agora.example.test",
            confirmationAttempts: 2,
            confirmationIntervalMs: 0,
        },
    };

    const first = await migrateRoomBinding(
        dataSource,
        "room-agora-evidence",
        request,
        dependencies,
    );
    const replay = await migrateRoomBinding(
        dataSource,
        "room-agora-evidence",
        request,
        dependencies,
    );
    ava.false(first.duplicate);
    ava.true(replay.duplicate);
    ava.is(kickCount, 1);
    ava.deepEqual(JSON.parse(disconnectRuleIDs || "[]"), [777]);
});
