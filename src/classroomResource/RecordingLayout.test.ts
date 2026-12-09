import test from "ava";

import { deriveMaxVisibleSlots } from "./RecordingLayout";

test("Agora recording slots are capped by the business limit", t => {
    const config = (width: number) => ({ layoutConfig: [{ width }] });
    t.is(deriveMaxVisibleSlots(config(1 / 12)), 12);
    t.is(deriveMaxVisibleSlots(config(1 / 15)), 12);
    t.is(deriveMaxVisibleSlots(config(1 / 2)), 2);
    t.is(deriveMaxVisibleSlots(config(0)), undefined);
    t.is(deriveMaxVisibleSlots(undefined), undefined);
});
