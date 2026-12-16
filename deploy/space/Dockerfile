FROM node:22-bookworm-slim AS build
ARG REVISION=d22f841ee4bab1645d3e278c792ebb9aea768e81
ENV CITY=toronto PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN curl --retry 3 -fsSL "https://codeload.github.com/KVishal1012/living-toronto/tar.gz/${REVISION}" -o /tmp/source.tar.gz \
    && tar -xzf /tmp/source.tar.gz --strip-components=1 && rm /tmp/source.tar.gz
RUN npm ci && npm run build && npm prune --omit=dev
# The installer verifies SHA-256 against cities/toronto/tiles.env before unpacking.
RUN sh tools/get-city.sh && node -e "const m=require('./web/public/city/meta.json'); if(m.city!=='toronto'||m.v!=='f313c3890e') process.exit(1)"

FROM node:22-bookworm-slim
WORKDIR /app
ENV CITY=toronto HOST=0.0.0.0 PORT=7860 NODE_ENV=production DATA_DIR=data TRUST_PROXY=proxy AIRCRAFT_PROVIDER=adsb.lol
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/registry ./registry
COPY --from=build /app/cities/toronto ./cities/toronto
COPY --from=build /app/web/public/city ./web/public/city
COPY --from=build /app/dist ./dist
RUN mkdir data && chown node:node data
USER node
EXPOSE 7860
CMD ["node","--import","tsx","server/src/main.ts"]
