import { beforeEach, describe, expect, test } from "bun:test";

process.env.ESSENTIAL_DB_PATH = ".test-essential.db";

const db = await import("../src/db");
const {
    normalizeCosmeticDumpRecord,
    getCatalogTypeEntries,
    getCatalogCategoryEntries,
} = await import("../src/cosmeticCatalog");

describe("cosmetic catalog restore smoke tests", () => {
    beforeEach(() => {
        db.resetDatabase();
    });

    test("normalizes a valid dump record into the obfuscated payload shape", () => {
        const normalized = normalizeCosmeticDumpRecord({
            id: "TEST_CAPE",
            type: "CAPE",
            displayNames: { en_US: "Test Cape" },
            createdAt: 1700000000000,
            priceCoins: 0,
            assetsMap: {
                "texture.png": { url: "http://127.0.0.1:8080/static/texture.png", checksum: "hash" },
                "geometry.steve.json": { url: "http://127.0.0.1:8080/static/cape.json", checksum: "hash" },
            },
        });

        expect(normalized).toBeTruthy();
        expect(normalized?.a).toBe("TEST_CAPE");
        expect(normalized?.b).toBe("CAPE");
        expect(normalized?.c.en_US).toBe("Test Cape");
        expect(normalized?.q["texture.png"].a).toContain("/static/texture.png");
    });

    test("exposes catalog type and category entries", () => {
        const types = getCatalogTypeEntries();
        const categories = getCatalogCategoryEntries("http://127.0.0.1:8080");

        expect(types.length).toBeGreaterThan(0);
        expect(categories.length).toBeGreaterThan(0);
        expect(types.some((entry: any) => entry.a === "BASIC" && entry.b === "EMOTE")).toBe(true);
        expect(categories.some((entry: any) => entry.a === "MOVEMENT" && entry.e?.includes("EMOTE"))).toBe(true);
    });
});
