import { beforeEach, describe, expect, test } from "bun:test";

process.env.ESSENTIAL_DB_PATH = ".test-essential-sps.db";

const db = await import("../src/db");
const { CONNECTED_USERS } = await import("../src/state");
const { User } = await import("../src/models/User");
const {
    createOrReplaceSession,
    resetSessions,
} = await import("../src/upnpSessions");
const {
    canUserSeeSession,
    getVisibleSessionsForUser,
    getConnectedUsersWhoCanSeeSession,
    canSignalIceBetweenUsers,
} = await import("../src/spsPolicy");

function fakeWs(userUuid: string) {
    return { data: { userUuid } } as any;
}

describe("sps control plane restore smoke tests", () => {
    const alphaUuid = "11111111-1111-1111-1111-111111111111";
    const betaUuid = "22222222-2222-2222-2222-222222222222";
    const gammaUuid = "33333333-3333-3333-3333-333333333333";

    beforeEach(() => {
        db.resetDatabase();
        resetSessions();
        CONNECTED_USERS.clear();
        db.upsertUser(alphaUuid, "Alpha");
        db.upsertUser(betaUuid, "Beta");
        db.upsertUser(gammaUuid, "Gamma");
    });

    test("invite-only sessions are only visible to the host and invitees", () => {
        const session = createOrReplaceSession({
            hostUuid: alphaUuid,
            ip: "127.0.0.1",
            port: 25565,
            privacy: "INVITE_ONLY",
            invites: [betaUuid],
            createdAt: 1700000000000,
            protocolVersion: 8,
            worldName: "Invite Only",
            rawStatus: null,
        });

        expect(canUserSeeSession(alphaUuid, session)).toBe(true);
        expect(canUserSeeSession(betaUuid, session)).toBe(true);
        expect(canUserSeeSession(gammaUuid, session)).toBe(false);
        expect(getVisibleSessionsForUser(betaUuid)).toHaveLength(1);
        expect(getVisibleSessionsForUser(gammaUuid)).toHaveLength(0);
    });

    test("friends-only sessions respect verified friendships and connected viewers", () => {
        new User(alphaUuid, "Alpha").setRelationship(betaUuid, "FRIENDS", "VERIFIED");
        new User(betaUuid, "Beta").setRelationship(alphaUuid, "FRIENDS", "VERIFIED");

        const session = createOrReplaceSession({
            hostUuid: alphaUuid,
            ip: "127.0.0.1",
            port: 25565,
            privacy: "FRIENDS",
            invites: [],
            createdAt: 1700000000000,
            protocolVersion: 8,
            worldName: "Friends World",
            rawStatus: null,
        });

        CONNECTED_USERS.set(alphaUuid, fakeWs(alphaUuid));
        CONNECTED_USERS.set(betaUuid, fakeWs(betaUuid));
        CONNECTED_USERS.set(gammaUuid, fakeWs(gammaUuid));

        const viewers = getConnectedUsersWhoCanSeeSession(session);
        expect(viewers.has(alphaUuid)).toBe(true);
        expect(viewers.has(betaUuid)).toBe(true);
        expect(viewers.has(gammaUuid)).toBe(false);
        expect(canSignalIceBetweenUsers(alphaUuid, betaUuid)).toBe(true);
        expect(canSignalIceBetweenUsers(alphaUuid, gammaUuid)).toBe(false);
    });
});
