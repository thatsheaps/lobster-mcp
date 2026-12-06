import { neon } from '@neondatabase/serverless';

let _sql;
export function sql(strings, ...values) {
  if (!_sql) _sql = neon(process.env.DATABASE_URL);
  return _sql(strings, ...values);
}

export async function logEvent(userId, kind, detail) {
  try {
    await sql`INSERT INTO lobster_events (user_id, kind, detail) VALUES (${userId}, ${kind}, ${JSON.stringify(detail || {})})`;
  } catch (e) {
    console.error('logEvent failed', e.message);
  }
}
