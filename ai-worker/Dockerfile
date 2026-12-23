FROM node:24-alpine
WORKDIR /app
COPY src/ ./src/
COPY gateway.mjs transport.mjs check-transport.mjs reconcile.mjs ./
USER node
ENV YC_CONTAINER=true PORT=8080
EXPOSE 8080
CMD ["node","gateway.mjs"]
