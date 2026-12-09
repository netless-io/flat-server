import { RtcRole, RtcTokenBuilder, RtmRole, RtmTokenBuilder } from "agora-access-token";
import { ClassroomResourceProfile } from "../../classroomResource/Registry";
import { RedisKey } from "../../utils/Redis";
import RedisService from "../../thirdPartyService/RedisService";

const generateRTCToken = (
    title: string,
    uid: number,
    profile: ClassroomResourceProfile,
): string => {
    return RtcTokenBuilder.buildTokenWithUid(
        profile.agora.appId,
        profile.agora.certificate,
        title,
        uid,
        RtcRole.PUBLISHER,
        Math.floor(Date.now() / 1000) + 60 * 60 * 24,
    );
};

const generateRTMToken = (uid: string, profile: ClassroomResourceProfile): string => {
    return RtmTokenBuilder.buildToken(
        profile.messagingAgora.appId,
        profile.messagingAgora.certificate,
        uid,
        RtmRole.Rtm_User,
        0,
    );
};

export const getRTCToken = async (
    roomUUID: string,
    rtcUID: number,
    profile: ClassroomResourceProfile,
): Promise<string> => {
    if (profile.rtcProvider !== "agora") {
        throw new Error(
            `Agora RTC token requested for ${profile.rtcProvider} profile ${profile.key}`,
        );
    }
    const rtcKey = RedisKey.agoraRTCRoomUserToken(`${profile.key}:${roomUUID}`, rtcUID);
    // A cached token can be arbitrarily close to expiry when a participant
    // rejoins. Generation is local and cheap, so every authoritative business
    // join receives a full 24-hour credential; Redis remains only a legacy
    // lookup mirror for older callers.
    const rtcToken = generateRTCToken(roomUUID, rtcUID, profile);
    await RedisService.set(rtcKey, rtcToken, 60 * 60 * 24 - 60);

    return rtcToken;
};

export const getRTMToken = async (
    userUUID: string,
    profile: ClassroomResourceProfile,
): Promise<string> => {
    const rtmKey = RedisKey.agoraRTMUserToken(`${profile.key}:${userUUID}`);
    let rtmToken = await RedisService.get(rtmKey);

    if (rtmToken === null) {
        rtmToken = generateRTMToken(userUUID, profile);
        await RedisService.set(rtmKey, rtmToken, 60 * 60 * 24 - 60);
    }

    return rtmToken;
};
