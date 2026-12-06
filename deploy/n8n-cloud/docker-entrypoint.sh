#!/bin/sh
# Adapta dinámicamente el puerto inyectado por plataformas PaaS (PORT) a N8N_PORT.
export N8N_PORT="${PORT:-5678}"
export N8N_LISTEN_ADDRESS="${N8N_LISTEN_ADDRESS:-0.0.0.0}"

exec /docker-entrypoint.sh "$@"
