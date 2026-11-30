-- Cierre total de acceso público (nada expuesto a anon, authenticated ni PUBLIC)
-- Solo service_role conserva acceso administrativo y de servicio para Centinela

REVOKE ALL ON TABLE
  public.centinela_sessions,
  public.centinela_messages,
  public.centinela_memory,
  public.centinela_audit_logs
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON ALL SEQUENCES IN SCHEMA public
FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.rls_auto_enable()
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.centinela_sessions,
  public.centinela_messages,
  public.centinela_memory,
  public.centinela_audit_logs
TO service_role;

GRANT ALL ON ALL SEQUENCES IN SCHEMA public
TO service_role;

