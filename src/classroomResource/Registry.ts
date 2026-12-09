import { ClassroomResources } from "../constants/Config";
import { Region } from "../constants/Project";
import { createHash } from "crypto";
import { recordingStorageConfig, RecordingStorageProfile } from "./RecordingStorageConfig";
import {
    getProviderAccountRevision,
    registerConfiguredProviderAccounts,
    registerProviderAccountRevision,
} from "./ProviderAccountRegistry";

export type ClassroomResourceAccountSlots = {
    media: string;
    messaging: string;
    whiteboard: string;
    recording: string;
    storage: string;
};

export type ClassroomResourceProfile = {
    key: string;
    channelCode: string;
    configVersion: number;
    rtcProvider: "agora" | "openflat_rtc";
    rtmProvider: "agora";
    mediaRegion: string;
    agora: {
        appId: string;
        certificate: string;
        restfulId: string;
        restfulSecret: string;
    };
    messagingAgora: {
        appId: string;
        certificate: string;
        restfulId: string;
        restfulSecret: string;
    };
    whiteboard: {
        appId: string;
        accessKey: string;
        secretAccessKey: string;
        region: Region;
        convertRegion: Region;
    };
    cloudRecording: {
        vendor: number;
        region: number;
        bucket: string;
        accessId: string;
        accessSecret: string;
        folder: string;
        prefix: string;
        playbackBaseURL: string;
    };
    recordingProvider: "agora" | "openflat_rtc";
    accounts: Readonly<ClassroomResourceAccountSlots>;
};

const profiles = new Map<string, ClassroomResourceProfile>();
if (
    !ClassroomResources.billing_base_url.trim() ||
    !ClassroomResources.billing_internal_token.trim() ||
    !ClassroomResources.default_profile_key.trim() ||
    !ClassroomResources.profiles.length
) {
    throw new Error("classroom resource control plane configuration is incomplete");
}
registerConfiguredProviderAccounts((ClassroomResources as any).provider_accounts);

export function validateClassroomResourceProfileIdentities(
    identities: ReadonlyArray<{ key: string; channelCode: string; configVersion: number }>,
): void {
    const keys = new Set<string>();
    const channelVersions = new Set<string>();
    for (const identity of identities) {
        const key = identity.key.trim();
        const channelCode = identity.channelCode.trim();
        const configVersion = Number(identity.configVersion);
        if (!key || keys.has(key)) {
            throw new Error(`invalid or duplicate classroom resource profile: ${identity.key}`);
        }
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(channelCode)) {
            throw new Error(`invalid classroom resource channel code: ${identity.channelCode}`);
        }
        if (!Number.isSafeInteger(configVersion) || configVersion < 1) {
            throw new Error(`invalid classroom resource config version: ${identity.configVersion}`);
        }
        const versionIdentity = `${channelCode}\u0000${configVersion}`;
        if (channelVersions.has(versionIdentity)) {
            throw new Error(
                `duplicate classroom resource channel version: ${channelCode}@${configVersion}`,
            );
        }
        keys.add(key);
        channelVersions.add(versionIdentity);
    }
}

