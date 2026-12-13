# Trophy profile API

This standalone Go service reads PSNProfiles and SteamHunters data from an open, visible Chromium tab over the Chrome DevTools Protocol (CDP). It stores normalized snapshots in SQLite and exposes them through authenticated HTTP routes. The dashboard and Playnite can remain offline.

| GET route | Response |
| --- | --- |
| `/healthz` | Liveness. |
| `/v1/psnprofiles/profiles/{onlineId}` | Display name, trophy level, trophy counts and ranks when present. |
| `/v1/steamhunters/profiles/{steamId64}` | Display name, achievement count, completed-game count and rank when present. |

Profile routes require `Authorization: Bearer <PROFILE_API_TOKEN>`. A request returns a cached snapshot while it is younger than `PROFILE_CACHE_SECONDS` (60 seconds by default). A cache miss or expired snapshot reads the open tab. If that read fails, a previous snapshot can be served as `stale` for up to six hours. The service does not reload pages to refresh data. Complete any site verification in the browser yourself.

## Fly.io single-container deployment

`Dockerfile.fly` puts the API, visible Chromium, Xvfb desktop, noVNC viewer and the authenticated HTTPS front end into one Fly Machine. Chromium's profile and the SQLite database share a persistent one-gigabyte Fly Volume under `/data`. CDP, VNC and the websockify port stay bound to loopback. Only the API and password-protected browser viewer are exposed through the HTTPS front end.

The repository's `.codex/config.toml` registers Fly's remote MCP server for this project. After trusting the project, restart Codex and authenticate to Fly from **Settings → MCP servers**. This connection can inspect and manage authorized Fly resources. Fly's MCP toolset currently does not create applications or deploy images, so use `flyctl` for those steps.

Fly.io's current Free plan gives a new account without a card a **one-time $1 usage credit for seven days**. While using that credit, Fly forcibly stops each Machine after five minutes of continuous runtime, even if it is busy. With a card, the personal Free plan includes $5 of usage each month; if usage exceeds that allowance, Fly says the organization moves to Pay As You Go and bills that month's usage at standard rates from the first cent. This service is configured to autostart on requests, but can have cold starts after Fly stops it.

The configured one-CPU, 256 MB shared Machine costs **$2.19/month in Ashburn when running continuously**, plus **$0.15/month for the one-gigabyte volume**, snapshots and bandwidth; Machine prices vary by region. Auto-stop reduces compute charges while idle, while the volume remains billable. The API is now implemented in Go to reduce its process footprint; Chromium remains the largest memory consumer, so profile pages may still need more memory. Check [Fly's Free plan](https://fly.io/docs/about/free-trial/) and [current pricing](https://fly.io/docs/about/pricing/) before leaving it deployed.

1. Install the Fly CLI and sign in. From this directory, create the app from `fly.toml` without deploying:

   ```sh
   fly auth login
   cd services/profile-api
   fly launch --no-deploy
   ```

   If the app name in `fly.toml` is already taken, choose a unique name and update both `app` and `ASSISTED_BROWSER_URL` in the file.

2. Create local access secrets once. `.env.fly` is ignored by Git; keep it on a trusted device so you can retrieve the API token later.

   ```sh
   if [ ! -f .env.fly ]; then
     (umask 077; printf 'PROFILE_API_TOKEN=%s\nBROWSER_ACCESS_USERNAME=%s\nBROWSER_ACCESS_PASSWORD=%s\n' \
       "$(openssl rand -hex 32)" 'profile-user' "$(openssl rand -hex 24)" > .env.fly)
   fi
   . ./.env.fly
   fly secrets set PROFILE_API_TOKEN="$PROFILE_API_TOKEN" \
     BROWSER_ACCESS_USERNAME="$BROWSER_ACCESS_USERNAME" \
     BROWSER_ACCESS_PASSWORD="$BROWSER_ACCESS_PASSWORD"
   unset PROFILE_API_TOKEN BROWSER_ACCESS_USERNAME BROWSER_ACCESS_PASSWORD
   ```

3. Deploy from `services/profile-api`. Fly builds the single image remotely and creates the volume from the `[mounts]` entry.

   ```sh
   fly deploy
   fly status
   curl -fsS https://trophydashboard-marinator86-profile-api.fly.dev/healthz
   ```

4. Open the service root and choose **Open Chromium**, or go directly to `https://trophydashboard-marinator86-profile-api.fly.dev/browser/`. Sign in with `BROWSER_ACCESS_USERNAME` and `BROWSER_ACCESS_PASSWORD` from `.env.fly`. Open the requested profile tabs and complete any site verification manually. CDP is not public.

5. Call the profile routes using the token from `.env.fly`:

   ```sh
   base=https://trophydashboard-marinator86-profile-api.fly.dev
   . ./.env.fly
   curl -fsS -H "Authorization: Bearer ${PROFILE_API_TOKEN}" \
     "$base/v1/psnprofiles/profiles/The_X_Detective"
   curl -fsS -H "Authorization: Bearer ${PROFILE_API_TOKEN}" \
     "$base/v1/steamhunters/profiles/76561197982003783"
   unset PROFILE_API_TOKEN BROWSER_ACCESS_USERNAME BROWSER_ACCESS_PASSWORD
   ```

Set `PROFILE_CACHE_SECONDS` to change the lazy cache age. `ASSISTED_PSN_ONLINE_ID` and `ASSISTED_STEAM_ID64` are optional; they add those configured profiles to the import status page. The first request can open a configured profile tab. If a route returns `409` because a tab is still loading or needs verification, complete the step in Chromium and retry. Leave the tabs open for later cache refreshes.

## Local API and remote Chromium

The regular `Dockerfile` and Compose setup remain available for local or LAN use. The API container can connect to a separately managed visible browser over private CDP:

```dotenv
ASSISTED_CDP_HOST=raspi.home.arpa
ASSISTED_CDP_PORT=9222
ASSISTED_BROWSER_URL=http://raspi.home.arpa:5800/
```

Keep CDP on a trusted private network. The assisted Chromium Compose overlay is documented in [`compose.assisted.yaml`](compose.assisted.yaml). The deleted Codespaces test URL is no longer active.

Build the API locally with Go 1.24 or newer:

```sh
go build -o /tmp/profile-api .
```
