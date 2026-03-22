import { v4 } from "uuid";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import * as db from "./db";
import { CONNECTED_USERS } from "./state";
import { sendPacket } from "./handlers";
import { buildChannelForUser, buildChatMessage } from "./chatPayloads";
import { User } from "./models/User";
import { localizeCosmeticsForDelivery, rebuildCosmeticAssetIndex } from "./cosmeticAssets";
import { getCosmeticCategoriesPayload, getCosmeticTypesPayload } from "./bootstrapPayloads";
import { calculateFileChecksum } from "./utils/checksum";
import { getProfileActivity } from "./profileActivityStore";
import { createTrustedHost, deleteTrustedHost, getUserTrustedHosts } from "./trustedHostsStore";
import { getAllSessions, getSession, removeSession, serializeSession, snapshotSession, type UpnpSession } from "./upnpSessions";
import { getConnectedUsersWhoCanSeeSession } from "./spsPolicy";
import { getChannelLastReadMessageId, getChannelMuted, getUnreadMessageCount } from "./chatStateStore";
import { buildProfilePunishmentStatus, buildSocialSuspensionStatePayload } from "./punishmentPayloads";

const NOTICE_TYPES = [
    "NEW_BANNER", "SALE", "FRIEND_REQUEST_TOAST", "FRIEND_REQUEST_NEW_INDICATOR",
    "DISMISSIBLE_TOAST", "WARDROBE_BANNER", "GIFTED_COSMETIC_TOAST",
];

const COSMETIC_TYPES = [
    "CAPE", "WINGS", "TOP", "SHOULDERS", "SHOES", "PETS", "PARTICLES",
    "PANTS", "OUTERWEAR", "MOVEMENT", "HEAD", "HAT", "HAIR", "FACE",
    "EARS", "DANCE", "BACK", "ARMS", "ADVANCED", "BASIC", "ACCESSORY", "ICON",
];

const COSMETIC_TIERS = ["COMMON", "RARE", "EPIC", "LEGENDARY"];

const PUNISHMENT_REASONS: { value: string; label: string }[] = [
    { value: "ABUSE_OR_HARASSMENT", label: "Abuse or harassment" },
    { value: "SPAM", label: "Spam or disruptive activity" },
    { value: "MALICIOUS_CONTENT", label: "Malicious content" },
    { value: "INAPPROPRIATE_CONTENT", label: "Inappropriate content" },
    { value: "HARMFUL_MISINFORMATION", label: "Harmful misinformation" },
    { value: "ILLEGAL_GOODS_OR_SERVICES", label: "Illegal goods or services" },
];

const SERVER_UUID = "00000000-0000-0000-0000-000000000000";
const ADMIN_STARTED_AT = Date.now();
const ADMIN_BRAND_SVG = `
<svg viewBox="0 0 667 59" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <g class="logo-text">
    <path d="M70.1724 59V0H128.649V11.8H81.868V23.6H105.259V35.4H81.868V47.2H128.649V59H70.1724Z"/>
    <path d="M140.355 59V47.2H187.137V59H140.355ZM187.137 47.2V35.4H198.832V47.2H187.137ZM187.137 35.4H152.05V23.6H187.137V35.4ZM152.05 23.6H140.355V11.8H152.05V23.6ZM152.05 11.8V0H198.832V11.8H152.05Z"/>
    <path d="M210.538 59V47.2H257.319V59H210.538ZM257.319 47.2V35.4H269.015V47.2H257.319ZM257.319 35.4H222.234V23.6H257.319V35.4ZM222.234 23.6H210.538V11.8H222.234V23.6ZM222.234 11.8V0H269.015V11.8H222.234Z"/>
    <path d="M280.721 59V0H339.197V11.8H292.416V23.6H315.807V35.4H292.416V47.2H339.197V59H280.721Z"/>
    <path d="M397.686 59V47.2H385.99V35.4H397.686V0H409.382V59H397.686ZM350.904 59V0H362.597V11.8H374.294V23.6H385.99V35.4H374.294V23.6H362.597V59H350.904Z"/>
    <path d="M444.478 59V11.8H421.086V0H479.567V11.8H456.175V59H444.478Z"/>
    <path d="M491.27 59V47.2H502.966V11.8H491.27V0H526.358V11.8H514.662V47.2H526.358V59H491.27Z"/>
    <path d="M584.821 59V47.2H549.738V59H538.042V11.8H549.738V35.4H584.821V11.8H596.517V59H584.821ZM584.821 11.8H549.738V0H584.821V11.8Z"/>
    <path d="M608.226 59V0H619.922V47.2H666.7V59H608.226Z"/>
  </g>
  <path class="logo-mark" d="M23.3907 0H35.0863V11H47.9999V23.6H58.477V35.4H47.9999V48H35.0863V59.0001H23.3907V48H10.9999V35.4H0V23.6H10.9999V11H23.3907V0Z"/>
</svg>`;

function getMediaBaseUrl() {
    return process.env.MEDIA_BASE_URL || "http://127.0.0.1:8080";
}

function esc(s: unknown): string {
    return String(s ?? "")
        .replace(/&/g, "&amp;").replace(/</g, "&lt;")
        .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function channelOptions(channels: any[]): string {
    const sorted = [...channels].sort((a, b) => {
        if (a.type === "ANNOUNCEMENT" && b.type !== "ANNOUNCEMENT") return -1;
        if (b.type === "ANNOUNCEMENT" && a.type !== "ANNOUNCEMENT") return 1;
        return 0;
    });
    return sorted.map((c, i) =>
        `<option value="${esc(c.id)}"${i === 0 ? " selected" : ""}>[${esc(c.type)}] ${esc(c.name)} (${esc(c.id)})</option>`
    ).join("\n");
}

const BASE_CSS = `
@font-face {
    font-family: "Geist Essential";
    src: url("/static/fonts/geist/standard/variable.woff2") format("woff2");
    font-display: swap;
}

@font-face {
    font-family: "Geist Mono Essential";
    src: url("/static/fonts/geist/mono/variable.woff2") format("woff2");
    font-display: swap;
}

@font-face {
    font-family: "FFFLauta Essential";
    src: url("/static/fonts/ffflauta/standard/600/roman.woff2") format("woff2");
    font-display: swap;
}

:root {
    --black: 8, 10, 12;
    --surface: 17, 20, 24;
    --surface-2: 24, 30, 36;
    --surface-3: 33, 40, 47;
    --ice: 233, 238, 244;
    --ice-100: 141, 152, 165;
    --blue: 42, 98, 218;
    --orange: 232, 156, 56;
    --green: 84, 186, 102;
    --danger: 201, 92, 78;
    --border: rgba(var(--ice), 0.09);
    --border-strong: rgba(var(--ice), 0.14);
    --text: rgba(var(--ice), 1);
    --muted: rgba(var(--ice-100), 1);
    --sidebar-width: 236px;
}

*,
*::before,
*::after {
    box-sizing: border-box;
}

html,
body {
    margin: 0;
    min-height: 100%;
    background: rgb(var(--black));
    color: var(--text);
    font-family: "Geist Essential", sans-serif;
    font-size: 15px;
}

body {
    min-height: 100vh;
}

a {
    color: inherit;
    text-decoration: none;
}

code,
pre {
    font-family: "Geist Mono Essential", "SFMono-Regular", Consolas, monospace;
}

button,
input,
select,
textarea {
    font: inherit;
    color: inherit;
    margin: 0;
    background: transparent;
    border: 0;
    box-shadow: none;
}

.admin-shell {
    display: grid;
    grid-template-columns: var(--sidebar-width) minmax(0, 1fr);
    min-height: 100vh;
}

.admin-sidebar {
    display: flex;
    flex-direction: column;
    gap: 18px;
    padding: 18px 14px 16px;
    background: rgba(var(--surface), 1);
    border-right: 1px solid var(--border);
}

.admin-brand {
    display: block;
    padding-bottom: 16px;
    border-bottom: 1px solid var(--border);
}

.admin-brand svg {
    display: block;
    width: 10rem;
    height: auto;
    color: rgba(var(--ice), 1);
    transition: color 0.18s;
}

.admin-brand:hover svg {
    color: rgba(var(--blue), 1);
}

.logo-mark,
.logo-text {
    fill: currentColor;
}

.sidebar-label,
.field-label,
.slot-row span,
.preview-label {
    font-size: 0.68rem;
    text-transform: uppercase;
    letter-spacing: 0.09em;
    color: var(--muted);
}

.sidebar-nav {
    display: grid;
    gap: 4px;
}

.sidebar-link {
    display: block;
    width: 100%;
    padding: 10px 12px;
    border: 1px solid transparent;
    color: inherit;
    opacity: 0.68;
    transition: opacity 0.18s, background-color 0.18s, border-color 0.18s;
}

.sidebar-link span {
    display: block;
    margin-bottom: 2px;
    font-size: 0.9rem;
    font-weight: 600;
}

.sidebar-link small {
    display: block;
    font-size: 0.72rem;
    line-height: 1.3;
    color: var(--muted);
}

.sidebar-link:hover,
.sidebar-link.is-active {
    opacity: 1;
    background: rgba(var(--blue), 0.09);
    border-color: rgba(var(--blue), 0.25);
}

.sidebar-metrics {
    margin-top: auto;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1px;
    overflow: hidden;
    background: var(--border);
    border: 1px solid var(--border);
}

.sidebar-metrics article {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 9px 11px;
    background: rgba(var(--surface-2), 1);
}

.sidebar-metrics span {
    font-size: 0.64rem;
    text-transform: uppercase;
    letter-spacing: 0.09em;
    color: var(--muted);
}

.sidebar-metrics strong {
    font-size: 1.04rem;
    font-weight: 700;
}

.admin-main {
    padding: 22px 24px 30px;
}

.admin-topbar {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    padding-bottom: 14px;
    border-bottom: 1px solid var(--border);
}

.admin-topbar h1 {
    margin: 0;
    font-family: "FFFLauta Essential", "Geist Essential", sans-serif;
    font-size: clamp(1.6rem, 2.4vw, 2rem);
    font-weight: 700;
    line-height: 1.08;
}

.topbar-sub {
    margin: 5px 0 0;
    font-size: 0.82rem;
    color: var(--muted);
}

.flash-stack {
    display: grid;
    gap: 10px;
    margin-top: 16px;
}

.flash {
    padding: 10px 12px;
    border: 1px solid var(--border);
    background: rgba(var(--surface), 1);
}

.flash-ok {
    border-color: rgba(var(--green), 0.35);
    background: rgba(var(--green), 0.12);
}

.flash-err {
    border-color: rgba(var(--danger), 0.35);
    background: rgba(var(--danger), 0.12);
}

.content-grid {
    display: grid;
    gap: 14px;
    margin-top: 16px;
}

.two-up {
    grid-template-columns: repeat(2, minmax(0, 1fr));
}

.sidebar-detail {
    grid-template-columns: minmax(0, 1.5fr) minmax(300px, 0.82fr);
}

.side-stack {
    display: grid;
    gap: 14px;
}

.block {
    background: rgba(var(--surface), 1);
    border: 1px solid var(--border);
}

.block-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px;
    border-bottom: 1px solid var(--border);
}

.block-header h3 {
    margin: 0;
    font-family: "FFFLauta Essential", "Geist Essential", sans-serif;
    font-size: 0.98rem;
    font-weight: 700;
    letter-spacing: 0.01em;
}

.block-header span {
    font-size: 0.68rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
}

.block-body,
.block-form {
    padding: 14px;
}

.block-form {
    display: grid;
    gap: 12px;
}

.block-form label {
    display: grid;
    gap: 6px;
}

.split-fields {
    display: grid;
    gap: 10px;
    grid-template-columns: repeat(2, minmax(0, 1fr));
}

.inline-actions,
.button-strip,
.table-actions,
.inline-form {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
}

.inline-form {
    align-items: end;
}

input,
select,
textarea {
    width: 100%;
    padding: 10px 11px;
    background: rgba(var(--surface-2), 0.95);
    border: 1px solid var(--border-strong);
}

select[size] {
    min-height: 170px;
}

textarea {
    min-height: 6rem;
    resize: vertical;
}

input:focus,
select:focus,
textarea:focus {
    outline: none;
    border-color: rgba(var(--blue), 0.85);
    background: rgba(var(--surface-3), 1);
}

button,
.button-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 36px;
    padding: 0 13px;
    color: rgba(var(--ice), 1);
    background: rgba(var(--blue), 1);
    border: 1px solid rgba(var(--blue), 1);
    cursor: pointer;
    transition: background-color 0.15s, border-color 0.15s;
}

button:hover,
.button-link:hover {
    background: rgba(var(--blue), 0.86);
    border-color: rgba(var(--blue), 0.86);
}

button.ghost,
.button-link.ghost {
    background: rgba(var(--surface-3), 1);
    border-color: var(--border-strong);
}

button.ghost:hover,
.button-link.ghost:hover {
    background: rgba(var(--surface-2), 1);
}

button.warn {
    color: rgba(var(--orange), 1);
}

button.danger {
    background: rgba(var(--danger), 0.18);
    border-color: rgba(var(--danger), 0.3);
}

.helper-copy {
    font-size: 0.78rem;
    color: var(--muted);
}

.table-shell {
    overflow: auto;
}

.table-shell.is-scrollable {
    max-height: 31rem;
}

table {
    width: 100%;
    min-width: 520px;
    border-collapse: collapse;
}

thead th {
    padding: 9px 14px;
    text-align: left;
    font-size: 0.65rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.1em;
    color: var(--muted);
    background: rgba(var(--surface-2), 1);
    border-bottom: 1px solid var(--border);
    position: sticky;
    top: 0;
    z-index: 1;
}

tbody td {
    padding: 11px 14px;
    font-size: 0.88rem;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
}

tbody tr:last-child td {
    border-bottom: 0;
}

tbody tr:hover {
    background: rgba(255, 255, 255, 0.028);
}

.click-row {
    cursor: pointer;
}

.empty-state {
    padding: 18px 14px;
    color: var(--muted);
}

pre {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
}

.link-action {
    text-decoration: underline;
    text-underline-offset: 0.14em;
}

.badge {
    display: inline-flex;
    align-items: center;
    min-height: 19px;
    padding: 0 7px;
    border: 1px solid currentColor;
    font-size: 0.64rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
}

.badge-free,
.badge.green { color: rgba(var(--green), 1); }
.badge-paid,
.badge.orange { color: rgba(var(--orange), 1); }
.badge.blue { color: rgba(var(--blue), 1); }
.badge.ice { color: rgba(var(--ice), 0.8); }
.badge.danger { color: rgba(var(--danger), 1); }

.preview-stage {
    display: grid;
    place-items: center;
    min-height: 240px;
    padding: 18px;
    background: rgba(var(--surface-2), 0.55);
    border: 1px solid var(--border);
}

.preview-stage img {
    display: block;
    max-width: 100%;
    max-height: 220px;
    object-fit: contain;
}

.preview-stage canvas {
    display: block;
    width: 100%;
    height: 220px;
}

.preview-fallback {
    display: grid;
    gap: 8px;
    place-items: center;
    text-align: center;
}

.preview-fallback strong {
    font-size: 0.8rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
}

.preview-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 88px;
    min-height: 88px;
    padding: 12px;
    border: 1px solid var(--border-strong);
    background: rgba(var(--surface), 1);
    font-size: 0.84rem;
    font-weight: 700;
    letter-spacing: 0.06em;
}

.asset-list {
    display: grid;
    gap: 8px;
}

.asset-chip {
    display: grid;
    gap: 4px;
    padding: 10px;
    border: 1px solid var(--border);
    background: rgba(var(--surface-2), 0.5);
}

.asset-chip code {
    font-size: 0.78rem;
}

.asset-chip a {
    color: rgba(var(--ice), 0.86);
}

.featured-stack {
    display: grid;
    gap: 12px;
    padding: 12px;
}

.featured-row {
    border: 1px solid var(--border);
    background: rgba(var(--surface-2), 0.35);
}

.featured-row-toolbar,
.featured-controls {
    display: grid;
    gap: 10px;
    padding: 12px;
}

.featured-row-toolbar {
    border-bottom: 1px solid var(--border);
}

.featured-items {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 12px;
}

.featured-card {
    display: grid;
    gap: 5px;
    width: min(100%, 190px);
    padding: 10px;
    border: 1px solid var(--border);
    background: rgba(var(--surface), 1);
}

.featured-card.wide {
    width: min(100%, 280px);
}

.featured-card span {
    font-size: 0.62rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
}

.featured-card strong {
    font-size: 0.82rem;
    line-height: 1.2;
    word-break: break-word;
}

.featured-card small {
    color: var(--muted);
}

.slot-list {
    display: grid;
    gap: 8px;
}

.slot-row {
    display: grid;
    gap: 8px;
    grid-template-columns: 86px minmax(0, 1fr);
    align-items: center;
}

.pill-note {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    background: rgba(var(--surface-2), 0.7);
    border: 1px solid var(--border);
    font-size: 0.82rem;
}

.detail-grid {
    display: grid;
    gap: 10px;
    grid-template-columns: repeat(2, minmax(0, 1fr));
}

.detail-cell {
    display: grid;
    gap: 4px;
    padding: 10px;
    border: 1px solid var(--border);
    background: rgba(var(--surface-2), 0.45);
}

.detail-cell span {
    font-size: 0.68rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
}

.detail-cell strong,
.detail-cell code {
    font-size: 0.84rem;
    line-height: 1.35;
    word-break: break-word;
}

.report-snippet {
    max-width: 30rem;
    white-space: normal;
    word-break: break-word;
}

.report-focus-row td {
    background: rgba(var(--orange), 0.08);
}

.thumb-frame {
    display: inline-grid;
    place-items: center;
    width: 72px;
    height: 72px;
    overflow: hidden;
    border: 1px solid var(--border);
    background: rgba(var(--surface-2), 0.65);
}

.thumb-frame img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
}

.stack-list {
    display: grid;
    gap: 8px;
}

.stack-item {
    display: grid;
    gap: 5px;
    padding: 10px;
    border: 1px solid var(--border);
    background: rgba(var(--surface-2), 0.45);
}

.stack-item code,
.stack-item strong {
    word-break: break-word;
}

.code-block-scroll {
    max-height: 16rem;
    overflow: auto;
}

@media (max-width: 1120px) {
    .admin-shell {
        grid-template-columns: 1fr;
    }

    .admin-sidebar {
        border-right: 0;
        border-bottom: 1px solid var(--border);
        padding: 14px 12px 12px;
        gap: 12px;
    }

    .admin-sidebar .sidebar-metrics {
        margin-top: 0;
    }

    .sidebar-nav {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .sidebar-link {
        padding: 8px 10px;
    }

    .sidebar-link small {
        display: none;
    }

    .two-up,
    .sidebar-detail,
    .detail-grid {
        grid-template-columns: 1fr;
    }
}

@media (max-width: 760px) {
    .admin-main {
        padding: 12px 10px 20px;
    }

    .admin-topbar {
        flex-direction: column;
        align-items: stretch;
        gap: 10px;
    }

    .admin-topbar h1 {
        font-size: 1.4rem;
    }

    .sidebar-nav {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .split-fields,
    .slot-row {
        grid-template-columns: 1fr;
    }

    .sidebar-metrics {
        grid-template-columns: repeat(4, 1fr);
    }

    .block-header {
        flex-wrap: wrap;
        gap: 6px;
    }

    .content-grid {
        gap: 12px;
    }

    .block-form {
        padding: 12px;
    }

    .detail-grid {
        grid-template-columns: repeat(2, 1fr);
    }
}

@media (max-width: 480px) {
    .sidebar-nav {
        grid-template-columns: 1fr;
    }

    .sidebar-metrics {
        grid-template-columns: repeat(2, 1fr);
    }

    .admin-sidebar {
        padding: 10px;
    }

    .detail-grid {
        grid-template-columns: 1fr;
    }
}
`;

type SidebarMetric = {
    label: string;
    value: string | number;
};

function scriptJson(value: unknown): string {
    return JSON.stringify(value).replace(/</g, "\\u003c");
}

function formatAdminDate(value: number | null | undefined): string {
    if (!value) return "—";
    return new Date(value).toISOString().replace("T", " ").slice(0, 16);
}

function formatDuration(ms: number): string {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000));
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const parts = [];
    if (days > 0) parts.push(`${days}d`);
    if (days > 0 || hours > 0) parts.push(`${hours}h`);
    if (days > 0 || hours > 0 || minutes > 0) parts.push(`${minutes}m`);
    parts.push(`${seconds}s`);
    return parts.join(" ");
}

