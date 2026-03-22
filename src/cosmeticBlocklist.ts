const BLOCKED_COSMETIC_IDS = new Set<string>([
    "CAPE_DISABLED",
]);

export function isBlockedCosmeticId(cosmeticId: string | null | undefined) {
    if (!cosmeticId) {
        return false;
    }

    return BLOCKED_COSMETIC_IDS.has(String(cosmeticId).trim().toUpperCase());
}

export function getBlockedCosmeticIds() {
    return [...BLOCKED_COSMETIC_IDS];
}
