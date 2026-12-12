FROM node:24-trixie-slim AS runtime
WORKDIR /app

FROM runtime AS browser
RUN apt-get update \
    && apt-get install -y --no-install-recommends chromium chromium-sandbox ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN install -d -m 0700 -o node -g node /var/lib/chromium
COPY src/cdp.js src/browser-service.js ./src/
USER node
CMD ["node", "src/browser-service.js"]

FROM runtime AS api
RUN install -d -o node -g node /var/lib/profile-api
COPY package.json ./
COPY src ./src
COPY test ./test
USER node
CMD ["node", "src/server.js"]
