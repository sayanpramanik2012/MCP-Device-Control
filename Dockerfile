FROM node:22-slim

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev

COPY gateway/ /app/gateway/
COPY agent/ /app/agent/
COPY download/ /app/download/

RUN mkdir -p /data && chown -R 1000:1000 /app /data && chmod 0750 /data
USER 1000:1000

EXPOSE 8765
ENTRYPOINT ["node", "/app/gateway/server.js"]
CMD ["--host", "0.0.0.0", "--port", "8765", "--db", "/data/remote-mcp.db"]
