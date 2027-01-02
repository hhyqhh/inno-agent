FROM node:22-slim
WORKDIR /app
COPY --chown=node:node server.mjs .
ENV PORT=8787 \
    CONTENT_DIR=/content
USER node
EXPOSE 8787
CMD ["node", "server.mjs"]
