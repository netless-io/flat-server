import test from "ava";
import fs from "fs";
import path from "path";
import {
    initialRTCChannelName,
    isStableRTCTokenBinding,
    providerMigrationRTCChannelName,
    reconcileLegacyRTCChannelNames,
} from "./RTCChannel";
import { getClassroomResourceProfile, listClassroomResourcePublicConfigs } from "./Registry";
import type { DataSource } from "typeorm";

test("RTC channel DDL keeps expand and contract as separate deployment phases", ava => {
    const expand = fs.readFileSync(
        path.resolve(
            __dirname,
            "../../scripts/migration/2026-08-18_provider-migration-hardening/migration.sql",
        ),
        "utf8",
    );
    const contract = fs.readFileSync(
        path.resolve(
            __dirname,
            "../../scripts/migration/2026-08-18_rtc-channel-contract/migration.sql",
        ),
        "utf8",
    );
    const generator = fs.readFileSync(
        path.resolve(__dirname, "../../scripts/migration/generate-current-schema.ts"),
        "utf8",
    );

    ava.regex(expand, /ADD COLUMN `rtc_channel_name` VARCHAR\(64\) NULL/);
    ava.false(
        /MODIFY COLUMN `rtc_channel_name` VARCHAR\(64\) NOT NULL/.test(expand),
        "expand must remain safe for old room writers",
    );
    ava.regex(contract, /rtc_channel_name` IS NULL OR TRIM\(`rtc_channel_name`\) = ''/);
    ava.regex(contract, /SIGNAL SQLSTATE '45000'/);
    ava.regex(contract, /MODIFY COLUMN `rtc_channel_name` VARCHAR\(64\) NOT NULL/);
    ava.true(
        generator.indexOf("2026-08-18_provider-migration-hardening") <
            generator.indexOf("2026-08-18_rtc-channel-contract"),
        "empty-schema generation must apply expand before contract",
    );
});

test("provider migration channel generations are deterministic, distinct, and <=64 bytes", ava => {
    const roomUUID = "123e4567-e89b-12d3-a456-426614174000";
    const first = providerMigrationRTCChannelName(roomUUID, "36bda908-e6d7-4f08-85ee-3a2e5a629888");
    const replay = providerMigrationRTCChannelName(
        roomUUID,
        "36bda908-e6d7-4f08-85ee-3a2e5a629888",
    );
    const reverse = providerMigrationRTCChannelName(
        roomUUID,
        "2a5f2eb0-1417-45f2-bfa6-5a6812093fe0",
    );
    ava.is(first, replay);
    ava.not(first, reverse);
    ava.true(Buffer.byteLength(first, "utf8") <= 64);
    ava.regex(first, /^openflat-m-/);
});

test("public token binding rejects migration fences and channel-generation races", ava => {
    const stable = {
        classroom_resource_profile_key: "agora-v1",
        resource_binding_source: "reservation",
        rtc_channel_name: "channel-generation-1",
    };
    ava.true(isStableRTCTokenBinding(stable, { ...stable }, "room-1"));
    ava.false(
        isStableRTCTokenBinding(
            stable,
            { ...stable, resource_binding_source: "provider_migration_switching" },
            "room-1",
        ),
    );
    ava.false(
        isStableRTCTokenBinding(
            stable,
            { ...stable, rtc_channel_name: "channel-generation-2" },
            "room-1",
        ),
    );
});

test("initial channels preserve Agora roomUUID and historical OpenFlat prefix", ava => {
    const roomUUID = "123e4567-e89b-12d3-a456-426614174000";
    for (const item of listClassroomResourcePublicConfigs()) {
        const profile = getClassroomResourceProfile(item.profileKey);
        const channel = initialRTCChannelName(roomUUID, profile);
        ava.is(channel, profile.rtcProvider === "agora" ? roomUUID : `openflat-${roomUUID}`);
    }
});

test("provider-aware reconciliation repairs NULL and legacy RTC channels", async ava => {
    const publicProfiles = listClassroomResourcePublicConfigs();
    const agora = publicProfiles.find(item => item.rtcProvider === "agora");
    const openflat = publicProfiles.find(item => item.rtcProvider === "openflat_rtc");
    if (!agora || !openflat) {
        ava.pass("test configuration requires both providers");
        return;
    }
    const updates: unknown[][] = [];
    const selects: string[] = [];
    const dataSource = {
        query: async (sql: string, params?: unknown[]) => {
            if (sql.includes("SELECT room_uuid")) {
                selects.push(sql);
                return [
                    {
                        roomUUID: "agora-room",
                        profileKey: agora.profileKey,
                        rtcChannelName: null,
                    },
                    {
                        roomUUID: "openflat-room",
                        profileKey: openflat.profileKey,
                        rtcChannelName: "openflat-room",
                    },
                    {
                        roomUUID: "openflat-null-room",
                        profileKey: openflat.profileKey,
                        rtcChannelName: null,
                    },
                ];
            }
            updates.push(params || []);
            return [];
        },
    } as unknown as DataSource;

    await reconcileLegacyRTCChannelNames(dataSource);
    ava.regex(selects[0] || "", /rtc_channel_name IS NULL/);
    ava.deepEqual(updates, [
        ["agora-room", "agora-room"],
        ["openflat-openflat-room", "openflat-room"],
        ["openflat-openflat-null-room", "openflat-null-room"],
    ]);
});
