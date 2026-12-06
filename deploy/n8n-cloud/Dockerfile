FROM docker.n8n.io/n8nio/n8n:latest

USER root
COPY docker-entrypoint.sh /custom-entrypoint.sh
RUN sed -i 's/\r$//' /custom-entrypoint.sh && chmod +x /custom-entrypoint.sh
USER node

EXPOSE 5678

ENTRYPOINT ["/custom-entrypoint.sh"]
