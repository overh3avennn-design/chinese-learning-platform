FROM node:24-alpine
WORKDIR /app/ai-worker
COPY ai-worker/src/ ./src/
COPY ai-worker/gateway.mjs ai-worker/transport.mjs ai-worker/check-transport.mjs ai-worker/reconcile.mjs ./
COPY ai-worker/socket.mjs ai-worker/socket-trial.mjs ai-worker/socket.html.in ./
COPY ai-worker/trial.mjs ai-worker/trial.html.in ai-worker/trial.js ./
COPY js/ai.js js/assistant.js /app/js/
COPY css/theme.css css/style.css css/assistant.css /app/css/
COPY assistant/index.html /app/assistant/
USER node
ENV YC_CONTAINER=true PORT=8080
EXPOSE 8080
CMD ["node","gateway.mjs"]
