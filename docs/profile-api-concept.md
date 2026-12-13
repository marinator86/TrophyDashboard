# Hosted profile API for PSNProfiles and SteamHunters

Deploy a JSON API that serves imported public PSNProfiles and SteamHunters data. The service reads open profile tabs in a visible Chromium session over CDP and uses source-specific parsers for known layouts. The first release serves the local TrophyDashboard and authenticated API clients.

The API is a standalone service with its own HTTPS base URL, deployment and secrets. It runs independently of the local Python server, Playnite and the GitHub Pages export. The dashboard can call it as a client. The [Node.js spike](../services/profile-api/README.md) implements the two profile summary routes and documents its deployment and access status.

## API contract for the dashboard integration

All data routes require a bearer token over HTTPS. The service validates profile IDs and builds source URLs from fixed templates. Steam IDs remain strings throughout so JavaScript can preserve all 64 bits. Recent games, achievement routes and pagination in this section describe a future extension of the profile summary spike.

| Route | Data returned |
| --- | --- |
| `GET /v1/psnprofiles/profiles/{onlineId}` | Public display name, trophy level and counts by tier, world rank, country rank and country code where displayed, and up to 10 recent game rows visible on the profile. |
| `GET /v1/steamhunters/profiles/{steamId64}` | Public display name, achievement and completed-game counts, rank where displayed, and up to 10 recent game rows visible on the profile. |
| `GET /v1/steamhunters/profiles/{steamId64}/apps/{appId}/achievements` | Public progress for the selected Steam game and one source page of achievements with names, unlock status, unlock time and global rarity where displayed. Return a nullable `nextCursor` for the next page. A cursor can select only a validated page of the same resource. |
| `GET /healthz` | Liveness. This route makes no upstream requests. |

Each successful data response includes the source URL, an ISO 8601 UTC observation timestamp (`fetchedAt`) and freshness (`fresh` or `stale`). An observed zero is `0`. A field the source hides or omits is `null`, including a whole list if its visibility is unknown. An observed empty list is `[]`. Ranks and rarity are reported as published by the source.

Game rows include the source's game ID, title, source URL and progress where available. Achievement rows include the source achievement ID, title, `unlocked`, `unlockedAt` and `rarityPct`. Ranks and counts are integers, percentages are numbers from 0 to 100, and timestamps with a known time zone are normalized to UTC.

Example `200` response for a PSNProfiles lookup with illustrative data:

```json
{
  "source": "psnprofiles",
  "sourceUrl": "https://psnprofiles.com/ExamplePlayer",
  "fetchedAt": "2026-12-12T10:30:00Z",
  "freshness": "fresh",
  "data": {
    "onlineId": "ExamplePlayer",
    "displayName": "ExamplePlayer",
    "trophyLevel": 221,
    "trophyCounts": { "platinum": 12, "gold": 76, "silver": 190, "bronze": 680 },
    "ranks": { "world": 78210, "country": null, "countryCode": null },
    "recentGames": []
  }
}
```

Errors use `{ "error": { "code": "…", "message": "…" } }`. The API returns `403 PROFILE_PRIVATE` or `404 NOT_FOUND` when visible page content confirms the condition. If no cached snapshot is available, a missing or unready profile tab returns `409`.

## Browser and parsing

1. Use a persistent interactive Chromium container on the API host or another LAN machine. The first API request for a configured profile opens its tab if needed. The status page guides the user to the browser viewer to finish any site verification.
2. Read the rendered tab over CDP only when an authenticated request needs a new snapshot. Reuse a snapshot younger than the configured cache age, which defaults to 60 seconds. The viewer stays open and the user decides when to reload a tab. Each successful import replaces the profile snapshot.
3. Extract structured page data and recognized labels with source-specific parsers. Return `null` for individual fields that cannot be read. If no statistic can be read, keep the last successful snapshot until it expires.

## Hosting

- Use GitHub Codespaces as the default trial deployment. Run the API and Chromium in separate Compose containers. Forward only the HTTP API as a public HTTPS port and keep the Chromium viewer private. On a standalone Linux host, use an HTTPS reverse proxy for the API. Set `PROFILE_API_TOKEN` as a server-side secret and persist normalized snapshots in SQLite. [Deployment and access](../services/profile-api/README.md#default-deployment-in-github-codespaces)
- Cache successful imports by source and profile ID. Retain the last snapshot for six hours or the configured cache age, whichever is longer. Coalesce concurrent imports for the same profile. Delete affected snapshots when an import confirms the profile is private or gone. Evict expired rows and keep raw page content out of storage.
- Read one profile tab at a time. Test connectivity between the browser host and API host before enabling either source.

## Dashboard integration and rollout

1. Open a known public profile from each source and verify the import status and API snapshot. SteamHunters' maintainer describes an API that could supply a structured response. The applicable profile and achievement routes and their access conditions still need confirmation. [SteamHunters maintainer update](https://www.patreon.com/steamhunters/posts/use-steam-to-by-70014543)
2. Check both adapters against profile fixtures for counts and hidden values. From staging, verify the import and cached API response for each source before enabling it in the pilot.
3. Add an opt-in refresh action to the local Updates tab. Have `dashboard_server.py` call the hosted API using server-side configuration. For the configured PSN profile, map observed ranks into `ranks.latest` and `ranks.history` through the existing community persistence code. Import the country rank only when the country codes match, and use `fetchedAt` to prevent older snapshots or repeated cache hits from creating misleading history. Profile game progress can be displayed in the refresh result. First and latest achiever snapshots remain available through `/api/inbox` and manual imports. GitHub Pages continues to publish static exports without service credentials.
4. Deploy the authenticated pilot. Track cache hits, browser seconds, source blocks and extraction failures using counts and timings. Keep profile IDs, page contents and credentials out of operational logs.
