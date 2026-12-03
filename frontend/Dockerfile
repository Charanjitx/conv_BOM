FROM node:24-alpine AS build
WORKDIR /workspace
COPY package.json package-lock.json ./
RUN npm ci
COPY app app
COPY lib lib
COPY tsconfig.json next.config.ts ./
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:24-alpine
WORKDIR /workspace
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /workspace/.next/standalone ./
COPY --from=build --chown=node:node /workspace/.next/static ./.next/static
USER node
EXPOSE 3000
CMD ["node","server.js"]
