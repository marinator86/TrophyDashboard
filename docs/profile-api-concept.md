# Hosted profile API for PSNProfiles and SteamHunters

Deploy a JSON API that serves imported public PSNProfiles and SteamHunters data. The service reads open profile tabs in a visible Chromium session over CDP. Source-specific parsers handle known layouts, and a free OpenRouter model helps map labels from unfamiliar layouts. The first release serves the local TrophyDashboard and authenticated API clients.

The API is a standalone service with its own HTTPS base URL, deployment and secrets. It runs independently of the local Python server, Playnite and the GitHub Pages export. The dashboard can call it as a client. The [Node.js spike](../services/profile-api/README.md) implements the two profile summary routes and documents its deployment and access status.

## API contract for the dashboard integration

All data routes require a bearer token over HTTPS. The service validates profile IDs and builds source URLs from fixed templates. Steam IDs remain strings throughout so JavaScript can preserve all 64 bits. Recent games, achievement routes and pagination in this section describe a future extension of the profile summary spike.

| Route | Data returned |
| --- | --- |
| `GET /v1/psnprofiles/profiles/{onlineId}` | Public display name, trophy level and counts by tier, world rank, country rank and country code where displayed, and up to 10 recent game rows visible on the profile. |
| `GET /v1/steamhunters/profiles/{steamId64}` | Public display name, achievement and completed-game counts, rank where displayed, and up to 10 recent game rows visible on the profile. |
| `GET /v1/steamhunters/profiles/{steamId64}/apps/{appId}/achievements` | Public progress for the selected Steam game and one source page of achievements with names, unlock status, unlock time and global rarity where displayed. Return a nullable `nextCursor` for the next page. A cursor can select only a validated page of the same resource. |
| `GET /healthz` | Liveness. This route makes no upstream requests. |

Each successful data response includes the source URL, an ISO 8601 UTC observation timestamp (`fetchedAt`) and freshness (`fresh`). An observed zero is `0`. A field the source hides or omits is `null`, including a whole list if its visibility is unknown. An observed empty list is `[]`. Ranks and rarity are reported as published by the source.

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

Errors use `{ "error": { "code": "…", "message": "…" } }`. Profile requests return `503 PROFILE_NOT_IMPORTED` when no current snapshot exists. A manual import reports `403 PROFILE_PRIVATE` or `404 NOT_FOUND` when visible page content confirms the condition, and `409` when the profile tab is missing or still needs attention.

## Browser and model

1. Use a persistent interactive Chromium container on the API host or another LAN machine. The importer opens configured profile tabs when it first connects. The status page guides the user to the browser viewer to finish any site verification.
2. Read the rendered profile tabs at regular intervals using CDP. The viewer stays open and the user decides when to reload a tab. Each successful import replaces the profile snapshot. Profile API reads use that snapshot.
3. Extract structured page data and labeled rows with provider-specific parsers. When a recognizable public page contains unfamiliar labels, send only the relevant labels and opaque evidence IDs to OpenRouter. Keep handles, free-text profile content, raw HTML and secrets out of model requests. The model only maps evidence IDs to allowed fields and has no browser or tools. Application code reads and parses the values from the original evidence.
4. Call OpenRouter Chat Completions with `model: "openrouter/free"`, `response_format` set to a strict JSON Schema, and `provider.require_parameters: true`. Validate the result locally against the schema and source evidence, including the field's expected section and value range. Keep the last snapshot until it expires when an import fails to map the required statistics. [OpenRouter Free Models Router](https://openrouter.ai/openrouter/free) · [Structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs)

## Hosting and quotas

- Deploy the API and Chromium in separate containers on a Linux host. Run both as unprivileged users, use a reverse proxy for HTTPS, and persist normalized snapshots and quotas in SQLite. Set `PROFILE_API_TOKEN` and `OPENROUTER_API_KEY` as server-side environment secrets. Publish only the HTTP service through the reverse proxy.
- Cache successful imports by source and profile ID for six hours. Coalesce concurrent imports for the same profile. Delete affected snapshots when an import confirms the profile is private or gone. Evict expired rows and keep raw page content out of storage.
- Read one profile tab at a time. Test connectivity between the browser host and API host before enabling either source.
- OpenRouter advertises 50 free requests per day on its Free plan. Check the deployed key's quota and start with at most 40 model calls per day and one per refresh. Cache hits and successful deterministic parses use zero model calls. Respect upstream retry hints and keep the deployment on free inference when the allowance runs out. [OpenRouter pricing](https://openrouter.ai/pricing/) · [OpenRouter rate limits](https://openrouter.ai/docs/api_reference/limits)

## Dashboard integration and rollout

1. Open a known public profile from each source and verify the import status and API snapshot. SteamHunters' maintainer describes an API that could supply a structured response. The applicable profile and achievement routes and their access conditions still need confirmation. [SteamHunters maintainer update](https://www.patreon.com/steamhunters/posts/use-steam-to-by-70014543)
2. Check both adapters against profile fixtures for counts and hidden values. Exercise the model fallback with a modified layout and check invalid output and quota exhaustion. From staging, verify the import and cached API response for each source before enabling it in the pilot.
3. Add an opt-in refresh action to the local Updates tab. Have `dashboard_server.py` call the hosted API using server-side configuration. For the configured PSN profile, map observed ranks into `ranks.latest` and `ranks.history` through the existing community persistence code. Import the country rank only when the country codes match, and use `fetchedAt` to prevent older snapshots or repeated cache hits from creating misleading history. Profile game progress can be displayed in the refresh result. First and latest achiever snapshots remain available through `/api/inbox` and manual imports. GitHub Pages continues to publish static exports without service credentials.
4. Deploy the authenticated pilot. Track cache hits, browser seconds, model calls, source blocks and extraction failures using counts and timings. Keep profile IDs, page contents, prompts and credentials out of operational logs.
