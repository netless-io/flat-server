export interface AgoraTranscodingLayout {
    layoutConfig?: Array<{ width?: number }>;
}

/** Derives the encoded horizontal capacity without binding replay to one client. */
export function deriveMaxVisibleSlots(
    transcodingConfig: AgoraTranscodingLayout | undefined,
): number | undefined {
    const normalizedWidth = Number(transcodingConfig?.layoutConfig?.[0]?.width);
    if (!Number.isFinite(normalizedWidth) || normalizedWidth <= 0 || normalizedWidth > 1) {
        return undefined;
    }
    return Math.min(12, Math.max(1, Math.round(1 / normalizedWidth)));
}
