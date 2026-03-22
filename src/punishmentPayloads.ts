export function buildProfilePunishmentStatus(punishment: any) {
    if (!punishment) {
        return null;
    }

    return {
        punishment_type: punishment.type,
        expires_at: punishment.expires_at ?? null,
    };
}

export function buildSocialSuspensionStatePayload(punishment: any, recentlyStarted: boolean) {
    return {
        suspended: Boolean(punishment),
        recently_started: Boolean(recentlyStarted),
    };
}