function formatNoticeWindow(activeAfter: number | null | undefined, expiresAt: number | null | undefined): string {
    if (!activeAfter && !expiresAt) return "Always on";
    if (activeAfter && expiresAt) return `${formatAdminDate(activeAfter)} → ${formatAdminDate(expiresAt)}`;
    if (activeAfter) return `Starts ${formatAdminDate(activeAfter)}`;
    return `Until ${formatAdminDate(expiresAt)}`;
}

function noticeStatus(notice: any): { label: string; className: string } {
    const now = Date.now();
    if (notice.expires_at && notice.expires_at < now) return { label: "Expired", className: "danger" };
    if (notice.active_after && notice.active_after > now) return { label: "Scheduled", className: "orange" };
    return { label: "Live", className: "blue" };
}

function navBar(active: string): string {
    const links = [
        { href: "/admin", label: "Dashboard", description: "Live server overview" },
        { href: "/admin/players", label: "Players", description: "Presence and activity" },
        { href: "/admin/sessions", label: "Sessions", description: "Live SPS hosts" },
        { href: "/admin/media", label: "Media", description: "Uploads and screenshots" },
        { href: "/admin/messages", label: "Messages", description: "DMs and group chats" },
        { href: "/admin/trusted-hosts", label: "Trusted Hosts", description: "Per-player domains" },
        { href: "/admin/cosmetics", label: "Cosmetics", description: "Catalog and previews" },
        { href: "/admin/featured", label: "Featured", description: "Rows and dividers" },
        { href: "/admin/bundles", label: "Bundles", description: "Packs and discounts" },
        { href: "/admin/moderation", label: "Moderation", description: "Reports and bans" },
        { href: "/admin/audit", label: "Audit", description: "Admin change log" },
    ];

    return `<nav class="sidebar-nav" aria-label="Admin sections">${links.map((link) => `
<a class="sidebar-link${link.href === active ? " is-active" : ""}" href="${link.href}">
  <span>${link.label}</span>
  <small>${link.description}</small>
</a>`).join("")}
</nav>`;
}

function renderLayout(args: {
    title: string;
    active: string;
    heading: string;
    subheading: string;
    metrics: SidebarMetric[];
    content: string;
    flash?: string;
    flashErr?: string;
    topbarAction?: string;
    liveRefreshMs?: number;
}): string {
    const metricMarkup = args.metrics.map((metric) => `
<article>
  <span>${esc(metric.label)}</span>
  <strong>${esc(metric.value)}</strong>
</article>`).join("");

    const flashMarkup = (args.flash || args.flashErr)
        ? `<div class="flash-stack">
${args.flash ? `<div class="flash flash-ok">${esc(args.flash)}</div>` : ""}
${args.flashErr ? `<div class="flash flash-err">${esc(args.flashErr)}</div>` : ""}
</div>`
        : "";

    const liveRefreshScript = args.liveRefreshMs
        ? `<script>
(function() {
  const intervalMs = ${Math.max(1000, Math.floor(args.liveRefreshMs))};
  function schedule() {
    window.setTimeout(refresh, intervalMs);
  }
  function rerunScripts(container) {
    container.querySelectorAll('script').forEach(function(old) {
      var s = document.createElement('script');
      s.textContent = old.textContent;
      document.head.appendChild(s);
      document.head.removeChild(s);
    });
  }
  function saveInputs(container) {
    var saved = {};
    container.querySelectorAll('input[id], textarea[id]').forEach(function(el) {
      saved[el.id] = el.value;
    });
    return saved;
  }
  function restoreInputs(container, saved) {
    Object.keys(saved).forEach(function(id) {
      var el = container.querySelector('#' + id);
      if (el && saved[id]) {
        el.value = saved[id];
        el.dispatchEvent(new Event('input'));
      }
    });
  }
  function refresh() {
    const active = document.activeElement;
    const tag = active && active.tagName ? active.tagName.toLowerCase() : '';
    const isEditing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (document.hidden || isEditing) { schedule(); return; }
    fetch(window.location.href, { cache: 'no-store' })
      .then(function(r) { return r.text(); })
      .then(function(html) {
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var newMetrics = doc.querySelector('.sidebar-metrics');
        var curMetrics = document.querySelector('.sidebar-metrics');
        if (newMetrics && curMetrics) curMetrics.innerHTML = newMetrics.innerHTML;
        var newMain = doc.querySelector('.admin-main');
        var curMain = document.querySelector('.admin-main');
        if (newMain && curMain) {
          var saved = saveInputs(curMain);
          curMain.innerHTML = newMain.innerHTML;
          rerunScripts(curMain);
          restoreInputs(curMain, saved);
        }
        schedule();
      })
      .catch(function() { schedule(); });
  }
  schedule();
})();
</script>`
        : "";

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(args.title)}</title>
  <style>${BASE_CSS}</style>
</head>
<body>
  <div class="admin-shell">
    <aside class="admin-sidebar">
      <a class="admin-brand" href="/admin" aria-label="Open EssentialWS admin home">
        ${ADMIN_BRAND_SVG}
      </a>
      <div class="sidebar-label">EssentialWS Admin</div>
      ${navBar(args.active)}
      <div class="sidebar-metrics">
        ${metricMarkup}
      </div>
    </aside>

    <main class="admin-main">
      <header class="admin-topbar">
        <div>
          <h1>${esc(args.heading)}</h1>
          ${args.subheading ? `<p class="topbar-sub">${esc(args.subheading)}</p>` : ""}
        </div>
        ${args.topbarAction ?? ""}
      </header>
      ${flashMarkup}
      ${args.content}
    </main>
  </div>
  ${liveRefreshScript}
</body>
</html>`;
}

// ─── Main dashboard ───────────────────────────────────────────────────────────

function adminPage(notices: any[], channels: any[], flash?: string, flashErr?: string): string {
    const managedChannels = channels.filter((channel: any) => channel.type !== "DIRECT_MESSAGE");
    const announcementChannel = managedChannels.find((channel: any) => channel.type === "ANNOUNCEMENT");
    const users = db.getAllUsers();
    const reports = db.getAllReports();
    const punishments = db.getAllPunishments();
    const sessions = getAllSessions();
    const mediaRows = db.getAllMedia();
    const auditRows = db.getAdminAuditLogs(8);
    const pendingReports = reports.filter((report: any) => report.status === "PENDING");
    const recentPlayers = users
        .slice()
        .sort((a: any, b: any) => (b.last_online ?? 0) - (a.last_online ?? 0))
        .slice(0, 6);
    const liveSessionRows = sessions.slice(0, 6).map((session) => `
<tr>
  <td>${esc(session.worldName ?? "Untitled World")}</td>
  <td>${esc(session.privacy)}</td>
  <td>${esc(getUserDisplayName(new Map(users.map((user: any) => [user.uuid, user])), session.hostUuid))}</td>
  <td>${session.invites.size}</td>
</tr>`).join("\n");
    const auditRowsMarkup = auditRows.map((entry: any) => `
<tr>
  <td>${formatAdminDate(entry.created_at)}</td>
  <td>${esc(entry.action)}</td>
  <td>${esc(entry.summary)}</td>
</tr>`).join("\n");
    const recentPlayersMarkup = recentPlayers.map((user: any) => `
<tr>
  <td>${esc(user.username)}</td>
  <td>${CONNECTED_USERS.has(user.uuid) ? '<span class="badge green">Online</span>' : '<span class="badge ice">Offline</span>'}</td>
  <td>${getProfileActivity(user.uuid) ? esc(truncateAdminText(getProfileActivity(user.uuid)?.metadata ?? "", 48)) : "—"}</td>
  <td>${formatAdminDate(user.last_online)}</td>
</tr>`).join("\n");
    const noticePresetOptions = [
        { id: "DISMISSIBLE_TOAST", label: "Dismissible Toast", metadata: { title: "Server update", body: "Maintenance window tonight.", accent_color: "#e89c38" } },
        { id: "SALE", label: "Sale Banner", metadata: { title: "Weekend Drop", subtitle: "Featured bundle sale", ends_at: null, cta_text: "Open store" } },
        { id: "WARDROBE_BANNER", label: "Wardrobe Banner", metadata: { title: "New featured page", subtitle: "Fresh picks are live now.", cta_text: "Open wardrobe" } },
        { id: "FRIEND_REQUEST_TOAST", label: "Friend Request Toast", metadata: { title: "Friend request", body: "A new request is waiting for review." } },
    ];

    const channelRows = managedChannels.map((channel: any) => `
<tr>
  <td>${esc(channel.id)}</td>
  <td>${esc(channel.type)}</td>
  <td>${esc(channel.name)}</td>
  <td><a class="link-action" href="/admin/channels/${esc(channel.id)}">Messages</a></td>
</tr>`).join("\n");

    const noticeRows = notices.map((notice: any) => {
        const status = noticeStatus(notice);
        return `
<tr>
  <td>${esc(notice.id)}</td>
  <td>${esc(notice.type)}</td>
  <td>${formatNoticeWindow(notice.active_after, notice.expires_at)}</td>
 <td><span class="badge ${status.className}">${status.label}</span></td>
  <td><pre>${esc(notice.metadata_json)}</pre></td>
  <td>
    <form method="POST" action="/admin/notices/delete">
      <input type="hidden" name="id" value="${esc(notice.id)}">
      <button class="ghost warn" type="submit">Delete</button>
    </form>
  </td>
</tr>`;
    }).join("\n");

    const content = `
<section class="content-grid two-up">
  <article class="block">
    <div class="block-header">
      <h3>Server Status</h3>
    </div>
    <div class="block-body">
      <div class="detail-grid">
        <article class="detail-cell"><span>State</span><strong>Running</strong></article>
        <article class="detail-cell"><span>Uptime</span><strong>${esc(formatDuration(Date.now() - ADMIN_STARTED_AT))}</strong></article>
        <article class="detail-cell"><span>Websocket</span><code>${esc(process.env.ESSENTIAL_PATH || "/v1")}</code></article>
        <article class="detail-cell"><span>Media Base</span><code>${esc(getMediaBaseUrl())}</code></article>
        <article class="detail-cell"><span>Connected</span><strong>${CONNECTED_USERS.size}</strong></article>
        <article class="detail-cell"><span>Sessions</span><strong>${sessions.length}</strong></article>
        <article class="detail-cell"><span>Reports</span><strong>${reports.length}</strong></article>
        <article class="detail-cell"><span>Punishments</span><strong>${punishments.length}</strong></article>
      </div>
    </div>
  </article>

  <article class="block">
    <div class="block-header">
      <h3>Live Activity</h3>
    </div>
    <div class="table-shell">
      <table>
        <thead><tr><th>Player</th><th>Status</th><th>Activity</th><th>Last Seen</th></tr></thead>
        <tbody>${recentPlayersMarkup || '<tr><td colspan="4" class="empty-state">No players yet.</td></tr>'}</tbody>
      </table>
    </div>
  </article>

  <article class="block">
    <div class="block-header">
      <h3>Open Sessions</h3>
      <span>${sessions.length} active</span>
    </div>
    <div class="table-shell">
      <table>
        <thead><tr><th>World</th><th>Privacy</th><th>Host</th><th>Invites</th></tr></thead>
        <tbody>${liveSessionRows || '<tr><td colspan="4" class="empty-state">No active SPS sessions.</td></tr>'}</tbody>
      </table>
    </div>
  </article>

  <article class="block">
    <div class="block-header">
      <h3>Moderation Queue</h3>
      <span>${pendingReports.length} pending</span>
    </div>
    <div class="table-shell">
      <table>
        <thead><tr><th>ID</th><th>Reason</th><th>Reported</th><th>Created</th></tr></thead>
        <tbody>${pendingReports.slice(0, 8).map((report: any) => `<tr><td><a class="link-action" href="/admin/moderation/reports/${esc(report.id)}">#${esc(report.id)}</a></td><td>${esc(report.reason)}</td><td>${esc(report.reported_uuid ?? "—")}</td><td>${formatAdminDate(report.created_at)}</td></tr>`).join("\n") || '<tr><td colspan="4" class="empty-state">No pending reports.</td></tr>'}</tbody>
      </table>
    </div>
  </article>

  <article class="block">
    <div class="block-header">
      <h3>Recent Admin Changes</h3>
      <a class="link-action" href="/admin/audit">View audit</a>
    </div>
    <div class="table-shell">
      <table>
        <thead><tr><th>Time</th><th>Action</th><th>Summary</th></tr></thead>
        <tbody>${auditRowsMarkup || '<tr><td colspan="3" class="empty-state">No admin changes logged yet.</td></tr>'}</tbody>
      </table>
    </div>
  </article>

  <article class="block">
    <div class="block-header">
      <h3>Quick Broadcast</h3>
    </div>
    <div class="block-body">
      ${announcementChannel
            ? `<div class="pill-note"><span class="badge blue">Announcement channel ready</span><span>${esc(announcementChannel.name)} (${esc(announcementChannel.id)})</span></div>`
            : `<form method="POST" action="/admin/channels/create-announcement"><button type="submit">Create announcement channel</button></form>`}
    </div>
    <form class="block-form" method="POST" action="/admin/channels/message">
      <label>
        <span class="field-label">Search channels</span>
        <input type="text" id="ch-search" placeholder="name or id..." autocomplete="off">
      </label>
      <label>
        <span class="field-label">Channel</span>
        <select name="channel_id" id="ch-select" size="5">${channelOptions(managedChannels)}</select>
      </label>
      <label>
        <span class="field-label">Content</span>
        <textarea name="content" rows="5" placeholder="Type the message content for the selected channel."></textarea>
      </label>
      <button type="submit">Post Message</button>
    </form>
  </article>

  <article class="block">
    <div class="block-header">
      <h3>Create Notice</h3>
      <span>${notices.length} configured</span>
    </div>
    <form class="block-form" method="POST" action="/admin/notices">
      <div class="split-fields">
        <label>
          <span class="field-label">ID</span>
          <input name="id" type="text" placeholder="auto">
        </label>
        <label>
          <span class="field-label">Type</span>
          <select name="type" id="notice-type">${NOTICE_TYPES.map((type) => `<option value="${type}">${type}</option>`).join("")}</select>
        </label>
      </div>
      <div class="split-fields">
        <label>
          <span class="field-label">Preset</span>
          <select id="notice-preset">${noticePresetOptions.map((preset) => `<option value="${esc(preset.id)}">${esc(preset.label)}</option>`).join("")}</select>
        </label>
        <label>
          <span class="field-label">Apply Preset</span>
          <button class="ghost" id="notice-apply-preset" type="button">Use Preset</button>
        </label>
      </div>
      <label>
        <span class="field-label">Metadata JSON</span>
        <textarea name="metadata" id="notice-metadata" rows="8">{}</textarea>
      </label>
      <div class="split-fields">
        <label>
          <span class="field-label">Active After</span>
          <input type="datetime-local" name="active_after">
        </label>
        <label>
          <span class="field-label">Expires At</span>
          <input type="datetime-local" name="expires_at">
        </label>
      </div>
      <label class="button-strip" style="justify-content:flex-start;">
        <input type="checkbox" name="dismissible" value="1" checked style="width:auto;">
        <span>Dismissible</span>
      </label>
      <button type="submit">Create Notice</button>
    </form>
  </article>

  <article class="block">
    <div class="block-header">
      <h3>Notices</h3>
      <a class="link-action" href="/admin/moderation">Open moderation</a>
    </div>
    <div class="table-shell">
      <table>
        <thead><tr><th>ID</th><th>Type</th><th>Window</th><th>Status</th><th>Metadata</th><th></th></tr></thead>
        <tbody>${noticeRows || '<tr><td colspan="6" class="empty-state">No notices.</td></tr>'}</tbody>
      </table>
    </div>
  </article>
</section>

<script>
(function() {
  const search = document.getElementById('ch-search');
  const select = document.getElementById('ch-select');
  const options = Array.from(select.options).map((option) => ({ value: option.value, text: option.text, element: option }));

  search.addEventListener('input', function() {
    const query = this.value.toLowerCase();
    const previous = select.value;
    select.innerHTML = '';
    options
      .filter((option) => !query || option.text.toLowerCase().includes(query) || option.value.includes(query))
      .forEach((option) => select.appendChild(option.element));
    if (Array.from(select.options).find((option) => option.value === previous)) {
      select.value = previous;
    }
  });

  function toLocal(ms) {
    const date = new Date(ms);
    date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
    return date.toISOString().slice(0, 16);
  }

  const activeAfter = document.querySelector('[name=active_after]');
  const expiresAt = document.querySelector('[name=expires_at]');
  if (activeAfter && !activeAfter.value) activeAfter.value = toLocal(Date.now());
  if (expiresAt && !expiresAt.value) expiresAt.value = toLocal(Date.now() + 7 * 24 * 60 * 60 * 1000);

  const noticePresets = ${scriptJson(Object.fromEntries(noticePresetOptions.map((preset) => [preset.id, preset])))};
  const presetSelect = document.getElementById('notice-preset');
  const typeSelect = document.getElementById('notice-type');
  const metadataInput = document.getElementById('notice-metadata');
  const presetButton = document.getElementById('notice-apply-preset');

  presetButton?.addEventListener('click', function() {
    const selected = presetSelect && noticePresets[presetSelect.value];
    if (!selected || !metadataInput || !typeSelect) return;
    typeSelect.value = selected.id;
    metadataInput.value = JSON.stringify(selected.metadata, null, 2);
  });
})();
</script>`;

    return renderLayout({
        title: "EssentialWS Admin",
        active: "/admin",
        heading: "Server Overview",
        subheading: "",
        flash,
        flashErr,
        liveRefreshMs: 12000,
        metrics: [
            { label: "Connected", value: CONNECTED_USERS.size },
            { label: "Sessions", value: sessions.length },
            { label: "Pending", value: pendingReports.length },
            { label: "Media", value: mediaRows.length },
        ],
        content,
    });
}

// ─── Messages browser page ────────────────────────────────────────────────────

function messagesPage(flash?: string, flashErr?: string): string {
    const allChannels = db.getAllChannels();
    const usersByUuid = new Map(db.getAllUsers().map((u: any) => [u.uuid, u]));
    const dmChannels = allChannels.filter((c: any) => c.type === "DIRECT_MESSAGE");
    const groupChannels = allChannels.filter((c: any) => c.type === "GROUP");

    function channelRow(channel: any) {
        const members = db.getChannelMembers(channel.id);
        const memberNames = members
            .map((uuid: string) => usersByUuid.get(uuid)?.username ?? uuid)
            .join(", ");
        const msgCount = db.getChatMessageCount(channel.id);
        return `
<tr>
  <td><a class="link-action" href="/admin/channels/${esc(channel.id)}">${esc(channel.name || `#${channel.id}`)}</a></td>
  <td>${esc(memberNames || "—")}</td>
  <td>${msgCount}</td>
  <td>${formatAdminDate(channel.created_at)}</td>
</tr>`;
    }

    const content = `
<section class="content-grid">
  <article class="block">
    <div class="block-header">
      <h3>Direct Messages</h3>
      <span>${dmChannels.length} conversations</span>
    </div>
    <div class="table-shell is-scrollable">
      <table id="dm-table">
        <thead><tr><th>Channel</th><th>Participants</th><th>Messages</th><th>Created</th></tr></thead>
        <tbody>${dmChannels.map(channelRow).join("\n") || '<tr><td colspan="4" class="empty-state">No DMs yet.</td></tr>'}</tbody>
      </table>
    </div>
  </article>

  <article class="block">
    <div class="block-header">
      <h3>Group Chats</h3>
      <span>${groupChannels.length} groups</span>
    </div>
    <div class="table-shell is-scrollable">
      <table id="group-table">
        <thead><tr><th>Channel</th><th>Members</th><th>Messages</th><th>Created</th></tr></thead>
        <tbody>${groupChannels.map(channelRow).join("\n") || '<tr><td colspan="4" class="empty-state">No group chats yet.</td></tr>'}</tbody>
      </table>
    </div>
  </article>
