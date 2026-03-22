import { ServerWebSocket } from "bun";
import * as db from "./db";
import { User } from "./models/User";
import { WebSocketData, CONNECTED_USERS } from "./state";
import { toInfraSkinTexture } from "./utils/skinTexture";
import { sendPacket } from "./handlers";

function getSelectedOutfit(user: User) {
    return user.getOutfits().find((outfit: any) => outfit.f) ?? null;
}

function resolveSelectedSkinTexture(userUuid: string, selectedOutfit: any) {
    if (!selectedOutfit) {
        return null;
    }

    if (selectedOutfit.c) {
        return selectedOutfit.c;
    }

    if (selectedOutfit.j) {
        const skin: any = db.getUserSkinById(userUuid, selectedOutfit.j);
        if (skin) {
            return toInfraSkinTexture(skin.hash, skin.model);
        }
    }

    return null;
}

export function getSelectedOutfitState(targetUserUuid: string) {
    const user = new User(targetUserUuid);
    const selected = getSelectedOutfit(user);

    return {
        skinTexture: resolveSelectedSkinTexture(targetUserUuid, selected),
        equippedCosmetics: selected?.d ?? {},
        cosmeticSettings: selected?.e ?? {},
    };
}

export function sendSelectedOutfitStateToViewer(
    viewer: ServerWebSocket<WebSocketData>,
    targetUserUuid: string,
    packetId?: string,
) {
    const { skinTexture, equippedCosmetics, cosmeticSettings } = getSelectedOutfitState(targetUserUuid);

    sendPacket(viewer, "cosmetic.ServerCosmeticsUserEquippedPacket", {
        a: targetUserUuid,
        b: equippedCosmetics,
    }, packetId);
    sendPacket(viewer, "cosmetic.ServerCosmeticPlayerSettingsPacket", {
        a: targetUserUuid,
        b: cosmeticSettings,
    });
    sendPacket(viewer, "cosmetic.ServerCosmeticsSkinTexturePacket", {
        a: targetUserUuid,
        b: skinTexture,
    });
    sendPacket(viewer, "cosmetic.outfit.ServerCosmeticOutfitSelectedResponsePacket", {
        uuid: targetUserUuid,
        skinTexture,
        equippedCosmetics,
        cosmeticSettings,
    });
}

export function broadcastSelectedOutfitState(user: User) {
    for (const client of CONNECTED_USERS.values()) {
        if (client.data.userUuid === user.uuid) {
            continue;
        }

        sendSelectedOutfitStateToViewer(client, user.uuid);
    }
}

export function sendConnectedUsersOutfitStatesToViewer(
    viewer: ServerWebSocket<WebSocketData>,
    excludeUserUuid: string,
) {
    for (const [userUuid, client] of CONNECTED_USERS.entries()) {
        if (userUuid === excludeUserUuid || client === viewer) {
            continue;
        }

        sendSelectedOutfitStateToViewer(viewer, userUuid);
    }
}
