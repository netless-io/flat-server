import axios from "axios";
import rax from "retry-axios";
import { loggerServer } from "../../logger";
import { ClassroomResources } from "../../constants/Config";

const reportOutboundRetry = (event: {
    method: string;
    url: string;
    attempt: number;
    maxAttempts: number;
    status?: number;
    reason: string;
}): void => {
    const baseURL = String(ClassroomResources.billing_base_url || "").replace(/\/$/, "");
    const internalToken = String(ClassroomResources.billing_internal_token || "").trim();
    if (!baseURL || !internalToken) {
        return;
    }
    void axios
        .post(
            `${baseURL}/v1/internal/rtc/operation-events`,
            {
                roomUUID: "",
                participantUUID: "flat-server",
                provider: "server",
                operation: `flat.outbound.${event.method.toLowerCase()}`,
                attempt: event.attempt,
                maxAttempts: event.maxAttempts,
                nextDelayMs: 0,
                outcome: "scheduled",
                reason: `${event.status || "network"} ${event.reason} ${event.url}`,
            },
            {
                headers: { "X-Internal-Token": internalToken },
                timeout: 1000,
                proxy: false,
            },
        )
        .catch(error => {
            loggerServer.warn(`retry audit report failed: ${String(error?.message || error)}`);
        });
};

export const ax = axios.create({
    timeout: 5000,
});
ax.defaults.raxConfig = {
    instance: ax,
    onRetryAttempt: error => {
        const config = rax.getConfig(error);
        const rawURL = String(error.config?.url || "");
        const safeURL = rawURL.replace(/\/apps\/[^/]+\//, "/apps/[redacted]/");
        const method = String(error.config?.method || "GET").toUpperCase();
        const attempt = config?.currentRetryAttempt || 0;
        const maxAttempts = (config?.retry || 0) + 1;
        loggerServer.warn(
            `outbound request retry ${JSON.stringify({
                method,
                url: safeURL,
                attempt,
                maxAttempts,
                status: error.response?.status,
                reason: error.code || error.message,
            })}`,
        );
        reportOutboundRetry({
            method,
            url: safeURL,
            attempt,
            maxAttempts,
            status: error.response?.status,
            reason: error.code || error.message,
        });
    },
};
rax.attach(ax);
