"use strict";

const { createHash, createHmac, randomUUID, timingSafeEqual } = require("node:crypto");
const { mkdir, readFile, writeFile } = require("node:fs/promises");
const Module = require("node:module");
const path = require("node:path");

const {
    OPENFLAT_QA_DATABASE: database,
    OPENFLAT_QA_DIR: stateDirectory,
    OPENFLAT_QA_INSTANCE: instance,
    OPENFLAT_QA_MYSQL_PORT: mysqlPort,
    OPENFLAT_QA_ORIGIN: origin,
    OPENFLAT_QA_REDIS_PORT: redisPort,
    OPENFLAT_QA_SECRET: secret,
    OPENFLAT_QA_SOURCE: sourceCommit,
} = process.env;

if (
    ![database, stateDirectory, instance, mysqlPort, origin, redisPort, secret, sourceCommit].every(
        Boolean,
    ) ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) ||
    !/^upload_qa_[a-f0-9]{12}$/.test(database)
) {
    throw new Error("Start the isolated QA server with run.py.");
}
process.env.IS_TEST = "yes";
require("ts-node/register/transpile-only");

const maximumFileSize = 8 * 1024 * 1024;
const oss = {
    bucket: "cloud-upload-qa",
    endpoint: "oss.example.test",
    region: "oss-cn-hangzhou",
    accessKey: "local-qa",
    accessKeySecret: secret,
};
const configFile = require.resolve("../../src/constants/Config");
require.cache[configFile] = {
    id: configFile,
    filename: configFile,
    loaded: true,
    exports: {
        isTest: true,
        isDev: false,
        Server: { name: "flat-server-qa", ipBlock: { minutes: 5, hours: 10, days: 30 } },
        JWT: { secret, algorithms: "HS256" },
        Admin: {},
        MySQL: {
            host: "127.0.0.1",
            port: Number(mysqlPort),
            user: "root",
            password: "",
            db: database,
        },
        Redis: { host: "127.0.0.1", port: Number(redisPort), db: 0 },
        CloudStorage: {
            totalSize: 1024 * 1024 * 1024,
            singleFileSize: maximumFileSize,
            concurrent: 5,
            prefixPath: "courseware",
            allowFileSuffix: ["png", "pdf", "ppt", "pptx"],
        },
        StorageService: { oss },
        Whiteboard: { convertRegion: "cn-hz" },
        LogConfig: { pathname: stateDirectory, filename: "flat-server" },
        OAuth: {},
        User: {},
    },
};
const load = Module._load;
Module._load = function (request, parent, isMain) {
    if (/(?:^|\/)ParseConfig(?:\.ts)?$/.test(request)) {
        throw new Error("The QA server only uses its synthetic configuration.");
    }
    return load.call(this, request, parent, isMain);
};

const { Status } = require("../../src/constants/Project");
const RedisService = require("../../src/thirdPartyService/RedisService").default;
const { dataSource } = require("../../src/thirdPartyService/TypeORMService");
const { HelperAPI } = require("../../src/v2/__tests__/helpers/api");
const { HelperJWT } = require("../../src/v2/__tests__/helpers/jwt/create-jwt");
const { cloudStorageRouters } = require("../../src/v2/controllers/cloud-storage/routes");
const { cloudStorageList } = require("../../src/v2/controllers/cloud-storage/list");
const { cloudStorageUploadStart } = require("../../src/v2/controllers/cloud-storage/upload/start");
const {
    cloudStorageUploadFinish,
} = require("../../src/v2/controllers/cloud-storage/upload/finish");
const { registerService } = require("../../src/v2/service-locator");
const { AliOSSService } = require("../../src/v2/services/oss/ali-oss");
const { runChecks } = require("./check.cjs");

const objectDirectory = path.join(stateDirectory, "objects");
const ossURL = origin + "/oss";
const cloudPath = "/v2/cloud-storage/upload/finish";
let objectChecks;
let running = false;

class LocalOSS extends AliOSSService {
    domain = ossURL;

    async exists(key) {
        objectChecks?.push(key);
        const response = await fetch(ossURL + "/" + key, { method: "HEAD" });
        if (response.status === 404) return false;
        if (!response.ok) throw new Error("Local object lookup failed: " + response.status);
        return true;
    }
}

