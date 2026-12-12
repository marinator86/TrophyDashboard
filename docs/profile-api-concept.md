# Hosted profile API for PSNProfiles and SteamHunters

Deploy a read-only JSON API that looks up public PSNProfiles and SteamHunters data on demand. A hosted browser reads the source pages. Source-specific parsers handle known layouts, and a free OpenRouter model helps map labels from unfamiliar layouts. The first release serves the local TrophyDashboard and authenticated API clients.

The API is a standalone service with its own HTTPS base URL, deployment and secrets. It runs independently of the local Python server, Playnite and the GitHub Pages export. The dashboard can call it as a client. The [Node.js spike](../services/profile-api/README.md) implements the two profile summary routes and documents its deployment and access status.

## API contract

All data routes require an HTTPS bearer token. Clients provide IDs from their own configuration. The service validates them and builds the source URLs from fixed route templates. Steam IDs remain strings throughout so JavaScript can preserve all 64 bits.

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

Errors use `{ "error": { "code": "…", "message": "…" } }`. Use `400` for invalid input, `401` for missing or invalid credentials, `403 PROFILE_PRIVATE` for explicitly private profiles, and `404 NOT_FOUND` when the source confirms a missing profile or game. Use `429` for the caller's rate limit and `503 SOURCE_UNAVAILABLE` for a source block, timeout, unreadable page, or exhausted service quota. Include `Retry-After` when the retry time is known.

## Browser and model

1. Use a documented SteamHunters API for a resource when the maintainer supports this use and it provides the required fields. Otherwise, use the site's permitted public pages. The existing dashboard links to PSNProfiles profile pages and to SteamHunters game progress under `/profiles/{steamId64}/apps/{appId}/achievements`.
2. Read each page with Chromium over the Chrome DevTools Protocol (CDP). Launch a fresh browser process for each lookup. In the Compose deployment the API sends CDP messages to a browser container dedicated to that source, which stores its Chromium profile in a named volume. Render accepted pages with JavaScript, first-party cookies and read-only resources from the profile's own origin. Check the initial response at the fixed HTTPS source URL before allowing it to render. Redirects, access challenges, timeouts, missing pages and explicitly private profiles end the lookup. Close the browser before calling the model.
3. Extract structured page data and labeled rows with provider-specific parsers. When a recognizable public page contains unfamiliar labels, send only the relevant labels and opaque evidence IDs to OpenRouter. Keep handles, free-text profile content, raw HTML and secrets out of model requests. The model only maps evidence IDs to allowed fields and has no browser or tools. Application code reads and parses the values from the original evidence.
4. Call OpenRouter Chat Completions with `model: "openrouter/free"`, `response_format` set to a strict JSON Schema, and `provider.require_parameters: true`. Validate the result locally against both the schema and the source evidence, including the field's expected section and value range. Reject unsupported mappings. If the required record still cannot be verified, return a valid stale snapshot if eligible or a `503`. Configure only free routing. [OpenRouter Free Models Router](https://openrouter.ai/openrouter/free) · [Structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs)

## Hosting and quotas

- Deploy the API and Chromium in separate containers on a Linux host. Run both as unprivileged users, use a reverse proxy for HTTPS, and persist normalized snapshots and quotas in SQLite. Set `PROFILE_API_TOKEN` and `OPENROUTER_API_KEY` as server-side environment secrets. Publish only the HTTP service through the reverse proxy.
- Cache successful lookups by source, resource, ID and page for six hours. Coalesce concurrent refreshes for the same key. If a timeout, upstream rate limit, or quota exhaustion prevents a refresh, return a snapshot up to 24 hours old with its original `fetchedAt` and `freshness: "stale"`. Delete affected snapshots once the source confirms that the profile or game is private or gone. Evict expired rows and keep raw page content out of storage.
- Admit at most one browser refresh at a time and cap the pilot at 40 launches per UTC day. Test browser startup, process cleanup and resource usage on the deployment host before enabling either source.
- OpenRouter advertises 50 free requests per day on its Free plan. Check the deployed key's quota and start with at most 40 model calls per day and one per refresh. Cache hits and successful deterministic parses use zero model calls. Respect upstream retry hints and keep the deployment on free inference when the allowance runs out. [OpenRouter pricing](https://openrouter.ai/pricing/) · [OpenRouter rate limits](https://openrouter.ai/docs/api_reference/limits)

## Dashboard integration and rollout

1. Make one on-demand request for a known public profile from each source. Report upstream access denials or verification responses to the caller. SteamHunters' maintainer describes an API that could supply a structured response. The applicable profile and achievement routes and their access conditions still need confirmation. [SteamHunters maintainer update](https://www.patreon.com/steamhunters/posts/use-steam-to-by-70014543)
2. Check both adapters against saved public fixtures for counts, progress, hidden values, empty lists and pagination. Exercise the model fallback with a modified layout, then check stale responses, invalid output, access blocks and quota exhaustion. From staging, verify a live lookup and a cache hit for each source before enabling that source in the pilot.
3. Add an opt-in refresh action to the local Updates tab. Have `dashboard_server.py` call the hosted API using server-side configuration. For the configured PSN profile, map observed ranks into `ranks.latest` and `ranks.history` through the existing community persistence code. Import the country rank only when the country codes match, and use `fetchedAt` to prevent older snapshots or repeated cache hits from creating misleading history. Profile game progress can be displayed in the refresh result. First and latest achiever snapshots remain available through `/api/inbox` and manual imports. GitHub Pages continues to publish static exports without service credentials.
4. Deploy the authenticated pilot. Track cache hits, browser seconds, model calls, source blocks and extraction failures using counts and timings. Keep profile IDs, page contents, prompts and credentials out of operational logs.
