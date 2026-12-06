-- Esquema aislado para alojar la instancia cloud de n8n (DB_POSTGRESDB_SCHEMA=n8n)
-- Mantiene separadas las tablas de Centinela (public) y las de n8n sin exponer Data API.

CREATE SCHEMA IF NOT EXISTS n8n;
REVOKE ALL ON SCHEMA n8n FROM PUBLIC, anon, authenticated;
GRANT ALL ON SCHEMA n8n TO postgres;
