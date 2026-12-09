import test from "ava";
import { isMissingGuidePPTX } from "../utils";

test("missing optional guide object is recognized", ava => {
    ava.true(isMissingGuidePPTX({ code: "NoSuchKey" }));
    ava.true(isMissingGuidePPTX({ name: "NoSuchKeyError" }));
    ava.false(isMissingGuidePPTX({ code: "AccessDenied" }));
    ava.false(isMissingGuidePPTX(new Error("network failed")));
});