validateClassroomResourceProfileIdentities(
    ClassroomResources.profiles.map(raw => ({
        key: raw.key,
        channelCode: raw.channel_code,
        configVersion: raw.config_version,
    })),
);
const resolvedAccountSlotsByProfile = new Map<string, ClassroomResourceAccountSlots>();
for (const raw of ClassroomResources.profiles) {
    const key = raw.key.trim();
    const channelCode = raw.channel_code.trim();
    const configVersion = Number(raw.config_version);
    let accountSlots = resolveProfileAccounts(raw, key, configVersion);
    const nonRTCProfileKey = String((raw as any).non_rtc_profile_key || "").trim();
    if (nonRTCProfileKey) {
        const baseSlots = resolvedAccountSlotsByProfile.get(nonRTCProfileKey);
        if (!baseSlots) {
            throw new Error(
                `non-RTC base profile must appear first: ${key} -> ${nonRTCProfileKey}`,
            );
        }
        accountSlots = composeRTCOnlyAccountSlots(accountSlots, baseSlots);
    }
    resolvedAccountSlotsByProfile.set(key, accountSlots);
    const mediaAccount = getProviderAccountRevision(accountSlots.media, "media");
    const messagingAccount = getProviderAccountRevision(accountSlots.messaging, "messaging");
    const whiteboardAccount = getProviderAccountRevision(accountSlots.whiteboard, "whiteboard");
    const recordingAccount = getProviderAccountRevision(accountSlots.recording, "recording");
    const storageAccount = getProviderAccountRevision(accountSlots.storage, "storage");
    const agoraAccount = raw.rtc_provider === "agora" ? mediaAccount : messagingAccount;
    if (
        mediaAccount.provider !== raw.rtc_provider ||
        messagingAccount.provider !== "agora" ||
        whiteboardAccount.provider !== "netless" ||
        recordingAccount.provider !== raw.recording_provider ||
        storageAccount.provider !== "object_storage"
    ) {
        throw new Error(`provider account matrix is invalid for profile: ${key}`);
    }
    if (
        (raw.rtc_provider === "agora" && accountSlots.media !== accountSlots.recording) ||
        (raw.rtc_provider === "openflat_rtc" && accountSlots.media !== accountSlots.recording)
    ) {
        throw new Error(`provider account channel matrix is incompatible for profile: ${key}`);
    }
    if (
        raw.rtc_provider === "openflat_rtc" &&
        String(mediaAccount.publicConfig.mediaRegion || "").toUpperCase() !==
            String(raw.media_region || "")
                .trim()
                .toUpperCase()
    ) {
        throw new Error(`OpenFlat RTC account region does not match profile: ${key}`);
    }
    const agoraCredentials = agoraAccount.credentials as Record<string, any>;
    const messagingAgoraCredentials = messagingAccount.credentials as Record<string, any>;
    const whiteboardCredentials = whiteboardAccount.credentials as Record<string, any>;
    const storageCredentials = storageAccount.credentials as Record<string, any>;
    const profile: ClassroomResourceProfile = {
        key,
        channelCode,
        configVersion,
        rtcProvider: raw.rtc_provider,
        rtmProvider: raw.rtm_provider,
        mediaRegion: raw.media_region.trim().toUpperCase(),
        agora: {
            appId: String(agoraAccount.publicConfig.appId || agoraCredentials.app_id || ""),
            certificate: String(agoraCredentials.certificate || ""),
            restfulId: String(agoraCredentials.restful_id || ""),
            restfulSecret: String(agoraCredentials.restful_secret || ""),
        },
        messagingAgora: {
            appId: String(
                messagingAccount.publicConfig.appId || messagingAgoraCredentials.app_id || "",
            ),
            certificate: String(messagingAgoraCredentials.certificate || ""),
            restfulId: String(messagingAgoraCredentials.restful_id || ""),
            restfulSecret: String(messagingAgoraCredentials.restful_secret || ""),
        },
        whiteboard: {
            appId: String(whiteboardAccount.publicConfig.appId || ""),
            accessKey: String(whiteboardCredentials.access_key || ""),
            secretAccessKey: String(whiteboardCredentials.secret_access_key || ""),
            region: String(whiteboardAccount.publicConfig.region || "") as Region,
            convertRegion: String(
                whiteboardAccount.publicConfig.convertRegion ||
                    whiteboardAccount.publicConfig.region ||
                    "",
            ) as Region,
        },
        cloudRecording: {
            vendor: Number(storageAccount.publicConfig.vendor || 0),
            region: Number(storageAccount.publicConfig.region || 0),
            bucket: String(storageAccount.publicConfig.bucket || ""),
            accessId: String(storageCredentials.access_id || ""),
            accessSecret: String(storageCredentials.access_secret || ""),
            folder: String(storageAccount.publicConfig.folder || ""),
            prefix: String(storageAccount.publicConfig.prefix || ""),
            playbackBaseURL: String(process.env.FLAT_RECORDING_PLAYBACK_BASE_URL || ""),
        },
        recordingProvider: raw.recording_provider,
        accounts: Object.freeze(accountSlots),
    };
    validateProfile(profile);
    profiles.set(profile.key, deepFreezeProfile(profile));
}

export function composeRTCOnlyAccountSlots(
    rtcProfile: ClassroomResourceAccountSlots,
    nonRTCProfile: ClassroomResourceAccountSlots,
): ClassroomResourceAccountSlots {
    return {
        media: rtcProfile.media,
        recording: rtcProfile.recording,
        messaging: nonRTCProfile.messaging,
        whiteboard: nonRTCProfile.whiteboard,
        // This slot is recording-output storage, not the user's ordinary
        // cloud/courseware service, so it follows RTC+recording.
        storage: rtcProfile.storage,
    };
}

