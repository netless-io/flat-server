import test from "ava";
import { FastifyRequest } from "fastify";
import { ClassroomResources } from "../constants/Config";
import { assertBillingInternalRequest } from "./BillingInternalRequest";

const requestWithToken = (token?: string): FastifyRequest =>
    ({
        headers: token ? { "x-internal-token": token } : {},
    }) as FastifyRequest;

test("Billing-owned Flat mutations reject direct client requests", ava => {
    ava.throws(() => assertBillingInternalRequest(requestWithToken()));
    ava.throws(() => assertBillingInternalRequest(requestWithToken("wrong")));
    ava.notThrows(() =>
        assertBillingInternalRequest(requestWithToken(ClassroomResources.billing_internal_token)),
    );
});
