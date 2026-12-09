import { FastifyRequest } from "fastify";
import { ClassroomResources } from "../constants/Config";
import { ControllerError } from "../error/ControllerError";
import { ErrorCode } from "../ErrorCode";

// Join and recording mutation are Billing-owned business entry points. Flat
// executes them only as an authenticated downstream service so a modified
// client cannot bypass subscription entitlements by calling Flat directly.
export function assertBillingInternalRequest(request: FastifyRequest): void {
    const configured = String(ClassroomResources.billing_internal_token || "").trim();
    const received = String(request.headers["x-internal-token"] || "").trim();
    if (!configured || received !== configured) {
        throw new ControllerError(ErrorCode.NotPermission);
    }
}
