FROM node:22-slim AS build
WORKDIR /app
COPY api/package*.json ./
RUN npm ci
COPY api/tsconfig.json api/tsconfig.build.json ./
COPY api/src ./src
COPY api/scripts ./scripts
RUN npx tsc -p tsconfig.build.json

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY api/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY db ./db
COPY data ./data
RUN useradd -r -u 10001 app && chown -R app /app
USER app
EXPOSE 4000
CMD ["node", "dist/src/main.js"]
