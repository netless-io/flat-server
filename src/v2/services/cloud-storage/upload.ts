import { createLoggerService, parseError } from "../../../logger";
import { EntityManager, QueryFailedError } from "typeorm";
import {
    CloudStorageUploadFinishConfig,
    CloudStorageUploadStartConfig,
    CloudStorageUploadStartReturn,
    GetFileInfoByRedisReturn,
    InsertFileInfo,
    TempPhotoUploadFinishConfig,
    TempPhotoUploadStartConfig,
    TempPhotoUploadStartReturn,
} from "./upload.type";
import { FError } from "../../../error/ControllerError";
import { ErrorCode } from "../../../ErrorCode";
import { useOnceService } from "../../service-locator";
import RedisService from "../../../thirdPartyService/RedisService";
import { RedisKey } from "../../../utils/Redis";
import { CloudStorage, StorageService, Whiteboard } from "../../../constants/Config";
import { cloudStorageConfigsDAO, cloudStorageFilesDAO, cloudStorageUserFilesDAO } from "../../dao";
import { v4 } from "uuid";
import { format } from "date-fns/fp";
import path from "path";
import {
    FileConvertStep,
    FileResourceType,
    whiteboardResourceType,
} from "../../../model/cloudStorage/Constants";
import { FilePayload } from "../../../model/cloudStorage/Types";
import { CloudStorageFilesModel } from "../../../model/cloudStorage/CloudStorageFiles";
import { CloudStorageUserFilesModel } from "../../../model/cloudStorage/CloudStorageUserFiles";
import { CloudStorageDirectoryService } from "./directory";
import { CloudStorageFileService } from "./file";
import { getUserEntitlements } from "../../../classroomResource/BillingEntitlementClient";
import { CloudStorageInfoService } from "./info";
import {
    releaseCloudStorageUpload,
    reserveCloudStorageUpload,
} from "../../../classroomResource/CloudStorageQuotaReservation";

const UPLOAD_RESERVATION_TTL_SECONDS = 60 * 20;

export class CloudStorageUploadService {
    private readonly logger = createLoggerService<"CloudStorageUpload">({
        serviceName: "CloudStorageUpload",
        ids: this.ids,
    });

    private readonly oss = useOnceService("oss", this.ids);

    constructor(
        private readonly ids: IDS,
        private readonly DBTransaction: EntityManager,
        private readonly userUUID: string,
        private readonly loadEntitlements: typeof getUserEntitlements = String(
            process.env.NODE_ENV,
        ) === "test" || process.env.IS_TEST === "yes"
            ? async userUUID => ({
                  userUUID,
                  cloudStorageQuotaBytes: CloudStorage.totalSize,
                  allowRecording: true,
                  allowScreenShare: true,
                  maxOnStageUsers: 12,
              })
            : getUserEntitlements,
    ) {}

    public async start(
        config: CloudStorageUploadStartConfig,
    ): Promise<CloudStorageUploadStartReturn> {
        const { fileName, fileSize, targetDirectoryPath, convertType } = config;
        await this.assertConcurrentLimit();
        const entitlement = await this.loadEntitlements(this.userUUID);
        await new CloudStorageDirectoryService(
            this.ids,
            this.DBTransaction,
            this.userUUID,
        ).assertExists(targetDirectoryPath);

        const fileService = new CloudStorageFileService(
            this.ids,
            this.DBTransaction,
            this.userUUID,
        );
        const fileResourceType =
            convertType === FileResourceType.WhiteboardProjector
                ? fileService.getFileResourceTypeByFileNameUseProjector(fileName)
                : fileService.getFileResourceTypeByFileName(fileName);

        const fileUUID = v4();
        const currentUsage = await this.getCurrentTotalUsage();
        await this.reserveUpload(
            fileUUID,
            currentUsage,
            fileSize,
            entitlement.cloudStorageQuotaBytes,
        );
        try {
            const ossFilePath = CloudStorageUploadService.generateOSSFilePath(fileName, fileUUID);
            await RedisService.hmset(
                RedisKey.cloudStorageFileInfo(this.userUUID, fileUUID),
                {
                    fileName,
                    fileSize: String(fileSize),
                    targetDirectoryPath,
                    fileResourceType,
                    quotaBytes: String(entitlement.cloudStorageQuotaBytes),
                    ossFilePath,
                },
                UPLOAD_RESERVATION_TTL_SECONDS,
            );

            const { policy, signature } = this.oss.policyTemplate(fileName, ossFilePath, fileSize);

            return {
                fileUUID,
                ossFilePath,
                ossDomain: this.oss.domain,
                ossAccessKeyID: StorageService.oss.accessKey,
                policy,
                signature,
            };
        } catch (error) {
            await this.releaseUploadReservation(fileUUID);
            throw error;
        }
    }

