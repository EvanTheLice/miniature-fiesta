import { describe, expect, test } from "bun:test";

const { startIceTransportServer } = await import("../src/iceTransport");

describe("ICE transport restore smoke tests", () => {
    test("starts a transport server object with the expected shape", async () => {
        const server = await startIceTransportServer();

        expect(server).toBeTruthy();
        expect(server.host).toBe("0.0.0.0");
        expect(server.port).toBe(3478);
        expect(typeof server.close).toBe("function");
    });
});
