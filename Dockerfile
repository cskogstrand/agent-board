FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
RUN mkdir /data && chown node:node /data
ENV NODE_ENV=production AGENT_BOARD_MODE=server AGENT_STATUS_DIR=/data PORT=4777
USER node
VOLUME /data
EXPOSE 4777
# /sw.js kan hentes uten nøkkel.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO /dev/null "http://127.0.0.1:$PORT/sw.js" || exit 1
CMD ["node", "server.js"]
