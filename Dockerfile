# Builds imap-mcp from source and runs it as a stdio MCP server.
# The base image is node:22-slim, not alpine: langmail ships only glibc
# native builds. Its Node major moves with `node-version:` in
# .github/workflows/release.yml.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts skips `prepare`, which runs husky and needs .git.
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
ENTRYPOINT ["node", "dist/index.js"]
