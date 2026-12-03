FROM node:26-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build
RUN npm prune --omit=dev

FROM node:26-alpine
WORKDIR /app

ENV NODE_ENV=production \
    SQLITE_DB_PATH=/data/app.sqlite

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/build ./build
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/scripts/migrate.mjs ./scripts/
COPY --from=build /app/app/db/sqlite.server.mjs ./app/db/

EXPOSE 3000
CMD ["npm", "run", "docker-start"]
