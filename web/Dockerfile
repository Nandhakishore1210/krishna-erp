FROM node:22-slim AS build
WORKDIR /app
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_FEATURE_WHATSAPP=false
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_PUBLIC_FEATURE_WHATSAPP=$NEXT_PUBLIC_FEATURE_WHATSAPP
COPY web/package*.json ./
RUN npm ci
COPY web ./
RUN npm run build

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app ./
RUN useradd -r -u 10001 app && chown -R app /app
USER app
EXPOSE 3000
CMD ["npm", "start"]
