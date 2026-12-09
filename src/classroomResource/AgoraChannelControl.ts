import axios from "axios";
import type { ClassroomResourceProfile } from "./Registry";

const DEFAULT_AGORA_CONTROL_ORIGIN = "https://api.sd-rtn.com";

export type AgoraChannelControlOptions = {
    request?: AgoraHTTPRequest;
    origin?: string;
    confirmationAttempts?: number;
    confirmationIntervalMs?: number;
    sleep?: (milliseconds: number) => Promise<void>;
};

export type AgoraHTTPRequest = (
    url: string,
    request: {
        method: "GET" | "POST";
        headers: Record<string, string>;
        data?: unknown;
        timeout: number;
    },
) => Promise<{ status: number; data: unknown }>;

export type AgoraKickingRule = {
    id: number;
    appid: string;
    cname: string;
    privileges: string[];
    createAt?: string;
};

// disconnectRTCSourceChannel is deliberately a source-side operation. Billing
// keeps the room fenced until this function confirms that Agora reports no
// participant in the old channel.
export async function disconnectRTCSourceChannel(
    profile: ClassroomResourceProfile,
    roomUUID: string,
): Promise<number | undefined> {
    if (profile.rtcProvider !== "agora") return;
    return disconnectAgoraChannel(profile, roomUUID);
}

export async function disconnectAgoraChannel(
    profile: ClassroomResourceProfile,
    roomUUID: string,
    options: AgoraChannelControlOptions = {},
): Promise<number> {
    if (profile.rtcProvider !== "agora") {
        throw new Error("Agora source profile is required");
    }
    const { request, origin, headers } = requestContext(profile, options);
    const kickResponse = await request(`${origin}/dev/v1/kicking-rule`, {
        method: "POST",
        headers,
        data: {
            appid: profile.agora.appId,
            cname: roomUUID,
            // Agora RTC tokens are valid for 24 hours in Flat Server. The API
            // maximum is 24 hours + 30 seconds, which keeps every previously
            // issued token fenced until it expires.
            time_in_seconds: 86_430,
            privileges: ["join_channel"],
        },
        timeout: 20_000,
    });
    const kickBody = record(kickResponse.data);
    const ruleID = positiveRuleID(kickBody.id);
    if (
        kickResponse.status < 200 ||
        kickResponse.status >= 300 ||
        kickBody.status !== "success" ||
        ruleID === undefined
    ) {
        throw new Error(`Agora room disconnect was rejected: HTTP ${kickResponse.status}`);
    }

    await confirmAgoraRoomEmpty(profile, roomUUID, options);
    return ruleID;
}

export async function listAgoraKickingRules(
    profile: ClassroomResourceProfile,
    options: AgoraChannelControlOptions = {},
): Promise<AgoraKickingRule[]> {
    const { request, origin, headers } = requestContext(profile, options);
    const response = await request(
        `${origin}/dev/v1/kicking-rule?appid=${encodeURIComponent(profile.agora.appId)}`,
        { method: "GET", headers, timeout: 5_000 },
    );
    const body = record(response.data);
    if (response.status < 200 || response.status >= 300 || body.status !== "success") {
        throw new Error(`Agora kicking rule query failed: HTTP ${response.status}`);
    }
    if (!Array.isArray(body.rules)) return [];
    return body.rules.flatMap(value => {
        const rule = record(value);
        const id = positiveRuleID(rule.id);
        if (
            id === undefined ||
            typeof rule.appid !== "string" ||
            typeof rule.cname !== "string" ||
            !Array.isArray(rule.privileges)
        ) {
            return [];
        }
        return [
            {
                id,
                appid: rule.appid,
                cname: rule.cname,
                privileges: rule.privileges.filter(item => typeof item === "string") as string[],
                ...(typeof rule.createAt === "string" ? { createAt: rule.createAt } : {}),
            },
        ];
    });
}

export function isAgoraRoomJoinBan(
    rule: AgoraKickingRule,
    profile: ClassroomResourceProfile,
    roomUUID: string,
): boolean {
    return (
        rule.appid === profile.agora.appId &&
        rule.cname === roomUUID &&
        rule.privileges.includes("join_channel")
    );
}

export async function confirmAgoraRoomEmpty(
    profile: ClassroomResourceProfile,
    roomUUID: string,
    options: AgoraChannelControlOptions = {},
): Promise<void> {
    const { request, origin, headers } = requestContext(profile, options);

    const attempts = Math.max(1, options.confirmationAttempts ?? 6);
    const interval = Math.max(0, options.confirmationIntervalMs ?? 500);
    const sleep =
        options.sleep ??
        (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)));
    const queryURL = `${origin}/dev/v1/channel/user/${encodeURIComponent(
        profile.agora.appId,
    )}/${encodeURIComponent(roomUUID)}`;
    let consecutiveEmptyObservations = 0;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        const response = await request(queryURL, {
            method: "GET",
            headers,
            timeout: 5_000,
        });
        const body = record(response.data);
        if (response.status < 200 || response.status >= 300 || body.success !== true) {
            throw new Error(`Agora room disconnect confirmation failed: HTTP ${response.status}`);
        }
        if (agoraChannelParticipantCount(body.data) === 0) {
            consecutiveEmptyObservations += 1;
            // Channel queries are eventually consistent. Two empty snapshots
            // reduce the chance of activating the target on a transient miss.
            if (consecutiveEmptyObservations >= 2 || attempts === 1) return;
        } else {
            consecutiveEmptyObservations = 0;
        }
        if (attempt + 1 < attempts) await sleep(interval);
    }
    throw new Error("Agora source channel still has participants after forced disconnect");
}

function requestContext(
    profile: ClassroomResourceProfile,
    options: AgoraChannelControlOptions,
): { request: AgoraHTTPRequest; origin: string; headers: Record<string, string> } {
    const request = options.request ?? defaultHTTPRequest;
    const origin = (options.origin ?? DEFAULT_AGORA_CONTROL_ORIGIN).replace(/\/+$/, "");
    const authorization = `Basic ${Buffer.from(
        `${profile.agora.restfulId}:${profile.agora.restfulSecret}`,
    ).toString("base64")}`;
    return {
        request,
        origin,
        headers: {
            Authorization: authorization,
            Accept: "application/json",
            "Content-Type": "application/json",
        },
    };
}

function positiveRuleID(input: unknown): number | undefined {
    const value = Number(input);
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function agoraChannelParticipantCount(input: unknown): number {
    if (!input || typeof input !== "object") return Number.POSITIVE_INFINITY;
    const data = input as Record<string, unknown>;
    if (data.channel_exist === false) return 0;
    if (data.mode === 1) return nonNegativeNumber(data.total);
    if (data.mode === 2) {
        const broadcasterCount = Array.isArray(data.broadcasters) ? data.broadcasters.length : 0;
        const audienceCount = nonNegativeNumber(data.audience_total);
        return broadcasterCount + audienceCount;
    }
    return Number.POSITIVE_INFINITY;
}

function nonNegativeNumber(input: unknown): number {
    const value = Number(input);
    return Number.isFinite(value) && value >= 0 ? value : Number.POSITIVE_INFINITY;
}

function record(input: unknown): Record<string, unknown> {
    return input && typeof input === "object" ? (input as Record<string, unknown>) : {};
}

const defaultHTTPRequest: AgoraHTTPRequest = async (url, request) => {
    const response = await axios.request({
        url,
        method: request.method,
        headers: request.headers,
        data: request.data,
        timeout: request.timeout,
        validateStatus: () => true,
    });
    return { status: response.status, data: response.data };
};
