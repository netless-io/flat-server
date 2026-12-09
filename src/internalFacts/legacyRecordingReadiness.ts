export interface LegacyRecordingReadinessFact {
    status: string;
    sid: string;
    beginTime: Date | string | number;
    endTime: Date | string | number;
}

/**
 * Agora recording completion is a durable provider fact. Playback readiness
 * must not depend on an anonymous HTTP request to an object-storage URL,
 * because valid deployments may use relative, private, or HEAD-disabled URLs.
 */
export function isLegacyRecordingReady(fact: LegacyRecordingReadinessFact): boolean {
    const status = String(fact.status || "")
        .trim()
        .toLowerCase();
    // Pre-RTC Agora rows had no lifecycle status. A room-end stop can also
    // leave a newer row at "recording" because the legacy endpoint only
    // refreshed end_time. Preserve that established replay contract while
    // excluding explicit failed/pre-start facts introduced by the new control
    // plane.
    if (status === "failed" || status === "acquired" || status === "start_unknown") {
        return false;
    }
    if (!String(fact.sid || "").trim()) {
        return false;
    }
    const beginTime = new Date(fact.beginTime).getTime();
    const endTime = new Date(fact.endTime).getTime();
    return Number.isFinite(beginTime) && Number.isFinite(endTime) && endTime > beginTime;
}

export function readyLegacyRecordings<T extends LegacyRecordingReadinessFact>(facts: T[]): T[] {
    return facts.filter(isLegacyRecordingReady);
}

export function roomRecordingFactWhere(roomUUID: string): {
    room_uuid: string;
    is_delete: false;
} {
    return { room_uuid: roomUUID, is_delete: false };
}
