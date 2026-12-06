-- Tabla de registro y control multiagente en la nube para Centinela
-- Permite registrar proyectos/agentes futuros y comandarlos bajo jerarquía (Luis Guillermo + Centinela)

CREATE TABLE IF NOT EXISTS centinela_agents (
    id BIGSERIAL PRIMARY KEY,
    name TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL,
    protocol TEXT NOT NULL DEFAULT 'http_webhook' CHECK (protocol IN ('http_webhook', 'mcp_http', 'n8n_workflow')),
    endpoint_url TEXT NOT NULL,
    health_url TEXT,
    auth_header TEXT NOT NULL DEFAULT 'x-centinela-secret',
    auth_secret_enc TEXT,
    allowed_owners TEXT[] NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'error', 'offline')),
    last_health_at TIMESTAMPTZ,
    last_health_ok BOOLEAN,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_centinela_agents_status ON centinela_agents(status, name);

ALTER TABLE centinela_agents ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Service role full access on centinela_agents"
  ON centinela_agents FOR ALL TO service_role USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE public.centinela_agents FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.centinela_agents_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.centinela_agents TO service_role;
GRANT ALL ON SEQUENCE public.centinela_agents_id_seq TO service_role;

