#!/bin/sh
set -eu

: "${PROFILE_API_TOKEN:?Set PROFILE_API_TOKEN as a Fly secret}"
: "${BROWSER_ACCESS_USERNAME:?Set BROWSER_ACCESS_USERNAME as a Fly secret}"
: "${BROWSER_ACCESS_PASSWORD:?Set BROWSER_ACCESS_PASSWORD as a Fly secret}"

if [ "${#BROWSER_ACCESS_PASSWORD}" -lt 16 ]; then
  echo "BROWSER_ACCESS_PASSWORD must contain at least 16 characters." >&2
  exit 1
fi

mkdir -p /data/chromium /data/profile-api /run/novnc /run/profile-api /var/log/supervisor \
  /tmp/nginx/client_body_temp /tmp/nginx/proxy_temp /tmp/nginx/fastcgi_temp \
  /tmp/nginx/uwsgi_temp /tmp/nginx/scgi_temp
chown -R node:node /data/chromium /run/novnc
chown -R profileapi:profileapi /data/profile-api /run/profile-api
chown -R node:node /tmp/nginx
umask 077
printf '%s\n' "$BROWSER_ACCESS_PASSWORD" \
  | htpasswd -i -B -c /run/novnc/.htpasswd "$BROWSER_ACCESS_USERNAME" >/dev/null
chown node:node /run/novnc/.htpasswd
chmod 0640 /run/novnc/.htpasswd

printf '%s' "$PROFILE_API_TOKEN" > /run/profile-api/token
chown profileapi:profileapi /run/profile-api/token
chmod 0640 /run/profile-api/token
unset PROFILE_API_TOKEN BROWSER_ACCESS_PASSWORD
unset BROWSER_ACCESS_USERNAME

exec /usr/bin/supervisord -n -c /etc/supervisor/conf.d/profile-api.conf
