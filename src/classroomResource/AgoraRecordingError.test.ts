import test from "ava";
import { isAgoraRecordingWorkerMissing } from "./AgoraRecordingError";

test("only explicit worker-missing responses expire the recording identity", t => {
    t.true(
        isAgoraRecordingWorkerMissing({
            response: { status: 404, data: { code: 404, reason: "failed to find worker" } },
        }),
    );
    for (const error of [
        null,
        new Error("timeout"),
        { response: { status: 404 } },
        { response: { status: 401, data: { code: 404, reason: "failed to find worker" } } },
        { response: { status: 404, data: { code: 404, reason: "application not found" } } },
    ]) {
        t.false(isAgoraRecordingWorkerMissing(error));
    }
});
