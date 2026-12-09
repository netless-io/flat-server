import type { ClassroomResourceProfile } from "./Registry";

export function isRecordingProvider(
    profile: Pick<ClassroomResourceProfile, "recordingProvider"> | null | undefined,
    expected: ClassroomResourceProfile["recordingProvider"],
): boolean {
    return profile?.recordingProvider === expected;
}
