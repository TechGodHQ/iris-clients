# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY . .
ENV CI=1
RUN npm run build:web
RUN node gateway/scripts/scan-bundle.js dist

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    STATIC_DIR=/app/dist
COPY --from=web /app/dist ./dist
COPY gateway/server.js ./server.js
USER node
EXPOSE 8080
CMD ["node", "server.js"]
