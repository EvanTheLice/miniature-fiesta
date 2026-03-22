import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as db from "./db";
import { isBlockedCosmeticId } from "./cosmeticBlocklist";
import {
    getWorkspaceCosmeticDumpPath,
    materializeWorkspaceCosmeticDump,
    rebuildCosmeticAssetIndex,
} from "./cosmeticAssets";
import { logger } from "./logger";

const DEFAULT_CREATED_AT = 1609459200000;
const DUMP_ENV_KEYS = [
    "ESSENTIAL_COSMETIC_DUMP_PATH",
    "ESSENTIAL_COSMETICS_DUMP_PATH",
];

function buildLocalizedNameMap(value: string) {
    return {
        en_us: value,
        en_US: value,
    };
}

type CosmeticTypeMetadata = {
    id: string;
    slot: string;
    typeLabel: string;
    categoryLabel: string;
    order: number;
};

const BASE_TYPE_METADATA: CosmeticTypeMetadata[] = [
    { id: "CAPE", slot: "CAPE", typeLabel: "Cape", categoryLabel: "Capes", order: 0 },
    { id: "WINGS", slot: "WINGS", typeLabel: "Wings", categoryLabel: "Wings", order: 1 },
    { id: "TOP", slot: "TOP", typeLabel: "Top", categoryLabel: "Top", order: 2 },
    { id: "SHOULDERS", slot: "SHOULDERS", typeLabel: "Shoulders", categoryLabel: "Shoulders", order: 3 },
    { id: "SHOES", slot: "SHOES", typeLabel: "Shoes", categoryLabel: "Shoes", order: 4 },
    { id: "PETS", slot: "PET", typeLabel: "Pets", categoryLabel: "Pets", order: 5 },
    { id: "PARTICLES", slot: "EFFECT", typeLabel: "Particles", categoryLabel: "Particles", order: 6 },
    { id: "PANTS", slot: "PANTS", typeLabel: "Pants", categoryLabel: "Pants", order: 7 },
    { id: "OUTERWEAR", slot: "FULL_BODY", typeLabel: "Outerwear", categoryLabel: "Outerwear", order: 8 },
    { id: "MOVEMENT", slot: "EMOTE", typeLabel: "Movement", categoryLabel: "Movement", order: 9 },
    { id: "ICON", slot: "ICON", typeLabel: "Icon", categoryLabel: "Icon", order: 10 },
    { id: "HEAD", slot: "HEAD", typeLabel: "Head", categoryLabel: "Head", order: 11 },
    { id: "HAT", slot: "HAT", typeLabel: "Hat", categoryLabel: "Hat", order: 12 },
    { id: "HAIR", slot: "HEAD", typeLabel: "Hair", categoryLabel: "Hair", order: 13 },
    { id: "FACE", slot: "FACE", typeLabel: "Face", categoryLabel: "Face", order: 14 },
    { id: "EARS", slot: "EARS", typeLabel: "Ears", categoryLabel: "Ears", order: 15 },
    { id: "DANCE", slot: "EMOTE", typeLabel: "Dances", categoryLabel: "Dances", order: 16 },
    { id: "BACK", slot: "BACK", typeLabel: "Back", categoryLabel: "Back", order: 17 },
    { id: "ARMS", slot: "ARMS", typeLabel: "Arms", categoryLabel: "Arms", order: 18 },
    { id: "ADVANCED", slot: "EMOTE", typeLabel: "Advanced", categoryLabel: "Advanced", order: 19 },
    { id: "ACCESSORY", slot: "ACCESSORY", typeLabel: "Accessory", categoryLabel: "Accessories", order: 20 },
    { id: "BASIC", slot: "EMOTE", typeLabel: "Basic", categoryLabel: "Basic", order: 21 },
];

const TYPE_METADATA_MAP = new Map(BASE_TYPE_METADATA.map((entry) => [entry.id, entry] as const));
const EMOTE_CATEGORY_TAG = "EMOTE";