    public async finish(config: CloudStorageUploadFinishConfig): Promise<void> {
        const { fileUUID } = config;

        if (await this.isUploadConfirmed(fileUUID)) {
            return;
        }

        let fileInfo: GetFileInfoByRedisReturn;
        try {
            fileInfo = await this.getFileInfoByRedis(fileUUID);
        } catch (error) {
            // Another confirmation may have committed and removed the ticket after our first read.
            if (
                error instanceof FError &&
                error.errorCode === ErrorCode.FileNotFound &&
                (await this.isUploadConfirmed(fileUUID, true))
            ) {
                return;
            }
            throw error;
        }
        const {
            fileName,
            fileSize,
            targetDirectoryPath,
            fileResourceType,
            quotaBytes,
            ossFilePath: issuedOSSFilePath,
        } = fileInfo;

        await new CloudStorageDirectoryService(
            this.ids,
            this.DBTransaction,
            this.userUUID,
        ).assertExists(targetDirectoryPath);

        const ossFilePath = await this.assertUploadedFileExists(
            fileName,
            fileUUID,
            issuedOSSFilePath,
        );

        const effectiveQuotaBytes =
            quotaBytes ?? (await this.loadEntitlements(this.userUUID)).cloudStorageQuotaBytes;
        await this.getTotalUsageByUpdated(fileSize, effectiveQuotaBytes);

        const inserted = await this.insertFile({
            fileName,
            fileSize,
            fileURL: `${this.oss.domain}/${ossFilePath}`,
            fileUUID,
            directoryPath: targetDirectoryPath,
            fileResourceType,
        });
        if (!inserted) {
            return;
        }

        // The files table is authoritative. The config row remains a compatibility
        // mirror only, so concurrent finishes cannot permanently under-count usage.
        await this.updateTotalUsage(await this.getCurrentTotalUsage());
    }

    public async cleanupFinishedUpload(fileUUID: string): Promise<void> {
        try {
            await Promise.all([
                RedisService.del(RedisKey.cloudStorageFileInfo(this.userUUID, fileUUID)),
                this.releaseUploadReservation(fileUUID),
            ]);
        } catch (error) {
            // A retry can clear any remaining keys after finding the committed file.
            this.logger.warn("committed cloud storage upload cleanup failed", parseError(error));
        }
    }

    private async isUploadConfirmed(fileUUID: string, currentRead = false): Promise<boolean> {
        const query = this.DBTransaction.createQueryBuilder(CloudStorageFilesModel, "f")
            .select("f.id")
            .innerJoin(CloudStorageUserFilesModel, "uf", "uf.file_uuid = f.file_uuid")
            .where("f.file_uuid = :fileUUID", { fileUUID })
            .andWhere("uf.user_uuid = :userUUID", { userUUID: this.userUUID })
            .andWhere("f.is_delete = false AND uf.is_delete = false")
            .andWhere("f.resource_type != :directory", { directory: FileResourceType.Directory });

        if (currentRead) {
            // A locking read sees the winner even under MySQL's repeatable-read snapshot.
            query.setLock("pessimistic_read");
        }
        return !!(await query.getRawOne());
    }

    public async insertFile(fileInfo: InsertFileInfo): Promise<boolean> {
        try {
            await cloudStorageFilesDAO.insert(
                this.DBTransaction,
                {
                    file_name: fileInfo.fileName,
                    file_size: fileInfo.fileSize,
                    file_url: fileInfo.fileURL,
                    file_uuid: fileInfo.fileUUID,
                    directory_path: fileInfo.directoryPath,
                    resource_type: fileInfo.fileResourceType,
                    payload: CloudStorageUploadService.generateFilePayload(
                        fileInfo.fileResourceType,
                    ),
                },
                { orIgnore: false },
            );
        } catch (error) {
            if (
                error instanceof QueryFailedError &&
                error.driverError.code === "ER_DUP_ENTRY" &&
                (await this.isUploadConfirmed(fileInfo.fileUUID, true))
            ) {
                return false;
            }
            throw error;
        }

        await cloudStorageUserFilesDAO.insert(
            this.DBTransaction,
            { user_uuid: this.userUUID, file_uuid: fileInfo.fileUUID },
            { orIgnore: false },
        );
        return true;
    }

