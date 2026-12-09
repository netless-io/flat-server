import test from "ava";
import { createHash } from "crypto";
import { readFile } from "fs/promises";

// The restored Agora controller flow is frozen here. These hashes include only
// the reviewed multi-account profile lookup, Billing-internal boundary, the
// explicit 12-person product limit and structured diagnostics. OpenFlat RTC
// changes must not edit these files without an explicit Agora review.
const expected = new Map([
    ["src/v1/controller/room/record/agora/Acquire.ts", "725d468bdff3417bc32f9d6dcc83fe938b5febfd355750e39732304cea54ab81"],
    ["src/v1/controller/room/record/agora/Started.ts", "3a539a88196b5967ee93ba36a4ca05a47a9757bad5a38595b3b8e78716adf491"],
    ["src/v1/controller/room/record/agora/Query.ts", "454c1567f9f13a988ef9189fb7d1d998fbb520d8dc9333b540073e6e7c343789"],
    ["src/v1/controller/room/record/agora/UpdateLayout.ts", "e14390c7d1c7f68a2a827385a27e6f7c03abf2edc5f2325693505a61102afd94"],
    ["src/v1/controller/room/record/agora/Stopped.ts", "d9434a3a857d46650a9140c0356cbb0f3f6f46ae828cda5008b390461f51b060"],
    ["src/v1/controller/room/updateStatus/Stopped.ts", "91d9100807ff47d8fa945c7b821d3d98138c1644b894a2f8331f43564150b763"],
    ["src/v1/controller/room/record/Stopped.ts", "7d63b0f4f4c4759b27da6a75d3c2386e9d137a0ea268d951f8efedd315e4e317"],
]);

for (const [file, checksum] of expected) {
    test(`Agora legacy server source is unchanged: ${file}`, async ava => {
        const actual = createHash("sha256").update(await readFile(file)).digest("hex");
        ava.is(actual, checksum);
    });
}
