import yaml from "js-yaml";
import fs from "fs";
import path from "path";
import crypto from "crypto";

const configDirPath =
    process.env.IS_TEST === "yes"
        ? path.join(__dirname, "..", "..", "config")
        : path.join(__dirname, "..", "config");

type OpenFlatEnv = "local" | "dev" | "prod" | "test";

const openFlatEnv = (): OpenFlatEnv => {
    if (process.env.IS_TEST === "yes") {
        return "test";
    }
    const value = process.env.OPENFLAT_ENV;
    if (value !== "local" && value !== "dev" && value !== "prod") {
        throw new Error(`OPENFLAT_ENV must be local, dev or prod; received ${String(value)}`);
    }
    return value;
};

const env = openFlatEnv();

const configFileContent = (): string => {
    const filenames: Record<OpenFlatEnv, string[]> = {
        local: ["local.yaml", "development.local.yaml"],
        dev: ["dev.yaml", "development.yaml"],
        prod: ["prod.local.yaml", "prod.yaml", "production.local.yaml", "production.yaml"],
        test: ["test.local.yaml", "test.yaml"],
    };

    for (const filename of filenames[env]) {
        const fullPath = path.join(configDirPath, filename);
        if (fs.existsSync(fullPath)) {
            return fs.readFileSync(fullPath, "utf8");
        }
    }

    throw new Error("not found config file");
};

const configSecretContent = (): string | null => {
    const secretName = "FLAT_SERVER_CONFIG_YAML_B64";
    const encoded = process.env[secretName]?.replace(/\s/g, "");
    if (!encoded) {
        return null;
    }
    delete process.env[secretName];

    if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
        throw new Error(`${secretName} is not valid base64`);
    }
    const decoded = Buffer.from(encoded, "base64").toString("utf8");
    if (!decoded.trim()) {
        throw new Error(`${secretName} decoded to an empty config`);
    }
    return decoded;
};

const yamlContent = configSecretContent() ?? configFileContent();

export const configHash = crypto.createHash("md5").update(yamlContent).digest("hex");

const parsedConfig = yaml.load(yamlContent);
if (!parsedConfig || typeof parsedConfig !== "object" || Array.isArray(parsedConfig)) {
    throw new Error("flat-server config must be a YAML object");
}
export const config = parsedConfig as Config;

// Service URLs are deployment facts. Environment variables take precedence
// over YAML so local/dev/prod images can be identical and only runtime config changes.
if (process.env.BILLING_SERVER_BASE_URL?.trim()) {
    config.classroom_resources.billing_base_url =
        process.env.BILLING_SERVER_BASE_URL.trim().replace(/\/+$/, "");
}
if (process.env.BILLING_CLASSROOM_RESOURCES_INTERNAL_TOKEN?.trim()) {
    config.classroom_resources.billing_internal_token =
        process.env.BILLING_CLASSROOM_RESOURCES_INTERNAL_TOKEN.trim();
}
if (env !== "test") {
    config.server.env = env;
}

