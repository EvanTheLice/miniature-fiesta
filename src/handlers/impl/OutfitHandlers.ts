import { ServerWebSocket } from "bun";
import * as db from "../../db";
import { User } from "../../models/User";
import { Packet } from "../../protocol";
import { WebSocketData, CONNECTED_USERS } from "../../state";
import { sendPacket } from "../index";
import { BaseHandler } from "./BaseHandler";
import {
    broadcastSelectedOutfitState,
    sendSelectedOutfitStateToViewer,
} from "../../outfitStateBroadcast";

function sendOutfitPopulate(ws: ServerWebSocket<WebSocketData>, user: User, packetId?: string) {
    sendPacket(ws, "cosmetic.outfit.ServerCosmeticOutfitPopulatePacket", { outfits: user.getOutfits() }, packetId);
}

export class OutfitCreateHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const { name, skin_id, equipped_cosmetics, cosmetic_settings } = packet.payload;
        const user = new User(ws.data.userUuid, ws.data.userName);

        user.createOutfit(name, skin_id, equipped_cosmetics, cosmetic_settings);
        sendOutfitPopulate(ws, user, packet.id);
        broadcastSelectedOutfitState(user);
    }
}

export class OutfitDeleteHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const { id: outfitId } = packet.payload;
        const user = new User(ws.data.userUuid, ws.data.userName);

        user.deleteOutfit(outfitId);
        sendOutfitPopulate(ws, user, packet.id);
        broadcastSelectedOutfitState(user);
    }
}

export class OutfitSelectHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const { a: outfitId } = packet.payload;
        const user = new User(ws.data.userUuid, ws.data.userName);

        user.selectOutfit(outfitId);
        sendOutfitPopulate(ws, user, packet.id);
        broadcastSelectedOutfitState(user);
    }
}

export class OutfitEquippedUpdateHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const { a: outfitId, b: slot, c: cosmeticId } = packet.payload;
        const user = new User(ws.data.userUuid, ws.data.userName);

        user.updateOutfitEquipped(outfitId, slot, cosmeticId ?? null);
        sendOutfitPopulate(ws, user, packet.id);
        sendSelectedOutfitStateToViewer(ws, user.uuid);
        broadcastSelectedOutfitState(user);
    }
}

export class OutfitSkinUpdateHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const { a: outfitId, b: skinTexture, c: skinId } = packet.payload;
        const user = new User(ws.data.userUuid, ws.data.userName);

        user.updateOutfitSkin(outfitId, skinId ?? null, skinTexture ?? null);
        sendOutfitPopulate(ws, user, packet.id);
        broadcastSelectedOutfitState(user);
    }
}

export class OutfitNameUpdateHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const { id: outfitId, name } = packet.payload;
        const user = new User(ws.data.userUuid, ws.data.userName);

        user.updateOutfitName(outfitId, name);
        sendOutfitPopulate(ws, user, packet.id);
    }
}

export class OutfitCosmeticSettingsUpdateHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const { a: outfitId, b: cosmeticId, c: settings } = packet.payload;
        const user = new User(ws.data.userUuid, ws.data.userName);

        user.updateOutfitSettings(outfitId, cosmeticId, settings);
        sendOutfitPopulate(ws, user, packet.id);
        broadcastSelectedOutfitState(user);
    }
}

export class OutfitFavoriteHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        const { id: outfitId, state } = packet.payload;
        const user = new User(ws.data.userUuid, ws.data.userName);

        user.updateOutfitFavorite(outfitId, state);
        sendOutfitPopulate(ws, user, packet.id);
    }
}

export class OutfitSelectedRequestHandler extends BaseHandler {
    handle(ws: ServerWebSocket<WebSocketData>, packet: Packet) {
        sendSelectedOutfitStateToViewer(ws, packet.payload.a, packet.id);
    }
}
