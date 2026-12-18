// Test-only configuration. Never load local YAML or contact real provider accounts.
const Module = require("module");
const originalLoad = Module._load;
const source = {
    key: "synthetic_agora_v1",
    channel_code: "synthetic_agora",
    config_version: 1,
    rtc_provider: "agora",
    rtm_provider: "agora",
    recording_provider: "agora",
    media_region: "CN",
    agora: {
        app_id: "0".repeat(32),
        certificate: "1".repeat(32),
        restful_id: "synthetic-rest-id",
        restful_secret: "synthetic-rest-secret",
        oss: {
            vendor: 2,
            region: 6,
            bucket: "synthetic-recordings",
            access_id: "synthetic-access",
            access_secret: "synthetic-secret",
            folder: "recording",
            prefix: "https://recordings.example.test",
        },
    },
    whiteboard: {
        app_id: "synthetic-board",
        access_key: "synthetic-access",
        secret_access_key: "synthetic-secret",
        region: "cn-hz",
        convert_region: "cn-hz",
    },
};
const config = {
    ClassroomResources: {
        default_profile_key: source.key,
        billing_base_url: "http://127.0.0.1:1",
        billing_internal_token: "synthetic-internal",
        profiles: [
            source,
            {
                ...source,
                key: "synthetic_openflat_v1",
                channel_code: "synthetic_openflat",
                rtc_provider: "openflat_rtc",
                recording_provider: "openflat_rtc",
                non_rtc_profile_key: source.key,
                cloud_recording: source.agora.oss,
            },
            {
                ...source,
                key: "synthetic_agora_v2",
                config_version: 2,
                non_rtc_profile_key: source.key,
            },
        ],
    },
};
Module._load = function (request, parent, isMain) {
    if (/\/constants\/Config(?:\.ts)?$/.test(request)) return config;
    return originalLoad.call(this, request, parent, isMain);
};

module.exports = config;
