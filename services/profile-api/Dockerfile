FROM node:24-trixie-slim
WORKDIR /app

RUN install -d -o node -g node /var/lib/profile-api
COPY package.json ./
COPY src ./src
COPY test ./test
USER node
CMD ["node", "src/server.js"]