function resolveProfileAccounts(
    raw: Record<string, any>,
    profileKey: string,
    revision: number,
): ClassroomResourceAccountSlots {
    if (raw.accounts) {
        const slots = raw.accounts as Record<string, unknown>;
        return {
            media: String(slots.media || "").trim(),
            messaging: String(slots.messaging || "").trim(),
            whiteboard: String(slots.whiteboard || "").trim(),
            recording: String(slots.recording || "").trim(),
            storage: String(slots.storage || "").trim(),
        };
    }

    // Expand legacy flattened profiles one-for-one. Never infer sharing from
    // App ID: two accounts may use the same public ID with different secrets.
    const agora = registerProviderAccountRevision({
        key: `legacy-${profileKey}-${raw.rtc_provider === "agora" ? "media" : "messaging"}`,
        revision: 1,
        provider: "agora",
        displayName: `${profileKey} Agora`,
        capabilities:
            raw.rtc_provider === "agora" ? ["media", "messaging", "recording"] : ["messaging"],
        credentialVersion: `legacy-profile-v${revision}`,
        publicConfig: { appId: raw.agora.app_id || raw.agora.app?.id || "" },
        credentials: {
            certificate: raw.agora.certificate || raw.agora.app?.certificate || "",
            restful_id: raw.agora.restful_id || raw.agora.restful?.id || "",
            restful_secret: raw.agora.restful_secret || raw.agora.restful?.secret || "",
        },
    });
    const media =
        raw.rtc_provider === "agora"
            ? agora
            : registerProviderAccountRevision({
                  key: `legacy-${profileKey}-media`,
                  revision: 1,
                  provider: "openflat_rtc",
                  displayName: `${profileKey} OpenFlat RTC`,
                  capabilities: ["media", "recording"],
                  credentialVersion: `legacy-profile-v${revision}`,
                  publicConfig: { mediaRegion: raw.media_region },
                  credentials: { deploymentConfigured: true },
              });
    const whiteboard = registerProviderAccountRevision({
        key: `legacy-${profileKey}-whiteboard`,
        revision: 1,
        provider: "netless",
        displayName: `${profileKey} Whiteboard`,
        capabilities: ["whiteboard"],
        credentialVersion: `legacy-profile-v${revision}`,
        publicConfig: {
            appId: raw.whiteboard.app_id,
            region: raw.whiteboard.region,
            convertRegion: raw.whiteboard.convert_region || raw.whiteboard.region,
        },
        credentials: {
            access_key: raw.whiteboard.access_key,
            secret_access_key: raw.whiteboard.secret_access_key,
        },
    });
    const recordingStorage = recordingStorageConfig(raw as RecordingStorageProfile);
    const storage = registerProviderAccountRevision({
        key: `legacy-${profileKey}-storage`,
        revision: 1,
        provider: "object_storage",
        displayName: `${profileKey} Recording Storage`,
        capabilities: ["storage"],
        credentialVersion: `legacy-profile-v${revision}`,
        publicConfig: {
            vendor: Number(recordingStorage.vendor || 0),
            region: Number(recordingStorage.region || 0),
            bucket: recordingStorage.bucket || "",
            folder: recordingStorage.folder || "",
            prefix: recordingStorage.prefix || "",
        },
        credentials: {
            access_id: recordingStorage.access_id || "",
            access_secret: recordingStorage.access_secret || "",
        },
    });
    return {
        media: media.revisionKey,
        messaging: agora.revisionKey,
        whiteboard: whiteboard.revisionKey,
        recording: media.revisionKey,
        storage: storage.revisionKey,
    };
}

const defaultProfileKey = ClassroomResources.default_profile_key.trim();
if (!profiles.has(defaultProfileKey)) {
    throw new Error(`classroom resource default profile is missing: ${defaultProfileKey}`);
}

function validateProfile(profile: ClassroomResourceProfile): void {
    if (profile.rtcProvider !== "agora" && profile.rtcProvider !== "openflat_rtc") {
        throw new Error(`unsupported RTC provider in profile: ${profile.key}`);
    }
    if (!/^[A-Z][A-Z0-9_-]{1,15}$/.test(profile.mediaRegion)) {
        throw new Error(`invalid media region in profile: ${profile.key}`);
    }
    if (profile.rtmProvider !== "agora" || profile.recordingProvider !== profile.rtcProvider) {
        throw new Error(`invalid RTM or recording provider in profile: ${profile.key}`);
    }
    const commonRequired = [
        profile.mediaRegion,
        profile.messagingAgora.appId,
        profile.messagingAgora.certificate,
        profile.whiteboard.appId,
        profile.whiteboard.accessKey,
        profile.whiteboard.secretAccessKey,
        profile.whiteboard.region,
    ];
    const agoraRTCRequired = [
        profile.agora.appId,
        profile.agora.certificate,
        profile.agora.restfulId,
        profile.agora.restfulSecret,
        profile.cloudRecording.bucket,
        profile.cloudRecording.accessId,
        profile.cloudRecording.accessSecret,
    ];
    if (
        commonRequired.some(value => !String(value || "").trim()) ||
        (profile.rtcProvider === "agora" &&
            agoraRTCRequired.some(value => !String(value || "").trim()))
    ) {
        throw new Error(`classroom resource profile is incomplete: ${profile.key}`);
    }
    if (Object.values(profile.accounts).some(value => !String(value || "").trim())) {
        throw new Error(`classroom resource profile account slots are incomplete: ${profile.key}`);
    }
}

