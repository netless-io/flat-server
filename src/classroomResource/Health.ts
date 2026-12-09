import { randomUUID } from "crypto";
import { healthProbeError } from "./HealthProbeError";
import { getRTCToken, getRTMToken } from "../v1/utils/AgoraToken";
import { agoraCloudRecordAcquireRequest } from "../v1/utils/request/agora/Agora";
import {
    whiteboardBanRoom,
    whiteboardCreateRoom,
} from "../v1/utils/request/whiteboard/WhiteboardRequest";
import { ClassroomResourceProfile } from "./Registry";

export type ClassroomResourceActiveHealth = {
    tokenSigning: "ok";
    whiteboard: "ok";
    agoraCloudRecording?: "ok";
};

export function healthProbeRTCUID(hexSuffix: string): number {
    const value = Number.parseInt(String(hexSuffix || "").slice(0, 8), 16);
    return Number.isSafeInteger(value) && value > 0 ? value : 1;
}

// This probe deliberately uses the exact credentials and request helpers used
// by classrooms. A structural config comparison alone cannot detect revoked or
// expired provider credentials.
export async function probeClassroomResourceProfile(
    profile: ClassroomResourceProfile,
): Promise<ClassroomResourceActiveHealth> {
    const suffix = randomUUID().replace(/-/g, "");
    const roomUUID = `openflat-health-${suffix}`;
    const userUUID = `health-${suffix}`;
    const rtcUID = healthProbeRTCUID(suffix);

    const rtmToken = await getRTMToken(userUUID, profile);
    if (!rtmToken) {
        throw new Error(`Agora RTM token signing failed for profile: ${profile.key}`);
    }

    if (profile.rtcProvider === "agora") {
        const rtcToken = await getRTCToken(roomUUID, rtcUID, profile);
        if (!rtcToken) {
            throw new Error(`Agora RTC token signing failed for profile: ${profile.key}`);
        }
        let acquired: Awaited<ReturnType<typeof agoraCloudRecordAcquireRequest>>;
        try {
            acquired = await agoraCloudRecordAcquireRequest(
                {
                    cname: roomUUID,
                    uid: String(rtcUID),
                    clientRequest: { resourceExpiredHour: 1, scene: 0 },
                },
                profile,
            );
        } catch (error) {
            throw healthProbeError("Agora cloud recording acquire", error);
        }
        if (!acquired.resourceId) {
            throw new Error(`Agora cloud recording probe failed for profile: ${profile.key}`);
        }
    }

    let whiteboardRoomUUID: string;
    try {
        whiteboardRoomUUID = await whiteboardCreateRoom(profile.whiteboard.region, profile, 1);
    } catch (error) {
        throw healthProbeError("Whiteboard create", error);
    }
    if (!whiteboardRoomUUID) {
        throw new Error(`Whiteboard probe failed for profile: ${profile.key}`);
    }
    try {
        await whiteboardBanRoom(profile.whiteboard.region, whiteboardRoomUUID, profile);
    } catch (error) {
        throw healthProbeError("Whiteboard cleanup", error);
    }

    return {
        tokenSigning: "ok",
        whiteboard: "ok",
        ...(profile.rtcProvider === "agora" ? { agoraCloudRecording: "ok" as const } : {}),
    };
}