</section>`;

    return renderLayout({
        title: "EssentialWS Admin – Messages",
        active: "/admin/messages",
        heading: "Messages",
        subheading: "",
        flash,
        flashErr,
        liveRefreshMs: 15000,
        metrics: [
            { label: "DMs", value: dmChannels.length },
            { label: "Groups", value: groupChannels.length },
            { label: "Connected", value: CONNECTED_USERS.size },
            { label: "Users", value: db.getAllUsers().length },
        ],
        content,
    });
}

// ─── Channel messages page ────────────────────────────────────────────────────

function channelPage(channel: any, messages: any[]): string {
    const usersByUuid = new Map(db.getAllUsers().map((user: any) => [user.uuid, user]));
    const memberUuids = db.getChannelMembers(channel.id);
    const totalMessages = db.getChatMessageCount(channel.id);
    const reports = db.getAllReports().filter((report: any) => Number(report.channel_id) === Number(channel.id));
    const memberRows = memberUuids.map((memberUuid: string) => {
        const user = usersByUuid.get(memberUuid);
        const lastRead = getChannelLastReadMessageId(channel.id, memberUuid);
        return `
<tr>
  <td>${esc(user?.username ?? memberUuid)}</td>
  <td>${CONNECTED_USERS.has(memberUuid) ? '<span class="badge green">Online</span>' : '<span class="badge ice">Offline</span>'}</td>
  <td>${getChannelMuted(channel.id, memberUuid) ? '<span class="badge orange">Muted</span>' : "—"}</td>
  <td>${lastRead ?? "—"}</td>
  <td>${getUnreadMessageCount(channel.id, memberUuid, lastRead)}</td>
</tr>`;
    }).join("\n");
    const reportRows = reports.map((report: any) => `
<tr>
  <td><a class="link-action" href="/admin/moderation/reports/${esc(report.id)}">#${esc(report.id)}</a></td>
  <td>${esc(report.reason)}</td>
  <td>${esc(report.status)}</td>
  <td>${formatAdminDate(report.created_at)}</td>
</tr>`).join("\n");
    const rows = messages.map((message: any) => `
<tr>
  <td>${formatAdminDate(message.timestamp)}</td>
  <td>${message.sender_uuid === SERVER_UUID ? "<i>Server</i>" : esc(getUserDisplayName(usersByUuid, message.sender_uuid))}</td>
  <td><pre>${esc(message.content)}</pre></td>
  <td>
    <form method="POST" action="/admin/messages/delete">
      <input type="hidden" name="message_id" value="${esc(message.id)}">
      <input type="hidden" name="channel_id" value="${esc(channel.id)}">
      <input type="hidden" name="redirect_to" value="/admin/channels/${esc(channel.id)}">
      <button class="ghost warn" type="submit">Delete</button>
    </form>
  </td>
</tr>`).join("\n");

    const content = `
<section class="content-grid sidebar-detail">
  <div class="side-stack">
    <article class="block">
      <div class="block-header">
        <h3>Channel Messages</h3>
        <span>${messages.length} loaded of ${totalMessages}</span>
      </div>
      <div class="block-body">
        <a class="link-action" href="${channel.type === "DIRECT_MESSAGE" || channel.type === "GROUP" ? "/admin/messages" : "/admin"}">&larr; Back</a>
      </div>
      <div class="table-shell">
        <table>
          <thead><tr><th>Time</th><th>Sender</th><th>Content</th><th></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="4" class="empty-state">No messages.</td></tr>'}</tbody>
        </table>
      </div>
    </article>
  </div>

  <div class="side-stack">
    <article class="block">
      <div class="block-header">
        <h3>Channel Summary</h3>
      </div>
      <div class="block-body">
        <div class="detail-grid">
          <article class="detail-cell"><span>Owner</span><strong>${esc(getUserDisplayName(usersByUuid, channel.owner_uuid))}</strong></article>
          <article class="detail-cell"><span>Created</span><strong>${esc(formatAdminDate(channel.created_at))}</strong></article>
          <article class="detail-cell"><span>Members</span><strong>${memberUuids.length}</strong></article>
          <article class="detail-cell"><span>Reports</span><strong>${reports.length}</strong></article>
        </div>
      </div>
    </article>

    <article class="block">
      <div class="block-header">
        <h3>Members</h3>
      </div>
      <div class="table-shell">
        <table>
          <thead><tr><th>User</th><th>Status</th><th>Muted</th><th>Last Read</th><th>Unread</th></tr></thead>
          <tbody>${memberRows || '<tr><td colspan="5" class="empty-state">No members.</td></tr>'}</tbody>
        </table>
      </div>
    </article>

    <article class="block">
      <div class="block-header">
        <h3>Related Reports</h3>
      </div>
      <div class="table-shell">
        <table>
          <thead><tr><th>ID</th><th>Reason</th><th>Status</th><th>Created</th></tr></thead>
          <tbody>${reportRows || '<tr><td colspan="4" class="empty-state">No reports for this channel.</td></tr>'}</tbody>
        </table>
      </div>
    </article>
  </div>
</section>`;

    return renderLayout({
        title: `Channel: ${channel.name}`,
        active: channel.type === "DIRECT_MESSAGE" || channel.type === "GROUP" ? "/admin/messages" : "/admin",
        heading: `[${channel.type}] ${channel.name}`,
        subheading: `Channel id ${channel.id}`,
        metrics: [
            { label: "Connected", value: CONNECTED_USERS.size },
            { label: "Members", value: memberUuids.length },
            { label: "Messages", value: totalMessages },
            { label: "Reports", value: reports.length },
        ],
        content,
    });
}

// ─── Cosmetics page ───────────────────────────────────────────────────────────

const ASSETS_PLACEHOLDER = JSON.stringify({
    "texture.png": { "a": "http://127.0.0.1:8080/static/texture.png", "b": "hash" },
    "geometry.steve.json": { "a": "http://127.0.0.1:8080/static/cape.json", "b": "hash" }
}, null, 2);

function cosmeticsPage(cosmetics: any[], flash?: string, flashErr?: string): string {
    const rows = cosmetics.map((cosmetic: any) => {
        const name = cosmetic.c?.en_US || cosmetic.c?.en_us || cosmetic.a;
        const price = typeof cosmetic.o === "number" && cosmetic.o > 0
            ? `<span class="badge badge-paid">${cosmetic.o} coins</span>`
            : `<span class="badge badge-free">Free</span>`;
        const assetCount = cosmetic.q ? Object.keys(cosmetic.q).length : 0;
        return `
<tr>
  <td><code>${esc(cosmetic.a)}</code></td>
  <td>${esc(cosmetic.b)}</td>
  <td>${esc(name)}</td>
  <td>${price}</td>
  <td>${esc(cosmetic.p ?? "—")}</td>
  <td>${assetCount}</td>
  <td>
    <form method="POST" action="/admin/cosmetics/delete" onsubmit="return confirm('Delete ${esc(cosmetic.a)}?')">
      <input type="hidden" name="id" value="${esc(cosmetic.a)}">
      <button class="ghost warn" type="submit">Delete</button>
    </form>
  </td>
</tr>`;
    }).join("\n");

    const typeOptions = COSMETIC_TYPES.map((type) => `<option value="${type}">${type}</option>`).join("");
    const tierOptions = COSMETIC_TIERS.map((tier) => `<option value="${tier}">${tier}</option>`).join("");
    const paidCount = cosmetics.filter((cosmetic: any) => Number(cosmetic.o) > 0).length;
    const assetPresets = {
        CAPE: {
            "texture.png": { "a": "http://127.0.0.1:8080/static/texture.png", "b": "hash" },
            "geometry.steve.json": { "a": "http://127.0.0.1:8080/static/cape.json", "b": "hash" }
        },
        EMOTE: {
            "geometry.steve.json": { "a": "http://127.0.0.1:8080/static/emote.json", "b": "hash" },
            "animations.json": { "a": "http://127.0.0.1:8080/static/emote.json", "b": "hash" }
        },
        PARTICLE: {
            "texture.png": { "a": "http://127.0.0.1:8080/static/texture.png", "b": "hash" },
            "settings.json": { "a": "http://127.0.0.1:8080/static/settings.json", "b": "hash" }
        }
    };

    const content = `
<section class="content-grid sidebar-detail">
  <article class="block">
    <div class="block-header">
      <h3>Catalog</h3>
      <input id="cosm-search" type="text" placeholder="Search by id, type, or name…" autocomplete="off" style="width: 15rem;">
    </div>
    <div class="table-shell is-scrollable">
      <table id="cosm-table">
        <thead><tr><th>ID</th><th>Type</th><th>Name</th><th>Price</th><th>Tier</th><th>Assets</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7" class="empty-state">No cosmetics in database.</td></tr>'}</tbody>
      </table>
    </div>
  </article>

  <div class="side-stack">
    <article class="block">
      <div class="block-header">
        <h3>Add Cosmetic</h3>
      </div>
      <form class="block-form" method="POST" action="/admin/cosmetics">
        <label>
          <span class="field-label">ID</span>
          <input name="id" type="text" placeholder="e.g. MY_COOL_CAPE" required>
        </label>
        <div class="split-fields">
          <label>
            <span class="field-label">Type</span>
            <select name="type">${typeOptions}</select>
          </label>
          <label>
            <span class="field-label">Tier</span>
            <select name="tier">${tierOptions}</select>
          </label>
        </div>
        <label>
          <span class="field-label">Display Name</span>
          <input name="name" type="text" placeholder="e.g. Cool Cape" required>
        </label>
        <label>
          <span class="field-label">Price (coins)</span>
          <input name="price_coins" type="number" value="0" min="0">
        </label>
        <label>
          <span class="field-label">Assets JSON</span>
          <textarea name="assets_json" id="assets-json-input" rows="8">${esc(ASSETS_PLACEHOLDER)}</textarea>
        </label>
        <div class="inline-actions">
          <select id="assets-preset">
            <option value="CAPE">Cape / model</option>
            <option value="EMOTE">Emote / animation</option>
            <option value="PARTICLE">Particle / settings</option>
          </select>
          <button class="ghost" id="assets-apply-preset" type="button">Use Assets Preset</button>
        </div>
        <button type="submit">Add Cosmetic</button>
      </form>
    </article>

    <article class="block">
      <div class="block-header">
        <h3>Asset Keys</h3>
      </div>
      <div class="block-form">
        <div class="asset-list">
          <div class="asset-chip">
            <strong>Expected asset keys</strong>
            <code>texture.png</code>
            <code>geometry.steve.json</code>
            <code>settings.json</code>
            <code>variants/name/texture.png</code>
          </div>
          <div class="asset-chip">
            <strong>Tip</strong>
            <code>Click any row and use the browser text selection or inspect the stored JSON in your DB tools if you need to verify exact payloads.</code>
          </div>
        </div>
      </div>
    </article>
  </div>
</section>

<script>
const input = document.getElementById('cosm-search');
const rows = Array.from(document.querySelectorAll('#cosm-table tbody tr'));
const assetPresetInput = document.getElementById('assets-preset');
const assetTextarea = document.getElementById('assets-json-input');
const assetPresetButton = document.getElementById('assets-apply-preset');
const assetPresets = ${scriptJson(assetPresets)};
if (input) {
  input.addEventListener('input', function() {
    const query = this.value.toLowerCase();
    rows.forEach((row) => {
      row.style.display = !query || row.textContent.toLowerCase().includes(query) ? '' : 'none';
    });
  });
}
assetPresetButton?.addEventListener('click', function() {
  if (!assetPresetInput || !assetTextarea) return;
  const preset = assetPresets[assetPresetInput.value];
  if (!preset) return;
  assetTextarea.value = JSON.stringify(preset, null, 2);
});
</script>`;

    return renderLayout({
        title: "EssentialWS Admin – Cosmetics",
        active: "/admin/cosmetics",
        heading: "Cosmetics",
        subheading: "",
        flash,
        flashErr,
        metrics: [
            { label: "Connected", value: CONNECTED_USERS.size },
            { label: "Catalog", value: cosmetics.length },
            { label: "Paid", value: paidCount },
            { label: "Types", value: new Set(cosmetics.map((cosmetic: any) => cosmetic.b)).size },
        ],
        content,
    });
}

// ─── Featured page helpers ────────────────────────────────────────────────────

const FEATURED_PATH = join(process.cwd(), "static", "featured.json");
const FEATURED_COLUMNS = 5;

type FeaturedItem =
    | { type: "COSMETIC"; cosmetic: string; settings: any[]; width?: number; height?: number }
    | { type: "BUNDLE"; bundle: string; width?: number; height?: number }
    | { type: "EMPTY"; width: number; height?: number };

type FeaturedJson = {
    metadata_revision: number;
    id: string;
    pages: Record<string, { rows: FeaturedItem[][]; dividers?: Record<string, any[]> }>;
};

function readFeaturedJson(): FeaturedJson {
    if (existsSync(FEATURED_PATH)) {
        try {
            return JSON.parse(readFileSync(FEATURED_PATH, "utf8"));
        } catch {}
    }
    return { metadata_revision: 1, id: "DEFAULT", pages: { [FEATURED_COLUMNS]: { rows: [] } } };
}

function writeFeaturedJson(data: FeaturedJson) {
    data.metadata_revision = (data.metadata_revision ?? 0) + 1;
    writeFileSync(FEATURED_PATH, JSON.stringify(data));
    broadcastFeaturedUpdate();
}

function normalizeFeaturedJson(input: any): FeaturedJson {
    const rowsInput = input?.pages?.[FEATURED_COLUMNS]?.rows;
    const dividersInput = input?.pages?.[FEATURED_COLUMNS]?.dividers;
    const rows: FeaturedItem[][] = Array.isArray(rowsInput) ? rowsInput.map((row: any) =>
        Array.isArray(row) ? row
            .filter((item: any) => item && (item.type === "COSMETIC" || item.type === "BUNDLE" || item.type === "EMPTY"))
            .map((item: any) => {
                if (item.type === "BUNDLE") {
                    return {
                        type: "BUNDLE" as const,
                        bundle: String(item.bundle ?? "").trim(),
                        ...(item.width ? { width: Math.max(1, Math.min(FEATURED_COLUMNS, Number(item.width))) } : {}),
                    };
                }
                if (item.type === "EMPTY") {
                    return {
                        type: "EMPTY" as const,
                        width: Math.max(1, Math.min(FEATURED_COLUMNS, Number(item.width ?? 1))),
                    };
                }
                return {
                    type: "COSMETIC" as const,
                    cosmetic: String(item.cosmetic ?? "").trim(),
                    settings: Array.isArray(item.settings) ? item.settings : [],
                    ...(item.width ? { width: Math.max(1, Math.min(FEATURED_COLUMNS, Number(item.width))) } : {}),
                };
            })
            .filter((item: any) => (item.type === "BUNDLE" ? item.bundle : item.type === "EMPTY" ? true : item.cosmetic))
        : []
    ).filter((row: any[]) => row.length > 0) : [];

    const dividers = typeof dividersInput === "object" && dividersInput !== null && !Array.isArray(dividersInput)
        ? Object.fromEntries(Object.entries(dividersInput)
            .map(([key, value]) => [String(Number(key)), Array.isArray(value) ? value.map((entry) => String(entry)) : []])
            .filter(([, value]) => value.length > 0))
        : {};

    return {
        metadata_revision: Number(input?.metadata_revision ?? 1),
        id: String(input?.id ?? "DEFAULT"),
        pages: {
            [FEATURED_COLUMNS]: {
                rows,
                ...(Object.keys(dividers).length > 0 ? { dividers } : {}),
            },
        },
    };
}

function getFeaturedRows(data: FeaturedJson): FeaturedItem[][] {
    return data.pages[FEATURED_COLUMNS]?.rows ?? [];
}

function setFeaturedRows(data: FeaturedJson, rows: FeaturedItem[][]) {
    if (!data.pages[FEATURED_COLUMNS]) data.pages[FEATURED_COLUMNS] = { rows: [] };
    data.pages[FEATURED_COLUMNS].rows = rows;
}

function broadcastFeaturedUpdate() {
    const mediaBaseUrl = getMediaBaseUrl();
    const checksum = existsSync(FEATURED_PATH) ? calculateFileChecksum(FEATURED_PATH) : "default-featured-page";
    const config = { a: `${mediaBaseUrl}/featured.json`, b: checksum };
    for (const ws of CONNECTED_USERS.values()) {
        sendPacket(ws, "wardrobe.ServerWardrobeSettingsPacket", {
            outfits_limit: 10,
            skins_limit: 10,
            gifting_coin_spend_requirement: 0,
            fallback_featured_page_config: config,
            current_featured_page_config: null,
            you_need_minimum_amount: 0,
        });
    }
}

// ─── Featured page UI ─────────────────────────────────────────────────────────

function featuredPage(cosmetics: any[], bundles: any[], flash?: string, flashErr?: string): string {
    const data = readFeaturedJson();
    const rows = getFeaturedRows(data);
    const dividers: Record<string, string[]> = (data.pages[FEATURED_COLUMNS] as any)?.dividers ?? {};
    const cosmeticChoices = cosmetics
        .filter((c: any) => c.b !== "ICON")
        .sort((a: any, b: any) => String(a.b).localeCompare(String(b.b)) || String(a.a).localeCompare(String(b.a)))
        .map((c: any) => ({ id: c.a, type: c.b, name: c.c?.en_US || c.c?.en_us || c.a }));
    const bundleChoices = bundles.map((bundle: any) => ({ id: bundle.id, name: bundle.name }));

    const content = `
<section class="content-grid sidebar-detail">
  <article class="block">
    <div class="block-header">
      <h3>Featured</h3>
    </div>
    <div id="featured-draft-preview" class="featured-stack"></div>
  </article>

  <article class="block">
    <div class="block-header">
      <h3>Edit</h3>
    </div>
    <div class="block-form">
      <div class="inline-actions">
        <button id="featured-randomize" class="ghost" type="button">Randomize Draft</button>
        <button id="featured-clear" class="ghost warn" type="button">Clear Draft</button>
      </div>
      <label>
        <span class="field-label">Section label</span>
        <input id="featured-label-input" type="text" placeholder="e.g. Fresh This Week">
      </label>
      <label>
        <span class="field-label">Cosmetic as new row</span>
        <select id="featured-cosmetic-input">${cosmeticChoices.map((item) => `<option value="${esc(item.id)}">[${esc(item.type)}] ${esc(item.name)}</option>`).join("")}</select>
      </label>
      <div class="split-fields">
        <label>
          <span class="field-label">Width</span>
          <input id="featured-width-input" type="number" value="1" min="1" max="${FEATURED_COLUMNS}">
        </label>
        <label>
          <span class="field-label">Action</span>
          <button id="featured-add-cosmetic-row" type="button">Add Cosmetic Row</button>
        </label>
      </div>
      ${bundleChoices.length > 0 ? `
      <label>
        <span class="field-label">Bundle as new row</span>
        <select id="featured-bundle-input">${bundleChoices.map((item) => `<option value="${esc(item.id)}">${esc(item.name)} (${esc(item.id)})</option>`).join("")}</select>
      </label>
      <button id="featured-add-bundle-row" type="button">Add Bundle Row</button>` : `<div class="helper-copy"><a class="link-action" href="/admin/bundles">Create bundles</a> to include them here.</div>`}
      <form method="POST" action="/admin/featured/save" class="block-form" style="padding:0;">
        <textarea id="featured-draft-input" name="draft_json" rows="1" hidden>${esc(JSON.stringify(normalizeFeaturedJson(data), null, 2))}</textarea>
        <button type="submit">Save Featured Draft</button>
      </form>
    </div>
  </article>
