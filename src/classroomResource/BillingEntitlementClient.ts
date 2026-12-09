import axios from "axios";
import { ClassroomResources } from "../constants/Config";

export interface UserEntitlements {
    userUUID: string;
    cloudStorageQuotaBytes: number;
    allowRecording: boolean;
    allowScreenShare: boolean;
    maxOnStageUsers: number;
}

export async function getUserEntitlements(userUUID: string): Promise<UserEntitlements> {
    const response = await axios.get(
        `${ClassroomResources.billing_base_url.replace(/\/$/, "")}/v1/internal/entitlements/users/${encodeURIComponent(userUUID)}`,
        {
            headers: { "X-Internal-Token": ClassroomResources.billing_internal_token },
            timeout: 3000,
            proxy: false,
        },
    );
    const data = response.data?.data as UserEntitlements | undefined;
    if (
        !data ||
        data.userUUID !== userUUID ||
        !Number.isSafeInteger(data.cloudStorageQuotaBytes) ||
        data.cloudStorageQuotaBytes < 0
    ) {
        throw new Error("Billing returned an invalid cloud-storage entitlement");
    }
    return data;
}
