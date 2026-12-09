import axios from "axios";

/** Keep actionable transport facts without exposing request headers or provider payloads. */
export function healthProbeError(stage: string, error: unknown): Error {
    if (axios.isAxiosError(error)) {
        if (error.response) {
            return new Error(`${stage} probe failed: upstream HTTP ${error.response.status}`);
        }
        if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") {
            return new Error(`${stage} probe timed out; no HTTP response received`);
        }
        return new Error(`${stage} probe failed: network request received no HTTP response`);
    }
    return new Error(`${stage} probe failed: unexpected error`);
}
