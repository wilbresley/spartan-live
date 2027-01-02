FROM node:26.15.1-alpine

WORKDIR /app
COPY server.mjs password.mjs users.mjs admin-cli.mjs rooms.mjs settings.mjs obs-sessions.mjs rate-limit.mjs chat.mjs VERSION ./
COPY public ./public
RUN mkdir -p /app/data && chown -R node:node /app/data

ENV PORT=8080
ENV DATA_DIR=/app/data
EXPOSE 8080
USER node
CMD ["node", "server.mjs"]