function objectFile(key) {
    return path.join(objectDirectory, createHash("sha256").update(key).digest("hex"));
}

function isUploadAllowed(form, file) {
    const encoded = form.get("policy");
    const signature = form.get("signature");
    if (
        typeof encoded !== "string" ||
        typeof signature !== "string" ||
        form.get("OSSAccessKeyId") !== oss.accessKey ||
        typeof form.get("key") !== "string" ||
        !(file instanceof File)
    ) {
        return false;
    }
    const expected = createHmac("sha1", secret).update(encoded).digest();
    const submitted = Buffer.from(signature, "base64");
    if (submitted.length !== expected.length || !timingSafeEqual(submitted, expected)) {
        return false;
    }

    const policy = JSON.parse(Buffer.from(encoded, "base64").toString());
    return (
        Date.parse(policy.expiration) > Date.now() &&
        policy.conditions.every(condition => {
            if (!Array.isArray(condition)) return condition.bucket === oss.bucket;
            const [operation, field, value] = condition;
            if (operation === "eq") return form.get(field.slice(1)) === value;
            if (operation === "content-length-range")
                return file.size >= field && file.size <= value;
            return false;
        })
    );
}

async function localRequest(req, reply) {
    if (req.headers["x-openflat-qa"] !== "local") {
        return reply.code(403).send({ error: "Use the local QA runner." });
    }
}

async function main() {
    await mkdir(objectDirectory, { recursive: true });
    await dataSource.initialize();
    registerService("oss", ids => new LocalOSS(ids));
    registerService("complianceText", () => ({ assertTextNormal: () => Promise.resolve() }));

    const api = new HelperAPI();
    const { app } = api;
    for (const handler of [cloudStorageUploadStart, cloudStorageUploadFinish, cloudStorageList]) {
        await api.import(cloudStorageRouters, handler);
    }

    app.get("/health-check", async () => {
        await Promise.all([dataSource.query("SELECT 1"), RedisService.client.ping()]);
        return {
            status: "ok",
            instance,
            sourceCommit,
            timeZone: process.env.TZ,
            origin,
            objectStorage: "local-signed-oss",
            scope: "cloud-upload",
        };
    });

    app.addContentTypeParser(
        /^multipart\/form-data/,
        {
            parseAs: "buffer",
            bodyLimit: maximumFileSize + 65536,
        },
        (_req, body, done) => done(null, body),
    );

    app.post("/oss", async (req, reply) => {
        const form = await new Response(req.body, {
            headers: {
                "content-type": req.headers["content-type"],
            },
        }).formData();
        const file = form.get("file");
        if (!isUploadAllowed(form, file)) return reply.code(403).send();
        await writeFile(objectFile(form.get("key")), Buffer.from(await file.arrayBuffer()));
        return reply.code(200).send();
    });

    app.get("/oss/*", async (req, reply) => {
        try {
            const object = await readFile(objectFile(req.params["*"]));
            return reply.type("application/octet-stream").send(object);
        } catch (error) {
            if (error.code === "ENOENT") return reply.code(404).send();
            throw error;
        }
    });

    app.post("/qa/session", { preHandler: localRequest }, () => {
        const userUUID = randomUUID();
        return { userUUID, token: HelperJWT.fixedUserUUID(userUUID) };
    });

    app.post("/qa/drop-confirm", { preHandler: localRequest }, async (req, reply) => {
        const response = await app.inject({
            method: "POST",
            url: cloudPath,
            headers: { authorization: req.headers.authorization },
            payload: req.body,
        });
        if (response.json().status !== Status.Success) return reply.send(response.json());
        reply.hijack();
        reply.raw.destroy();
    });

    app.post("/qa/check", { preHandler: localRequest }, async (_req, reply) => {
        if (running) return reply.code(409).send({ error: "A QA check is already running." });
        running = true;
        objectChecks = [];
        try {
            return await runChecks(origin, objectChecks);
        } catch (error) {
            return reply.code(500).send({ error: error.message });
        } finally {
            running = false;
            objectChecks = undefined;
        }
    });

    await app.listen({ host: "127.0.0.1", port: Number(new URL(origin).port) });
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
