-- Tabla de estado para la política de notificaciones de Centinela.
-- Guarda la ventana del reporte periódico (cada 5 h), los umbrales de mejora
-- ya desbloqueados y la fecha del último digest, de modo que un reinicio del
-- servicio no duplique alertas ni reinicie los contadores.

CREATE TABLE IF NOT EXISTS public.centinela_notification_state (
    id TEXT PRIMARY KEY,
    value JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.centinela_notification_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.centinela_notification_state FROM anon, authenticated;
