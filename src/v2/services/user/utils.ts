import { EntityManager } from "typeorm";
import { v4 } from "uuid";
import { AbstractLogin } from "../../../abstract/login";
import { Whiteboard } from "../../../constants/Config";
import { FileConvertStep, FileResourceType } from "../../../model/cloudStorage/Constants";
import {
    getFilePath,
    getOSSFileURLPath,
} from "../../../v1/controller/cloudStorage/alibabaCloud/upload/Utils";
import { getDisposition, ossClient } from "../../../v1/controller/cloudStorage/alibabaCloud/Utils";
import { cloudStorageConfigsDAO, cloudStorageFilesDAO, cloudStorageUserFilesDAO } from "../../dao";

export async function setGuidePPTX(t: EntityManager, userUUID: string): Promise<void> {
    const CN = Whiteboard.convertRegion === "cn-hz";

    const fileUUID = v4();
    const name = CN ? "开始使用 Flat.pptx" : "Get Started with Flat.pptx";
    const pptxPath = getFilePath(name, fileUUID);
    const fileSize = CN ? 5027927 : 5141265;

    try {
        await ossClient.copy(pptxPath, AbstractLogin.guidePPTX, {
            headers: { "Content-Disposition": getDisposition(name) },
        });
    } catch (error) {
        // The guide is optional onboarding content. A deployment that does not
        // ship this object must still be able to create a user account.
        if (isMissingGuidePPTX(error)) {
            return;
        }
        throw error;
    }

    await Promise.all([
        cloudStorageConfigsDAO.insert(
            t,
            {
                user_uuid: userUUID,
                total_usage: String(fileSize),
            },
            {
                orUpdate: ["total_usage"],
            },
        ),
        cloudStorageFilesDAO.insert(t, {
            payload: {
                region: Whiteboard.convertRegion,
                convertStep: FileConvertStep.None,
            },
            file_url: getOSSFileURLPath(pptxPath),
            file_size: fileSize,
            file_uuid: fileUUID,
            file_name: name,
            resource_type: FileResourceType.WhiteboardProjector,
            directory_path: "/",
        }),
        cloudStorageUserFilesDAO.insert(t, {
            user_uuid: userUUID,
            file_uuid: fileUUID,
        }),
    ]);
}

export function isMissingGuidePPTX(error: unknown): boolean {
    if (!error || typeof error !== "object") {
        return false;
    }
    const candidate = error as { code?: unknown; name?: unknown };
    return candidate.code === "NoSuchKey" || candidate.name === "NoSuchKeyError";
}