// Cosmetic types that are always applied / system-managed and should not appear in the store UI.
// Emote slot types (BASIC, ADVANCED, DANCE, MOVEMENT) must remain in the catalog so the
// client's Emotes tab can populate its subcategories — it routes them via slot: "EMOTE".
const HIDDEN_CATALOG_TYPES = new Set(["ICON"]);

type SyncResult = {
    count: number;
    dumpPath: string | null;
};

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLocaleKey(key: string) {
    const parts = key.replace(/-/g, "_").split("_").filter(Boolean);
    if (parts.length === 0) return "en_US";
    if (parts.length === 1) return parts[0].toLowerCase();
    return `${parts[0].toLowerCase()}_${parts.slice(1).map((part) => part.toUpperCase()).join("_")}`;
}

function normalizeLocalizedMap(value: unknown, fallback: string) {
    const normalized: Record<string, string> = {};

    if (isObject(value)) {
        for (const [key, entry] of Object.entries(value)) {
            if (typeof entry === "string" && entry.trim().length > 0) {
                normalized[key] = entry;
                normalized[normalizeLocaleKey(key)] = entry;
            }
        }
    }

    if (Object.keys(normalized).length === 0) {
        Object.assign(normalized, buildLocalizedNameMap(fallback));
    }

    return normalized;
}

function normalizeDateValue(value: unknown) {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }

    if (isObject(value)) {
        for (const key of ["time", "epochMilli", "millis", "value"]) {
            const candidate = value[key];
            if (typeof candidate === "number" && Number.isFinite(candidate)) {
                return candidate;
            }
        }
    }

    return undefined;
}

