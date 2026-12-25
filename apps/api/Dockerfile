FROM node:22-alpine
WORKDIR /app
COPY apps/api/package.json ./package.json
RUN npm install
COPY apps/api/ ./
RUN npm run build
RUN npm prune --omit=dev
CMD ["node", "dist/main.js"]
