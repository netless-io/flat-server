import { CloudStorage, StorageService } from "../../../../../constants/Config";
import path from "path";
import { format } from "date-fns/fp";
import { dataSource } from "../../../../../thirdPartyService/TypeORMService";

export const checkTotalUsage = async (
    userUUID: string,
    currentFileSize: number,
    quotaBytes: number,
): Promise<{
    fail: boolean;
    totalUsage: number;
}> => {
    const rows = (await dataSource.query(
        `SELECT COALESCE(SUM(files.file_size), 0) AS usedBytes
		   FROM cloud_storage_user_files user_files
		   JOIN cloud_storage_files files ON files.file_uuid = user_files.file_uuid
		  WHERE user_files.user_uuid = ?
		    AND user_files.is_delete = 0
		    AND files.is_delete = 0`,
        [userUUID],
    )) as Array<{ usedBytes: string | number }>;
    const totalUsage = Number(rows[0]?.usedBytes || 0) + currentFileSize;

    return {
        fail: totalUsage > quotaBytes,
        totalUsage,
    };
};

export const getFilePath = (fileName: string, fileUUID: string): string => {
    const datePath = format("yyyy-MM/dd")(Date.now());
    // e.g: PREFIX/2021-10/19/UUID/UUID.txt
    return `${CloudStorage.prefixPath}/${datePath}/${fileUUID}/${fileUUID}${path.extname(
        fileName,
    )}`;
};

export const getOSSDomain = (): string => {
    return `https://${StorageService.oss.bucket}.${StorageService.oss.endpoint}`;
};

export const getOSSFileURLPath = (filePath: string): string => {
    return `${getOSSDomain()}/${filePath}`;
};
