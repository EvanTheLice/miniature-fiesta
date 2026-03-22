import * as db from "./db";
import { CONNECTED_USERS } from "./state";
import { getAllSessions, getSession, type UpnpSession } from "./upnpSessions";

export function canUserSeeSession(userUuid: string, session: UpnpSession) {
    if (userUuid === session.hostUuid) {
        return true;
    }

    if (session.privacy === "INVITE_ONLY") {
        return session.invites.has(userUuid);
    }

    return db.areUsersFriends(session.hostUuid, userUuid);
}

export function getVisibleSessionsForUser(userUuid: string) {
    return getAllSessions().filter((session) => canUserSeeSession(userUuid, session));
}

export function getConnectedUsersWhoCanSeeSession(session: UpnpSession | null) {
    const viewers = new Set<string>();
    if (!session) {
        return viewers;
    }

    for (const userUuid of CONNECTED_USERS.keys()) {
        if (canUserSeeSession(userUuid, session)) {
            viewers.add(userUuid);
        }
    }

    return viewers;
}

export function canSignalIceBetweenUsers(senderUuid: string, targetUuid: string) {
    if (!senderUuid || !targetUuid || senderUuid === targetUuid) {
        return false;
    }

    const senderSession = getSession(senderUuid);
    if (senderSession && canUserSeeSession(targetUuid, senderSession)) {
        return true;
    }

    const targetSession = getSession(targetUuid);
    if (targetSession && canUserSeeSession(senderUuid, targetSession)) {
        return true;
    }

    return false;
}
