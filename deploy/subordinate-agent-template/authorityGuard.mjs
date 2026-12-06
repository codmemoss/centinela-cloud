import crypto from 'node:crypto';

/**
 * Guardia de autoridad y obediencia para cualquier agente o microservicio futuro.
 * Garantiza que el agente subordinado SOLO obedezca órdenes emitidas por
 * Luis Guillermo (ALLOWED_OWNER_IDS) o firmadas por Centinela (CENTINELA_SHARED_SECRET).
 */
export function verifyCentinelaCommand({
  headers = {},
  rawBody = '',
  parsedBody = {},
  sharedSecret = process.env.CENTINELA_SHARED_SECRET || '',
  allowedOwners = (process.env.ALLOWED_OWNER_IDS || '8652239367,7095368532')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean),
}) {
  if (!sharedSecret) {
    return { ok: false, statusCode: 503, error: 'CENTINELA_SHARED_SECRET no configurado en este agente.' };
  }

  const providedSecret = String(headers['x-centinela-secret'] || '').trim();
  const a = Buffer.from(providedSecret, 'utf8');
  const b = Buffer.from(sharedSecret, 'utf8');
  if (!providedSecret || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, statusCode: 401, error: 'Secreto de autoridad inválido.' };
  }

  const signature = String(headers['x-centinela-signature'] || '').trim();
  if (signature && rawBody) {
    const expectedSig = crypto.createHmac('sha256', sharedSecret).update(rawBody).digest('hex');
    const sigA = Buffer.from(signature, 'utf8');
    const sigB = Buffer.from(expectedSig, 'utf8');
    if (sigA.length !== sigB.length || !crypto.timingSafeEqual(sigA, sigB)) {
      return { ok: false, statusCode: 401, error: 'Firma HMAC de Centinela inválida.' };
    }
  }

  const ownerId = String(
    headers['x-centinela-owner-id'] || parsedBody?.requestedBy || '',
  ).trim();
  if (!ownerId || !allowedOwners.includes(ownerId)) {
    return { ok: false, statusCode: 403, error: 'Solicitante fuera de la jerarquía autorizada de Luis Guillermo.' };
  }

  return { ok: true, statusCode: 200, ownerId };
}

/** Envía un reporte o resultado de vuelta a Centinela en la nube. */
export async function reportToCentinela({
  agentName,
  message,
  title = '',
  mode = 'notify',
  centinelaUrl = process.env.CENTINELA_EVENT_URL || 'https://centinela-asistente.onrender.com/agent-event',
  sharedSecret = process.env.CENTINELA_SHARED_SECRET || '',
}) {
  const res = await fetch(centinelaUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-centinela-secret': sharedSecret,
    },
    body: JSON.stringify({ agent: agentName, title, message, mode }),
    signal: AbortSignal.timeout(20_000),
  });
  return { ok: res.ok, status: res.status, body: await res.text().catch(() => '') };
}

