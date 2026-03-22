export interface EmoteWheel {
    a: string;
    b: boolean;
    c: Record<number, string>;
    d: number;
    e: number | null;
}

export const DEFAULT_EMOTE_SLOTS: Record<number, string> = {
    0: "RUNNING_IN_PLACE",
    1: "DAB",
    2: "NO",
    3: "WAVE_R",
    4: "WHEW",
    5: "YES",
};

const DEFAULT_EMOTE_PRIORITY = [
    "RUNNING_IN_PLACE",
    "WAVE_R",
    "YES",
    "NO",
    "CLAP",
    "SIT_ON_FLOOR",
    "DAB",
    "WHEW",
];

export function buildDefaultEmoteSlots(availableEmotes: Iterable<string>) {
    const available = new Set(
        [...availableEmotes].filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    );

    const chosen: string[] = [];
    for (const emoteId of DEFAULT_EMOTE_PRIORITY) {
        if (available.has(emoteId) && !chosen.includes(emoteId)) {
            chosen.push(emoteId);
        }
    }

    for (const emoteId of available) {
        if (!chosen.includes(emoteId)) {
            chosen.push(emoteId);
        }
        if (chosen.length >= 6) {
            break;
        }
    }

    if (chosen.length === 0) {
        return { ...DEFAULT_EMOTE_SLOTS };
    }

    return Object.fromEntries(chosen.slice(0, 6).map((emoteId, index) => [index, emoteId])) as Record<number, string>;
}
