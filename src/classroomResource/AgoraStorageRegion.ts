// Agora's storage region IDs are not OSS SDK region strings.
// Source: https://doc.shengwang.cn/doc/cloud-recording/restful/api/reference
const alibabaRegions = [
    "cn-hangzhou",
    "cn-shanghai",
    "cn-qingdao",
    "cn-beijing",
    "cn-zhangjiakou",
    "cn-huhehaote",
    "cn-shenzhen",
    "cn-hongkong",
    "us-west-1",
    "us-east-1",
    "ap-southeast-1",
    "ap-southeast-2",
    "ap-southeast-3",
    "ap-southeast-5",
    "ap-northeast-1",
    "ap-south-1",
    "eu-central-1",
    "eu-west-1",
    "eu-east-1",
    "ap-southeast-6",
    "cn-heyuan",
    "cn-guangzhou",
    "cn-chengdu",
    "cn-nanjing",
    "cn-fuzhou",
    "cn-wulanchabu",
    "ap-northeast-2",
    "ap-southeast-7",
];

export function agoraStorageRegion(vendor: number, value: number | string): number {
    const text = String(value).trim();
    if (/^\d+$/.test(text) && Number.isSafeInteger(Number(text))) {
        return Number(text);
    }
    if (vendor === 2) {
        const name = text.toLowerCase().replace(/^oss-/, "").replace(/_/g, "-");
        const code = alibabaRegions.indexOf(name);
        if (code !== -1) {
            return code;
        }
    }
    throw new Error(
        "Agora OSS region must be a numeric recording region code or a supported Alibaba OSS region identifier",
    );
}

/** Public OSS host for the same Alibaba region used by Agora uploads. */
export function agoraAlibabaStorageRegionName(region: number | string): string {
    const code = agoraStorageRegion(2, region);
    const name = alibabaRegions[code];
    if (!name) {
        throw new Error("agora_playback_storage_region_unsupported");
    }
    return name;
}
