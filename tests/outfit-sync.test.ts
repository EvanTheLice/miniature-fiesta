import { beforeEach, describe, expect, test } from "bun:test";

process.env.ESSENTIAL_DB_PATH = ".test-essential-outfit-sync.db";

const { ConnectionCodec } = await import("../src/protocol");
const db = await import("../src/db");
const { User } = await import("../src/models/User");
const { CONNECTED_USERS } = await import("../src/state");
const { sendConnectedUsersOutfitStatesToViewer } = await import("../src/outfitStateBroadcast");
const { OutfitEquippedUpdateHandler } = await import("../src/handlers/impl/OutfitHandlers");
const { SubscriptionUpdateHandler } = await import("../src/handlers/impl/SystemHandlers");

type FakeWs = {
    data: {
        userUuid: string;
        userName: string;
        codec: InstanceType<typeof ConnectionCodec>;
    };
    decodeCodec: InstanceType<typeof ConnectionCodec>;
    sent: Buffer[];
    send: (buffer: Buffer) => void;
};

const USERS = {
    alpha: { uuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", name: "Alpha" },
    beta: { uuid: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", name: "Beta" },
};

function createWs(userUuid: string, userName: string): FakeWs {
    return {
        data: {
            userUuid,
            userName,
            codec: new ConnectionCodec(),
        },
        decodeCodec: new ConnectionCodec(),
        sent: [],
        send(buffer: Buffer) {
            this.sent.push(Buffer.from(buffer));
        },
    };
}

function readSentPackets(ws: FakeWs) {
    const packets = [];
    for (const buffer of ws.sent.splice(0)) {
        const decoded = ws.decodeCodec.decode(buffer);
        if (decoded) {
            packets.push(decoded);
        }
    }
    return packets;
}

function packetOfType(packets: any[], type: string) {
    return [...packets].reverse().find((packet) => packet.type === type);
}

beforeEach(() => {
    CONNECTED_USERS.clear();
    db.resetDatabase();
    db.upsertUser(USERS.alpha.uuid, USERS.alpha.name);
    db.upsertUser(USERS.beta.uuid, USERS.beta.name);
});

describe("outfit state sync", () => {
    test("new viewers receive currently equipped cosmetics without waiting for emotes", () => {
        const alphaUser = new User(USERS.alpha.uuid, USERS.alpha.name);
        const skin = alphaUser.createSkin("Alpha Skin", "CLASSIC", "abc123", false);
        alphaUser.createOutfit("Alpha Outfit", skin.id, { CAPE: "TEST_CAPE" }, { TEST_CAPE: [{ enabled: true }] });

        const alpha = createWs(USERS.alpha.uuid, USERS.alpha.name);
        const beta = createWs(USERS.beta.uuid, USERS.beta.name);
        CONNECTED_USERS.set(USERS.alpha.uuid, alpha as any);
        CONNECTED_USERS.set(USERS.beta.uuid, beta as any);

        sendConnectedUsersOutfitStatesToViewer(beta as any, USERS.beta.uuid);

        const packets = readSentPackets(beta);
        expect(packetOfType(packets, "cosmetic.ServerCosmeticsUserEquippedPacket")?.payload).toEqual({
            a: USERS.alpha.uuid,
            b: { CAPE: "TEST_CAPE" },
        });
        expect(packetOfType(packets, "cosmetic.ServerCosmeticPlayerSettingsPacket")?.payload).toEqual({
            a: USERS.alpha.uuid,
            b: { TEST_CAPE: [{ enabled: true }] },
        });
        expect(packetOfType(packets, "cosmetic.ServerCosmeticsSkinTexturePacket")?.payload.a).toBe(USERS.alpha.uuid);
        expect(packetOfType(packets, "cosmetic.outfit.ServerCosmeticOutfitSelectedResponsePacket")?.payload).toEqual({
            uuid: USERS.alpha.uuid,
            skinTexture: "0;abc123",
            equippedCosmetics: { CAPE: "TEST_CAPE" },
            cosmeticSettings: { TEST_CAPE: [{ enabled: true }] },
        });
    });

    test("players receive their own equipped-cosmetics update immediately", () => {
        const alphaUser = new User(USERS.alpha.uuid, USERS.alpha.name);
        const skin = alphaUser.createSkin("Alpha Skin", "CLASSIC", "abc123", false);
        const createdOutfit = alphaUser.createOutfit("Alpha Outfit", skin.id, { CAPE: "TEST_CAPE" }, { TEST_CAPE: [{ enabled: true }] });

        const alpha = createWs(USERS.alpha.uuid, USERS.alpha.name);
        CONNECTED_USERS.set(USERS.alpha.uuid, alpha as any);

        const handler = new OutfitEquippedUpdateHandler();
        handler.handle(alpha as any, {
            id: "equip-update-1",
            type: "cosmetic.outfit.ClientCosmeticOutfitEquippedCosmeticsUpdatePacket",
            payload: {
                a: createdOutfit.id,
                b: "WINGS",
                c: "TEST_WINGS",
            },
        } as any);

        const packets = readSentPackets(alpha);
        expect(packetOfType(packets, "cosmetic.ServerCosmeticsUserEquippedPacket")?.payload).toEqual({
            a: USERS.alpha.uuid,
            b: { CAPE: "TEST_CAPE", WINGS: "TEST_WINGS" },
        });
        expect(packetOfType(packets, "cosmetic.outfit.ServerCosmeticOutfitSelectedResponsePacket")?.payload).toEqual({
            uuid: USERS.alpha.uuid,
            skinTexture: "0;abc123",
            equippedCosmetics: { CAPE: "TEST_CAPE", WINGS: "TEST_WINGS" },
            cosmeticSettings: { TEST_CAPE: [{ enabled: true }] },
        });
    });

    test("subscription updates trigger remote outfit sync immediately", () => {
        const alphaUser = new User(USERS.alpha.uuid, USERS.alpha.name);
        const skin = alphaUser.createSkin("Alpha Skin", "CLASSIC", "abc123", false);
        alphaUser.createOutfit("Alpha Outfit", skin.id, { CAPE: "TEST_CAPE" }, { TEST_CAPE: [{ enabled: true }] });

        const beta = createWs(USERS.beta.uuid, USERS.beta.name);
        CONNECTED_USERS.set(USERS.beta.uuid, beta as any);

        const handler = new SubscriptionUpdateHandler();
        handler.handle(beta as any, {
            id: "subscription-update-1",
            type: "subscription.SubscriptionUpdatePacket",
            payload: {
                a: [USERS.alpha.uuid],
                b: false,
                c: true,
            },
        } as any);

        const packets = readSentPackets(beta);
        expect(packetOfType(packets, "response.ResponseActionPacket")?.payload).toEqual({ a: true });
        expect(packetOfType(packets, "cosmetic.ServerCosmeticsUserEquippedPacket")?.payload).toEqual({
            a: USERS.alpha.uuid,
            b: { CAPE: "TEST_CAPE" },
        });
        expect(packetOfType(packets, "cosmetic.outfit.ServerCosmeticOutfitSelectedResponsePacket")?.payload).toEqual({
            uuid: USERS.alpha.uuid,
            skinTexture: "0;abc123",
            equippedCosmetics: { CAPE: "TEST_CAPE" },
            cosmeticSettings: { TEST_CAPE: [{ enabled: true }] },
        });
    });
});