function normalizeNumber(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeStringArray(value: unknown) {
    if (!Array.isArray(value)) {
        return [];
    }

    return value.filter((entry): entry is string => typeof entry === "string");
}

function normalizeBooleanMap(value: unknown) {
    if (!isObject(value)) {
        return undefined;
    }

    const normalized: Record<string, boolean> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (typeof entry === "boolean") {
            normalized[key] = entry;
        }
    }

    return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function normalizeNumberMap(value: unknown) {
    if (!isObject(value)) {
        return undefined;
    }

    const normalized: Record<string, number> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (typeof entry === "number" && Number.isFinite(entry)) {
            normalized[key] = entry;
        }
    }

    return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function normalizeAsset(value: unknown) {
    if (!isObject(value)) {
        return null;
    }

    const url = typeof value.url === "string"
        ? value.url
        : typeof value.a === "string"
            ? value.a
            : null;
    const checksum = typeof value.checksum === "string"
        ? value.checksum
        : typeof value.b === "string"
            ? value.b
            : null;

    if (!url || !checksum) {
        return null;
    }

    return { a: url, b: checksum };
}

function humanizeTypeId(value: string, plural: boolean) {
    const title = value
        .toLowerCase()
        .split("_")
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ");

    if (!plural || title.endsWith("s")) {
        return title;
    }

    if (title.endsWith("y")) {
        return `${title.slice(0, -1)}ies`;
    }

    return `${title}s`;
}

export function normalizeCosmeticDumpRecord(value: unknown) {
    if (!isObject(value) || typeof value.id !== "string" || typeof value.type !== "string") {
        return null;
    }

    const assetsMap: Record<string, { a: string; b: string }> = {};
    if (isObject(value.assetsMap)) {
        for (const [assetName, assetValue] of Object.entries(value.assetsMap)) {
            const normalizedAsset = normalizeAsset(assetValue);
            if (normalizedAsset) {
                assetsMap[assetName] = normalizedAsset;
            }
        }
    }

    if (Object.keys(assetsMap).length === 0) {
        return null;
    }

    const normalized: Record<string, unknown> = {
        a: value.id,
        b: value.type,
        c: normalizeLocalizedMap(value.displayNames, value.id),
        f: normalizeNumber(value.storePackageId) ?? 0,
        h: normalizeStringArray(value.tags),
        i: normalizeDateValue(value.createdAt) ?? DEFAULT_CREATED_AT,
        m: normalizeNumberMap(value.categories) ?? { [value.type]: 20 },
        q: assetsMap,
    };

    const availableAfter = normalizeDateValue(value.availableAfter);
    if (availableAfter !== undefined) normalized.j = availableAfter;

    const availableUntil = normalizeDateValue(value.availableUntil);
    if (availableUntil !== undefined) normalized.k = availableUntil;

    const showTimerAfter = normalizeDateValue(value.showTimerAfter);
    if (showTimerAfter !== undefined) normalized.show_timer_after = showTimerAfter;

    const prices = normalizeNumberMap(value.prices);
    if (prices) normalized.g = prices;

    const skinLayers = normalizeBooleanMap(value.skinLayers);
    if (skinLayers) normalized.l = skinLayers;

    const defaultSortWeight = normalizeNumber(value.defaultSortWeight);
    if (defaultSortWeight !== undefined) normalized.n = defaultSortWeight;

    const priceCoins = normalizeNumber(value.priceCoins);
    if (priceCoins !== undefined) normalized.o = priceCoins;

    if (typeof value.tier === "string" && value.tier.trim().length > 0) {
        normalized.p = value.tier;
    }

    return normalized;
}

function getTypeMetadata(cosmeticType: string, orderHint: number) {
    const existing = TYPE_METADATA_MAP.get(cosmeticType);
    if (existing) {
        return existing;
    }

    return {
        id: cosmeticType,
        slot: cosmeticType,
        typeLabel: humanizeTypeId(cosmeticType, false),
        categoryLabel: humanizeTypeId(cosmeticType, true),
        order: BASE_TYPE_METADATA.length + orderHint,
    };
}

function getKnownTypeMetadata(): CosmeticTypeMetadata[] {
    const cosmetics = db.getAllCosmetics();
    const discoveredTypes = Array.from(new Set(
        cosmetics
            .map((entry: any) => (typeof entry?.b === "string" ? entry.b : null))
            .filter((entry): entry is string => !!entry)
    ));

    if (discoveredTypes.length === 0) {
        return BASE_TYPE_METADATA;
    }

    const discoveredSet = new Set(discoveredTypes);
    const known = BASE_TYPE_METADATA.filter((entry) => discoveredSet.has(entry.id));
    const unknown = discoveredTypes
        .filter((type) => !TYPE_METADATA_MAP.has(type))
        .map((type, index) => getTypeMetadata(type, index));

    return [...known, ...unknown].sort((left, right) => left.order - right.order);
}

export function getCatalogTypeEntries() {
    return getKnownTypeMetadata()
        .filter((entry) => !HIDDEN_CATALOG_TYPES.has(entry.id))
        .map((entry) => ({
            a: entry.id,
            b: entry.slot,
            c: buildLocalizedNameMap(entry.typeLabel),
        }));
}

export function getCatalogCategoryEntries(mediaBaseUrl: string) {
    const icon = { a: `${mediaBaseUrl}/static/texture.png`, b: "hash" };

    return getKnownTypeMetadata()
        .filter((entry) => !HIDDEN_CATALOG_TYPES.has(entry.id))
        .map((entry) => ({
        a: entry.id,
        b: buildLocalizedNameMap(entry.categoryLabel),
        c: icon,
        d: [entry.slot],
        e: entry.slot === "EMOTE" ? [EMOTE_CATEGORY_TAG] : [],
        f: entry.order,
        g: null,
        h: null,
        i: {},
        j: {},
    }));
}

export function discoverCosmeticDumpPath() {
    const workspaceDumpPath = getWorkspaceCosmeticDumpPath();
    if (existsSync(workspaceDumpPath)) {
        return workspaceDumpPath;
    }

    for (const envKey of DUMP_ENV_KEYS) {
        const candidate = process.env[envKey];
        if (candidate && existsSync(candidate)) {
            return materializeWorkspaceCosmeticDump(candidate);
        }
    }

    const appData = process.env.APPDATA;
    if (!appData) {
        return null;
    }

    const instancesRoot = join(appData, "PrismLauncher", "instances");
    if (!existsSync(instancesRoot)) {
        return null;
    }

    let bestMatch: { path: string; mtimeMs: number } | null = null;

    for (const entry of readdirSync(instancesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
            continue;
        }

        const candidate = join(instancesRoot, entry.name, "minecraft", "prometheus", "dumps", "essential");
        if (!existsSync(candidate)) {
            continue;
        }

        const mtimeMs = statSync(candidate).mtimeMs;
        if (!bestMatch || mtimeMs > bestMatch.mtimeMs) {
            bestMatch = { path: candidate, mtimeMs };
        }
    }

    return materializeWorkspaceCosmeticDump(bestMatch?.path ?? null);
}

export function loadCosmeticsFromDump(dumpPath: string) {
    const cosmetics: Record<string, unknown>[] = [];

    for (const directoryEntry of readdirSync(dumpPath, { withFileTypes: true })) {
        if (!directoryEntry.isDirectory()) {
            continue;
        }

        const typeDirectory = join(dumpPath, directoryEntry.name);
        for (const fileName of readdirSync(typeDirectory)) {
            if (!fileName.endsWith(".json")) {
                continue;
            }

            const filePath = join(typeDirectory, fileName);

            try {
                const parsed = JSON.parse(readFileSync(filePath, "utf8"));
                const normalized = normalizeCosmeticDumpRecord(parsed);
                if (normalized) {
                    if (isBlockedCosmeticId(normalized.a)) {
                        continue;
                    }
                    cosmetics.push(normalized);
                } else {
                    logger.warn({ filePath }, "Skipping cosmetic dump with unsupported shape");
                }
            } catch (error) {
                logger.warn({ filePath, error }, "Failed to parse cosmetic dump");
            }
        }
    }

    cosmetics.sort((left, right) => {
        const leftType = typeof left.b === "string" ? left.b : "";
        const rightType = typeof right.b === "string" ? right.b : "";
        if (leftType !== rightType) {
            return leftType.localeCompare(rightType);
        }

        const leftId = typeof left.a === "string" ? left.a : "";
        const rightId = typeof right.a === "string" ? right.a : "";
        return leftId.localeCompare(rightId);
    });

    return cosmetics;
}

export function syncCosmeticsFromDump(dumpPath = discoverCosmeticDumpPath()): SyncResult | null {
    if (!dumpPath) {
        rebuildCosmeticAssetIndex(db.getAllCosmetics());
        return null;
    }

    dumpPath = materializeWorkspaceCosmeticDump(dumpPath);
    if (!dumpPath) {
        rebuildCosmeticAssetIndex(db.getAllCosmetics());
        return null;
    }

    const cosmetics = loadCosmeticsFromDump(dumpPath);
    if (cosmetics.length === 0) {
        rebuildCosmeticAssetIndex(db.getAllCosmetics());
        logger.warn({ dumpPath }, "Cosmetic dump path was found but contained no usable cosmetics");
        return null;
    }

    db.db.run("DELETE FROM cosmetics");
    const insert = db.db.query("INSERT OR REPLACE INTO cosmetics (id, data) VALUES (?, ?)");

    for (const cosmetic of cosmetics) {
        insert.run((cosmetic.a as string), JSON.stringify(cosmetic));
    }

    rebuildCosmeticAssetIndex(cosmetics);
    logger.info({ dumpPath, count: cosmetics.length }, "Synced cosmetics from dump");
    return { count: cosmetics.length, dumpPath };
}
