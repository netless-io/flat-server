import test from "ava";
import { isRecordingProvider } from "./RecordingProvider";

test("legacy Agora controller is isolated from OpenFlat and late provider calls", ava => {
    ava.true(isRecordingProvider({ recordingProvider: "agora" }, "agora"));
    ava.false(isRecordingProvider({ recordingProvider: "openflat_rtc" }, "agora"));
    ava.false(isRecordingProvider(undefined, "agora"));
});
