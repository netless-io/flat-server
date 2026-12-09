import { Agora } from "../constants/Config";
import type { ClassroomResourceProfile } from "./Registry";
import { AgoraPlaybackSnapshot, resolveAgoraPlaybackDirectory } from "./AgoraPlaybackURL";

/** Upload and playback share the recording profile's storage configuration.
 * Only pre-profile Agora rows (no storage snapshot) use the original global
 * Agora path contract. New revisions never reinterpret an old storage source. */
export function getAgoraPlaybackDirectory(
    profile: ClassroomResourceProfile,
    snapshot: AgoraPlaybackSnapshot = {},
    legacyRecording = false,
): string {
    if (legacyRecording && !snapshot.bucket && !snapshot.prefix) {
        return resolveAgoraPlaybackDirectory({
            profileKey: profile.key,
            vendor: Number(Agora.ossVendor),
            region: Agora.ossRegion,
            bucket: Agora.ossBucket,
            folder: Agora.ossFolder,
            prefix: Agora.ossPrefix,
        });
    }
    return resolveAgoraPlaybackDirectory(
        { profileKey: profile.key, ...profile.cloudRecording },
        snapshot,
    );
}
