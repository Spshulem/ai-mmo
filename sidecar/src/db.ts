// Shared MySQL connection pool. Used by the sidecar runtime and one-off
// scripts (generate, persist, reflect, etc.).

import mysql from "mysql2/promise";

let _pool: mysql.Pool | null = null;

export function pool(): mysql.Pool {
  if (_pool) return _pool;
  const password = process.env.MYSQL_PASSWORD;
  if (!password) throw new Error("missing env var: MYSQL_PASSWORD");
  _pool = mysql.createPool({
    host: process.env.MYSQL_HOST ?? "127.0.0.1",
    port: Number(process.env.MYSQL_PORT ?? 3306),
    user: process.env.MYSQL_USER ?? "root",
    password,
    database: process.env.MYSQL_DATABASE ?? "ai_mmo",
    connectionLimit: 8,
    namedPlaceholders: true,
  });
  return _pool;
}

export function setPoolForTests(mockPool: mysql.Pool | null): void {
  _pool = mockPool;
}

export async function closePool(): Promise<void> {
  if (_pool) {
    await _pool.end();
    _pool = null;
  }
}
