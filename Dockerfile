FROM node:22.24.0-bookworm-slim AS build
WORKDIR /srv
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY apps/studio apps/studio
COPY apps/legacy-room apps/legacy-room
COPY packages/scene-contract packages/scene-contract
COPY packages/data-contract packages/data-contract
COPY packages/scene-engine packages/scene-engine
COPY tsconfig.json ./
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:22.24.0-bookworm-slim
WORKDIR /srv
ENV NODE_ENV=production LISTEN_HOST=0.0.0.0 STORAGE=/data
RUN mkdir /data && chown node:node /data
USER node
COPY --from=build /srv/node_modules node_modules
COPY --from=build /srv/apps/studio/dist apps/studio/dist
COPY --from=build /srv/apps/legacy-room/dist apps/legacy-room/dist
COPY --from=build /srv/packages packages
COPY package.json ./
COPY apps/server apps/server
VOLUME ["/data"]
CMD ["node","apps/server/index.mjs"]
