import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { Pool } from 'pg';

const secretsClient = new SecretsManagerClient({});
let pool: Pool | null = null;

/**
 * Lazily initializes and caches a PostgreSQL connection pool outside the Lambda
 * handler so warm invocations reuse connections through Amazon RDS Proxy.
 */
export async function getDbPool(): Promise<Pool> {
  if (pool) return pool;

  const secretRes = await secretsClient.send(
    new GetSecretValueCommand({ SecretId: process.env.DB_SECRET_ARN })
  );
  const creds = JSON.parse(secretRes.SecretString || '{}');

  pool = new Pool({
    host: process.env.DB_PROXY_ENDPOINT,
    port: 5432,
    database: 'graphqldb',
    user: creds.username,
    password: creds.password,
    ssl: { rejectUnauthorized: true },
    max: 5, // Keep pool small per Lambda; RDS Proxy multiplexes connections
    idleTimeoutMillis: 30000,
  });

  return pool;
}

/**
 * Allows tests to inject or reset the cached connection pool.
 */
export function setDbPoolForTest(mockPool: Pool | null): void {
  pool = mockPool;
}
