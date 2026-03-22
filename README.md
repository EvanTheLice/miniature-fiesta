# Open Connection Manager (EssentialWS)

Private Essential backend implementation built with Bun and SQLite.

This project is a clean-room protocol implementation based on public reverse-engineering notes and packet research, not on official Essential source code.

## What It Covers

- WebSocket CM/signaling endpoint for Essential clients
- SQLite-backed users, relationships, chat, skins, outfits, emote wheels, punishments, and notices
- Cosmetic catalog hosting and local asset delivery
- SPS / UPnP session visibility and invite policy
- Optional built-in UDP ICE listener for local/private testing
- External TURN-friendly deployment for VPS setups

## Quick Start

```bash
bun install
bun run seed
bun start
```

Default CM endpoint:

```text
ws://127.0.0.1:8080/v1
```

## Environment

| Variable | Description | Default |
|---|---|---|
| `PORT` | HTTP / WebSocket listen port | `8080` |
| `ESSENTIAL_PATH` | Essential websocket path | `/v1` |
| `MEDIA_BASE_URL` | Public base URL for uploads and cosmetic assets | `http://127.0.0.1:8080` |
| `ESSENTIAL_INTERNAL_ICE_ENABLED` | Enable the built-in UDP ICE listener | `true` |
| `ESSENTIAL_ICE_HOST` | UDP bind host for built-in ICE | `0.0.0.0` |
| `ESSENTIAL_ICE_PORT` | UDP bind port for built-in ICE | `3478` |
| `ESSENTIAL_ICE_PUBLIC_IP` | Public IPv4 advertised by built-in ICE | auto |
| `ESSENTIAL_ICE_RELAY_PORT_MIN` | Optional fixed relay range start | unset |
| `ESSENTIAL_ICE_RELAY_PORT_MAX` | Optional fixed relay range end | unset |
| `ESSENTIAL_PING_PROXY_TIMEOUT_MS` | Minecraft status ping proxy timeout | `3000` |

## VPS Notes

For real internet play, especially across mobile networks, CGNAT, VPNs, or distant regions, the built-in ICE support is usually not enough on its own.

Recommended production-ish layout:

- `EssentialWS` for CM/signaling and HTTP assets
- `coturn` for STUN/TURN relay
- `pm2` or another process manager for Bun

If you use external TURN:

- set `ESSENTIAL_INTERNAL_ICE_ENABLED=false`
- keep `EssentialWS` on `8080`
- run `coturn` on `3478`
- open your TURN relay UDP range, for example `50000-50127`

## Disclaimer

Educational and private testing use only. This project is not affiliated with the official Essential team.
