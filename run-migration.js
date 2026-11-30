import pg from 'pg';
import fs from 'fs';
import dotenv from 'dotenv';
dotenv.config();

const { Client } = pg;
const sql = fs.readFileSync('./supabase/migrations/20261128_init_centinela.sql', 'utf8');

// Direct connection options
const projectRef = 'kgsssdhejhoeldhpxtow';
const password = process.env.SUPABASE_DB_PASSWORD;

const connectionHosts = [
  `db.${projectRef}.supabase.co`,
  `aws-0-us-east-1.pooler.supabase.com`,
  `aws-0-sa-east-1.pooler.supabase.com`,
  `aws-0-eu-central-1.pooler.supabase.com`,
];

async function tryConnect() {
  // Try direct host first
  for (const host of connectionHosts) {
    const isPooler = host.includes('pooler');
    const user = isPooler ? `postgres.${projectRef}` : 'postgres';
    const port = isPooler ? 6543 : 5432;

    console.log(`Intentando conectar a ${host}:${port} como ${user}...`);
    const client = new Client({
      host,
      port,
      user,
      password,
      database: 'postgres',
      // El pooler de Supabase usa una CA que Node no incluye en su trust store.
      // En conexión directa se exige validación estricta; en pooler se relaja (red interna Supabase).
      ssl: { rejectUnauthorized: !isPooler },
      connectionTimeoutMillis: 5000,
    });

    try {
      await client.connect();
      console.log(`¡Conectado exitosamente a ${host}! Ejecutando migración SQL...`);
      await client.query(sql);
      console.log('Migración ejecutada con éxito. Tablas creadas en Supabase.');
      await client.end();
      return true;
    } catch (err) {
      console.log(`Fallo con ${host}: ${err.message}`);
      try { await client.end(); } catch (e) {}
    }
  }
  return false;
}

tryConnect().then((success) => {
  if (success) {
    console.log('Migración completada exitosamente.');
    process.exit(0);
  } else {
    console.log('No se pudo conectar directamente por PG; las tablas se pueden crear desde el SQL Editor de Supabase si los puertos están bloqueados por firewall.');
    process.exit(1);
  }
});
