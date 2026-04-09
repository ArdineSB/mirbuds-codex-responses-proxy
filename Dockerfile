FROM node:20-alpine

WORKDIR /app

COPY package.json ./
COPY server.mjs ./

ENV HOST=0.0.0.0
ENV PORT=8787

EXPOSE 8787

CMD ["node", "server.mjs"]