    public async updateTotalUsage(totalUsage: number): Promise<void> {
        return await cloudStorageConfigsDAO.insert(
            this.DBTransaction,
            {
                user_uuid: this.userUUID,
                total_usage: String(totalUsage),
            },
            {
                orUpdate: ["total_usage"],
                orIgnore: false,
            },
        );
    }

    public async assertConcurrentLimit(): Promise<void> {
        const uploadingFiles = await RedisService.scan(
            RedisKey.cloudStorageFileInfo(this.userUUID, "*"),
            CloudStorage.concurrent + 1,
        );

        if (uploadingFiles.length >= CloudStorage.concurrent) {
            throw new FError(ErrorCode.UploadConcurrentLimit);
        }
    }

    public async getCurrentTotalUsage(): Promise<number> {
        return await new CloudStorageInfoService(
            this.ids,
            this.DBTransaction,
            this.userUUID,
        ).totalUsage();
    }

    public async getTotalUsageByUpdated(
        currentFileSize: number,
        quotaBytes: number,
    ): Promise<number> {
        const totalUsage = (await this.getCurrentTotalUsage()) + currentFileSize;

        if (totalUsage > quotaBytes) {
            this.logger.info("totalUsage > subscription cloud quota", {
                CloudStorageUpload: {
                    totalUsage,
                    quotaBytes,
                },
            });
            throw new FError(ErrorCode.NotEnoughTotalUsage);
        }

        return totalUsage;
    }

    private async reserveUpload(
        fileUUID: string,
        usedBytes: number,
        fileSize: number,
        quotaBytes: number,
    ): Promise<void> {
        const accepted = await reserveCloudStorageUpload(
            this.userUUID,
            fileUUID,
            usedBytes,
            fileSize,
            quotaBytes,
        );
        if (!accepted) {
            throw new FError(ErrorCode.NotEnoughTotalUsage);
        }
    }

    public async assertConcurrentFileSize(
        totalUsage: number,
        quotaBytes = CloudStorage.totalSize,
    ): Promise<void> {
        const uploadingFiles = await RedisService.scan(
            RedisKey.cloudStorageFileInfo(this.userUUID, "*"),
            CloudStorage.concurrent + 1,
        );
        let aggregate = totalUsage;
        for (const key of uploadingFiles) {
            aggregate += Number(await RedisService.hmget(key, "fileSize")) || 0;
        }
        if (aggregate > quotaBytes) {
            throw new FError(ErrorCode.NotEnoughTotalUsage);
        }
    }

    private async releaseUploadReservation(fileUUID: string): Promise<void> {
        await releaseCloudStorageUpload(this.userUUID, fileUUID);
    }

    public static generateOSSFilePath = (
        fileName: string,
        fileUUID: string,
        timestamp = Date.now(),
    ): string => {
        const datePath = format("yyyy-MM/dd")(timestamp);
        // e.g: PREFIX/2021-10/19/UUID/UUID.txt
        return `${CloudStorage.prefixPath}/${datePath}/${fileUUID}/${fileUUID}${path.extname(
            fileName,
        )}`;
    };

    private async assertUploadedFileExists(
        fileName: string,
        fileUUID: string,
        issuedOSSFilePath?: string,
    ): Promise<string> {
        const now = Date.now();
        const ossFilePath =
            issuedOSSFilePath ??
            CloudStorageUploadService.generateOSSFilePath(fileName, fileUUID, now);
        try {
            await this.oss.assertExists(ossFilePath);
            return ossFilePath;
        } catch (error) {
            if (
                issuedOSSFilePath !== undefined ||
                !(error instanceof FError) ||
                error.errorCode !== ErrorCode.FileNotFound
            ) {
                throw error;
            }

            // Old reservations omitted the signed key. A live one can span at most
            // the two date prefixes covered by its original TTL.
            const earliestOSSFilePath = CloudStorageUploadService.generateOSSFilePath(
                fileName,
                fileUUID,
                now - UPLOAD_RESERVATION_TTL_SECONDS * 1000,
            );
            if (earliestOSSFilePath === ossFilePath) {
                throw error;
            }
            await this.oss.assertExists(earliestOSSFilePath);
            return earliestOSSFilePath;
        }
    }

