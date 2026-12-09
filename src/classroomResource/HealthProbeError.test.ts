import test from "ava";
import { healthProbeError } from "./HealthProbeError";
import { readFileSync } from "fs";
import { resolve } from "path";
import { runInNewContext } from "vm";
import ts from "typescript";

test("timeout is distinguished from an upstream HTTP response", ava => {
    const error = healthProbeError("Whiteboard create", {
        isAxiosError: true,
        code: "ECONNABORTED",
        config: { headers: { token: "synthetic-secret" } },
    });
    ava.is(error.message, "Whiteboard create probe timed out; no HTTP response received");
    ava.false(error.message.includes("synthetic-secret"));
});

test("network failure never reports HTTP zero", ava => {
    const error = healthProbeError("Agora cloud recording acquire", {
        isAxiosError: true,
        code: "ECONNRESET",
    });
    ava.true(error.message.includes("no HTTP response"));
    ava.false(error.message.includes("HTTP 0"));
});

test("HTTP failure identifies the stage without copying the provider payload", ava => {
    const error = healthProbeError("Whiteboard cleanup", {
        isAxiosError: true,
        response: { status: 403, data: { message: "synthetic-secret" } },
    });
    ava.is(error.message, "Whiteboard cleanup probe failed: upstream HTTP 403");
});

test("whiteboard helpers preserve a timeout without an HTTP response", async ava => {
    const timeout = Object.assign(new Error("timeout of 5000ms exceeded"), {
        isAxiosError: true,
        code: "ECONNABORTED",
    });
    const fail = async (): Promise<never> => {
        throw timeout;
    };
    const mocks: Record<string, unknown> = {
        "../../Axios": { ax: { post: fail, patch: fail } },
        "../../../../utils/NetlessToken": { createWhiteboardSDKToken: () => "synthetic" },
        "../../../../constants/Config": { Whiteboard: {} },
        "../../../../logger": { runTimeLogger: { error: () => undefined } },
    };
    const code = ts.transpileModule(
        readFileSync(
            resolve(__dirname, "../v1/utils/request/whiteboard/WhiteboardRequest.ts"),
            "utf8",
        ),
        {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
        },
    ).outputText;
    const exports: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
    runInNewContext(code, { exports, require: (key: string) => mocks[key] });
    ava.is(
        await ava.throwsAsync(() => exports.whiteboardCreateRoom("synthetic-region", {})),
        timeout,
    );
    ava.is(
        await ava.throwsAsync(() =>
            exports.whiteboardBanRoom("synthetic-region", "synthetic-room", {}),
        ),
        timeout,
    );
});
