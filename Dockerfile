FROM node:24.14.1-alpine

WORKDIR /app

# Strict dependency pinning via package-lock.json
COPY package.json package-lock.json ./
RUN npm ci

# Copy application source, tests, and build scripts
COPY scripts ./scripts
COPY src ./src
COPY tests ./tests

# Build static React UI bundle
RUN npm run build:ui

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

# One-command default execution: runs full end-to-end C1-C9 evaluation & 10K benchmark
CMD ["node", "src/cli/evaluate.js"]
