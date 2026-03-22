import { getCatalogCategoryEntries, getCatalogTypeEntries } from "./cosmeticCatalog";

function buildLocalizedName(value: string) {
    return { en_us: value, en_US: value };
}

export function getAllowedDomains(mediaBaseUrl: string) {
    const domains = new Set(["127.0.0.1", "localhost"]);

    try {
        domains.add(new URL(mediaBaseUrl).hostname);
    } catch {
        // Ignore invalid override and keep local fallbacks.
    }

    return [...domains];
}

type TrustedHostEntry = {
    id: string;
    name: string;
    domains: string[];
    profileId: string | null;
};

export function getTrustedHostsPayload(mediaBaseUrl: string, userTrustedHosts: TrustedHostEntry[] = []) {
    return {
        a: [
            {
                a: "local-development",
                b: "Local Development",
                c: getAllowedDomains(mediaBaseUrl),
                d: null,
            },
            ...userTrustedHosts.map((trustedHost) => ({
                a: trustedHost.id,
                b: trustedHost.name,
                c: trustedHost.domains,
                d: trustedHost.profileId,
            })),
        ],
    };
}

export function getCommunityRulesPayload(accepted: boolean) {
    return {
        accepted,
        rules: [
            buildLocalizedName("Keep It Clean"),
            buildLocalizedName("Be Nice & Respectful"),
            buildLocalizedName("No Bullying"),
            buildLocalizedName("No Spamming"),
            buildLocalizedName("No Scams"),
        ],
    };
}

export function getChatReportReasonsPayload() {
    return {
        a: {
            SPAM: buildLocalizedName("Spam or disruptive activity"),
            ABUSE_OR_HARASSMENT: buildLocalizedName("Abuse or harassment"),
            MALICIOUS_CONTENT: buildLocalizedName("Malicious content"),
            INAPPROPRIATE_CONTENT: buildLocalizedName("Inappropriate content"),
            HARMFUL_MISINFORMATION: buildLocalizedName("Harmful misinformation"),
            ILLEGAL_GOODS_OR_SERVICES: buildLocalizedName("Illegal goods or services"),
        },
    };
}

export function getCosmeticTypesPayload() {
    return { a: getCatalogTypeEntries() };
}

export function getCosmeticCategoriesPayload(mediaBaseUrl: string) {
    return { a: getCatalogCategoryEntries(mediaBaseUrl) };
}
