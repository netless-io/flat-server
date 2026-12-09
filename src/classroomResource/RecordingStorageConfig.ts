import { agoraStorageRegion } from "./AgoraStorageRegion";

export interface RecordingStorageConfig {
    vendor: number;
    region: number;
    bucket: string;
    access_id: string;
    access_secret: string;
    folder: string;
    prefix: string;
}

export interface RecordingStorageProfile {
    recording_provider: "agora" | "openflat_rtc";
    recording_storage_source?: "agora" | "profile";
    // Explicit Cloud Recording API region when the referenced OSS region uses
    // a deployment-specific representation. This does not replace its account.
    recording_region?: number;
    recording_vendor?: number;
    agora?: { oss?: Omit<RecordingStorageConfig, "region"> & { region: number | string } };
    cloud_recording?: RecordingStorageConfig;
}

/** Agora is a cloud service in every deployment. Its flattened adapter takes
 * storage from the same referenced Agora config as RTC and Cloud Recording.
 * `profile` exists only to keep explicitly retained historical revisions
 * immutable. OpenFlat never inherits the Agora storage configuration. */
export function recordingStorageConfig(
    profile: RecordingStorageProfile,
): Partial<RecordingStorageConfig> {
    if (profile.recording_provider === "openflat_rtc") {
        return profile.cloud_recording || {};
    }
    if (profile.recording_storage_source === "profile") {
        return profile.cloud_recording || {};
    }
    if (profile.recording_storage_source && profile.recording_storage_source !== "agora") {
        throw new Error("Unsupported Agora recording storage source");
    }
    if (!profile.agora?.oss) {
        throw new Error(
            "Agora recording requires OSS configuration in the referenced Agora account",
        );
    }
    const oss = profile.agora.oss;
    const vendor = Number(profile.recording_vendor ?? oss.vendor);
    if (!Number.isSafeInteger(vendor) || vendor < 1) {
        throw new Error("Agora OSS vendor must be a numeric storage provider ID");
    }
    return {
        ...oss,
        vendor,
        region: agoraStorageRegion(vendor, profile.recording_region ?? oss.region),
    };
}
