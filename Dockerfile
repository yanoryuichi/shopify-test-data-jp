FROM node:26-alpine AS build
WORKDIR /app

# better-sqlite3 can fall back to a native build on Alpine.
RUN apk add --no-cache build-base python3

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# react-router.config.ts embeds the public host in the build to allow actions.
ARG SHOPIFY_APP_URL
RUN test -n "$SHOPIFY_APP_URL" || { echo "Set the SHOPIFY_APP_URL build argument to the public app URL." >&2; exit 1; }
RUN npm run build
RUN npm prune --omit=dev

FROM node:26-alpine
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    SQLITE_DB_PATH=/data/app.sqlite

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/build ./build
COPY --from=build /app/assets ./assets
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/scripts/migrate.mjs ./scripts/
# The operator's scripts run from source with Node.js type stripping.
COPY --from=build /app/scripts/data-requests.ts /app/scripts/audit-log.ts /app/scripts/replay-erasure.ts ./scripts/
COPY --from=build /app/app/db ./app/db
COPY --from=build /app/app/db.server.ts /app/app/customer-generation.ts ./app/

EXPOSE 3000
CMD ["sh", "-c", "npm run setup && exec ./node_modules/.bin/react-router-serve ./build/server/index.js"]
