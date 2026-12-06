import { Middleware, Context } from 'grammy';
import { config } from '../../config/env.js';
import { agentRegistry } from '../../agents/registry.js';

/**
 * Middleware de seguridad estricto (Security Whitelist).
 *
 * Fail-closed: solo procesa mensajes de IDs presentes en ALLOWED_TELEGRAM_USER_ID.
 * Si la lista está vacía, el arranque se aborta en `index.ts`; aquí se rechaza todo.
 * No se responde al usuario no autorizado para no revelar la existencia del bot.
 */
export const whitelistMiddleware: Middleware<Context> = async (ctx, next) => {
  const userId = ctx.from?.id?.toString();
  if (!userId) {
    return;
  }

  if (!config.ALLOWED_TELEGRAM_USER_ID.includes(userId)) {
    const nombre = ctx.from?.username
      ? `@${ctx.from.username}`
      : (ctx.from?.first_name ?? 'desconocido');
    console.warn(`🛡️ [Seguridad] Acceso NO autorizado bloqueado: ${nombre} (ID: ${userId})`);
    agentRegistry
      .audit('telegram_whitelist_blocked', { userId, nombre }, 'warn')
      .catch(() => {});
    return;
  }

  await next();
};
