# Trophy profile API spike

This standalone Node.js service imports profile stats from a visible Chromium session over the Chrome DevTools Protocol (CDP). Source-specific parsers extract recognized statistics and store normalized snapshots in SQLite. The dashboard and Playnite can be offline while the service runs.

| GET route | Response |
| --- | --- |
| `/healthz` | Liveness. |
| `/v1/psnprofiles/profiles/{onlineId}` | Last imported display name, trophy level, trophy counts and ranks when present. |
| `/v1/steamhunters/profiles/{steamId64}` | Last imported display name, achievement count, completed-game count and rank when present. |

Profile routes require `Authorization: Bearer <PROFILE_API_TOKEN>`. A request returns the snapshot while it is younger than `PROFILE_CACHE_SECONDS` (60 seconds by default). A request with an older or missing snapshot reads the open tab. If that read fails, a previous snapshot can be served as `stale` for up to six hours after its import. The retention window grows to match the configured cache age if it exceeds six hours.

## Current test deployment

The [test API](https://scaling-umbrella-q57xg6wjp29qr-8787.app.github.dev/) is available for testing until **14 December 2026 at 12:00 CET (11:00 UTC)**. The public [health endpoint](https://scaling-umbrella-q57xg6wjp29qr-8787.app.github.dev/healthz) responds while the Codespace is running. GitHub stops idle Codespaces after 30 minutes by default. The operator resumes it for test sessions during this window to preserve included compute time. [GitHub Codespaces timeouts](https://docs.github.com/en/codespaces/setting-your-user-preferences/setting-your-timeout-period-for-github-codespaces)

Ask the deployment operator for the API bearer token through a private channel. The token grants access to the profile routes. The Chromium viewer requires the Codespace owner's GitHub session. Ask the operator to open the requested profile and handle any site verification if the API reports that its tab is missing or still loading.

Enter the token at the prompt in a Bash terminal and try both verified test profiles.

```bash
base=https://scaling-umbrella-q57xg6wjp29qr-8787.app.github.dev
read -rs -p 'Profile API token: ' PROFILE_API_TOKEN
printf '\n'
curl -fsS -H "Authorization: Bearer ${PROFILE_API_TOKEN}" \
  "$base/v1/psnprofiles/profiles/The_X_Detective"
curl -fsS -H "Authorization: Bearer ${PROFILE_API_TOKEN}" \
  "$base/v1/steamhunters/profiles/76561197982003783"
unset PROFILE_API_TOKEN
```

## Default deployment in GitHub Codespaces

1. On the repository branch containing `services/profile-api`, open **Code → Codespaces → Create codespace**. Open the Codespace in the browser or VS Code. [Creating a Codespace](https://docs.github.com/en/codespaces/developing-in-a-codespace/creating-a-codespace-for-a-repository)
2. Start the API and visible Chromium from the repository root. The command creates an API token in the service's ignored `.env` file if the file is absent. If the file exists, make sure it already sets `PROFILE_API_TOKEN`.

   ```bash
   cd services/profile-api
   if [ ! -e .env ]; then
     (umask 077; printf 'PROFILE_API_TOKEN=%s\n' "$(openssl rand -hex 32)" > .env)
   fi
   export ASSISTED_BROWSER_URL="https://${CODESPACE_NAME}-15800.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}/"
   docker compose -f compose.yaml -f compose.assisted.yaml up -d --build
   ```

3. In the **Ports** panel, add port `8787` and set **Port Visibility → Public**. Use its forwarded HTTPS URL as the API base URL. Forward port `15800` as **Private** for the Chromium viewer. CDP port `9222` stays on the Docker network. [Codespaces port forwarding](https://docs.github.com/en/codespaces/developing-in-a-codespace/forwarding-ports-in-your-codespace)
4. Open the private viewer and prepare the profile tabs. Check `/healthz` over the public URL, then call a profile route with the API token. When testing is finished, stop the Codespace from [Your Codespaces](https://github.com/codespaces).

Set `ASSISTED_PSN_ONLINE_ID` or `ASSISTED_STEAM_ID64` in `.env` for profiles the service should open on their first request. Set `PROFILE_CACHE_SECONDS` to change the cache age. Existing `ASSISTED_SYNC_SECONDS` settings still work as a fallback for the cache age.

## Other deployment options

Set `PROFILE_API_TOKEN` in the environment or an ignored `.env` file in this directory.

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

## Verification and on-demand imports

Open the import status page at the API base URL and select **Open Chromium**. The first request for a configured profile opens its tab if needed. If the API returns `409`, open the profile or complete its site verification in Chromium, then retry the request. Leave the tabs open. Refresh a tab in Chromium when you want the latest source data. The service reads the tab only on an API cache miss or after the cache age has elapsed. The status page shows the time of the last successful import.

The `/open-tab` suffix remains an alias with the same cache behavior.

## Hosting and tests

On a standalone VM, put an HTTPS reverse proxy in front of the API's loopback port (8787 by default, configurable via `PROFILE_API_HOST_PORT`). Compose stores snapshots in the `profile-data` volume. To disable a source, set `ENABLE_PSNPROFILES=false` or `ENABLE_STEAMHUNTERS=false`.

Run `npm test` with Node.js 24.2 or newer. The test suite also exercises the visible browser against synthetic profiles when run against a local Compose stack.

```sh
docker compose -f compose.yaml -f compose.assisted.yaml exec -T -e CDP_FIXTURE_HOST=api api npm test
```
