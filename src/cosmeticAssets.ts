import { existsSync } from "node:fs";
import { join } from "node:path";

function normalizeAssetEntry(entry: any) {
    if (!entry) {
        return null;
    }

    const url = entry.a ?? entry.url ?? null;
    const checksum = entry.b ?? entry.checksum ?? "hash";
    if (!url) {
        return null;
    }

    return { a: String(url), b: String(checksum) };
}

function normalizeAssetsMap(cosmetic: any) {
    const source = cosmetic.q ?? cosmetic.assetsMap ?? {};
    const result: Record<string, { a: string; b: string }> = {};

    for (const [key, value] of Object.entries(source)) {
        const normalized = normalizeAssetEntry(value);
        if (normalized) {
            result[key] = normalized;
        }
    }

    return result;
}

export function localizeCosmeticForDelivery(cosmetic: any, _mediaBaseUrl: string) {
    return {
        ...cosmetic,
        q: normalizeAssetsMap(cosmetic),
    };
}

export function localizeCosmeticsForDelivery(cosmetics: any[], mediaBaseUrl: string) {
    return cosmetics.map((cosmetic) => localizeCosmeticForDelivery(cosmetic, mediaBaseUrl));
}

export function rebuildCosmeticAssetIndex(_cosmetics: any[]) {
}

export function getWorkspaceCosmeticDumpPath() {
    const envPath = process.env.ESSENTIAL_COSMETIC_DUMP_PATH || process.env.ESSENTIAL_COSMETICS_DUMP_PATH;
    if (envPath) {
        return envPath;
    }

    const defaultPath = join(process.cwd(), "cosmetic-dumps", "essential");
    return existsSync(defaultPath) ? defaultPath : null;
}

export function materializeWorkspaceCosmeticDump(candidate: string | null | undefined) {
    return candidate ?? null;
}

export async function maybeServeCosmeticAssetRequest(_url: URL) {
    return null;
}
