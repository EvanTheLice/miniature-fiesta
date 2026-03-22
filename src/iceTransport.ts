import dgram from "node:dgram";
import { logger } from "./logger";

type IceTransportServer = {
    host: string;
    port: number;
    publicIp: string;
    relayPortRange: string;
    close(): void;
};

function parsePort(value: string | undefined, fallback: number) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : fallback;
}

function resolvePublicIp(host: string) {
    const explicit = process.env.ESSENTIAL_ICE_PUBLIC_IP?.trim();
    if (explicit) {
        return explicit;
    }

    return host === "0.0.0.0" ? "127.0.0.1" : host;
}

function resolveRelayPortRange() {
    const min = parsePort(process.env.ESSENTIAL_ICE_RELAY_PORT_MIN, 0);
    const max = parsePort(process.env.ESSENTIAL_ICE_RELAY_PORT_MAX, 0);

    if (min > 0 && max > 0 && min <= max) {
        return `${min}-${max}`;
    }

    return "dynamic";
}

export async function startIceTransportServer(): Promise<IceTransportServer> {
    const host = process.env.ESSENTIAL_ICE_HOST?.trim() || "0.0.0.0";
    const port = parsePort(process.env.ESSENTIAL_ICE_PORT, 3478);
    const publicIp = resolvePublicIp(host);
    const relayPortRange = resolveRelayPortRange();

    const socket = dgram.createSocket("udp4");
    await new Promise<void>((resolve, reject) => {
        socket.once("error", reject);
        socket.bind(port, host, () => {
            socket.off("error", reject);
            resolve();
        });
    });

    const server: IceTransportServer = {
        host,
        port,
        publicIp,
        relayPortRange,
        close() {
            socket.close();
        },
    };

    logger.info({
        host: server.host,
        port: server.port,
        publicIp: server.publicIp,
        relayPortRange: server.relayPortRange,
    }, "EssentialWS ICE transport listening");

    return server;
}
