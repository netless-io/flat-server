import test from "ava";
import sinon from "sinon";
import { ax } from "../../Axios";
import { ClassroomResourceProfile } from "../../../../classroomResource/Registry";
import { agoraCloudRecordAcquireRequest, agoraCloudRecordStartedRequest } from "./Agora";

function agoraProfile(): ClassroomResourceProfile {
    return {
        key: "agora-v1",
        rtcProvider: "agora",
        recordingProvider: "agora",
        agora: { appId: "app", restfulId: "id", restfulSecret: "secret" },
    } as ClassroomResourceProfile;
}

test.serial("Agora recording request keeps the legacy shared Axios policy", async ava => {
    const post = sinon.stub(ax, "post").resolves({ data: { resourceId: "resource" } });

    await agoraCloudRecordAcquireRequest(
        { uid: "1", cname: "room", clientRequest: {} },
        agoraProfile(),
    );

    const options = post.firstCall.args[2];
    ava.is(options?.timeout, undefined);
    ava.is(options?.raxConfig, undefined);
    post.restore();
});

test.serial("Agora start keeps the legacy shared Axios request policy", async ava => {
    const post = sinon.stub(ax, "post").resolves({
        data: { resourceId: "resource", sid: "sid" },
    });

    await agoraCloudRecordStartedRequest(
        { resourceid: "resource", mode: "mix" },
        { uid: "1", cname: "room", clientRequest: { token: "token" } },
        agoraProfile(),
    );

    const options = post.firstCall.args[2];
    ava.is(options?.timeout, undefined);
    ava.is(options?.raxConfig, undefined);
    post.restore();
});