function deepFreezeProfile(profile: ClassroomResourceProfile): ClassroomResourceProfile {
    Object.freeze(profile.agora);
    Object.freeze(profile.messagingAgora);
    Object.freeze(profile.whiteboard);
    Object.freeze(profile.cloudRecording);
    Object.freeze(profile.accounts);
    return Object.freeze(profile);
}

export function getClassroomResourceProfile(key: string): ClassroomResourceProfile {
    const profile = profiles.get(key);
    if (!profile) {
        throw new Error(`classroom resource profile not found: ${key}`);
    }
    return profile;
}

export function getDefaultClassroomResourceProfile(): ClassroomResourceProfile {
    return getClassroomResourceProfile(defaultProfileKey);
}

export function getClassroomResourcePublicConfig(key: string): {
    profileKey: string;
    channelCode: string;
    configVersion: number;
    rtcProvider: "agora" | "openflat_rtc";
    rtmProvider: "agora";
    mediaRegion: string;
    recordingProvider: "agora" | "openflat_rtc";
    agoraAppID: string;
    rtcAppID: string;
    rtmAppID: string;
    whiteboardAppID: string;
    whiteboardRegion: Region;
    configFingerprint: string;
    accounts: ClassroomResourceAccountSlots;
} {
    const profile = getClassroomResourceProfile(key);
    return {
        profileKey: profile.key,
        channelCode: profile.channelCode,
        configVersion: profile.configVersion,
        rtcProvider: profile.rtcProvider,
        rtmProvider: profile.rtmProvider,
        mediaRegion: profile.mediaRegion,
        recordingProvider: profile.recordingProvider,
        agoraAppID: profile.messagingAgora.appId,
        rtcAppID: profile.rtcProvider === "agora" ? profile.agora.appId : "",
        rtmAppID: profile.messagingAgora.appId,
        whiteboardAppID: profile.whiteboard.appId,
        whiteboardRegion: profile.whiteboard.region,
        configFingerprint: profileFingerprint(profile),
        accounts: { ...profile.accounts },
    };
}

function profileFingerprint(profile: ClassroomResourceProfile): string {
    if (Object.values(profile.accounts).every(key => key.startsWith("legacy-"))) {
        // Preserve the deployed legacy fingerprint until an explicit account-
        // backed profile version is created; this avoids implicit room drift.
        // Deliberately omit derived fields from the deployed legacy fingerprint.
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { accounts: _accounts, messagingAgora: _messagingAgora, ...legacyProfile } = profile;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { playbackBaseURL: _playbackBaseURL, ...legacyCloudRecording } =
            legacyProfile.cloudRecording;
        return createHash("sha256")
            .update(
                JSON.stringify({
                    ...legacyProfile,
                    cloudRecording: legacyCloudRecording,
                }),
            )
            .digest("hex");
    }
    const accountManifests = Object.fromEntries(
        Object.entries(profile.accounts).map(([slot, revisionKey]) => [
            slot,
            getProviderAccountRevision(revisionKey).manifestFingerprint,
        ]),
    );
    return createHash("sha256")
        .update(
            JSON.stringify({
                key: profile.key,
                channelCode: profile.channelCode,
                configVersion: profile.configVersion,
                rtcProvider: profile.rtcProvider,
                rtmProvider: profile.rtmProvider,
                mediaRegion: profile.mediaRegion,
                recordingProvider: profile.recordingProvider,
                accounts: profile.accounts,
                accountManifests,
            }),
        )
        .digest("hex");
}

export function hasClassroomResourceProfile(key: string): boolean {
    return profiles.has(key);
}

export function listClassroomResourcePublicConfigs(): ReturnType<
    typeof getClassroomResourcePublicConfig
>[] {
    return Array.from(profiles.keys()).map(getClassroomResourcePublicConfig);
}