const validateServiceBaseURL = (name: string, value: string): string => {
    let parsed: URL;
    try {
        parsed = new URL(value);
    } catch {
        throw new Error(`${name} must be a complete http(s) origin`);
    }
    if (
        (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
        parsed.pathname !== "/" ||
        parsed.search ||
        parsed.hash ||
        parsed.username ||
        parsed.password
    ) {
        throw new Error(`${name} must be an http(s) origin without path, query or credentials`);
    }
    if (env !== "local" && env !== "test" && parsed.protocol !== "https:") {
        throw new Error(`${name} must use https outside local`);
    }
    return parsed.origin;
};

config.classroom_resources.billing_base_url = validateServiceBaseURL(
    "BILLING_SERVER_BASE_URL",
    config.classroom_resources.billing_base_url,
);

type Config = {
    server: {
        port: number;
        env: string;
        region: string | null;
        region_code: number | null;
        join_early: number | null;
        ip_block?: {
            minutes: number;
            hours: number;
            days: number;
        };
    };
    redis: {
        host: string;
        port: number;
        username: string | null;
        password: string;
        db: number;
        queueDB: number;
    };
    mysql: {
        host: string;
        port: number;
        username: string;
        password: string;
        db: string;
    };
    jwt: {
        secret: string;
        algorithms: string;
    };
    website: string;
    default_avatar: string;
    log: {
        pathname: string;
        filename: string;
    };
    metrics: {
        enable: boolean;
        endpoint: string;
        port: number;
    };
    cloud_storage: {
        concurrent: number;
        single_file_size: number;
        total_size: number;
        prefix_path: string;
        allow_file_suffix: string[];
        temp_photo: {
            single_file_size: number;
            total_files: number;
            prefix_path: string;
            allow_suffix: string[];
        };
    };
    user: {
        avatar: {
            size: number;
            allow_suffix: string[];
        };
    };
    oauth: {
        logo: {
            prefix_path: string;
            size: number;
            allow_suffix: string[];
        };
    };
    login: {
        salt: string;
        wechat: {
            web: {
                enable: boolean;
                app_id: string;
                app_secret: string;
            };
            mobile: {
                enable: boolean;
                app_id: string;
                app_secret: string;
            };
        };
        github: {
            enable: boolean;
            client_id: string;
            client_secret: string;
        };
        google: {
            enable: boolean;
            client_id: string;
            client_secret: string;
            redirect_uri: {
                login: string;
                bind: string;
            };
        };
        apple: {
            enable: boolean;
            aud?: string;
        };
        agora: {
            enable: boolean;
            client_id: string;
            client_secret: string;
        };
        sms: {
            enable: boolean;
            force: boolean;
            test_users: Array<{
                phone: string;
                code: number;
            }>;
            chinese_mainland: SMSConfig;
            hmt: SMSConfig;
            global: SMSConfig;
        };
        email: {
            enable: boolean;
            test_emails: Array<{
                email: string;
                code: number;
            }>;
            type: string;
            aliCloud: {
                access_id: string;
                access_secret: string;
                account_name: string;
            };
            smtp: {
                host: string;
                port: number;
                secure: boolean;
                auth: {
                    user: string;
                    pass: string;
                };
            };
        };
        captcha: {
            scene_id: string;
            access_id: string;
            access_secret: string;
            endpoint: string;
        };
    };
    agora: {
        app: {
            id: string;
            certificate: string;
        };
        restful: {
            id: string;
            secret: string;
        };
        oss: {
            access_id: string;
            access_secret: string;
            vendor: number;
            region: number | string;
            bucket: string;
            folder: string;
            prefix: string;
        };
        screenshot: {
            enable: boolean;
            oss: {
                access_id: string;
                access_secret: string;
                vendor: number;
                region: number;
                bucket: string;
                folder: string;
                prefix: string;
            };
        };
        messageNotification: {
            enable: boolean;
            events: Array<{
                productID: number;
                eventType: number;
                secret: string;
            }>;
        };
    };
    whiteboard: {
        app_id: string;
        access_key: string;
        secret_access_key: string;
        region: "cn-hz" | "us-sv" | "sg" | "in-mum" | "gb-lon";
        convert_region: "cn-hz" | "us-sv" | "sg" | "in-mum" | "gb-lon";
    };
    classroom_resources: {
        default_profile_key: string;
        billing_base_url: string;
        billing_internal_token: string;
        provider_accounts?: Array<{
            key: string;
            revision: number;
            display_name: string;
            provider: "agora" | "openflat_rtc" | "netless" | "object_storage";
            capabilities: Array<"media" | "messaging" | "whiteboard" | "recording" | "storage">;
            credential_version: string;
            credential_ref?: string;
            public_config?: Record<string, string | number>;
            credentials?: Record<string, unknown>;
        }>;
        profiles: Array<{
            key: string;
            // Profile identity and version are explicit business fields. Do not
            // infer either one from the human-readable profile key.
            channel_code: string;
            config_version: number;
            accounts?: {
                media: string;
                messaging: string;
                whiteboard: string;
                recording: string;
                storage: string;
            };
            rtc_provider: "agora" | "openflat_rtc";
            rtm_provider: "agora";
            // Media placement is independent from the Netless whiteboard
            // region. Never derive an SFU region from whiteboard.region.
            media_region: string;
            agora?: {
                app_id?: string;
                certificate?: string;
                restful_id?: string;
                restful_secret?: string;
                // development.local.yaml can reference the existing legacy
                // Agora object without copying credentials into a second block.
                app?: { id: string; certificate: string };
                restful?: { id: string; secret: string };
                oss?: {
                    vendor: number;
                    region: number | string;
                    bucket: string;
                    access_id: string;
                    access_secret: string;
                    folder: string;
                    prefix: string;
                };
            };
            whiteboard?: {
                app_id: string;
                access_key: string;
                secret_access_key: string;
                region: "cn-hz" | "us-sv" | "sg" | "in-mum" | "gb-lon";
                convert_region?: "cn-hz" | "us-sv" | "sg" | "in-mum" | "gb-lon";
            };
            recording_provider: "agora" | "openflat_rtc";
            recording_storage_source?: "agora" | "profile";
            recording_region?: number;
            recording_vendor?: number;
            cloud_recording?: {
                vendor: number;
                region: number;
                bucket: string;
                access_id: string;
                access_secret: string;
                folder: string;
                prefix: string;
            };
        }>;
    };
    apple: {
        app_id: string;
    };
    storage_service: {
        type: "oss";
        oss: {
            access_key: string;
            secret_key: string;
            endpoint: string;
            bucket: string;
            region: string;
        };
    };
    censorship: {
        video: {
            enable: boolean;
            type: string;
            aliCloud: {
                access_id: string;
                access_secret: string;
                endpoint: string;
            };
        };
        voice: {
            enable: boolean;
            type: string;
            aliCloud: {
                uid: number;
                access_id: string;
                access_secret: string;
                callback_address: string;
            };
        };
        text: {
            enable: boolean;
            type: string;
            aliCloud: {
                access_id: string;
                access_secret: string;
                endpoint: string;
            };
        };
    };
    admin: {
        secret: string;
    };
};

interface SMSConfig {
    access_id: string;
    access_secret: string;
    template_code: string;
    sign_name: string;
}