    public async getFileInfoByRedis(fileUUID: string): Promise<GetFileInfoByRedisReturn> {
        const fileInfo = await RedisService.hmget(
            RedisKey.cloudStorageFileInfo(this.userUUID, fileUUID),
            [
                "fileName",
                "fileSize",
                "targetDirectoryPath",
                "fileResourceType",
                "quotaBytes",
                "ossFilePath",
            ],
        );

        const fileName = fileInfo[0];
        const fileSize = Number(fileInfo[1] || undefined);
        const targetDirectoryPath = fileInfo[2];
        const fileResourceType = fileInfo[3] as FileResourceType | null;
        const quotaBytes = fileInfo[4] == null ? undefined : Number(fileInfo[4]);
        const ossFilePath = fileInfo[5];

        if (!fileName || Number.isNaN(fileSize) || !targetDirectoryPath || !fileResourceType) {
            this.logger.info("not found file in redis", {
                CloudStorageUpload: {
                    fileNameIsEmpty: !fileName,
                    fileSizeIsNaN: Number.isNaN(fileSize),
                    targetDirectoryPathIsEmpty: !targetDirectoryPath,
                    fileResourceTypeIsEmpty: !fileResourceType,
                },
            });
            throw new FError(ErrorCode.FileNotFound);
        }

        return {
            fileName,
            fileSize,
            targetDirectoryPath,
            fileResourceType,
            ...(Number.isSafeInteger(quotaBytes) && quotaBytes! >= 0 ? { quotaBytes } : {}),
            ...(ossFilePath == null ? {} : { ossFilePath }),
        };
    }

    public static generateFilePayload(fileResourceType: FileResourceType): FilePayload {
        return whiteboardResourceType.includes(fileResourceType)
            ? {
                  region: Whiteboard.convertRegion,
                  convertStep: FileConvertStep.None,
              }
            : {};
    }

    // Codes below are for temp photo uploading.
    public static generateTempPhotoOSSFilePath = (fileName: string, fileUUID: string): string => {
        const datePath = format("yyyy-MM/dd")(Date.now());
        const prefix = CloudStorage.tempPhoto.prefixPath;
        // e.g: PREFIX/temp-photo/2021-10/19/UUID/UUID.jpg
        return `${prefix}/${datePath}/${fileUUID}/${fileUUID}${path.extname(fileName)}`;
    };

    public async assertTempPhotoConcurrentLimit(): Promise<void> {
        const uploadingFiles = await RedisService.scan(
            RedisKey.cloudStorageTempPhotoInfo(this.userUUID, "*"),
            CloudStorage.tempPhoto.totalFiles + 1,
        );

        if (uploadingFiles.length >= CloudStorage.tempPhoto.totalFiles) {
            throw new FError(ErrorCode.UploadConcurrentLimit);
        }
    }

    public async getTempPhotoFileInfoByRedis(
        fileUUID: string,
    ): Promise<TempPhotoUploadStartConfig> {
        const fileInfo = await RedisService.hmget(
            RedisKey.cloudStorageTempPhotoInfo(this.userUUID, fileUUID),
            ["fileName", "fileSize"],
        );

        const fileName = fileInfo[0];
        const fileSize = Number(fileInfo[1] || undefined);

        if (!fileName || Number.isNaN(fileSize)) {
            this.logger.info("not found temp photo in redis", {
                CloudStorageUpload: {
                    fileNameIsEmpty: !fileName,
                    fileSizeIsNaN: Number.isNaN(fileSize),
                },
            });
            throw new FError(ErrorCode.FileNotFound);
        }

        return {
            fileName,
            fileSize,
        };
    }

    public async tempPhotoStart(
        config: TempPhotoUploadStartConfig,
    ): Promise<TempPhotoUploadStartReturn> {
        const { fileName, fileSize } = config;
        await this.assertTempPhotoConcurrentLimit();

        const fileUUID = v4();
        const oneDay = 60 * 60 * 24;
        await RedisService.hmset(
            RedisKey.cloudStorageTempPhotoInfo(this.userUUID, fileUUID),
            {
                fileName,
                fileSize: String(fileSize),
            },
            oneDay,
        );

        const ossFilePath = CloudStorageUploadService.generateTempPhotoOSSFilePath(
            fileName,
            fileUUID,
        );
        const { policy, signature } = this.oss.policyTemplate(fileName, ossFilePath, fileSize);

        return {
            fileUUID,
            ossFilePath,
            ossDomain: this.oss.domain,
            ossAccessKeyID: StorageService.oss.accessKey,
            policy,
            signature,
        };
    }

    public async tempPhotoFinish(config: TempPhotoUploadFinishConfig): Promise<void> {
        const { fileUUID } = config;

        const { fileName } = await this.getTempPhotoFileInfoByRedis(fileUUID);

        const ossFilePath = CloudStorageUploadService.generateTempPhotoOSSFilePath(
            fileName,
            fileUUID,
        );

        await this.oss.assertExists(ossFilePath);
    }
}
