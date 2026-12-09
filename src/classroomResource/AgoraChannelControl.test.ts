import test from "ava";
import {
    AgoraHTTPRequest,
    disconnectAgoraChannel,
    listAgoraKickingRules,
} from "./AgoraChannelControl";
import {
    getDefaultClassroomResourceProfile,
    listClassroomResourcePublicConfigs,
    getClassroomResourceProfile,
} from "./Registry";

function agoraProfile() {
    const publicProfile = [
        getDefaultClassroomResourceProfile(),
        ...listClassroomResourcePublicConfigs().map(item =>
            getClassroomResourceProfile(item.profileKey),
        ),
    ].find(profile => profile.rtcProvider === "agora");
    if (!publicProfile) throw new Error("test configuration requires an Agora profile");
    return publicProfile;
}

test("Agora room disconnect uses the kicking-rule contract and confirms empty twice", async ava => {
    const profile = agoraProfile();
    const requests: Array<{ url: string; init: Parameters<AgoraHTTPRequest>[1] }> = [];
    const request: AgoraHTTPRequest = async (url, init) => {
        requests.push({ url, init });
        if (url.endsWith("/dev/v1/kicking-rule")) {
            return { status: 200, data: { status: "success", id: 123 } };
        }
        return { status: 200, data: { success: true, data: { channel_exist: false } } };
    };

    await disconnectAgoraChannel(profile, "room-migrate", {
        request,
        origin: "https://agora.example.test/",
        confirmationAttempts: 2,
        confirmationIntervalMs: 0,
    });

    ava.is(requests.length, 3);
    ava.is(requests[0].url, "https://agora.example.test/dev/v1/kicking-rule");
    ava.is(requests[0].init.method, "POST");
    ava.deepEqual(requests[0].init.data, {
        appid: profile.agora.appId,
        cname: "room-migrate",
        time_in_seconds: 86_430,
        privileges: ["join_channel"],
    });
    const authorization = requests[0].init.headers.Authorization || "";
    ava.is(
        Buffer.from(authorization.replace(/^Basic /, ""), "base64").toString(),
        `${profile.agora.restfulId}:${profile.agora.restfulSecret}`,
    );
    ava.true(requests.slice(1).every(request => request.init.method === "GET"));
});

test("Agora room ban returns a durable rule ID on every accepted request", async ava => {
    const profile = agoraProfile();
    let kickCount = 0;
    const request: AgoraHTTPRequest = async url => {
        if (url.endsWith("/dev/v1/kicking-rule")) kickCount += 1;
        return url.endsWith("/dev/v1/kicking-rule")
            ? { status: 200, data: { status: "success", id: kickCount } }
            : { status: 200, data: { success: true, data: { channel_exist: false } } };
    };
    const options = {
        request,
        origin: "https://agora.example.test",
        confirmationAttempts: 2,
        confirmationIntervalMs: 0,
    };
    ava.is(await disconnectAgoraChannel(profile, "room-repeat", options), 1);
    ava.is(await disconnectAgoraChannel(profile, "room-repeat", options), 2);
    ava.is(kickCount, 2);
});

test("Agora room disconnect fails closed while participants remain", async ava => {
    const profile = agoraProfile();
    const request: AgoraHTTPRequest = async url =>
        url.endsWith("/dev/v1/kicking-rule")
            ? { status: 200, data: { status: "success", id: 1 } }
            : {
                  status: 200,
                  data: {
                      success: true,
                      data: { channel_exist: true, mode: 1, total: 1, users: [123] },
                  },
              };
    await ava.throwsAsync(
        disconnectAgoraChannel(profile, "room-not-empty", {
            request,
            origin: "https://agora.example.test",
            confirmationAttempts: 2,
            confirmationIntervalMs: 0,
        }),
        { message: /still has participants/ },
    );
});

test("Agora rule list exposes persisted rule IDs for crash recovery", async ava => {
    const profile = agoraProfile();
    const requests: Array<{ url: string; init: Parameters<AgoraHTTPRequest>[1] }> = [];
    const request: AgoraHTTPRequest = async (url, init) => {
        requests.push({ url, init });
        if (init.method === "GET") {
            return {
                status: 200,
                data: {
                    status: "success",
                    rules: [
                        {
                            id: 1953,
                            appid: profile.agora.appId,
                            cname: "room-old",
                            privileges: ["join_channel"],
                        },
                    ],
                },
            };
        }
        return { status: 200, data: { status: "success", id: 1953 } };
    };
    const options = { request, origin: "https://agora.example.test" };
    const rules = await listAgoraKickingRules(profile, options);

    ava.is(requests[0].init.method, "GET");
    ava.true(requests[0].url.includes(`appid=${profile.agora.appId}`));
    ava.is(rules[0].id, 1953);
});
