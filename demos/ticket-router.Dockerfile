# syntax=docker/dockerfile:1
# Runs examples/classifier/js-ai-sdk-decide as it is in the repository.
FROM node:24-slim
WORKDIR /app
RUN npm install --global pnpm@12
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile
COPY --exclude=node_modules --exclude=.env* . .
ENV HOST=0.0.0.0
EXPOSE 3000
CMD ["node", "--import", "./instrument.mjs", "app.ts"]
