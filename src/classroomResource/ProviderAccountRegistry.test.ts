import test from "ava";
import {
    getProviderAccountRevision,
    listProviderAccountPublicConfigs,
    registerProviderAccountRevision,
} from "./ProviderAccountRegistry";
import { getClassroomResourcePublicConfig } from "./Registry";

test("provider account revisions are reusable, immutable, capability-scoped, and secret-safe", ava => {
    const secret = "sentinel-provider-secret-never-return";
    const credentialRef = "vault://production/provider/account-a/revision-7";
    const revision = registerProviderAccountRevision({
        key: "test-account-a",
        revision: 7,
        provider: "agora",
        displayName: "Test Account A",
        capabilities: ["media", "messaging"],
        credentialVersion: "kms-v7",
        credentialRef,
        publicConfig: { appId: "public-app-id" },
        credentials: { certificate: secret },
    });
    ava.is(getProviderAccountRevision(revision.revisionKey, "media"), revision);
    ava.throws(() => getProviderAccountRevision(revision.revisionKey, "storage"));

    const publicView = listProviderAccountPublicConfigs()
        .find(item => item.revisionKey === revision.revisionKey);
    ava.truthy(publicView);
    const encoded = JSON.stringify(publicView);
    ava.false(encoded.includes(secret));
    ava.false(encoded.includes(credentialRef));
    ava.true(publicView?.credentialsConfigured);

    ava.throws(() => registerProviderAccountRevision({
        key: "test-account-a",
        revision: 7,
        provider: "agora",
        displayName: "Changed",
        capabilities: ["media"],
        credentialVersion: "kms-v8",
        publicConfig: { appId: "other" },
        credentials: { certificate: "other" },
    }), { message: /not immutable/ });
    ava.throws(() => registerProviderAccountRevision({
        key: "test-account-leak",
        revision: 1,
        provider: "agora",
        displayName: "Leak",
        capabilities: ["media"],
        credentialVersion: "v1",
        publicConfig: { secret: "must-not-pass" },
        credentials: { certificate: "private" },
    }), { message: /forbidden field/ });
});

test("account-backed profile exposes revision references without credentials", ava => {
    const profile = getClassroomResourcePublicConfig("test_openflat_v1");
    ava.deepEqual(profile.accounts, {
        media: "test-openflat-media@1",
        messaging: "test-agora-messaging@1",
        whiteboard: "test-netless@1",
        recording: "test-openflat-media@1",
        storage: "test-storage@1",
    });
    const encoded = JSON.stringify(profile);
    ava.false(encoded.includes("test-agora-certificate"));
    ava.false(encoded.includes("test-agora-rest-secret"));
    ava.regex(profile.configFingerprint, /^[0-9a-f]{64}$/);
});
