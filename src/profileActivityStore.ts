export type ProfileActivity = {
    type: string | null;
    metadata: string | null;
};

const profileActivities = new Map<string, ProfileActivity>();

export function setProfileActivity(userUuid: string, type: string | null, metadata: string | null) {
    if (!type || !metadata) {
        profileActivities.delete(userUuid);
        return null;
    }

    const activity = { type, metadata };
    profileActivities.set(userUuid, activity);
    return activity;
}

export function getProfileActivity(userUuid: string) {
    return profileActivities.get(userUuid) ?? null;
}

export function clearProfileActivity(userUuid: string) {
    profileActivities.delete(userUuid);
}

export function resetProfileActivities() {
    profileActivities.clear();
}
