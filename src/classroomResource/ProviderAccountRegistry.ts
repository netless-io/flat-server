import { createHash } from "crypto";

export type ProviderAccountKind = "agora" | "openflat_rtc" | "netless" | "object_storage";
export type ProviderAccountCapability =
    | "media"
    | "messaging"
    | "whiteboard"
    | "recording"
    | "storage";

export type ProviderAccountRevision = {
    key: string;
    revision: number;
    revisionKey: string;
    provider: ProviderAccountKind;
    displayName: string;
    capabilities: readonly ProviderAccountCapability[];
    credentialVersion: string;
    credentialRef?: string;
    publicConfig: Readonly<Record<string, string | number>>;
    credentials: Readonly<Record<string, unknown>>;
    credentialFingerprint: string;
    manifestFingerprint: string;
};

export type ProviderAccountPublicConfig = Omit<
    ProviderAccountRevision,
    "credentialRef" | "credentials" | "credentialFingerprint" | "capabilities" | "publicConfig"
> & {
    capabilities: ProviderAccountCapability[];
    publicConfig: Record<string, string | number>;
    credentialsConfigured: boolean;
};

const revisions = new Map<string, ProviderAccountRevision>();

export function accountRevisionKey(key: string, revision: number): string {
    return `${key.trim()}@${revision}`;
}

export function registerConfiguredProviderAccounts(rawAccounts: unknown): void {
    if (rawAccounts === undefined) return;
    if (!Array.isArray(rawAccounts)) {
        throw new Error("classroom resource provider_accounts must be an array");
    }
    for (const value of rawAccounts) {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
            throw new Error("invalid provider account revision");
        }
        const raw = value as Record<string, any>;
        registerProviderAccountRevision({
            key: String(raw.key || ""),
            revision: Number(raw.revision),
            provider: raw.provider,
            displayName: String(raw.display_name || raw.key || ""),
            capabilities: raw.capabilities,
            credentialVersion: String(raw.credential_version || `revision-${raw.revision}`),
            credentialRef: String(raw.credential_ref || "") || undefined,
            publicConfig: raw.public_config || {},
            credentials: raw.credentials || {},
        });
    }
}

export function registerProviderAccountRevision(input: {
    key: string;
    revision: number;
    provider: ProviderAccountKind;
    displayName: string;
    capabilities: readonly ProviderAccountCapability[];
    credentialVersion: string;
    credentialRef?: string;
    publicConfig: Record<string, string | number>;
    credentials: Record<string, unknown>;
}): ProviderAccountRevision {
    const key = input.key.trim();
    const revision = Number(input.revision);
    const provider = input.provider;
    const capabilities = [...new Set(input.capabilities || [])].sort();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(key) ||
        !Number.isSafeInteger(revision) || revision < 1 ||
        !["agora", "openflat_rtc", "netless", "object_storage"].includes(provider) ||
        capabilities.length === 0) {
        throw new Error(`invalid provider account revision: ${key}@${revision}`);
    }
    const revisionKey = accountRevisionKey(key, revision);
    const safeManifest = {
        key,
        revision,
        provider,
        displayName: input.displayName.trim() || key,
        capabilities,
        credentialVersion: input.credentialVersion.trim(),
        publicConfig: publicConfigFor(input.provider, input.publicConfig),
    };
    if (!safeManifest.credentialVersion) {
        throw new Error(`provider account credential version is required: ${revisionKey}`);
    }
    const manifestFingerprint = createHash("sha256")
        .update(JSON.stringify(safeManifest))
        .digest("hex");
    const credentialFingerprint = createHash("sha256").update(JSON.stringify({
        credentialRef: input.credentialRef?.trim() || "",
        credentials: input.credentials,
    })).digest("hex");
    const account: ProviderAccountRevision = Object.freeze({
        ...safeManifest,
        revisionKey,
        ...(input.credentialRef?.trim() ? { credentialRef: input.credentialRef.trim() } : {}),
        credentials: Object.freeze({ ...input.credentials }),
        publicConfig: Object.freeze({ ...safeManifest.publicConfig }),
        capabilities: Object.freeze(capabilities),
        manifestFingerprint,
        credentialFingerprint,
    });
    const existing = revisions.get(revisionKey);
    if (existing && (existing.manifestFingerprint !== account.manifestFingerprint ||
        existing.credentialFingerprint !== account.credentialFingerprint)) {
        throw new Error(`provider account revision is not immutable: ${revisionKey}`);
    }
    revisions.set(revisionKey, existing || account);
    return existing || account;
}

export function getProviderAccountRevision(
    revisionKey: string,
    capability?: ProviderAccountCapability,
): ProviderAccountRevision {
    const account = revisions.get(String(revisionKey || "").trim());
    if (!account) throw new Error(`provider account revision not found: ${revisionKey}`);
    if (capability && !account.capabilities.includes(capability)) {
        throw new Error(`provider account ${revisionKey} lacks ${capability} capability`);
    }
    return account;
}

export function listProviderAccountPublicConfigs(): ProviderAccountPublicConfig[] {
    return [...revisions.values()]
        .sort((a, b) => a.revisionKey.localeCompare(b.revisionKey))
        .map(account => ({
            key: account.key,
            revision: account.revision,
            revisionKey: account.revisionKey,
            provider: account.provider,
            displayName: account.displayName,
            capabilities: [...account.capabilities],
            credentialVersion: account.credentialVersion,
            publicConfig: { ...account.publicConfig },
            manifestFingerprint: account.manifestFingerprint,
            credentialsConfigured: Object.keys(account.credentials).length > 0,
        }));
}

function publicConfigFor(
    provider: ProviderAccountKind,
    input: Record<string, string | number>,
): Record<string, string | number> {
    const allowed: Record<ProviderAccountKind, readonly string[]> = {
        agora: ["appId"],
        openflat_rtc: ["mediaRegion", "deployment"],
        netless: ["appId", "region", "convertRegion"],
        object_storage: ["vendor", "region", "bucket", "folder", "prefix"],
    };
    const unexpected = Object.keys(input || {}).find(key => !allowed[provider].includes(key));
    if (unexpected) {
        throw new Error(`provider account public config contains forbidden field: ${unexpected}`);
    }
    return Object.fromEntries(
        Object.entries(input || {})
            .filter(([, value]) => typeof value === "string" || typeof value === "number")
            .sort(([left], [right]) => left.localeCompare(right)),
    );
}
