import test from "ava";
import { v4 } from "uuid";
import sinon from "sinon";
import { ax } from "../../../../v1/utils/Axios";
import { ids } from "../../../__tests__/helpers/fastify/ids";
import { isProjectorServiceNotEnabled, WhiteboardProjectorService } from "../projector";

const namespace = "v2.services.whiteboard.projector";

const axiosError = (status: number, data: unknown): unknown => ({
    isAxiosError: true,
    response: { status, data },
});

test(`${namespace} - recognize legacy service-not-enabled response`, ava => {
    ava.true(isProjectorServiceNotEnabled(axiosError(403, { title: " Service Not Enable " })));
});

test(`${namespace} - recognize enveloped service-not-enabled response`, ava => {
    ava.true(
        isProjectorServiceNotEnabled(axiosError(403, { error: { title: "service not enable" } })),
    );
});

test(`${namespace} - do not downgrade unrelated errors`, ava => {
    ava.false(
        isProjectorServiceNotEnabled(axiosError(403, { error: { title: "permission denied" } })),
    );
    ava.false(
        isProjectorServiceNotEnabled(axiosError(500, { error: { title: "service not enable" } })),
    );
});

test.serial(`${namespace} - create`, async ava => {
    const uuid = v4();
    const stubAxios = sinon.stub(ax, "post").resolves({
        data: {
            uuid,
        },
    });

    const whiteboardProject = new WhiteboardProjectorService(ids());
    const data = await whiteboardProject.create("x");

    ava.is(data, uuid);
    ava.is(stubAxios.firstCall.args[0], "https://api.netless.link/v5/projector/tasks");
    ava.deepEqual(stubAxios.firstCall.args[1], {
        imageCompressionLevel: 1,
        resource: "x",
        scale: 1.2,
        type: "static",
        preview: true,
    });

    stubAxios.restore();
});

test.serial(`${namespace} - query`, async ava => {
    const uuid = v4();
    const stubAxios = sinon.stub(ax, "get").resolves({
        data: {
            uuid,
            status: "Waiting",
        },
    });

    const whiteboardProject = new WhiteboardProjectorService(ids());
    await whiteboardProject.query(uuid);

    ava.is(stubAxios.firstCall.args[0], `https://api.netless.link/v5/projector/tasks/${uuid}`);

    stubAxios.restore();
});
