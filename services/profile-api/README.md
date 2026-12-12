# Trophy profile API spike

This standalone Node.js service drives Chromium directly through the Chrome DevTools Protocol (CDP). It uses SQLite for a six-hour profile cache and lookup budgets, and optionally maps unfamiliar statistics labels using a free model through `openrouter/free`. The dashboard and Playnite can be offline while the service runs.

| GET route | Spike response |
| --- | --- |
| `/healthz` | Liveness, without external calls. |
| `/v1/psnprofiles/profiles/{onlineId}` | Profile name, trophy level, trophy counts and ranks when present in recognized profile markup. |
| `/v1/steamhunters/profiles/{steamId64}` | Profile name, achievement count, completed-game count and rank when present in recognized profile markup. |

Profile routes require `Authorization: Bearer <PROFILE_API_TOKEN>`. Chromium renders public profile pages with JavaScript and first-party cookies. In Docker Compose, each source uses its own profile volume for persistent cookies and site storage across browser launches. Each lookup starts a new Chromium process. Browser verification responses return `503 SOURCE_UNAVAILABLE` before rendering. See the [API concept](../../docs/profile-api-concept.md) for the full design, including game lists and per-game achievements.

## Run in containers

Docker Compose starts an API container and one Chromium container per source. The API sends raw CDP commands over the private Compose network. The selected browser container forwards those commands to a Chromium process using its site-specific profile volume. Docker publishes only the HTTP API, bound to `127.0.0.1`.

Set `PROFILE_API_TOKEN` in the environment or an ignored `.env` file, then run:

```sh
docker compose up -d --build
curl -fsS http://127.0.0.1:8787/healthz
docker compose exec -T -e CDP_FIXTURE_HOST=api -e CDP_EXPECT_PERSISTENCE=true api npm test
```

The test command exercises both profile routes against synthetic pages. It verifies script-rendered stats, first-party cookies, cookie persistence across browser launches, separation between sources, and stopping at verification pages.

## Import from a visible browser

Choose the profiles to import in `.env`. Set `ASSISTED_PSN_ONLINE_ID` to a PSN Online ID and/or `ASSISTED_STEAM_ID64` to a 17-digit SteamID. `ASSISTED_SYNC_SECONDS` defaults to 60.

### Local Chromium

The optional overlay adds visible Chromium in a separate container with its own persistent profile. It uses the base image pinned by the NAS browser project. Only the graphical interface is published on localhost.

```sh
docker compose -f compose.yaml -f compose.assisted.yaml up -d --build
```

### Remote Chromium

For a browser your agent sets up on a Raspberry Pi or another LAN machine, use the base Compose file. Give the API the address of the remote browser’s private HTTP CDP endpoint and the URL of its interactive GUI. The API container must be able to resolve and reach the CDP host. Keep that endpoint on the private network, reachable only by the API host, and use a separate Chromium profile for these imports.

```dotenv
ASSISTED_CDP_HOST=raspi.home.arpa
ASSISTED_CDP_PORT=9222
ASSISTED_BROWSER_URL=http://raspi.home.arpa:5800/
```

The remote setup needs Chromium remote debugging enabled, a persistent profile volume, and an interactive browser viewer. The pinned jlesage image in `compose.assisted.yaml` supports both ARM64 and AMD64. Start the API with `docker compose up -d --build` after the remote browser is ready.

### Verification and periodic imports

Open the [local import status page](http://127.0.0.1:8787/) and use **Open Chromium**. On startup the importer opens each configured profile if its matching tab is absent. Complete any site verification in the browser viewer and leave the profile tabs open. The importer reads the loaded tabs at the configured interval and writes their snapshots to the regular bearer-protected API routes. It never schedules a tab reload. If a page’s stats are stale or you close its tab, refresh or reopen it in Chromium. The status page shows when the latest successful import was read.

For a one-off import, open the target profile in Chromium and append `/open-tab` to its API route. The regular automatic lookup routes still use their own Chromium profiles.

## Run directly with Node.js

Install Node.js 24.2 or newer and Chromium. From this directory set `PROFILE_API_TOKEN` in the environment or an ignored `.env` file. Set `CHROMIUM_PATH` to an absolute path if Chromium is unavailable as `chromium` on the system path. The default liveness URL is `http://127.0.0.1:8787/healthz`.

```sh
npm test
npm start
```

Set `CHROMIUM_PATH` in the test environment to include the local CDP integration test. The tests use synthetic profiles and a mocked OpenRouter response.

## Host the API

Run the Compose stack and put an HTTPS reverse proxy in front of the API's loopback port. Compose stores snapshots and quotas in the `profile-data` volume. For a direct deployment on Linux, run `src/server.js` as an unprivileged service account with sandboxed Chromium installed and set `PROFILE_DB_PATH` to a persistent file writable by that account. Use one API process per browser container.

| Environment variable | Purpose |
| --- | --- |
| `PROFILE_API_TOKEN` | Generated API bearer token. |
| `CHROMIUM_PATH` | Browser executable, default `chromium`. |
| `CHROMIUM_CDP_HOST`, `STEAMHUNTERS_CDP_HOST`, `CHROMIUM_CDP_PORT` | Private raw CDP endpoints. Compose uses `browser:9222` for PSNProfiles and `browser-steamhunters:9222` for SteamHunters. A direct Node.js run launches the local executable when the hosts are unset. |
| `CHROMIUM_PROFILE_DIR` | Browser container's profile directory, backed by a separate named volume for each source. |
| `PROFILE_API_HOST_PORT` | Compose HTTP port on `127.0.0.1`, default `8787`. |
| `PROFILE_DB_PATH` | SQLite file, default `profile-api.sqlite` in the working directory. |
| `ENABLE_PSNPROFILES`, `ENABLE_STEAMHUNTERS` | Both sources are available for authenticated, on-demand requests by default. Set either to `false` to disable it. |
| `ENABLE_OPENROUTER`, `OPENROUTER_API_KEY` | Enable the free-model fallback for allowlisted metric labels when the enabled sources support that use. |

Check `/healthz` after deployment, then request one public profile at a time. The service runs on demand, serves recent results from its cache and reports upstream access denials to the API caller. The local dashboard can later call the API with the bearer token kept on the local server.
