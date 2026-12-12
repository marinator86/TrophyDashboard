# Trophy profile API spike

This standalone Node.js service imports profile stats from a visible Chromium session over the Chrome DevTools Protocol (CDP). It stores normalized snapshots in SQLite and optionally maps unfamiliar statistics labels using OpenRouter's `openrouter/free` router. The dashboard and Playnite can be offline while the service runs.

| GET route | Response |
| --- | --- |
| `/healthz` | Liveness. |
| `/v1/psnprofiles/profiles/{onlineId}` | Last imported display name, trophy level, trophy counts and ranks when present. |
| `/v1/steamhunters/profiles/{steamId64}` | Last imported display name, achievement count, completed-game count and rank when present. |

Profile routes require `Authorization: Bearer <PROFILE_API_TOKEN>`. A snapshot expires six hours after its last import. If no current snapshot exists, the API responds with `503 PROFILE_NOT_IMPORTED`.

## Start the service

Set `PROFILE_API_TOKEN` and at least one of `ASSISTED_PSN_ONLINE_ID` or `ASSISTED_STEAM_ID64` in the environment or an ignored `.env` file in this directory. `ASSISTED_SYNC_SECONDS` defaults to 60.

### Local Chromium

The Compose overlay adds a visible Chromium container with a persistent profile volume. The browser viewer binds to port 15800 on localhost. CDP stays on the Compose network.

```sh
docker compose -f compose.yaml -f compose.assisted.yaml up -d --build
```

### Remote Chromium

If an agent sets up Chromium on a Raspberry Pi, NAS or another LAN host, run the base Compose file. Set the private HTTP CDP endpoint and the interactive viewer URL in `.env`.

```dotenv
ASSISTED_CDP_HOST=raspi.home.arpa
ASSISTED_CDP_PORT=9222
ASSISTED_BROWSER_URL=http://raspi.home.arpa:5800/
```

The remote browser needs Chromium remote debugging, a persistent profile and an interactive browser viewer. The pinned Chromium image in `compose.assisted.yaml` supports ARM64 and AMD64. Ensure the API container can resolve and reach the CDP endpoint. Keep CDP private and use a separate Chromium profile for imports.

```sh
docker compose up -d --build
```

## Verification and periodic imports

Open the [local import status page](http://127.0.0.1:8787/) and select **Open Chromium**. When the importer first connects, it opens any configured profile whose tab is missing. Complete any site verification in the browser viewer and leave the profile tabs open. The importer reads the loaded tabs at the configured interval without reloading them. Refresh a tab in Chromium when you want the latest source data. The status page shows the time of the last successful import.

For a one-off import, open the target profile in Chromium and append `/open-tab` to its authenticated API route. The route reads that tab and updates the same snapshot as the periodic import.

## Hosting and tests

For a web deployment, put an HTTPS reverse proxy in front of the API's loopback port (8787 by default, configurable via `PROFILE_API_HOST_PORT`). Compose stores snapshots and model quotas in the `profile-data` volume. To enable the optional label mapping, set `ENABLE_OPENROUTER=true` and `OPENROUTER_API_KEY`. To disable a source, set `ENABLE_PSNPROFILES=false` or `ENABLE_STEAMHUNTERS=false`.

Run `npm test` with Node.js 24.2 or newer. The test suite also exercises the visible browser against synthetic profiles when run against a local Compose stack.

```sh
docker compose -f compose.yaml -f compose.assisted.yaml exec -T -e CDP_FIXTURE_HOST=api api npm test
```
