import { beforeEach, describe, expect, test } from "bun:test";

process.env.ESSENTIAL_DB_PATH = ".test-admin.db";
process.env.MEDIA_BASE_URL = "http://127.0.0.1:18080";

const db = await import("../src/db");
const { handleAdminRequest } = await import("../src/admin");
const { CONNECTED_USERS } = await import("../src/state");
const { ConnectionCodec } = await import("../src/protocol");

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

describe("admin announcement channel controls", () => {
    beforeEach(() => {
        db.resetDatabase();
        CONNECTED_USERS.clear();
        db.upsertUser("11111111-1111-1111-1111-111111111111", "Alpha");
    });

    test("dashboard shows the create button only while the announcement channel is missing", async () => {
        const initialResponse = await handleAdminRequest(new Request("http://localhost/admin"));
        expect(initialResponse).toBeTruthy();

        const initialHtml = await initialResponse!.text();
        expect(initialHtml).toContain("Create announcement channel");

        db.createChatChannel({
            type: "ANNOUNCEMENT",
            name: "Announcements",
            owner_uuid: "00000000-0000-0000-0000-000000000000",
            created_at: Date.now(),
        }, []);

        const secondResponse = await handleAdminRequest(new Request("http://localhost/admin"));
        const secondHtml = await secondResponse!.text();
        expect(secondHtml).not.toContain("Create announcement channel");
        expect(secondHtml).toContain("Announcement channel ready");
    });

    test("create announcement action persists the channel and pushes it to connected users", async () => {
        const alpha = createWs("11111111-1111-1111-1111-111111111111", "Alpha");
        CONNECTED_USERS.set(alpha.data.userUuid, alpha as any);

        const response = await handleAdminRequest(new Request("http://localhost/admin/channels/create-announcement", {
            method: "POST",
        }));

        expect(response?.status).toBe(303);

        const announcements = db.getAnnouncementChannels();
        expect(announcements).toHaveLength(1);
        expect(announcements[0].name).toBe("Announcements");
        expect(db.getChannelMembers(announcements[0].id)).toContain(alpha.data.userUuid);

        const packets = readSentPackets(alpha);
        const addPacket = packetOfType(packets, "chat.ServerChatChannelAddPacket");
        expect(addPacket).toBeTruthy();
        expect(addPacket.payload.a[0].b).toBe("ANNOUNCEMENT");
        expect(addPacket.payload.a[0].c).toBe("Announcements");
    });
});
