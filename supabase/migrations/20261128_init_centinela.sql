-- Migración inicial para Centinela: Memoria persistente, sesiones y auditoría

CREATE TABLE IF NOT EXISTS centinela_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    platform TEXT DEFAULT 'telegram',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    last_active TIMESTAMPTZ DEFAULT NOW(),
    metadata JSONB DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS centinela_messages (
    id BIGSERIAL PRIMARY KEY,
    session_id TEXT REFERENCES centinela_sessions(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'model', 'system', 'tool')),
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    metadata JSONB DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS centinela_memory (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    category TEXT DEFAULT 'general',
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(user_id, key)
);

CREATE TABLE IF NOT EXISTS centinela_audit_logs (
    id BIGSERIAL PRIMARY KEY,
    event_type TEXT NOT NULL,
    severity TEXT DEFAULT 'info',
    payload JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Índices de consulta rápida
CREATE INDEX IF NOT EXISTS idx_centinela_messages_session ON centinela_messages(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_centinela_memory_user ON centinela_memory(user_id, key);

-- Habilitar Row Level Security (RLS) en todas las tablas expuestas (Supabase Best Practices)
ALTER TABLE centinela_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE centinela_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE centinela_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE centinela_audit_logs ENABLE ROW LEVEL SECURITY;

-- Políticas de acceso restringido al rol de servicio (Service Role Full Access)
CREATE POLICY "Service role full access on centinela_sessions" 
  ON centinela_sessions FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "Service role full access on centinela_messages" 
  ON centinela_messages FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "Service role full access on centinela_memory" 
  ON centinela_memory FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "Service role full access on centinela_audit_logs" 
  ON centinela_audit_logs FOR ALL TO service_role USING (true) WITH CHECK (true);
