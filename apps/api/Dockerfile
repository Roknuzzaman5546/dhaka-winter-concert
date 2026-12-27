FROM node:22-alpine
WORKDIR /app
COPY apps/api/package.json ./package.json
RUN npm install
COPY apps/api/ ./
RUN npx prisma generate
RUN npm run build
RUN chmod +x docker-entrypoint.sh
CMD ["node", "dist/main.js"]
