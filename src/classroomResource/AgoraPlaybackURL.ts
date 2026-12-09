import { agoraAlibabaStorageRegionName } from "./AgoraStorageRegion";

export interface AgoraPlaybackSource {
    profileKey: string;
    vendor?: number;
    region?: number | string;
    bucket: string;
    folder: string;
    prefix: string;
}

export interface AgoraPlaybackSnapshot {
    bucket?: string;
    prefix?: string;
}

const httpURL = /^https?:\/\//i;
const trim = (value: string): string => value.trim().replace(/\/+$/, "");

/** Legacy snapshots combined prefix/folder, but Agora uploads to folder/room.
 * Resolve that known representation using its immutable profile. Never strip
 * arbitrary "local" path components or use a different storage source. */
export function resolveAgoraPlaybackDirectory(
    source: AgoraPlaybackSource,
    snapshot: AgoraPlaybackSnapshot = {},
): string {
    const saved = trim(snapshot.prefix || "");
    if (httpURL.test(saved)) {
        return saved;
    }
    if (snapshot.bucket && snapshot.bucket !== source.bucket) {
        throw new Error("agora_playback_source_unavailable");
    }
    const folder = trim(source.folder).replace(/^\/+/, "");
    const previousPrefix = `${trim(source.prefix)}/${folder}`;
    if (saved && saved !== previousPrefix && saved !== folder) {
        throw new Error("agora_playback_source_unavailable");
    }
    let base = trim(source.prefix);
    if (!httpURL.test(base)) {
        // `prefix` may be an environment label, not a public origin. Agora
        // uploads to folder/room, so never prepend that label to object keys.
        // Relative historical snapshots must identify their storage account.
        if (
            (saved && !snapshot.bucket) ||
            source.vendor !== 2 ||
            source.region === undefined ||
            !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(source.bucket)
        ) {
            throw new Error("agora_playback_source_unavailable");
        }
        const region = agoraAlibabaStorageRegionName(source.region);
        base = `https://${source.bucket}.oss-${region}.aliyuncs.com`;
    }
    return folder ? `${base}/${folder}` : base;
}

export function agoraRecordingPlaybackPrefix(directory: string, roomUUID: string): string {
    if (!httpURL.test(directory)) {
        throw new Error("agora_playback_source_unavailable");
    }
    return `${trim(directory)}/${roomUUID.replace(/-/g, "")}`;
}