</section>

<script id="featured-editor-data" type="application/json">${scriptJson({
        current: normalizeFeaturedJson(data),
        cosmetics: cosmeticChoices,
        bundles: bundleChoices,
        columns: FEATURED_COLUMNS,
    })}</script>
<script>
(function() {
  const raw = document.getElementById('featured-editor-data');
  const preview = document.getElementById('featured-draft-preview');
  const draftInput = document.getElementById('featured-draft-input');
  const labelInput = document.getElementById('featured-label-input');
  const cosmeticInput = document.getElementById('featured-cosmetic-input');
  const bundleInput = document.getElementById('featured-bundle-input');
  const widthInput = document.getElementById('featured-width-input');
  const addCosmeticRow = document.getElementById('featured-add-cosmetic-row');
  const addBundleRow = document.getElementById('featured-add-bundle-row');
  const randomizeButton = document.getElementById('featured-randomize');
  const clearButton = document.getElementById('featured-clear');
  const editor = raw ? JSON.parse(raw.textContent || '{}') : { current: { pages: { '5': { rows: [] } } }, cosmetics: [], bundles: [], columns: 5 };

  function parseDraft() {
    try {
      const parsed = JSON.parse(draftInput.value || '{}');
      if (!parsed.pages) throw new Error();
      return parsed;
    } catch {
      return null;
    }
  }

  function getRows(draft) {
    return draft?.pages?.[String(editor.columns)]?.rows || draft?.pages?.[editor.columns]?.rows || [];
  }

  function getDividers(draft) {
    return draft?.pages?.[String(editor.columns)]?.dividers || draft?.pages?.[editor.columns]?.dividers || {};
  }

  function writeDraft(draft) {
    draftInput.value = JSON.stringify(draft, null, 2);
    renderDraft();
  }

  function renderDraft() {
    const draft = parseDraft();
    if (!draft) {
      preview.innerHTML = '<div class="empty-state">Draft JSON is invalid. Fix the JSON before saving.</div>';
      return;
    }

    const rows = getRows(draft);
    const dividers = getDividers(draft);
    if (!rows.length) {
      preview.innerHTML = '<div class="empty-state">No rows in the current draft.</div>';
      return;
    }

    preview.innerHTML = rows.map((row, rowIndex) => {
      const label = Array.isArray(dividers[String(rowIndex)]) ? dividers[String(rowIndex)][0] : '';
      const items = Array.isArray(row) ? row.map((item, itemIndex) => {
        const width = Number(item.width || (item.type === 'BUNDLE' ? 2 : 1));
        const text = item.type === 'BUNDLE' ? item.bundle : item.type === 'EMPTY' ? 'EMPTY' : item.cosmetic;
        return '<article class="featured-card' + (width > 1 ? ' wide' : '') + '"><span>' + item.type + '</span><strong>' + text + '</strong><small>width ' + width + '</small><button class="ghost warn" type="button" data-action="remove-item" data-row-index="' + rowIndex + '" data-item-index="' + itemIndex + '">Remove</button></article>';
      }).join('') : '';
      const bundleControls = editor.bundles.length
        ? '<div class="inline-form">' +
            '<label style="flex:1;min-width:220px;"><span class="field-label">Add bundle</span><select data-role="row-bundle" data-row-index="' + rowIndex + '">' + editor.bundles.map((item) => '<option value="' + item.id + '">' + item.name + ' (' + item.id + ')</option>').join('') + '</select></label>' +
            '<label style="width:88px;"><span class="field-label">Width</span><input type="number" data-role="row-bundle-width" data-row-index="' + rowIndex + '" value="2" min="1" max="' + editor.columns + '"></label>' +
            '<button type="button" data-action="add-item-bundle" data-row-index="' + rowIndex + '">Add Bundle</button>' +
          '</div>'
        : '';
      return '<section class="featured-row">' +
        '<div class="featured-row-toolbar">' +
          '<label style="flex:1;min-width:220px;">' +
            '<span class="field-label">Section label</span>' +
            '<input type="text" data-role="row-label" data-row-index="' + rowIndex + '" value="' + label.replace(/"/g, '&quot;') + '" placeholder="Row label">' +
          '</label>' +
          '<button class="ghost warn" type="button" data-action="remove-row" data-row-index="' + rowIndex + '">Remove Row</button>' +
        '</div>' +
        '<div class="featured-items">' + items + '</div>' +
        '<div class="featured-controls">' +
          '<div class="inline-form">' +
            '<label style="flex:1;min-width:220px;"><span class="field-label">Add cosmetic</span><select data-role="row-cosmetic" data-row-index="' + rowIndex + '">' + editor.cosmetics.map((item) => '<option value="' + item.id + '">[' + item.type + '] ' + item.name + '</option>').join('') + '</select></label>' +
            '<label style="width:88px;"><span class="field-label">Width</span><input type="number" data-role="row-width" data-row-index="' + rowIndex + '" value="1" min="1" max="' + editor.columns + '"></label>' +
            '<button type="button" data-action="add-item-cosmetic" data-row-index="' + rowIndex + '">Add Cosmetic</button>' +
          '</div>' +
          bundleControls +
        '</div>' +
      '</section>';
    }).join('');
  }

  function ensurePage(draft) {
    if (!draft.pages) draft.pages = {};
    if (!draft.pages[String(editor.columns)] && !draft.pages[editor.columns]) draft.pages[String(editor.columns)] = { rows: [] };
    return draft.pages[String(editor.columns)] || draft.pages[editor.columns];
  }

  function mutateDraft(mutator) {
    const draft = parseDraft();
    if (!draft) return;
    const page = ensurePage(draft);
    mutator(draft, page);
    writeDraft(draft);
  }

  addCosmeticRow?.addEventListener('click', function() {
    mutateDraft((draft, page) => {
      const rows = Array.isArray(page.rows) ? page.rows : [];
      const width = Math.max(1, Math.min(editor.columns, Number(widthInput.value || 1)));
      rows.push([{ type: 'COSMETIC', cosmetic: cosmeticInput.value, settings: [], ...(width > 1 ? { width } : {}) }]);
      if (labelInput.value.trim()) {
        if (!page.dividers) page.dividers = {};
        page.dividers[String(rows.length - 1)] = [labelInput.value.trim()];
      }
      page.rows = rows;
    });
  });

  addBundleRow?.addEventListener('click', function() {
    mutateDraft((draft, page) => {
      if (!bundleInput) return;
      const rows = Array.isArray(page.rows) ? page.rows : [];
      const width = Math.max(1, Math.min(editor.columns, Number(widthInput.value || 2)));
      rows.push([{ type: 'BUNDLE', bundle: bundleInput.value, ...(width > 1 ? { width } : {}) }]);
      if (labelInput.value.trim()) {
        if (!page.dividers) page.dividers = {};
        page.dividers[String(rows.length - 1)] = [labelInput.value.trim()];
      }
      page.rows = rows;
    });
  });

  randomizeButton?.addEventListener('click', function() {
    const cosmetics = [...editor.cosmetics];
    for (let i = cosmetics.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [cosmetics[i], cosmetics[j]] = [cosmetics[j], cosmetics[i]];
    }
    const rows = [];
    for (let i = 0; i < Math.min(cosmetics.length, 25); i += editor.columns) {
      rows.push(cosmetics.slice(i, i + editor.columns).map((item) => ({ type: 'COSMETIC', cosmetic: item.id, settings: [] })));
    }
    writeDraft({ metadata_revision: 1, id: editor.current.id || 'DEFAULT', pages: { [String(editor.columns)]: { rows } } });
  });

  clearButton?.addEventListener('click', function() {
    writeDraft({ metadata_revision: 1, id: editor.current.id || 'DEFAULT', pages: { [String(editor.columns)]: { rows: [] } } });
  });

  preview?.addEventListener('click', function(event) {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const rowIndex = Number(button.getAttribute('data-row-index'));
    const itemIndex = Number(button.getAttribute('data-item-index'));

    if (button.getAttribute('data-action') === 'remove-row') {
      mutateDraft((draft, page) => {
        page.rows.splice(rowIndex, 1);
        if (page.dividers) {
          const shifted = {};
          Object.entries(page.dividers).forEach(([key, value]) => {
            const index = Number(key);
            if (index < rowIndex) shifted[key] = value;
            else if (index > rowIndex) shifted[String(index - 1)] = value;
          });
          page.dividers = shifted;
        }
      });
    }

    if (button.getAttribute('data-action') === 'remove-item') {
      mutateDraft((draft, page) => {
        if (!Array.isArray(page.rows[rowIndex])) return;
        page.rows[rowIndex].splice(itemIndex, 1);
        if (page.rows[rowIndex].length === 0) {
          page.rows.splice(rowIndex, 1);
        }
      });
    }

    if (button.getAttribute('data-action') === 'add-item-cosmetic') {
      mutateDraft((draft, page) => {
        const select = preview.querySelector('[data-role="row-cosmetic"][data-row-index="' + rowIndex + '"]');
        const widthField = preview.querySelector('[data-role="row-width"][data-row-index="' + rowIndex + '"]');
        const width = Math.max(1, Math.min(editor.columns, Number(widthField?.value || 1)));
        page.rows[rowIndex].push({ type: 'COSMETIC', cosmetic: select.value, settings: [], ...(width > 1 ? { width } : {}) });
      });
    }

    if (button.getAttribute('data-action') === 'add-item-bundle') {
      mutateDraft((draft, page) => {
        const select = preview.querySelector('[data-role="row-bundle"][data-row-index="' + rowIndex + '"]');
        const widthField = preview.querySelector('[data-role="row-bundle-width"][data-row-index="' + rowIndex + '"]');
        const width = Math.max(1, Math.min(editor.columns, Number(widthField?.value || 2)));
        page.rows[rowIndex].push({ type: 'BUNDLE', bundle: select.value, ...(width > 1 ? { width } : {}) });
      });
    }
  });

  preview?.addEventListener('input', function(event) {
    const input = event.target.closest('[data-role="row-label"]');
    if (!input) return;
    const rowIndex = Number(input.getAttribute('data-row-index'));
    mutateDraft((draft, page) => {
      if (!page.dividers) page.dividers = {};
      if (input.value.trim()) page.dividers[String(rowIndex)] = [input.value.trim()];
      else delete page.dividers[String(rowIndex)];
    });
  });

  draftInput?.addEventListener('input', renderDraft);
  renderDraft();
})();
</script>`;

    return renderLayout({
        title: "EssentialWS Admin – Featured",
        active: "/admin/featured",
        heading: "Featured",
        subheading: "",
        flash,
        flashErr,
        metrics: [
            { label: "Connected", value: CONNECTED_USERS.size },
            { label: "Rows", value: rows.length },
            { label: "Dividers", value: Object.keys(dividers).length },
            { label: "Bundles", value: bundles.length },
        ],
        content,
    });
}

// ─── Bundle management UI ────────────────────────────────────────────────────

const COSMETIC_SLOTS = [
    "CAPE", "WINGS", "FULL_BODY", "TOP", "SHOULDERS", "SHOES", "PET",
    "EFFECT", "PANTS", "HEAD", "HAT", "FACE", "EARS", "BACK", "ARMS",
    "EMOTE", "ACCESSORY",
];

const BUNDLE_TIERS = ["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"];

async function fetchBundleSkin(username: string): Promise<{ hash: string; model: string; name: string } | null> {
    try {
        const profileRes = await fetch(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(username)}`);
        if (!profileRes.ok) return null;
        const profile: any = await profileRes.json();

        const sessionRes = await fetch(`https://sessionserver.mojang.com/session/minecraft/profile/${profile.id}`);
        if (!sessionRes.ok) return null;
        const session: any = await sessionRes.json();

        const texturesProp = session.properties?.find((p: any) => p.name === "textures")?.value;
        if (!texturesProp) return null;

        const decoded = JSON.parse(Buffer.from(texturesProp, "base64").toString());
        const skinUrl: string = decoded.textures?.SKIN?.url;
        const skinModel: string = decoded.textures?.SKIN?.metadata?.model ?? "classic";
        if (!skinUrl) return null;

        // Extract the Mojang texture hash from the URL
        const match = /\/texture\/([a-f0-9]+)$/i.exec(skinUrl);
        if (!match) return null;

        return { hash: match[1], model: skinModel.toUpperCase(), name: username };
    } catch {
        return null;
    }
}

