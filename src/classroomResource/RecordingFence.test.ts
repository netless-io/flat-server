import test from "ava";
import type { DataSource, EntityManager } from "typeorm";
import { RecordingFenceError, withRecordingStartFence } from "./RecordingFence";

type State = {
    bindingSource: string;
    activeCount: number;
    sawForUpdate: boolean;
    activeQuery?: string;
};

function serializedDataSource(state: State): DataSource {
    let tail = Promise.resolve();
    const manager = {
        query: async (sql: string): Promise<unknown[]> => {
            if (sql.includes("FROM rooms")) {
                state.sawForUpdate ||= sql.includes("FOR UPDATE");
                return [
                    {
                        roomStatus: "Started",
                        hasRecord: false,
                        profileKey: "agora-v1",
                        bindingSource: state.bindingSource,
                        rtcChannelName: "rtc-generation",
                    },
                ];
            }
            if (sql.includes("FROM room_records")) {
                state.activeQuery = sql;
                return Array.from({ length: state.activeCount }, (_, index) => ({ id: index + 1 }));
            }
            return [];
        },
    } as unknown as EntityManager;
    return {
        transaction: async <T>(work: (manager: EntityManager) => Promise<T>): Promise<T> => {
            let release!: () => void;
            const mine = new Promise<void>(resolve => {
                release = resolve;
            });
            const previous = tail;
            tail = mine;
            await previous;
            try {
                return await work(manager);
            } finally {
                release();
            }
        },
    } as unknown as DataSource;
}

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => {
        resolve = done;
    });
    return { promise, resolve };
}

test("recording first holds the room row until active fact is durable", async ava => {
    const state: State = { bindingSource: "reservation", activeCount: 0, sawForUpdate: false };
    const db = serializedDataSource(state);
    const remoteEntered = deferred();
    const allowRemoteReturn = deferred();
    const recording = withRecordingStartFence(db, "room-1", "teacher", async () => {
        remoteEntered.resolve();
        await allowRemoteReturn.promise;
        state.activeCount = 1; // RoomRecordDAO insert in the same transaction.
    });
    await remoteEntered.promise;

    let migrationObserved: number | undefined;
    const migration = db.transaction(async manager => {
        const rows = (await manager.query("SELECT id FROM room_records FOR UPDATE")) as Array<{
            id: number;
        }>;
        migrationObserved = rows.length;
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    ava.is(migrationObserved, undefined, "migration must wait for the recording transaction");
    allowRemoteReturn.resolve();
    await recording;
    await migration;
    ava.is(migrationObserved, 1);
    ava.true(state.sawForUpdate);
});

test("migration fence first rejects recording before any remote request", async ava => {
    const state: State = { bindingSource: "reservation", activeCount: 0, sawForUpdate: false };
    const db = serializedDataSource(state);
    await db.transaction(async () => {
        state.bindingSource = "provider_migration_switching";
    });
    let remoteCalls = 0;
    const error = await ava.throwsAsync(
        withRecordingStartFence(db, "room-2", "teacher", async () => {
            remoteCalls += 1;
        }),
    );
    ava.true(error instanceof RecordingFenceError);
    ava.is((error as RecordingFenceError).kind, "provider_migration");
    ava.is(remoteCalls, 0);
});

test("failed remote acquire rolls back without a durable blocking row", async ava => {
    const state: State = { bindingSource: "reservation", activeCount: 0, sawForUpdate: false };
    const db = serializedDataSource(state);
    await ava.throwsAsync(
        withRecordingStartFence(db, "room-3", "teacher", async () => {
            throw new Error("Agora acquire timeout");
        }),
        { message: "Agora acquire timeout" },
    );
    ava.is(state.activeCount, 0);
    ava.regex(state.activeQuery || "", /INTERVAL 10 MINUTE/);
    ava.regex(state.activeQuery || "", /INTERVAL 25 HOUR/);
    ava.regex(state.activeQuery || "", /stop_failed/);
    ava.regex(state.activeQuery || "", /start_unknown/);
    await db.transaction(async () => {
        state.bindingSource = "provider_migration_switching";
    });
    ava.is(state.bindingSource, "provider_migration_switching");
});
