import { BaseHandler } from "./BaseHandler";
import { ServerWebSocket } from "bun";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { WebSocketData } from "../../state";
import { Packet } from "../../protocol";
import { User } from "../../models/User";
import { sendPacket } from "../index";
import * as db from "../../db";
import { getCosmeticCategoriesPayload, getCosmeticTypesPayload } from "../../bootstrapPayloads";
import { isBlockedCosmeticId } from "../../cosmeticBlocklist";
import {
    localizeCosmeticForDelivery,
    localizeCosmeticsForDelivery,
} from "../../cosmeticAssets";
import { calculateFileChecksum } from "../../utils/checksum";

function getMediaBaseUrl() {
    return process.env.MEDIA_BASE_URL || "http://127.0.0.1:8080";
}

function getFeaturedPageConfig(mediaBaseUrl: string) {
    const featuredPath = join(process.cwd(), "static", "featured.json");
    return {
        a: `${mediaBaseUrl}/featured.json`,
        b: existsSync(featuredPath) ? calculateFileChecksum(featuredPath) : "default-featured-page",
    };
}

export class WardrobeSettingsHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const mediaBaseUrl = getMediaBaseUrl();
        this.send(ws, 'wardrobe.ServerWardrobeSettingsPacket', {
            outfits_limit: 10,
            skins_limit: 10,
            gifting_coin_spend_requirement: 0,
            fallback_featured_page_config: getFeaturedPageConfig(mediaBaseUrl),
            current_featured_page_config: null,
            you_need_minimum_amount: 0
        }, packet.id);

        const user = new User(ws.data.userUuid, ws.data.userName);

        sendPacket(ws, 'cosmetic.ServerCosmeticTypesPopulatePacket', getCosmeticTypesPayload());
        sendPacket(ws, 'cosmetic.categories.ServerCosmeticCategoriesPopulatePacket', getCosmeticCategoriesPayload(mediaBaseUrl));

        const allCosmetics = localizeCosmeticsForDelivery(db.getAllCosmetics(), mediaBaseUrl);
        sendPacket(ws, 'cosmetic.ServerCosmeticsPopulatePacket', { a: allCosmetics });

        const unlocked = user.getUnlockedCosmetics();
        const allCosmeticIds = allCosmetics.map((c: any) => c.a);
        sendPacket(ws, 'cosmetic.ServerCosmeticsUserUnlockedPacket', {
            a: allCosmeticIds,
            b: false,
            c: user.uuid,
            d: unlocked
        });

        sendPacket(ws, 'cosmetic.outfit.ServerCosmeticOutfitPopulatePacket', { outfits: user.getOutfits() });
        sendPacket(ws, 'cosmetic.emote.ServerCosmeticEmoteWheelPopulatePacket', { a: user.getEmoteWheels() });
    }
}

export class CosmeticRequestHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const requestedIds: string[] = packet.payload.a || [];
        const knownCosmetics = db.getAllCosmetics();
        const responseList: any[] = [];
        const mediaBaseUrl = getMediaBaseUrl();

        for (const id of requestedIds) {
            if (isBlockedCosmeticId(id)) {
                continue;
            }
            const found = knownCosmetics.find(c => c.a === id);
            if (found) {
                responseList.push(localizeCosmeticForDelivery(found, mediaBaseUrl));
            } else {
                // Return placeholder to avoid infinite "Error loading item"
                responseList.push({
                    a: id, b: "CAPE", c: { en_us: id, en_US: id }, f: 0, g: { USD: 0.0 }, h: [], i: 1609459200000,
                    q: {
                        "texture.png": { a: `${mediaBaseUrl}/static/texture.png`, b: "hash" },
                        "geometry.steve.json": { a: `${mediaBaseUrl}/static/cape.json`, b: "hash" }
                    }
                });
            }
        }
        this.send(ws, 'cosmetic.ServerCosmeticsPopulatePacket', { a: responseList }, packet.id);
    }
}

