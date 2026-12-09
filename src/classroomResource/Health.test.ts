import test from "ava";
import { healthProbeRTCUID } from "./Health";

test("health probe converts UUID hex into a valid numeric RTC UID", ava => {
    ava.is(healthProbeRTCUID("abcdef123456"), 0xabcdef12);
    ava.is(healthProbeRTCUID("000000000000"), 1);
    ava.is(healthProbeRTCUID("not-hex"), 1);
});
