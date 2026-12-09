module.exports = {
    ...require("../ava.config.cjs"),
    require: ["ts-node/register", require.resolve("./synthetic-rtc-profiles.cjs")],
    files: [
        "src/classroomResource/BindingMigration.test.ts",
        "src/classroomResource/BindingIntegrity.test.ts",
        "src/classroomResource/AgoraChannelControl.test.ts",
        "src/classroomResource/RTCChannel.test.ts",
        "src/classroomResource/RecordingProvider.test.ts",
        "src/classroomResource/AgoraPlaybackURL.test.ts",
        "src/classroomResource/AgoraReplay.test.ts",
        "src/internalFacts/__tests__/legacyRecordingReadiness.test.ts",
    ],
};