function bundlesPage(cosmetics: any[], bundles: any[], flash?: string, flashErr?: string): string {
    const cosmeticsBySlot = cosmetics.filter((c: any) => c.b !== "ICON");
    const bundleJsonPresets = {
        STARTER: {
            id: "STARTER_BUNDLE",
            name: "Starter Bundle",
            skin: null,
            tier: "COMMON",
            discount: 0,
            rotate_on_preview: true,
            cosmetics: {},
            settings: {},
        },
        FEATURED: {
            id: "FEATURED_SHOWCASE",
            name: "Featured Showcase",
            skin: { hash: "replace-me", model: "CLASSIC", name: "PlayerSkin" },
            tier: "EPIC",
            discount: 15,
            rotate_on_preview: true,
            cosmetics: {
                CAPE: "EXAMPLE_CAPE",
                WINGS: "EXAMPLE_WINGS",
            },
            settings: {},
        },
        LIMITED: {
            id: "LIMITED_DROP",
            name: "Limited Drop",
            skin: null,
            tier: "LEGENDARY",
            discount: 25,
            rotate_on_preview: false,
            cosmetics: {
                HAT: "EXAMPLE_HAT",
                BACK: "EXAMPLE_BACK",
                ACCESSORY: "EXAMPLE_ACCESSORY",
            },
            settings: {},
        },
    };

    const bundleRows = bundles.map((b: any) => {
        const cosmeticCount = Object.keys(b.cosmetics ?? {}).length;
        const skinLabel = b.skin ? `${esc(b.skin.name ?? b.skin.hash.slice(0, 8))} (${esc(b.skin.model)})` : "—";
        return `
<tr>
  <td style="word-break:break-all;">${esc(b.id)}</td>
  <td>${esc(b.name)}</td>
  <td>${esc(b.tier)}</td>
  <td>${b.discount > 0 ? `${b.discount}%` : "—"}</td>
  <td>${skinLabel}</td>
  <td>${cosmeticCount}</td>
  <td>
    <button class="ghost" type="button" data-load-bundle="${esc(b.id)}">Load JSON</button>
    <form method="POST" action="/admin/bundles/delete" onsubmit="return confirm('Delete bundle ${esc(b.id)}?')">
      <input type="hidden" name="id" value="${esc(b.id)}">
      <button type="submit">Delete</button>
    </form>
  </td>
</tr>`;
    }).join("\n");

    const tierOptions = BUNDLE_TIERS.map(t => `<option value="${t}">${t}</option>`).join("");

    // Build a cosmeticOptions per slot grouped by type
    const cosmeticOptAll = cosmeticsBySlot
        .sort((a: any, b: any) => String(a.b).localeCompare(String(b.b)))
        .map((c: any) => {
            const name = c.c?.en_US || c.c?.en_us || c.a;
            return `<option value="${esc(c.a)}">[${esc(c.b)}] ${esc(name)}</option>`;
        }).join("\n");

    const slotOptions = COSMETIC_SLOTS.map(s => `<option value="${s}">${s}</option>`).join("");

    const content = `
<section class="content-grid sidebar-detail">
  <article class="block">
    <div class="block-header">
      <h3>Bundle Library</h3>
      <span>${bundles.length} live bundles</span>
    </div>
    <div class="table-shell">
      <table>
        <thead><tr><th>ID</th><th>Name</th><th>Tier</th><th>Discount</th><th>Skin</th><th>Cosmetics</th><th></th></tr></thead>
        <tbody>${bundleRows || '<tr><td colspan="7" class="empty-state">No bundles yet.</td></tr>'}</tbody>
      </table>
    </div>
  </article>

  <article class="block">
    <div class="block-header">
      <h3>Create Bundle</h3>
    </div>
    <form class="block-form" method="POST" action="/admin/bundles">
      <label>
        <span class="field-label">ID</span>
        <input name="id" type="text" placeholder="e.g. HONEY_BEA_BUNDLE" required>
      </label>
      <label>
        <span class="field-label">Name</span>
        <input name="name" type="text" placeholder="e.g. Miss. Honey Bea Bundle" required>
      </label>
      <div class="split-fields">
        <label>
          <span class="field-label">Tier</span>
          <select name="tier">${tierOptions}</select>
        </label>
        <label>
          <span class="field-label">Discount (%)</span>
          <input name="discount" type="number" value="0" min="0" max="100">
        </label>
      </div>
      <label class="button-strip" style="justify-content:flex-start;">
        <input type="checkbox" name="rotate_on_preview" value="1" checked style="width:auto;">
        <span>Rotate on preview</span>
      </label>
      <label>
        <span class="field-label">Skin username</span>
        <input name="skin_username" type="text" placeholder="e.g. Notch">
      </label>
      <div class="helper-copy">Fetched from Mojang on save. Leave blank for no skin.</div>
      <div class="block" style="background:rgba(var(--surface-2),0.35);">
        <div class="block-header">
          <h3>Cosmetics</h3>
          <button class="ghost" type="button" onclick="addCosmeticRow()">Add Cosmetic</button>
        </div>
        <div class="block-body">
          <div id="cosm-list" class="side-stack"></div>
        </div>
      </div>
      <button type="submit">Create Bundle</button>
    </form>
  </article>

  <article class="block" style="grid-column: 1 / -1;">
    <div class="block-header">
      <h3>Bundle JSON Studio</h3>
    </div>
    <div class="block-form">
      <div class="inline-actions">
        <button id="bundle-copy-json" class="ghost" type="button">Copy Current JSON</button>
        <span class="helper-copy">Load a bundle from the table or paste your own JSON below.</span>
      </div>
      <div class="inline-actions">
        <select id="bundle-json-preset">
          <option value="STARTER">Starter shell</option>
          <option value="FEATURED">Featured showcase</option>
          <option value="LIMITED">Limited drop</option>
        </select>
        <button id="bundle-apply-preset" class="ghost" type="button">Use JSON Preset</button>
      </div>
      <form method="POST" action="/admin/bundles/json" class="block-form" style="padding:0;">
        <label>
          <span class="field-label">Bundle JSON</span>
          <textarea id="bundle-json-input" name="bundle_json" rows="16">${esc(JSON.stringify(bundles[0] ?? {
            id: "EXAMPLE_BUNDLE",
            name: "Example Bundle",
            skin: null,
            tier: "EPIC",
            discount: 0,
            rotate_on_preview: true,
            cosmetics: {},
            settings: {},
          }, null, 2))}</textarea>
        </label>
        <button type="submit">Save Bundle JSON</button>
      </form>
    </div>
  </article>
</section>

<script id="bundle-editor-data" type="application/json">${scriptJson(Object.fromEntries(bundles.map((bundle: any) => [bundle.id, bundle])))}</script>
<script>
function addCosmeticRow() {
  const list = document.getElementById('cosm-list');
  const div = document.createElement('div');
  div.className = 'slot-row';
  div.style.gridTemplateColumns = 'minmax(0, 1fr) minmax(0, 1fr) auto';
  div.innerHTML = \`
    <select name="cosm_slot[]"><option value="">-- slot --</option>${slotOptions.replace(/`/g, "\\`")}</select>
    <select name="cosm_id[]"><option value="">-- cosmetic --</option>${cosmeticOptAll.replace(/`/g, "\\`")}</select>
    <button class="ghost warn" type="button" onclick="this.parentElement.remove()">Remove</button>
  \`;
  list.appendChild(div);
}

addCosmeticRow();

(function() {
  const raw = document.getElementById('bundle-editor-data');
  const bundles = raw ? JSON.parse(raw.textContent || '{}') : {};
  const jsonInput = document.getElementById('bundle-json-input');
  const copyButton = document.getElementById('bundle-copy-json');
  const presetInput = document.getElementById('bundle-json-preset');
  const presetButton = document.getElementById('bundle-apply-preset');
  const presets = ${scriptJson(bundleJsonPresets)};

  document.querySelectorAll('[data-load-bundle]').forEach((button) => {
    button.addEventListener('click', function() {
      const id = this.getAttribute('data-load-bundle');
      if (!id || !bundles[id] || !jsonInput) return;
      jsonInput.value = JSON.stringify(bundles[id], null, 2);
      jsonInput.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  });

  copyButton?.addEventListener('click', async function() {
    if (!jsonInput) return;
    try {
      await navigator.clipboard.writeText(jsonInput.value);
      copyButton.textContent = 'Copied';
      setTimeout(() => copyButton.textContent = 'Copy Current JSON', 1200);
    } catch {}
  });

  presetButton?.addEventListener('click', function() {
    if (!jsonInput || !presetInput) return;
    const preset = presets[presetInput.value];
    if (!preset) return;
    jsonInput.value = JSON.stringify(preset, null, 2);
  });
})();
</script>`;

    return renderLayout({
        title: "EssentialWS Admin – Bundles",
        active: "/admin/bundles",
        heading: "Bundles",
        subheading: "",
        flash,
        flashErr,
        metrics: [
            { label: "Connected", value: CONNECTED_USERS.size },
            { label: "Bundles", value: bundles.length },
            { label: "Cosmetics", value: cosmeticsBySlot.length },
            { label: "Slots", value: COSMETIC_SLOTS.length },
        ],
        content,
    });
}

const REPORT_STATUSES = ["PENDING", "REVIEWED", "ACTIONED", "DISMISSED"];

function parseAdminJson<T>(value: string | null | undefined): T | null {
    if (!value) return null;
    try {
        return JSON.parse(value) as T;
    } catch {
        return null;
    }
}

function truncateAdminText(value: unknown, maxLength = 96): string {
    const normalized = String(value ?? "").replace(/\s+/g, " ").trim();
    if (!normalized) return "";
    return normalized.length > maxLength ? `${normalized.slice(0, maxLength - 1)}…` : normalized;
}

function buildModerationReportView(report: any, usersByUuid: Map<string, any>) {
    const snapshot = parseAdminJson<any>(report.snapshot_json);
    const liveMessage = report.message_id ? db.getChatMessage(Number(report.message_id)) : null;
    const liveChannel = report.channel_id ? db.getChannel(Number(report.channel_id)) : null;
    const targetMessageId = Number(snapshot?.message?.id ?? report.message_id ?? 0) || null;
    const liveTranscript = liveMessage
        ? db.getChatMessagesAround(Number(report.message_id), 3, 3).map((entry: any) => {
            const sender = usersByUuid.get(entry.sender_uuid);
            return {
                id: entry.id,
                sender_uuid: entry.sender_uuid,
                sender_name: sender?.username ?? null,
                content: entry.content,
                timestamp: entry.timestamp,
                deleted: Boolean(entry.deleted),
                edited_at: entry.edited_at ?? null,
            };
        })
        : [];
    const transcript = Array.isArray(snapshot?.transcript) && snapshot.transcript.length > 0
        ? snapshot.transcript
        : liveTranscript;
    const normalizedTranscript = transcript.map((entry: any) => ({
        ...entry,
        deleted: Boolean(entry?.deleted || (liveMessage?.deleted && entry?.id === targetMessageId)),
    }));
    const message = snapshot?.message ?? liveMessage ?? null;
    const channel = snapshot?.channel ?? liveChannel ?? null;
    const reporterName = snapshot?.reporter?.username
        ?? usersByUuid.get(report.reporter_uuid)?.username
        ?? report.reporter_uuid;
    const reportedName = report.reported_uuid
        ? snapshot?.reported?.username ?? usersByUuid.get(report.reported_uuid)?.username ?? report.reported_uuid
        : "—";

    return {
        ...report,
        snapshot,
        context_source: snapshot ? "Snapshot" : transcript.length > 0 ? "Live fallback" : "Unavailable",
        reporter_name: reporterName,
        reported_name: reportedName,
        channel,
        message,
        transcript: normalizedTranscript,
        message_preview: truncateAdminText(message?.content ?? "", 120),
        channel_label: channel
            ? `[${channel.type ?? "CHANNEL"}] ${channel.name ?? channel.id ?? "Unknown"}`
            : report.channel_id
                ? `Channel ${report.channel_id}`
                : "Unknown channel",
        target_message_id: targetMessageId,
        target_deleted: Boolean(message?.deleted || liveMessage?.deleted),
        captured_at: snapshot?.captured_at ?? null,
    };
}

function renderReportStatusForm(report: any, redirectTo: string): string {
    return `<form method="POST" action="/admin/moderation/report-status" class="inline-form">
  <input type="hidden" name="report_id" value="${esc(report.id)}">
  <input type="hidden" name="redirect_to" value="${esc(redirectTo)}">
  <select name="status">${REPORT_STATUSES.map((status) =>
        `<option value="${status}"${report.status === status ? " selected" : ""}>${status}</option>`
    ).join("")}</select>
  <button type="submit">Save</button>
</form>`;
}

function renderPunishmentForm(args: {
    title: string;
    userOptions: string;
    redirectTo: string;
    selectedUser?: { uuid: string; username?: string | null } | null;
    defaultReason?: string;
    reportId?: number | null;
}): string {
    const selectedUser = args.selectedUser?.uuid
        ? `<div class="pill-note">
  <span class="badge orange">Target</span>
  <span>${esc(args.selectedUser.username ?? args.selectedUser.uuid)} (${esc(args.selectedUser.uuid)})</span>
</div>
<input type="hidden" name="user_uuid" value="${esc(args.selectedUser.uuid)}">`
        : `<label>
  <span class="field-label">Player</span>
  <select name="user_uuid">${args.userOptions}</select>
</label>`;

    return `<article class="block">
  <div class="block-header">
    <h3>${esc(args.title)}</h3>
  </div>
  <form class="block-form" method="POST" action="/admin/moderation/punish">
    ${selectedUser}
    <input type="hidden" name="redirect_to" value="${esc(args.redirectTo)}">
    ${args.reportId ? `<input type="hidden" name="report_id" value="${esc(args.reportId)}">` : ""}
    <div class="split-fields">
      <label>
        <span class="field-label">Type</span>
        <select name="punishment_type">
          <option value="SOCIAL_BAN">SOCIAL_BAN</option>
          <option value="PERMANENT_BAN">PERMANENT_BAN</option>
        </select>
      </label>
      <label>
        <span class="field-label">Expires At</span>
        <input type="datetime-local" name="expires_at">
      </label>
    </div>
    <label>
      <span class="field-label">Reason</span>
      <select name="reason">
        ${PUNISHMENT_REASONS.map((r) => `<option value="${esc(r.value)}"${args.defaultReason === r.value ? " selected" : ""}>${esc(r.label)} (${esc(r.value)})</option>`).join("\n        ")}
      </select>
    </label>
    <button type="submit">Save Punishment</button>
  </form>
</article>`;
}

function moderationPage(users: any[], reports: any[], punishments: any[], flash?: string, flashErr?: string): string {
    const sortedUsers = [...users].sort((a: any, b: any) => String(a.username).localeCompare(String(b.username)));
    const usersByUuid = new Map(sortedUsers.map((user: any) => [user.uuid, user]));
    const userOptions = sortedUsers
        .map((user: any) => `<option value="${esc(user.uuid)}">${esc(user.username)} (${esc(user.uuid)})</option>`)
        .join("");
    const reportViews = reports.map((report: any) => buildModerationReportView(report, usersByUuid));

    const punishmentRows = punishments.map((punishment: any) => {
        const user = usersByUuid.get(punishment.user_uuid);
        return `
<tr>
  <td>${esc(user?.username ?? punishment.user_uuid)}</td>
  <td>${esc(punishment.type)}</td>
  <td>${punishment.expires_at ? formatAdminDate(punishment.expires_at) : "Never"}</td>
  <td><code>${esc(punishment.reason ?? "")}</code></td>
  <td>
    <form method="POST" action="/admin/moderation/clear">
      <input type="hidden" name="user_uuid" value="${esc(punishment.user_uuid)}">
      <button class="ghost warn" type="submit">Clear</button>
    </form>
  </td>
</tr>`;
    }).join("\n");

    const reportRows = reportViews.map((report: any) => `
<tr>
  <td><a class="link-action" href="/admin/moderation/reports/${esc(report.id)}">#${esc(report.id)}</a></td>
  <td>${esc(report.reporter_name)}</td>
  <td>${esc(report.reported_name)}</td>
  <td>${esc(report.reason)}</td>
  <td>
    <div class="report-snippet">${esc(report.message_preview || "No captured message text")}</div>
    <div class="helper-copy">${esc(report.channel_label)}</div>
  </td>
  <td>${esc(report.status)}</td>
  <td>${formatAdminDate(report.created_at)}</td>
  <td class="table-actions">
    <a class="button-link ghost" href="/admin/moderation/reports/${esc(report.id)}">Review</a>
    ${renderReportStatusForm(report, "/admin/moderation")}
  </td>
</tr>`).join("\n");

    const content = `
<section class="content-grid sidebar-detail">
  <article class="block">
    <div class="block-header">
      <h3>Reports</h3>
      <span>${reportViews.length} total</span>
    </div>
    <div class="block-body">
      <div class="helper-copy">Each report now links to a dedicated review page with the captured message and nearby transcript context.</div>
    </div>
    <div class="table-shell is-scrollable">
      <table>
        <thead><tr><th>ID</th><th>Reporter</th><th>Reported</th><th>Reason</th><th>Context</th><th>Status</th><th>Created</th><th></th></tr></thead>
        <tbody>${reportRows || '<tr><td colspan="8" class="empty-state">No reports yet.</td></tr>'}</tbody>
      </table>
    </div>
  </article>

  <div class="side-stack">
    ${renderPunishmentForm({
        title: "Ban Player",
        userOptions,
        redirectTo: "/admin/moderation",
    })}

    <article class="block">
      <div class="block-header">
        <h3>Active Punishments</h3>
      </div>
      <div class="table-shell is-scrollable">
        <table>
          <thead><tr><th>User</th><th>Type</th><th>Expires</th><th>Reason</th><th></th></tr></thead>
          <tbody>${punishmentRows || '<tr><td colspan="5" class="empty-state">No active punishments.</td></tr>'}</tbody>
        </table>
      </div>
    </article>
  </div>
</section>`;

    return renderLayout({
        title: "EssentialWS Admin – Moderation",
        active: "/admin/moderation",
        heading: "Moderation",
        subheading: "",
        flash,
        flashErr,
        liveRefreshMs: 12000,
        metrics: [
            { label: "Reports", value: reports.length },
            { label: "Punishments", value: punishments.length },
            { label: "Players", value: users.length },
            { label: "Pending", value: reports.filter((report: any) => report.status === "PENDING").length },
        ],
        content,
    });
}

function reportDetailPage(report: any, users: any[], punishments: any[], flash?: string, flashErr?: string): string {
    const sortedUsers = [...users].sort((a: any, b: any) => String(a.username).localeCompare(String(b.username)));
    const usersByUuid = new Map(sortedUsers.map((user: any) => [user.uuid, user]));
    const punishmentsByUser = new Map(punishments.map((punishment: any) => [punishment.user_uuid, punishment]));
    const reportView = buildModerationReportView(report, usersByUuid);
    const redirectTo = `/admin/moderation/reports/${reportView.id}`;
    const reportTarget = reportView.reported_uuid
        ? { uuid: reportView.reported_uuid, username: reportView.reported_name }
        : null;
    const activePunishment = reportView.reported_uuid ? punishmentsByUser.get(reportView.reported_uuid) : null;
    const userOptions = sortedUsers
        .map((user: any) => `<option value="${esc(user.uuid)}">${esc(user.username)} (${esc(user.uuid)})</option>`)
        .join("");
    const transcriptRows = reportView.transcript.map((entry: any) => `
<tr${entry.id === reportView.target_message_id ? ' class="report-focus-row"' : ""}>
  <td>${formatAdminDate(entry.timestamp)}</td>
  <td>${entry.id === reportView.target_message_id ? '<span class="badge orange">Reported</span>' : ""}</td>
  <td>${esc(entry.sender_name ?? entry.sender_uuid ?? "Unknown")}</td>
  <td><pre>${esc(entry.content ?? "")}</pre>${entry.deleted ? '<div class="helper-copy">Deleted after capture.</div>' : ""}</td>
</tr>`).join("\n");

    const content = `
<section class="content-grid sidebar-detail">
  <div class="side-stack">
    <article class="block">
      <div class="block-header">
        <h3>Report Summary</h3>
        <span>Report #${esc(reportView.id)}</span>
      </div>
      <div class="block-body">
        <div class="button-strip">
          <a class="link-action" href="/admin/moderation">&larr; Back to moderation</a>
          <span class="helper-copy">Evidence source: ${esc(reportView.context_source)}</span>
        </div>
      </div>
      <div class="block-body">
        <div class="detail-grid">
          <article class="detail-cell"><span>Status</span><strong>${esc(reportView.status)}</strong></article>
          <article class="detail-cell"><span>Reason</span><strong>${esc(reportView.reason)}</strong></article>
          <article class="detail-cell"><span>Reporter</span><strong>${esc(reportView.reporter_name)}</strong></article>
          <article class="detail-cell"><span>Reported</span><strong>${esc(reportView.reported_name)}</strong></article>
          <article class="detail-cell"><span>Channel</span><strong>${esc(reportView.channel_label)}</strong></article>
          <article class="detail-cell"><span>Created</span><strong>${esc(formatAdminDate(reportView.created_at))}</strong></article>
          <article class="detail-cell"><span>Captured</span><strong>${esc(reportView.captured_at ? formatAdminDate(reportView.captured_at) : "—")}</strong></article>
          <article class="detail-cell"><span>Message ID</span><code>${esc(reportView.target_message_id ?? "—")}</code></article>
        </div>
      </div>
    </article>

    <article class="block">
      <div class="block-header">
        <h3>Reported Message</h3>
        <span>${reportView.target_deleted ? "Deleted after capture" : "Current evidence"}</span>
      </div>
      <div class="block-body">
        ${reportView.message?.content
            ? `<pre>${esc(reportView.message.content)}</pre>`
            : `<div class="empty-state">No message content was available for this report.</div>`}
      </div>
    </article>

    <article class="block">
      <div class="block-header">
        <h3>Transcript Context</h3>
        <span>${reportView.transcript.length} captured</span>
      </div>
      <div class="table-shell">
        <table>
          <thead><tr><th>Time</th><th></th><th>Sender</th><th>Content</th></tr></thead>
          <tbody>${transcriptRows || '<tr><td colspan="4" class="empty-state">No transcript snapshot is available for this report.</td></tr>'}</tbody>
        </table>
      </div>
    </article>
  </div>

  <div class="side-stack">
    <article class="block">
      <div class="block-header">
        <h3>Update Report</h3>
      </div>
      <div class="block-form">
        ${renderReportStatusForm(reportView, redirectTo)}
      </div>
    </article>

    ${renderPunishmentForm({
        title: "Punish Reported Player",
        userOptions,
        redirectTo,
        selectedUser: reportTarget,
        defaultReason: reportView.reason,
        reportId: reportView.id,
    })}

    <article class="block">
      <div class="block-header">
        <h3>Quick Actions</h3>
      </div>
      <div class="block-form">
        ${reportView.target_message_id && report.channel_id
            ? reportView.target_deleted
                ? '<div class="pill-note">Reported message is already deleted.</div>'
                : `<form method="POST" action="/admin/messages/delete">
          <input type="hidden" name="message_id" value="${esc(reportView.target_message_id)}">
          <input type="hidden" name="channel_id" value="${esc(report.channel_id)}">
          <input type="hidden" name="redirect_to" value="${esc(redirectTo)}">
          <button class="ghost warn" type="submit">Delete Reported Message</button>
        </form>`
            : '<div class="empty-state">This report does not reference a stored message.</div>'}
        ${activePunishment
            ? `<div class="pill-note"><span class="badge danger">Active Punishment</span><span>${esc(activePunishment.type)} until ${esc(activePunishment.expires_at ? formatAdminDate(activePunishment.expires_at) : "Never")}</span></div>
        <form method="POST" action="/admin/moderation/clear">
          <input type="hidden" name="user_uuid" value="${esc(activePunishment.user_uuid)}">
          <input type="hidden" name="redirect_to" value="${esc(redirectTo)}">
          <button class="ghost warn" type="submit">Clear Current Punishment</button>
        </form>`
            : '<div class="helper-copy">No active punishment is currently stored for the reported player.</div>'}
      </div>
    </article>
  </div>
</section>`;

    return renderLayout({
        title: `EssentialWS Admin – Report #${reportView.id}`,
        active: "/admin/moderation",
        heading: `Report #${reportView.id}`,
        subheading: reportView.channel_label,
        flash,
        flashErr,
        liveRefreshMs: 12000,
        metrics: [
            { label: "Reason", value: reportView.reason },
            { label: "Status", value: reportView.status },
            { label: "Context", value: reportView.context_source },
            { label: "Messages", value: reportView.transcript.length },
        ],
        content,
    });
}

function logAdminAction(action: string, summary: string, targetType?: string | null, targetId?: string | null, metadata?: any) {
    db.createAdminAuditLog({
        actorLabel: "local-admin",
        action,
        targetType: targetType ?? null,
        targetId: targetId ?? null,
        summary,
        metadata,
    });
}

function pushLivePunishmentUpdate(userUuid: string, recentlyStarted: boolean) {
    const punishment = db.getPunishment(userUuid);
    const user: any = db.getUser(userUuid);
    const profilePayload = {
        a: userUuid,
        b: user?.status || (CONNECTED_USERS.has(userUuid) ? "ONLINE" : "OFFLINE"),
        lastOnlineTimestamp: user?.last_online ?? Date.now(),
        punishment_status: buildProfilePunishmentStatus(punishment),
    };

    for (const [connectedUuid, ws] of CONNECTED_USERS.entries()) {
        sendPacket(ws, "profile.ServerProfileStatusPacket", profilePayload);
        if (connectedUuid === userUuid) {
            sendPacket(ws, "social.ServerSocialSuspensionStatePacket", buildSocialSuspensionStatePayload(punishment, recentlyStarted));
        }
    }
}

function getUserDisplayName(usersByUuid: Map<string, any>, userUuid: string | null | undefined): string {
    if (!userUuid) return "—";
    return usersByUuid.get(userUuid)?.username ?? userUuid;
}

function getMediaImageUrl(mediaId: string) {
    return `/uploads/${encodeURIComponent(mediaId)}.png`;
}

function broadcastSessionVisibilityChangeForAdmin(previousSession: UpnpSession | null, nextSession: UpnpSession | null) {
    const previouslyVisible = getConnectedUsersWhoCanSeeSession(previousSession);
    const currentlyVisible = getConnectedUsersWhoCanSeeSession(nextSession);

    if (nextSession) {
        const payload = { a: [serializeSession(nextSession)] };
        for (const userUuid of currentlyVisible) {
            const client = CONNECTED_USERS.get(userUuid);
            if (client) {
                sendPacket(client, "upnp.ServerUPnPSessionPopulatePacket", payload);
            }
        }
    }

    const removedHostUuid = previousSession?.hostUuid;
    if (!removedHostUuid) {
        return;
    }

    const removedPayload = { a: [removedHostUuid] };
    for (const userUuid of previouslyVisible) {
        if (currentlyVisible.has(userUuid)) {
            continue;
        }
        const client = CONNECTED_USERS.get(userUuid);
        if (client) {
            sendPacket(client, "upnp.ServerUPnPSessionRemovePacket", removedPayload);
        }
    }
}

function playersPage(users: any[], punishments: any[], flash?: string, flashErr?: string): string {
    const reports = db.getAllReports();
    const sessions = getAllSessions();
    const punishmentsByUser = new Map(punishments.map((punishment: any) => [punishment.user_uuid, punishment]));
    const sessionsByHost = new Map(sessions.map((session) => [session.hostUuid, session]));
    const filedCounts = new Map<string, number>();
    const receivedCounts = new Map<string, number>();

    for (const report of reports) {
        filedCounts.set(report.reporter_uuid, (filedCounts.get(report.reporter_uuid) ?? 0) + 1);
        if (report.reported_uuid) {
            receivedCounts.set(report.reported_uuid, (receivedCounts.get(report.reported_uuid) ?? 0) + 1);
        }
    }

    const sortedUsers = [...users].sort((a: any, b: any) => {
        const aOnline = CONNECTED_USERS.has(a.uuid) ? 1 : 0;
        const bOnline = CONNECTED_USERS.has(b.uuid) ? 1 : 0;
        if (aOnline !== bOnline) return bOnline - aOnline;
        return String(a.username).localeCompare(String(b.username));
    });

    const rows = sortedUsers.map((user: any) => {
        const online = CONNECTED_USERS.has(user.uuid);
        const punishment = punishmentsByUser.get(user.uuid);
        const activity = getProfileActivity(user.uuid);
        const session = sessionsByHost.get(user.uuid);
        return `
<tr>
  <td><a class="link-action" href="/admin/players/${esc(user.uuid)}"><strong>${esc(user.username)}</strong></a><div class="helper-copy"><code>${esc(user.uuid)}</code></div></td>
  <td><span class="badge ${online ? "green" : "ice"}">${online ? "Online" : "Offline"}</span></td>
  <td>${activity ? `${esc(activity.type ?? "ACTIVE")}<div class="helper-copy">${esc(truncateAdminText(activity.metadata ?? "", 80))}</div>` : "—"}</td>
  <td>${session ? `${esc(session.worldName ?? "Untitled World")}<div class="helper-copy">${esc(session.privacy)} · ${session.invites.size} invites</div>` : "—"}</td>
  <td>${punishment ? `<span class="badge danger">${esc(punishment.type)}</span><div class="helper-copy">${esc(punishment.expires_at ? formatAdminDate(punishment.expires_at) : "Never")}</div>` : "—"}</td>
  <td>${filedCounts.get(user.uuid) ?? 0}</td>
  <td>${receivedCounts.get(user.uuid) ?? 0}</td>
  <td class="table-actions">
    <a class="button-link ghost" href="/admin/media?user=${esc(user.uuid)}">Media</a>
    <a class="button-link ghost" href="/admin/trusted-hosts?user=${esc(user.uuid)}">Hosts</a>
  </td>
</tr>`;
    }).join("\n");

    const content = `
<section class="content-grid">
  <article class="block">
    <div class="block-header">
      <h3>Player Directory</h3>
      <input id="players-search" type="text" placeholder="Search username, uuid, activity…" autocomplete="off" style="width: 18rem;">
    </div>
    <div class="table-shell is-scrollable">
      <table id="players-table">
        <thead><tr><th>Player</th><th>Status</th><th>Activity</th><th>Session</th><th>Punishment</th><th>Filed</th><th>Received</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="8" class="empty-state">No players found.</td></tr>'}</tbody>
      </table>
    </div>
  </article>
</section>

<script>
(function() {
  const input = document.getElementById('players-search');
  const rows = Array.from(document.querySelectorAll('#players-table tbody tr'));
  input?.addEventListener('input', function() {
    const query = this.value.toLowerCase();
    rows.forEach((row) => {
      row.style.display = !query || row.textContent.toLowerCase().includes(query) ? '' : 'none';
    });
  });
})();
</script>`;

    return renderLayout({
        title: "EssentialWS Admin – Players",
        active: "/admin/players",
        heading: "Players",
        subheading: "",
        flash,
        flashErr,
        liveRefreshMs: 12000,
        metrics: [
            { label: "Players", value: users.length },
            { label: "Connected", value: CONNECTED_USERS.size },
            { label: "Sessions", value: sessions.length },
            { label: "Punished", value: punishments.length },
        ],
        content,
    });
}

function sessionsPage(users: any[], flash?: string, flashErr?: string): string {
    const usersByUuid = new Map(users.map((user: any) => [user.uuid, user]));
    const sessions = [...getAllSessions()].sort((a, b) => b.createdAt - a.createdAt);
    const rows = sessions.map((session) => {
        const inviteNames = Array.from(session.invites).map((uuid) => getUserDisplayName(usersByUuid, uuid)).join(", ");
        return `
<tr>
  <td><strong>${esc(getUserDisplayName(usersByUuid, session.hostUuid))}</strong><div class="helper-copy"><code>${esc(session.hostUuid)}</code></div></td>
  <td>${esc(session.worldName ?? "Untitled World")}</td>
  <td>${esc(session.privacy)}</td>
  <td>${session.invites.size > 0 ? esc(inviteNames) : "—"}</td>
  <td>${session.protocolVersion ?? "—"}</td>
  <td><code>${esc(`${session.ip}:${session.port}`)}</code></td>
  <td>${session.rawStatus ? `<div class="code-block-scroll"><pre>${esc(session.rawStatus)}</pre></div>` : "—"}</td>
  <td>${formatAdminDate(session.createdAt)}</td>
  <td>
    <form method="POST" action="/admin/sessions/close">
      <input type="hidden" name="host_uuid" value="${esc(session.hostUuid)}">
      <button class="ghost warn" type="submit">Force Close</button>
    </form>
  </td>
</tr>`;
    }).join("\n");

    const content = `
<section class="content-grid">
  <article class="block">
    <div class="block-header">
      <h3>Live SPS Sessions</h3>
      <span>${sessions.length} active</span>
    </div>
    <div class="table-shell is-scrollable">
      <table>
        <thead><tr><th>Host</th><th>World</th><th>Privacy</th><th>Invites</th><th>Proto</th><th>Address</th><th>Status</th><th>Created</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="9" class="empty-state">No active sessions.</td></tr>'}</tbody>
      </table>
    </div>
  </article>
</section>`;

    return renderLayout({
        title: "EssentialWS Admin – Sessions",
        active: "/admin/sessions",
        heading: "Sessions",
        subheading: "",
        flash,
        flashErr,
        liveRefreshMs: 8000,
        metrics: [
            { label: "Sessions", value: sessions.length },
            { label: "Hosts", value: new Set(sessions.map((session) => session.hostUuid)).size },
            { label: "Invite Only", value: sessions.filter((session) => session.privacy === "INVITE_ONLY").length },
            { label: "Friends", value: sessions.filter((session) => session.privacy === "FRIENDS").length },
        ],
        content,
    });
}

function mediaPage(users: any[], mediaRows: any[], filterUserUuid?: string | null, flash?: string, flashErr?: string): string {
    const usersByUuid = new Map(users.map((user: any) => [user.uuid, user]));
    const selectedUser = filterUserUuid ? usersByUuid.get(filterUserUuid) : null;
    const rows = mediaRows.map((media: any) => {
        const metadata = parseAdminJson<any>(media.metadata_json) ?? {};
        const ownerName = getUserDisplayName(usersByUuid, media.user_uuid);
        return `
<tr>
  <td><a href="${getMediaImageUrl(media.id)}" target="_blank" rel="noreferrer"><span class="thumb-frame"><img src="${getMediaImageUrl(media.id)}" alt="${esc(media.title ?? media.id)}"></span></a></td>
  <td><strong>${esc(media.title ?? "Untitled")}</strong><div class="helper-copy"><code>${esc(media.id)}</code></div></td>
  <td><a class="link-action" href="/admin/media?user=${esc(media.user_uuid)}">${esc(ownerName)}</a></td>
  <td>${esc(media.description ?? "—")}</td>
  <td>${metadata?.e === true ? '<span class="badge orange">Favorite</span>' : "—"}</td>
  <td>${formatAdminDate(media.created_at)}</td>
  <td>
    <form method="POST" action="/admin/media/delete">
      <input type="hidden" name="media_id" value="${esc(media.id)}">
      <input type="hidden" name="redirect_to" value="${esc(filterUserUuid ? `/admin/media?user=${filterUserUuid}` : "/admin/media")}">
      <button class="ghost warn" type="submit">Delete</button>
    </form>
  </td>
</tr>`;
    }).join("\n");

    const topbarAction = selectedUser
        ? `<a class="button-link ghost" href="/admin/media">Show All Media</a>`
        : undefined;
    const content = `
<section class="content-grid">
  <article class="block">
    <div class="block-header">
      <h3>${selectedUser ? `Media for ${esc(selectedUser.username)}` : "All Media"}</h3>
      <input id="media-search" type="text" placeholder="Search media id, title, owner…" autocomplete="off" style="width: 18rem;">
    </div>
    <div class="table-shell is-scrollable">
      <table id="media-table">
        <thead><tr><th>Preview</th><th>Media</th><th>Owner</th><th>Description</th><th>Flag</th><th>Created</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7" class="empty-state">No media found.</td></tr>'}</tbody>
      </table>
    </div>
  </article>
</section>

<script>
(function() {
  const input = document.getElementById('media-search');
  const rows = Array.from(document.querySelectorAll('#media-table tbody tr'));
  input?.addEventListener('input', function() {
    const query = this.value.toLowerCase();
    rows.forEach((row) => {
      row.style.display = !query || row.textContent.toLowerCase().includes(query) ? '' : 'none';
    });
  });
})();
</script>`;

    return renderLayout({
        title: "EssentialWS Admin – Media",
        active: "/admin/media",
        heading: "Media",
        subheading: selectedUser ? `Showing uploads for ${selectedUser.username}` : "",
        flash,
        flashErr,
        topbarAction,
        liveRefreshMs: 15000,
        metrics: [
            { label: "Shown", value: mediaRows.length },
            { label: "Owners", value: new Set(mediaRows.map((media: any) => media.user_uuid)).size },
            { label: "Favorites", value: mediaRows.filter((media: any) => (parseAdminJson<any>(media.metadata_json) ?? {}).e === true).length },
            { label: "Connected", value: CONNECTED_USERS.size },
        ],
        content,
    });
}

function trustedHostsPage(users: any[], filterUserUuid?: string | null, flash?: string, flashErr?: string): string {
    const selectedUser = filterUserUuid ? users.find((user: any) => user.uuid === filterUserUuid) : null;
    const entries = users.flatMap((user: any) => getUserTrustedHosts(user.uuid).map((host) => ({
        ...host,
        user_uuid: user.uuid,
        username: user.username,
    }))).filter((entry) => !filterUserUuid || entry.user_uuid === filterUserUuid);
    const userOptions = users
        .slice()
        .sort((a: any, b: any) => String(a.username).localeCompare(String(b.username)))
        .map((user: any) => `<option value="${esc(user.uuid)}"${user.uuid === filterUserUuid ? " selected" : ""}>${esc(user.username)} (${esc(user.uuid)})</option>`)
        .join("");
    const rows = entries.map((entry: any) => `
<tr>
  <td><a class="link-action" href="/admin/trusted-hosts?user=${esc(entry.user_uuid)}">${esc(entry.username)}</a></td>
  <td>${esc(entry.name)}</td>
  <td>${esc(entry.domains.join(", "))}</td>
  <td>${entry.createdAt ? formatAdminDate(entry.createdAt) : "—"}</td>
  <td>
    <form method="POST" action="/admin/trusted-hosts/delete">
      <input type="hidden" name="user_uuid" value="${esc(entry.user_uuid)}">
      <input type="hidden" name="trusted_host_id" value="${esc(entry.id)}">
      <input type="hidden" name="redirect_to" value="${esc(filterUserUuid ? `/admin/trusted-hosts?user=${filterUserUuid}` : "/admin/trusted-hosts")}">
      <button class="ghost warn" type="submit">Delete</button>
    </form>
  </td>
</tr>`).join("\n");

    const topbarAction = selectedUser
        ? `<a class="button-link ghost" href="/admin/trusted-hosts">Show All Hosts</a>`
        : undefined;
    const content = `
<section class="content-grid sidebar-detail">
  <article class="block">
    <div class="block-header">
      <h3>${selectedUser ? `Trusted Hosts for ${esc(selectedUser.username)}` : "Trusted Hosts"}</h3>
      <span>${entries.length} entries</span>
    </div>
    <div class="table-shell is-scrollable">
      <table>
        <thead><tr><th>User</th><th>Name</th><th>Domains</th><th>Created</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="empty-state">No trusted hosts configured.</td></tr>'}</tbody>
      </table>
    </div>
  </article>

  <div class="side-stack">
    <article class="block">
      <div class="block-header">
        <h3>Add Trusted Host</h3>
      </div>
      <form class="block-form" method="POST" action="/admin/trusted-hosts">
        <input type="hidden" name="redirect_to" value="${esc(filterUserUuid ? `/admin/trusted-hosts?user=${filterUserUuid}` : "/admin/trusted-hosts")}">
        <label>
          <span class="field-label">Player</span>
          <select name="user_uuid">${userOptions}</select>
        </label>
        <label>
          <span class="field-label">Name</span>
          <input name="name" type="text" placeholder="e.g. Dev LAN" required>
        </label>
        <label>
          <span class="field-label">Domains</span>
          <textarea name="domains_csv" rows="5" placeholder="localhost, 127.0.0.1, media.example.test" required></textarea>
        </label>
        <button type="submit">Create Trusted Host</button>
      </form>
    </article>
  </div>
</section>`;

    return renderLayout({
        title: "EssentialWS Admin – Trusted Hosts",
        active: "/admin/trusted-hosts",
        heading: "Trusted Hosts",
        subheading: selectedUser ? `Showing entries for ${selectedUser.username}` : "",
        flash,
        flashErr,
        topbarAction,
        liveRefreshMs: 15000,
        metrics: [
            { label: "Entries", value: entries.length },
            { label: "Players", value: new Set(entries.map((entry: any) => entry.user_uuid)).size },
            { label: "Domains", value: entries.reduce((sum: number, entry: any) => sum + entry.domains.length, 0) },
            { label: "Connected", value: CONNECTED_USERS.size },
        ],
        content,
    });
}

function auditPage(flash?: string, flashErr?: string): string {
    const logs = db.getAdminAuditLogs(300);
    const rows = logs.map((log: any) => {
        const metadata = parseAdminJson<any>(log.metadata_json);
        return `
<tr>
  <td>${formatAdminDate(log.created_at)}</td>
  <td>${esc(log.actor_label)}</td>
  <td>${esc(log.action)}</td>
  <td>${log.target_type ? `${esc(log.target_type)}${log.target_id ? `<div class="helper-copy"><code>${esc(log.target_id)}</code></div>` : ""}` : "—"}</td>
  <td>${esc(log.summary)}</td>
  <td>${metadata ? `<div class="code-block-scroll"><pre>${esc(JSON.stringify(metadata, null, 2))}</pre></div>` : "—"}</td>
</tr>`;
    }).join("\n");

    const content = `
<section class="content-grid">
  <article class="block">
    <div class="block-header">
      <h3>Admin Audit Log</h3>
      <input id="audit-search" type="text" placeholder="Search action, target, summary…" autocomplete="off" style="width: 18rem;">
    </div>
    <div class="table-shell is-scrollable">
      <table id="audit-table">
        <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>Summary</th><th>Metadata</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6" class="empty-state">No admin activity recorded yet.</td></tr>'}</tbody>
      </table>
    </div>
  </article>
</section>

<script>
(function() {
  const input = document.getElementById('audit-search');
  const rows = Array.from(document.querySelectorAll('#audit-table tbody tr'));
  input?.addEventListener('input', function() {
    const query = this.value.toLowerCase();
    rows.forEach((row) => {
      row.style.display = !query || row.textContent.toLowerCase().includes(query) ? '' : 'none';
    });
  });
})();
</script>`;

    return renderLayout({
        title: "EssentialWS Admin – Audit",
        active: "/admin/audit",
        heading: "Audit",
        subheading: "",
        flash,
        flashErr,
        liveRefreshMs: 12000,
        metrics: [
            { label: "Entries", value: logs.length },
            { label: "Connected", value: CONNECTED_USERS.size },
            { label: "Users", value: db.getAllUsers().length },
            { label: "Sessions", value: getAllSessions().length },
        ],
        content,
    });
}

// ─── Player detail page ───────────────────────────────────────────────────────

function playerDetailPage(user: any, flash?: string, flashErr?: string): string {
    const online = CONNECTED_USERS.has(user.uuid);
    const punishment = db.getPunishment(user.uuid);
    const activity = getProfileActivity(user.uuid);
    const session = getSession(user.uuid);
    const relationships = db.getRelationships(user.uuid);
    const friends = relationships.filter((r: any) => r.type === "FRIENDS" && r.status === "VERIFIED");
    const usersByUuid = new Map(db.getAllUsers().map((u: any) => [u.uuid, u]));
    const cosmetics = db.getAllCosmetics();
    const cosmeticById = new Map(cosmetics.map((c: any) => [c.a, c]));
    const unlockedRaw = db.getUserCosmetics(user.uuid);
    const mediaRows = db.getAllMedia().filter((m: any) => m.user_uuid === user.uuid).slice(0, 12);
    const reports = db.getAllReports().filter((r: any) => r.reporter_uuid === user.uuid || r.reported_uuid === user.uuid);
    const punishmentHistory = db.getPunishmentHistory(user.uuid);
    const userOptions = cosmetics
        .slice()
        .sort((a: any, b: any) => String(a.a).localeCompare(String(b.a)))
        .map((c: any) => `<option value="${esc(c.a)}">${esc(c.c?.en_US || c.c?.en_us || c.a)} (${esc(c.a)})</option>`)
        .join("");

    const friendRows = friends.map((r: any) => {
        const friend = usersByUuid.get(r.user_b);
        return `<tr>
  <td><a class="link-action" href="/admin/players/${esc(r.user_b)}">${esc(friend?.username ?? r.user_b)}</a></td>
  <td><code>${esc(r.user_b)}</code></td>
  <td>${CONNECTED_USERS.has(r.user_b) ? '<span class="badge green">Online</span>' : '<span class="badge ice">Offline</span>'}</td>
  <td>${formatAdminDate(r.since)}</td>
</tr>`;
    }).join("\n");

    const unlockedEntries = Object.entries(unlockedRaw) as [string, any][];
    const unlockedRows = unlockedEntries.map(([id, data]) => {
        const cosm = cosmeticById.get(id);
        const name = cosm ? (cosm.c?.en_US || cosm.c?.en_us || id) : id;
        return `<tr>
  <td><code>${esc(id)}</code></td>
  <td>${esc(cosm?.b ?? "—")}</td>
  <td>${esc(name)}</td>
  <td>${formatAdminDate(data?.unlocked_at)}</td>
</tr>`;
    }).join("\n");

    const mediaMarkup = mediaRows.map((m: any) => `
<a href="/uploads/${esc(m.id)}.png" target="_blank" rel="noreferrer" class="thumb-frame">
  <img src="/uploads/${esc(m.id)}.png" alt="${esc(m.title ?? m.id)}">
</a>`).join("");

    const content = `
<section class="content-grid sidebar-detail">
  <div>
    <article class="block" style="margin-bottom:16px">
      <div class="block-header">
        <h3>Profile</h3>
        <a class="link-action" href="/admin/players">&larr; All players</a>
      </div>
      <div class="block-body">
        <div class="detail-grid">
          <article class="detail-cell"><span>UUID</span><code>${esc(user.uuid)}</code></article>
          <article class="detail-cell"><span>Username</span><strong>${esc(user.username)}</strong></article>
          <article class="detail-cell"><span>Status</span>${online ? '<span class="badge green">Online</span>' : '<span class="badge ice">Offline</span>'}</article>
          <article class="detail-cell"><span>Last Online</span><strong>${formatAdminDate(user.last_online)}</strong></article>
          <article class="detail-cell"><span>Activity</span><strong>${activity ? esc(truncateAdminText(activity.metadata ?? activity.type ?? "", 60)) : "—"}</strong></article>
          <article class="detail-cell"><span>Session</span><strong>${session ? esc(session.worldName ?? "Untitled World") : "—"}</strong></article>
          <article class="detail-cell"><span>Punishment</span>${punishment ? `<span class="badge danger">${esc(punishment.type)}</span>` : "—"}</article>
          <article class="detail-cell"><span>Friends</span><strong>${friends.length}</strong></article>
          <article class="detail-cell"><span>Cosmetics</span><strong>${unlockedEntries.length}</strong></article>
          <article class="detail-cell"><span>Media</span><strong>${mediaRows.length}</strong></article>
          <article class="detail-cell"><span>Reports Filed</span><strong>${reports.filter((r: any) => r.reporter_uuid === user.uuid).length}</strong></article>
          <article class="detail-cell"><span>Reports Received</span><strong>${reports.filter((r: any) => r.reported_uuid === user.uuid).length}</strong></article>
          <article class="detail-cell"><span>Last IP</span><code>${esc(user.last_ip ?? "—")}</code></article>
          <article class="detail-cell"><span>IP Seen</span><strong>${formatAdminDate(user.last_ip_at)}</strong></article>
        </div>
      </div>
    </article>

    <article class="block" style="margin-bottom:16px">
      <div class="block-header"><h3>Friends</h3><span>${friends.length}</span></div>
      <div class="table-shell is-scrollable">
        <table>
          <thead><tr><th>Username</th><th>UUID</th><th>Status</th><th>Since</th></tr></thead>
          <tbody>${friendRows || '<tr><td colspan="4" class="empty-state">No friends.</td></tr>'}</tbody>
        </table>
      </div>
    </article>

    <article class="block" style="margin-bottom:16px">
      <div class="block-header"><h3>Unlocked Cosmetics</h3><span>${unlockedEntries.length}</span></div>
      <div class="table-shell is-scrollable">
        <table>
          <thead><tr><th>ID</th><th>Type</th><th>Name</th><th>Unlocked At</th></tr></thead>
          <tbody>${unlockedRows || '<tr><td colspan="4" class="empty-state">No unlocked cosmetics.</td></tr>'}</tbody>
        </table>
      </div>
    </article>

    <article class="block" style="margin-bottom:16px">
      <div class="block-header"><h3>Punishment History</h3><span>${punishmentHistory.length}</span></div>
      <div class="table-shell is-scrollable">
        <table>
          <thead><tr><th>Type</th><th>Reason</th><th>Expires</th><th>Date</th></tr></thead>
          <tbody>${punishmentHistory.map((h: any) => `<tr>
  <td>${esc(h.type)}</td>
  <td>${esc(h.reason ?? "—")}</td>
  <td>${h.expires_at ? formatAdminDate(h.expires_at) : "Never"}</td>
  <td>${formatAdminDate(h.created_at)}</td>
</tr>`).join("\n") || '<tr><td colspan="4" class="empty-state">No punishment history.</td></tr>'}</tbody>
        </table>
      </div>
    </article>

    ${mediaMarkup ? `<article class="block">
      <div class="block-header"><h3>Media</h3><a class="link-action" href="/admin/media?user=${esc(user.uuid)}">View all</a></div>
      <div class="block-body"><div style="display:flex;flex-wrap:wrap;gap:8px">${mediaMarkup}</div></div>
    </article>` : ""}
  </div>

  <div class="side-stack">
    <article class="block">
      <div class="block-header"><h3>Quick Actions</h3></div>
      <div class="block-form">
        ${online ? `<form method="POST" action="/admin/players/${esc(user.uuid)}/kick">
          <input type="hidden" name="redirect_to" value="/admin/players/${esc(user.uuid)}">
          <button class="ghost warn" type="submit">Disconnect Player</button>
        </form>` : '<div class="helper-copy">Player is offline — cannot disconnect.</div>'}
        ${punishment ? `<form method="POST" action="/admin/moderation/clear">
          <input type="hidden" name="user_uuid" value="${esc(user.uuid)}">
          <input type="hidden" name="redirect_to" value="/admin/players/${esc(user.uuid)}">
          <button class="ghost warn" type="submit">Clear Punishment</button>
        </form>` : ""}
      </div>
    </article>

    <article class="block">
      <div class="block-header"><h3>Grant Cosmetic</h3></div>
      <form class="block-form" method="POST" action="/admin/players/${esc(user.uuid)}/grant-cosmetic">
        <input type="hidden" name="redirect_to" value="/admin/players/${esc(user.uuid)}">
        <label>
          <span class="field-label">Cosmetic</span>
          <select name="cosmetic_id" id="grant-cosm-select" size="8">${userOptions}</select>
        </label>
        <input type="text" id="grant-cosm-search" placeholder="Filter cosmetics…" autocomplete="off">
        <button type="submit">Grant to ${esc(user.username)}</button>
      </form>
    </article>

    ${renderPunishmentForm({
        title: "Punish Player",
        userOptions: `<option value="${esc(user.uuid)}" selected>${esc(user.username)} (${esc(user.uuid)})</option>`,
        redirectTo: `/admin/players/${user.uuid}`,
        selectedUser: { uuid: user.uuid, username: user.username },
    })}
  </div>
</section>

<script>
(function() {
  var search = document.getElementById('grant-cosm-search');
  var select = document.getElementById('grant-cosm-select');
  if (!search || !select) return;
  var options = Array.from(select.options).map(function(o) { return { value: o.value, text: o.text, el: o }; });
  search.addEventListener('input', function() {
    var q = this.value.toLowerCase();
    var prev = select.value;
    select.innerHTML = '';
    options
      .filter(function(o) { return !q || o.text.toLowerCase().includes(q) || o.value.toLowerCase().includes(q); })
      .forEach(function(o) { select.appendChild(o.el); });
    if (Array.from(select.options).find(function(o) { return o.value === prev; })) select.value = prev;
  });
})();
</script>`;

    return renderLayout({
        title: `EssentialWS Admin – ${user.username}`,
        active: "/admin/players",
        heading: user.username,
        subheading: user.uuid,
        flash,
        flashErr,
        liveRefreshMs: 10000,
        metrics: [
            { label: "Status", value: online ? "Online" : "Offline" },
            { label: "Friends", value: friends.length },
            { label: "Cosmetics", value: unlockedEntries.length },
            { label: "Media", value: mediaRows.length },
        ],
        content,
    });
}

// ─── Live catalog push ────────────────────────────────────────────────────────

function broadcastCatalogUpdate() {
    const mediaBaseUrl = getMediaBaseUrl();
    const allCosmetics = db.getAllCosmetics();
    rebuildCosmeticAssetIndex(allCosmetics);
    const localizedCosmetics = localizeCosmeticsForDelivery(allCosmetics, mediaBaseUrl);
    const allCosmeticIds = localizedCosmetics.map((c: any) => c.a);

    for (const ws of CONNECTED_USERS.values()) {
        sendPacket(ws, "cosmetic.ServerCosmeticTypesPopulatePacket", getCosmeticTypesPayload());
        sendPacket(ws, "cosmetic.categories.ServerCosmeticCategoriesPopulatePacket", getCosmeticCategoriesPayload(mediaBaseUrl));
        sendPacket(ws, "cosmetic.ServerCosmeticsPopulatePacket", { a: localizedCosmetics });

        const user = new User(ws.data.userUuid);
        const unlocked = user.getUnlockedCosmetics();
        sendPacket(ws, "cosmetic.ServerCosmeticsUserUnlockedPacket", {
            a: allCosmeticIds,
            b: false,
            c: user.uuid,
            d: unlocked,
        });
    }
}

function getAdminRedirectTarget(value: FormDataEntryValue | null, fallbackPath: string): string {
    const candidate = typeof value === "string" ? value.trim() : "";
    return candidate.startsWith("/admin") ? candidate : fallbackPath;
}

// ─── Request handler ──────────────────────────────────────────────────────────

export async function handleAdminRequest(req: Request): Promise<Response | null> {
    const url = new URL(req.url);

    if (!url.pathname.startsWith("/admin")) return null;

    // ── Dashboard ──
    if (url.pathname === "/admin" && req.method === "GET") {
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        return new Response(adminPage(db.getAllNotices(), db.getAllChannels(), flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    if (url.pathname === "/admin/players" && req.method === "GET") {
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        return new Response(playersPage(db.getAllUsers(), db.getAllPunishments(), flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    // ── Player detail ──
    const playerMatch = /^\/admin\/players\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (playerMatch && req.method === "GET") {
        const uuid = playerMatch[1];
        const user = db.getUser(uuid);
        if (!user) return new Response("Not Found", { status: 404 });
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        return new Response(playerDetailPage(user, flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    const playerKickMatch = /^\/admin\/players\/([0-9a-f-]{36})\/kick$/.exec(url.pathname);
    if (playerKickMatch && req.method === "POST") {
        const uuid = playerKickMatch[1];
        const form = await req.formData();
        const redirectTarget = getAdminRedirectTarget(form.get("redirect_to"), "/admin/players");
        const user = db.getUser(uuid);
        const ws = CONNECTED_USERS.get(uuid);
        if (!ws) {
            const errUrl = new URL(redirectTarget, req.url);
            errUrl.searchParams.set("error", "Player is not connected");
            return Response.redirect(errUrl.toString(), 303);
        }
        ws.close(1000, "Disconnected by admin");
        logAdminAction("player.kick", `Disconnected player ${user?.username ?? uuid}`, "user", uuid);
        const successUrl = new URL(redirectTarget, req.url);
        successUrl.searchParams.set("flash", `Disconnected ${user?.username ?? uuid}`);
        return Response.redirect(successUrl.toString(), 303);
    }

    const playerGrantMatch = /^\/admin\/players\/([0-9a-f-]{36})\/grant-cosmetic$/.exec(url.pathname);
    if (playerGrantMatch && req.method === "POST") {
        const uuid = playerGrantMatch[1];
        const form = await req.formData();
        const cosmeticId = String(form.get("cosmetic_id") ?? "").trim();
        const redirectTarget = getAdminRedirectTarget(form.get("redirect_to"), `/admin/players/${uuid}`);
        const user = db.getUser(uuid);
        if (!user) return new Response("Not Found", { status: 404 });
        if (!cosmeticId) {
            const errUrl = new URL(redirectTarget, req.url);
            errUrl.searchParams.set("error", "No cosmetic selected");
            return Response.redirect(errUrl.toString(), 303);
        }
        db.unlockCosmetic(uuid, cosmeticId);

        // Push the updated unlock list to the player if online
        const ws = CONNECTED_USERS.get(uuid);
        if (ws) {
            const userModel = new User(uuid);
            const allCosmetics = db.getAllCosmetics();
            const mediaBaseUrl = getMediaBaseUrl();
            rebuildCosmeticAssetIndex(allCosmetics);
            const localizedCosmetics = localizeCosmeticsForDelivery(allCosmetics, mediaBaseUrl);
            const allCosmeticIds = localizedCosmetics.map((c: any) => c.a);
            sendPacket(ws, "cosmetic.ServerCosmeticsUserUnlockedPacket", {
                a: allCosmeticIds,
                b: false,
                c: uuid,
                d: userModel.getUnlockedCosmetics(),
            });
        }

        logAdminAction("cosmetic.grant", `Granted cosmetic ${cosmeticId} to ${user.username}`, "user", uuid, {
            cosmetic_id: cosmeticId,
        });
        const successUrl = new URL(redirectTarget, req.url);
        successUrl.searchParams.set("flash", `Granted ${cosmeticId} to ${user.username}`);
        return Response.redirect(successUrl.toString(), 303);
    }

    if (url.pathname === "/admin/messages" && req.method === "GET") {
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        return new Response(messagesPage(flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    if (url.pathname === "/admin/sessions" && req.method === "GET") {
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        return new Response(sessionsPage(db.getAllUsers(), flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    if (url.pathname === "/admin/media" && req.method === "GET") {
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        const filterUserUuid = url.searchParams.get("user")?.trim() || null;
        const mediaRows = db.getAllMedia().filter((media: any) => !filterUserUuid || media.user_uuid === filterUserUuid);
        return new Response(mediaPage(db.getAllUsers(), mediaRows, filterUserUuid, flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    if (url.pathname === "/admin/trusted-hosts" && req.method === "GET") {
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        const filterUserUuid = url.searchParams.get("user")?.trim() || null;
        return new Response(trustedHostsPage(db.getAllUsers(), filterUserUuid, flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    if (url.pathname === "/admin/audit" && req.method === "GET") {
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        return new Response(auditPage(flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    // ── Channel messages page ──
    const channelMatch = /^\/admin\/channels\/(\d+)$/.exec(url.pathname);
    if (channelMatch && req.method === "GET") {
        const channelId = Number(channelMatch[1]);
        const channel = db.getChannel(channelId);
        if (!channel) return new Response("Not Found", { status: 404 });
        const messages = db.getChatMessages(channelId, 100);
        return new Response(channelPage(channel, messages.reverse()), {
            headers: { "Content-Type": "text/html" },
        });
    }

    if (url.pathname === "/admin/channels/message" && req.method === "POST") {
        const form = await req.formData();
        const channelId = Number(form.get("channel_id"));
        const content = (form.get("content") as string)?.trim().replace(/\\n/g, "\n");
        const channel = channelId ? db.getChannel(channelId) : null;

        if (!channelId || !content || !channel) {
            return Response.redirect(new URL("/admin?flash=Missing+channel+or+content", req.url).toString(), 303);
        }

        const timestamp = Date.now();
        const messageId = db.saveChatMessage(channelId, SERVER_UUID, content, timestamp, null);
        const message = buildChatMessage({
            id: messageId, channel_id: channelId, sender_uuid: SERVER_UUID,
            content, reply_to_id: null, edited_at: null, timestamp,
        });

        for (const memberUuid of db.getChannelMembers(channelId)) {
            const ws = CONNECTED_USERS.get(memberUuid);
            if (ws) sendPacket(ws, "chat.ServerChatChannelMessagePacket", { a: [message] });
        }

        logAdminAction("channel.message_post", "Posted admin message to channel", "channel", String(channelId), {
            message_id: messageId,
            preview: truncateAdminText(content, 80),
        });
        return Response.redirect(new URL(`/admin/channels/${channelId}`, req.url).toString(), 303);
    }

    if (url.pathname === "/admin/channels/create-announcement" && req.method === "POST") {
        const existing = db.getAnnouncementChannels()[0];
        if (existing) {
            return Response.redirect(new URL("/admin?flash=Announcement+channel+already+exists", req.url).toString(), 303);
        }

        const channel = db.createChatChannel({
            type: "ANNOUNCEMENT",
            name: "Announcements",
            owner_uuid: SERVER_UUID,
            created_at: Date.now(),
        }, db.getAllUsers().map((user: any) => user.uuid));

        for (const [userUuid, ws] of CONNECTED_USERS.entries()) {
            db.addChannelMember(channel.id, userUuid);
            sendPacket(ws, "chat.ServerChatChannelAddPacket", {
                a: [buildChannelForUser(channel, userUuid)]
            });
        }

        logAdminAction("channel.announcement_create", "Created announcement channel", "channel", String(channel.id), {
            name: channel.name,
        });
        return Response.redirect(new URL("/admin?flash=Created+announcement+channel", req.url).toString(), 303);
    }

    if (url.pathname === "/admin/messages/delete" && req.method === "POST") {
        const form = await req.formData();
        const messageId = Number(form.get("message_id"));
        const channelId = Number(form.get("channel_id"));
        const redirectTarget = getAdminRedirectTarget(form.get("redirect_to"), `/admin/channels/${channelId}`);
        const message = messageId ? db.getChatMessage(messageId) : null;
        if (!message || message.channel_id !== channelId) {
            const errUrl = new URL(redirectTarget, req.url);
            errUrl.searchParams.set("error", "Message no longer exists in that channel.");
            return Response.redirect(errUrl.toString(), 303);
        }
        db.softDeleteChatMessage(messageId);

        for (const memberUuid of db.getChannelMembers(channelId)) {
            const ws = CONNECTED_USERS.get(memberUuid);
            if (ws) sendPacket(ws, "chat.ChatChannelMessageDeletePacket", { a: channelId, b: messageId });
        }

        logAdminAction("message.delete", "Deleted channel message", "chat_message", String(messageId), {
            channel_id: channelId,
            redirect_to: redirectTarget,
        });
        const successUrl = new URL(redirectTarget, req.url);
        successUrl.searchParams.set("flash", "Deleted message");
        return Response.redirect(successUrl.toString(), 303);
    }

    if (url.pathname === "/admin/sessions/close" && req.method === "POST") {
        const form = await req.formData();
        const hostUuid = String(form.get("host_uuid") ?? "").trim();
        const previousSession = hostUuid ? snapshotSession(getSession(hostUuid)) : null;
        if (!hostUuid || !previousSession) {
            return Response.redirect(new URL("/admin/sessions?error=Session+not+found", req.url).toString(), 303);
        }

        removeSession(hostUuid);
        broadcastSessionVisibilityChangeForAdmin(previousSession, null);
        logAdminAction("session.force_close", "Force closed live SPS session", "session", hostUuid, {
            world_name: previousSession.worldName,
            privacy: previousSession.privacy,
        });
        return Response.redirect(new URL("/admin/sessions?flash=Closed+session", req.url).toString(), 303);
    }

    if (url.pathname === "/admin/media/delete" && req.method === "POST") {
        const form = await req.formData();
        const mediaId = String(form.get("media_id") ?? "").trim();
        const redirectTarget = getAdminRedirectTarget(form.get("redirect_to"), "/admin/media");
        const media = mediaId ? db.getMediaById(mediaId) : null;
        if (!media) {
            const errUrl = new URL(redirectTarget, req.url);
            errUrl.searchParams.set("error", "Media not found");
            return Response.redirect(errUrl.toString(), 303);
        }

        db.deleteMediaById(mediaId);
        try {
            await unlink(`./uploads/${mediaId}.png`);
        } catch {}
        logAdminAction("media.delete", "Deleted uploaded media", "media", mediaId, {
            user_uuid: media.user_uuid,
            title: media.title,
        });
        const successUrl = new URL(redirectTarget, req.url);
        successUrl.searchParams.set("flash", "Deleted media");
        return Response.redirect(successUrl.toString(), 303);
    }

    if (url.pathname === "/admin/trusted-hosts" && req.method === "POST") {
        const form = await req.formData();
        const userUuid = String(form.get("user_uuid") ?? "").trim();
        const name = String(form.get("name") ?? "").trim();
        const domainsCsv = String(form.get("domains_csv") ?? "").trim();
        const redirectTarget = getAdminRedirectTarget(form.get("redirect_to"), "/admin/trusted-hosts");
        if (!userUuid || !name || !domainsCsv) {
            const errUrl = new URL(redirectTarget, req.url);
            errUrl.searchParams.set("error", "Player, name, and domains are required");
            return Response.redirect(errUrl.toString(), 303);
        }

        const trustedHost = createTrustedHost(userUuid, name, domainsCsv.split(","));
        logAdminAction("trusted_host.create", "Created trusted host entry", "trusted_host", trustedHost.id, {
            user_uuid: userUuid,
            domains: trustedHost.domains,
            name: trustedHost.name,
        });
        const successUrl = new URL(redirectTarget, req.url);
        successUrl.searchParams.set("flash", "Created trusted host");
        return Response.redirect(successUrl.toString(), 303);
    }

    if (url.pathname === "/admin/trusted-hosts/delete" && req.method === "POST") {
        const form = await req.formData();
        const userUuid = String(form.get("user_uuid") ?? "").trim();
        const trustedHostId = String(form.get("trusted_host_id") ?? "").trim();
        const redirectTarget = getAdminRedirectTarget(form.get("redirect_to"), "/admin/trusted-hosts");
        if (!userUuid || !trustedHostId || !deleteTrustedHost(userUuid, trustedHostId)) {
            const errUrl = new URL(redirectTarget, req.url);
            errUrl.searchParams.set("error", "Trusted host not found");
            return Response.redirect(errUrl.toString(), 303);
        }

        logAdminAction("trusted_host.delete", "Deleted trusted host entry", "trusted_host", trustedHostId, {
            user_uuid: userUuid,
        });
        const successUrl = new URL(redirectTarget, req.url);
        successUrl.searchParams.set("flash", "Deleted trusted host");
        return Response.redirect(successUrl.toString(), 303);
    }

    // ── Notices ──
    if (url.pathname === "/admin/notices" && req.method === "POST") {
        const form = await req.formData();
        const id = (form.get("id") as string)?.trim() || v4();
        const type = form.get("type") as string;
        const metadataRaw = (form.get("metadata") as string) || "{}";
        const dismissible = form.get("dismissible") === "1";
        const activeAfterStr = form.get("active_after") as string | null;
        const expiresAtStr = form.get("expires_at") as string | null;

        let metadata: Record<string, any>;
        try {
            metadata = JSON.parse(metadataRaw);
        } catch {
            return Response.redirect(new URL("/admin?error=Invalid+JSON+in+metadata+field", req.url).toString(), 303);
        }

        db.createNotice({
            id, type, metadata, dismissible,
            activeAfter: activeAfterStr ? new Date(activeAfterStr).getTime() : Date.now(),
            expiresAt: expiresAtStr ? new Date(expiresAtStr).getTime() : null,
        });

        logAdminAction("notice.create", "Created notice", "notice", id, {
            type,
            dismissible,
        });
        return Response.redirect(new URL(`/admin?flash=Created+${encodeURIComponent(id)}`, req.url).toString(), 303);
    }

    if (url.pathname === "/admin/notices/delete" && req.method === "POST") {
        const form = await req.formData();
        const id = (form.get("id") as string)?.trim();
        if (id) db.deleteNotice(id);
        if (id) {
            logAdminAction("notice.delete", "Deleted notice", "notice", id);
        }
        return Response.redirect(new URL(`/admin?flash=Deleted+${encodeURIComponent(id ?? "")}`, req.url).toString(), 303);
    }

    // ── Cosmetics ──
    if (url.pathname === "/admin/cosmetics" && req.method === "GET") {
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        const cosmetics = db.getAllCosmetics().sort((a: any, b: any) =>
            String(a.b ?? "").localeCompare(String(b.b ?? "")) || String(a.a ?? "").localeCompare(String(b.a ?? ""))
        );
        return new Response(cosmeticsPage(cosmetics, flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    if (url.pathname === "/admin/cosmetics" && req.method === "POST") {
        const form = await req.formData();
        const id = (form.get("id") as string)?.trim().toUpperCase();
        const type = (form.get("type") as string)?.trim().toUpperCase();
        const name = (form.get("name") as string)?.trim();
        const priceCoins = Number(form.get("price_coins") ?? 0);
        const tier = (form.get("tier") as string)?.trim().toUpperCase();
        const assetsRaw = (form.get("assets_json") as string) || "{}";

        if (!id || !type || !name) {
            const errUrl = new URL("/admin/cosmetics", req.url);
            errUrl.searchParams.set("error", "ID, Type, and Name are required.");
            return Response.redirect(errUrl.toString(), 303);
        }

        let assetsMap: Record<string, { a: string; b: string }>;
        try {
            assetsMap = JSON.parse(assetsRaw);
            if (typeof assetsMap !== "object" || Array.isArray(assetsMap)) throw new Error();
        } catch {
            const errUrl = new URL("/admin/cosmetics", req.url);
            errUrl.searchParams.set("error", "Assets JSON is invalid.");
            return Response.redirect(errUrl.toString(), 303);
        }

        const data: Record<string, any> = {
            a: id,
            b: type,
            c: { en_us: name, en_US: name },
            f: 0,
            h: [],
            i: Date.now(),
            m: { [type]: 20 },
            o: priceCoins,
            p: tier,
            q: assetsMap,
        };

        db.saveCosmeticById(id, data);
        broadcastCatalogUpdate();

        logAdminAction("cosmetic.create", "Saved cosmetic", "cosmetic", id, {
            type,
            tier,
            price_coins: priceCoins,
        });
        const successUrl = new URL("/admin/cosmetics", req.url);
        successUrl.searchParams.set("flash", `Added cosmetic "${id}".`);
        return Response.redirect(successUrl.toString(), 303);
    }

    if (url.pathname === "/admin/cosmetics/delete" && req.method === "POST") {
        const form = await req.formData();
        const id = (form.get("id") as string)?.trim();
        if (id) {
            db.deleteCosmeticById(id);
            broadcastCatalogUpdate();
            logAdminAction("cosmetic.delete", "Deleted cosmetic", "cosmetic", id);
        }

        const successUrl = new URL("/admin/cosmetics", req.url);
        successUrl.searchParams.set("flash", `Deleted cosmetic "${id}".`);
        return Response.redirect(successUrl.toString(), 303);
    }

    // ── Featured page ──
    if (url.pathname === "/admin/featured" && req.method === "GET") {
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        return new Response(featuredPage(db.getAllCosmetics(), db.getAllBundles(), flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    if (url.pathname === "/admin/featured/save" && req.method === "POST") {
        const form = await req.formData();
        const rawDraft = (form.get("draft_json") as string) || "{}";
        try {
            const parsed = JSON.parse(rawDraft);
            writeFeaturedJson(normalizeFeaturedJson(parsed));
            logAdminAction("featured.save", "Saved featured page draft", "featured", "default");
            return Response.redirect(new URL("/admin/featured?flash=Saved+featured+draft", req.url).toString(), 303);
        } catch {
            return Response.redirect(new URL("/admin/featured?error=Featured+draft+JSON+is+invalid", req.url).toString(), 303);
        }
    }

    if (url.pathname === "/admin/featured/add" && req.method === "POST") {
        const form = await req.formData();
        const itemType = (form.get("item_type") as string) ?? "COSMETIC";
        const rowIndex = Number(form.get("row_index") ?? -1);
        const width = Math.max(1, Math.min(FEATURED_COLUMNS, Number(form.get("width") ?? 1)));

        let item: FeaturedItem;
        if (itemType === "BUNDLE") {
            const bundleId = (form.get("bundle_id") as string)?.trim();
            if (!bundleId) return Response.redirect(new URL("/admin/featured?error=No+bundle+selected", req.url).toString(), 303);
            item = { type: "BUNDLE", bundle: bundleId, width };
        } else {
            const cosmeticId = (form.get("cosmetic_id") as string)?.trim();
            if (!cosmeticId) return Response.redirect(new URL("/admin/featured?error=No+cosmetic+selected", req.url).toString(), 303);
            item = { type: "COSMETIC", cosmetic: cosmeticId, settings: [], ...(width > 1 ? { width } : {}) };
        }

        const data = readFeaturedJson();
        const rows = getFeaturedRows(data);
        if (rowIndex < 0 || rowIndex >= rows.length) rows.push([item]);
        else rows[rowIndex].push(item);
        setFeaturedRows(data, rows);
        writeFeaturedJson(data);

        logAdminAction("featured.add_item", "Added item to featured draft", "featured", "default", {
            item_type: item.type,
            row_index: rowIndex,
        });
        return Response.redirect(new URL("/admin/featured?flash=Added+item", req.url).toString(), 303);
    }

    if (url.pathname === "/admin/featured/set-divider" && req.method === "POST") {
        const form = await req.formData();
        const rowIndex = Number(form.get("row_index"));
        const label = (form.get("label") as string)?.trim() ?? "";

        const data = readFeaturedJson();
        const page = data.pages[FEATURED_COLUMNS] as any;
        if (!page.dividers) page.dividers = {};
        if (label) page.dividers[String(rowIndex)] = [label];
        else delete page.dividers[String(rowIndex)];
        writeFeaturedJson(data);

        logAdminAction("featured.set_divider", "Updated featured divider", "featured", String(rowIndex), {
            label,
        });
        return Response.redirect(new URL("/admin/featured?flash=Divider+updated", req.url).toString(), 303);
    }

    if (url.pathname === "/admin/featured/remove-item" && req.method === "POST") {
        const form = await req.formData();
        const rowIndex = Number(form.get("row_index"));
        const itemIndex = Number(form.get("item_index"));

        const data = readFeaturedJson();
        const rows = getFeaturedRows(data);
        if (rows[rowIndex]) {
            rows[rowIndex].splice(itemIndex, 1);
            if (rows[rowIndex].length === 0) {
                rows.splice(rowIndex, 1);
                // Shift divider keys down
                const page = data.pages[FEATURED_COLUMNS] as any;
                if (page.dividers) {
                    const shifted: Record<string, any> = {};
                    for (const [k, v] of Object.entries(page.dividers)) {
                        const ki = Number(k);
                        if (ki < rowIndex) shifted[k] = v;
                        else if (ki > rowIndex) shifted[String(ki - 1)] = v;
                    }
                    page.dividers = shifted;
                }
            }
            setFeaturedRows(data, rows);
            writeFeaturedJson(data);
            logAdminAction("featured.remove_item", "Removed item from featured draft", "featured", `${rowIndex}:${itemIndex}`);
        }

        return Response.redirect(new URL("/admin/featured?flash=Removed+item", req.url).toString(), 303);
    }

    if (url.pathname === "/admin/featured/remove-row" && req.method === "POST") {
        const form = await req.formData();
        const rowIndex = Number(form.get("row_index"));

        const data = readFeaturedJson();
        const rows = getFeaturedRows(data);
        rows.splice(rowIndex, 1);

        // Shift divider keys
        const page = data.pages[FEATURED_COLUMNS] as any;
        if (page.dividers) {
            const shifted: Record<string, any> = {};
            for (const [k, v] of Object.entries(page.dividers)) {
                const ki = Number(k);
                if (ki < rowIndex) shifted[k] = v;
                else if (ki > rowIndex) shifted[String(ki - 1)] = v;
            }
            page.dividers = shifted;
        }

        setFeaturedRows(data, rows);
        writeFeaturedJson(data);

        logAdminAction("featured.remove_row", "Removed row from featured draft", "featured", String(rowIndex));
        return Response.redirect(new URL("/admin/featured?flash=Removed+row", req.url).toString(), 303);
    }

    if (url.pathname === "/admin/featured/clear" && req.method === "POST") {
        const data = readFeaturedJson();
        setFeaturedRows(data, []);
        (data.pages[FEATURED_COLUMNS] as any).dividers = {};
        writeFeaturedJson(data);
        logAdminAction("featured.clear", "Cleared featured draft", "featured", "default");
        return Response.redirect(new URL("/admin/featured?flash=Cleared+all+rows", req.url).toString(), 303);
    }

    if (url.pathname === "/admin/featured/randomize" && req.method === "POST") {
        const allCosmetics = db.getAllCosmetics().filter(
            (c: any) => typeof c?.a === "string" && typeof c?.b === "string" && c.b !== "ICON"
        );
        for (let i = allCosmetics.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [allCosmetics[i], allCosmetics[j]] = [allCosmetics[j], allCosmetics[i]];
        }
        const picked = allCosmetics.slice(0, 25);
        const rows: FeaturedItem[][] = [];
        for (let i = 0; i < picked.length; i += FEATURED_COLUMNS) {
            rows.push(picked.slice(i, i + FEATURED_COLUMNS).map((c: any) => ({
                type: "COSMETIC" as const, cosmetic: c.a, settings: [],
            })));
        }
        const data = readFeaturedJson();
        setFeaturedRows(data, rows);
        (data.pages[FEATURED_COLUMNS] as any).dividers = {};
        writeFeaturedJson(data);
        logAdminAction("featured.randomize", "Randomized featured draft", "featured", "default", {
            rows: rows.length,
        });
        return Response.redirect(new URL("/admin/featured?flash=Randomized+featured+page", req.url).toString(), 303);
    }

    // ── Bundles ──
    if (url.pathname === "/admin/bundles" && req.method === "GET") {
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        return new Response(bundlesPage(db.getAllCosmetics(), db.getAllBundles(), flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    if (url.pathname === "/admin/moderation" && req.method === "GET") {
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        return new Response(moderationPage(db.getAllUsers(), db.getAllReports(), db.getAllPunishments(), flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    const reportMatch = /^\/admin\/moderation\/reports\/(\d+)$/.exec(url.pathname);
    if (reportMatch && req.method === "GET") {
        const reportId = Number(reportMatch[1]);
        const report = db.getReport(reportId);
        if (!report) return new Response("Not Found", { status: 404 });
        const flash = url.searchParams.get("flash") ?? undefined;
        const flashErr = url.searchParams.get("error") ?? undefined;
        return new Response(reportDetailPage(report, db.getAllUsers(), db.getAllPunishments(), flash, flashErr), {
            headers: { "Content-Type": "text/html" },
        });
    }

    if (url.pathname === "/admin/bundles" && req.method === "POST") {
        const form = await req.formData();
        const id = (form.get("id") as string)?.trim().toUpperCase();
        const name = (form.get("name") as string)?.trim();
        const tier = (form.get("tier") as string)?.trim().toUpperCase();
        const discount = Number(form.get("discount") ?? 0);
        const rotateOnPreview = form.get("rotate_on_preview") === "1";
        const skinUsername = (form.get("skin_username") as string)?.trim();
        const cosmSlots = form.getAll("cosm_slot[]") as string[];
        const cosmIds = form.getAll("cosm_id[]") as string[];

        if (!id || !name) {
            const u = new URL("/admin/bundles", req.url);
            u.searchParams.set("error", "ID and Name are required.");
            return Response.redirect(u.toString(), 303);
        }

        // Build cosmetics map
        const cosmetics: Record<string, string> = {};
        for (let i = 0; i < cosmSlots.length; i++) {
            const slot = cosmSlots[i]?.trim();
            const cosm = cosmIds[i]?.trim();
            if (slot && cosm) cosmetics[slot] = cosm;
        }

        // Fetch skin
        let skin: { hash: string; model: string; name: string } | null = null;
        if (skinUsername) {
            skin = await fetchBundleSkin(skinUsername);
            if (!skin) {
                const u = new URL("/admin/bundles", req.url);
                u.searchParams.set("error", `Could not fetch skin for "${skinUsername}". Check the username and try again.`);
                return Response.redirect(u.toString(), 303);
            }
        }

        const bundle = { id, name, skin, tier, discount, rotate_on_preview: rotateOnPreview, cosmetics, settings: {} };
        db.saveBundleById(id, bundle);

        logAdminAction("bundle.create", "Saved bundle", "bundle", id, {
            tier,
            discount,
            cosmetic_count: Object.keys(cosmetics).length,
        });
        const u = new URL("/admin/bundles", req.url);
        u.searchParams.set("flash", `Created bundle "${id}".`);
        return Response.redirect(u.toString(), 303);
    }

    if (url.pathname === "/admin/bundles/delete" && req.method === "POST") {
        const form = await req.formData();
        const id = (form.get("id") as string)?.trim();
        if (id) db.deleteBundleById(id);
        if (id) {
            logAdminAction("bundle.delete", "Deleted bundle", "bundle", id);
        }
        const u = new URL("/admin/bundles", req.url);
        u.searchParams.set("flash", `Deleted bundle "${id}".`);
        return Response.redirect(u.toString(), 303);
    }

    if (url.pathname === "/admin/bundles/json" && req.method === "POST") {
        const form = await req.formData();
        const rawJson = (form.get("bundle_json") as string) || "{}";
        try {
            const parsed = JSON.parse(rawJson);
            const items = Array.isArray(parsed) ? parsed : [parsed];
            for (const item of items) {
                const id = String(item?.id ?? "").trim().toUpperCase();
                const name = String(item?.name ?? "").trim();
                if (!id || !name) {
                    throw new Error("Bundle JSON must include id and name.");
                }
                const bundle = {
                    id,
                    name,
                    skin: item?.skin ?? null,
                    tier: String(item?.tier ?? "EPIC").trim().toUpperCase(),
                    discount: Number(item?.discount ?? 0),
                    rotate_on_preview: Boolean(item?.rotate_on_preview),
                    cosmetics: typeof item?.cosmetics === "object" && item.cosmetics !== null && !Array.isArray(item.cosmetics) ? item.cosmetics : {},
                    settings: typeof item?.settings === "object" && item.settings !== null && !Array.isArray(item.settings) ? item.settings : {},
                };
                db.saveBundleById(id, bundle);
            }
            logAdminAction("bundle.bulk_save", "Saved bundle JSON payload", "bundle", null, {
                count: items.length,
            });
            const u = new URL("/admin/bundles", req.url);
            u.searchParams.set("flash", `Saved ${items.length} bundle JSON payload${items.length === 1 ? "" : "s"}.`);
            return Response.redirect(u.toString(), 303);
        } catch (error: any) {
            const u = new URL("/admin/bundles", req.url);
            u.searchParams.set("error", error?.message || "Bundle JSON is invalid.");
            return Response.redirect(u.toString(), 303);
        }
    }

    if (url.pathname === "/admin/moderation/report-status" && req.method === "POST") {
        const form = await req.formData();
        const reportId = Number(form.get("report_id"));
        const redirectTarget = getAdminRedirectTarget(form.get("redirect_to"), "/admin/moderation");
        const requestedStatus = String(form.get("status") ?? "PENDING").trim().toUpperCase();
        const status = REPORT_STATUSES.includes(requestedStatus) ? requestedStatus : "PENDING";
        db.updateReportStatus(reportId, status);
        logAdminAction("report.status_update", "Updated moderation report status", "report", String(reportId), {
            status,
        });
        const successUrl = new URL(redirectTarget, req.url);
        successUrl.searchParams.set("flash", "Updated report status");
        return Response.redirect(successUrl.toString(), 303);
    }

    if (url.pathname === "/admin/moderation/punish" && req.method === "POST") {
        const form = await req.formData();
        const userUuid = String(form.get("user_uuid") ?? "").trim();
        const redirectTarget = getAdminRedirectTarget(form.get("redirect_to"), "/admin/moderation");
        const requestedType = String(form.get("punishment_type") ?? "SOCIAL_BAN").trim().toUpperCase();
        const punishmentType = requestedType === "PERMANENT_BAN" ? "PERMANENT_BAN" : "SOCIAL_BAN";
        const expiresAtRaw = String(form.get("expires_at") ?? "").trim();
        const reason = String(form.get("reason") ?? "").trim();
        const reportId = Number(form.get("report_id") ?? 0);
        if (!userUuid) {
            const errUrl = new URL(redirectTarget, req.url);
            errUrl.searchParams.set("error", "Player is required");
            return Response.redirect(errUrl.toString(), 303);
        }
        db.upsertPunishment(
            userUuid,
            punishmentType,
            punishmentType === "PERMANENT_BAN" || !expiresAtRaw ? null : new Date(expiresAtRaw).getTime(),
            reason || null
        );
        if (reportId) {
            db.updateReportStatus(reportId, "ACTIONED");
        }
        pushLivePunishmentUpdate(userUuid, true);
        logAdminAction("punishment.save", reportId ? "Saved punishment from report review" : "Saved punishment", "user", userUuid, {
            punishment_type: punishmentType,
            expires_at: punishmentType === "PERMANENT_BAN" || !expiresAtRaw ? null : new Date(expiresAtRaw).getTime(),
            report_id: reportId || null,
        });
        const successUrl = new URL(redirectTarget, req.url);
        successUrl.searchParams.set("flash", reportId ? "Saved punishment and marked report actioned" : "Saved punishment");
        return Response.redirect(successUrl.toString(), 303);
    }

    if (url.pathname === "/admin/moderation/clear" && req.method === "POST") {
        const form = await req.formData();
        const userUuid = String(form.get("user_uuid") ?? "").trim();
        const redirectTarget = getAdminRedirectTarget(form.get("redirect_to"), "/admin/moderation");
        if (userUuid) {
            db.clearPunishment(userUuid);
            pushLivePunishmentUpdate(userUuid, false);
            logAdminAction("punishment.clear", "Cleared punishment", "user", userUuid);
        }
        const successUrl = new URL(redirectTarget, req.url);
        successUrl.searchParams.set("flash", "Cleared punishment");
        return Response.redirect(successUrl.toString(), 303);
    }

    return new Response("Not Found", { status: 404 });
}
