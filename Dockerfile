FROM node:24-alpine AS base
WORKDIR /app

FROM base AS dependencies
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM base AS client
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM base
ENV NODE_ENV=production
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=client /app/frontend/dist ./frontend/dist
COPY package.json ./
COPY src/ ./src/
COPY database/migrations/ ./database/migrations/
COPY docs/openapi.yaml ./docs/openapi.yaml
USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node", "src/combined.js"]
