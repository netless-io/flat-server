/** Only an explicit Agora worker-missing response invalidates a cached SID.
 * Generic 404s, authentication failures and transport errors remain failures. */
export function isAgoraRecordingWorkerMissing(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const response = (
        error as { response?: { status?: number; data?: { code?: number; reason?: string } } }
    ).response;
    return (
        response?.status === 404 &&
        response.data?.code === 404 &&
        typeof response.data.reason === "string" &&
        /failed to find worker/i.test(response.data.reason)
    );
}
