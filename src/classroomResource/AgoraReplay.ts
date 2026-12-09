import { isLegacyRecordingReady } from "../internalFacts/legacyRecordingReadiness";
import { agoraRecordingPlaybackPrefix } from "./AgoraPlaybackURL";

export interface AgoraReplayFact {
    begin_time: Date;
    end_time: Date;
    agora_sid: string;
    recording_channel_name?: string;
    recording_status: string;
    recording_storage_prefix: string;
    recording_storage_bucket: string;
    classroom_resource_profile_key: string;
    max_visible_slots: number | null;
}

export interface ReplaySegmentError {
    recordingID: string;
    recordingProvider: "agora";
    beginTime: number;
    endTime: number;
    code: "source_unavailable";
}

/** Resolve media separately from whiteboard context. Errors contain no URLs
 * or configuration and never invalidate another provider's segments. */
export interface AgoraReplaySegment {
    beginTime: number;
    endTime: number;
    recordingID: string;
    recordingProvider: "agora";
    videoURL: string;
    resourcesURLPrefix: string;
    agoraSID: string;
    maxVisibleSlots: number | null;
}

export function buildAgoraReplay(
    roomUUID: string,
    facts: AgoraReplayFact[],
    resolve: (fact: AgoraReplayFact) => string | null,
): { recordInfo: AgoraReplaySegment[]; recordingErrors: ReplaySegmentError[] } {
    const recordingErrors: ReplaySegmentError[] = [];
    const recordInfo: AgoraReplaySegment[] = [];
    facts.forEach(fact => {
        if (
            !isLegacyRecordingReady({
                status: fact.recording_status,
                sid: fact.agora_sid,
                beginTime: fact.begin_time,
                endTime: fact.end_time,
            })
        ) {
            return;
        }
        const segment = {
            beginTime: fact.begin_time.valueOf(),
            endTime: fact.end_time.valueOf(),
            recordingID: fact.agora_sid,
            recordingProvider: "agora" as const,
        };
        try {
            const directory = resolve(fact);
            if (directory === null) {
                return;
            }
            const prefix = agoraRecordingPlaybackPrefix(directory, roomUUID);
            const channelName = fact.recording_channel_name || roomUUID;
            recordInfo.push({
                ...segment,
                videoURL: `${prefix}/${encodeURIComponent(`${fact.agora_sid}_${channelName}`)}.m3u8`,
                resourcesURLPrefix: prefix,
                agoraSID: fact.agora_sid,
                maxVisibleSlots: fact.max_visible_slots,
            });
        } catch {
            recordingErrors.push({ ...segment, code: "source_unavailable" });
        }
    });
    return { recordInfo, recordingErrors };
}