export class CheckoutCosmeticsHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const cosmeticIds: string[] = packet.type === "cosmetic.ClientCosmeticCheckoutPacket"
            ? (packet.payload.a || [])
            : (packet.payload.cosmetic_ids || []);
        const giftTo: string | null = packet.type === "checkout.ClientCheckoutCosmeticsPacket"
            ? (packet.payload.gift_to ?? null)
            : null;
        const user = new User(ws.data.userUuid, ws.data.userName);
        const knownCosmetics = db.getAllCosmetics();
        const knownCosmeticsById = new Map(knownCosmetics.map((entry: any) => [entry.a, entry] as const));
        const unlockedBefore = user.getUnlockedCosmetics();
        const idsToUnlock = [...new Set(cosmeticIds)].filter((id) => knownCosmeticsById.has(id) && !unlockedBefore[id]);
        const totalCost = idsToUnlock.reduce((sum, id) => {
            const cosmetic = knownCosmeticsById.get(id);
            return sum + (typeof cosmetic?.o === "number" ? cosmetic.o : 0);
        }, 0);

        if (!giftTo && !user.trySpendCoins(totalCost)) {
            this.send(ws, "response.ResponseActionPacket", { a: false, b: "INSUFFICIENT_COINS" }, packet.id);
            return;
        }

        for (const id of idsToUnlock) {
            user.unlockCosmetic(id);
        }

        const unlockedAfter = user.getUnlockedCosmetics();
        if (!giftTo) {
            this.send(ws, "coins.ServerCoinsBalancePacket", {
                coins: user.coins,
                coins_spent: totalCost,
            });
            this.send(ws, 'cosmetic.ServerCosmeticsUserUnlockedPacket', {
                a: Object.keys(unlockedAfter),
                b: true,
                c: user.uuid,
                d: unlockedAfter
            }, packet.id);
            this.send(ws, "response.ResponseActionPacket", { a: true }, packet.id);
            return;
        }

        this.send(ws, 'response.ResponseActionPacket', { a: true }, packet.id);
    }
}

// Merged into CheckoutCosmeticsHandler - removed duplicate
// The ClientCosmeticCheckoutPacket is now handled by CheckoutCosmeticsHandler

export class CoinsBalanceHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const user = new User(ws.data.userUuid, ws.data.userName);
        this.send(ws, 'coins.ServerCoinsBalancePacket', { coins: user.coins, coins_spent: 0 }, packet.id);
    }
}

export class CoinBundleOptionsHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        this.send(ws, 'coins.ServerCoinBundleOptionsPacket', { coinBundles: [] }, packet.id);
    }
}

export class CurrencyHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        this.send(ws, 'currency.ServerCurrencyOptionsPacket', { currencies: ["USD"] }, packet.id);
    }
}

export class CosmeticCategoriesRequestHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        this.send(ws, 'cosmetic.categories.ServerCosmeticCategoriesPopulatePacket', getCosmeticCategoriesPayload(getMediaBaseUrl()), packet.id);
    }
}

export class WardrobeStoreBundleRequestHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const { store_bundle_ids } = packet.payload;
        const bundles: any[] = [];
        if (Array.isArray(store_bundle_ids)) {
            for (const id of store_bundle_ids) {
                const bundle = db.getBundleById(id);
                if (bundle) {
                    bundles.push(bundle);
                } else {
                    bundles.push({ id });
                }
            }
        }
        this.send(ws, 'wardrobe.ServerWardrobeStoreBundlePacket', { store_bundles: bundles }, packet.id);
    }
}

export class CosmeticBulkRequestUnlockStateHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const result: any = {};
        (packet.payload.target_user_ids || []).forEach((id: string) => { result[id] = false; });
        this.send(ws, 'cosmetic.ServerCosmeticBulkRequestUnlockStateResponsePacket', { unlock_states: result }, packet.id);
    }
}
