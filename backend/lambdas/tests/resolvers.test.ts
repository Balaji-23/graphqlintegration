import test from 'node:test';
import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import { setDbPoolForTest } from '../shared/db';
import { handler as getUsers } from '../resolvers/getUsers';
import { handler as createUser } from '../resolvers/createUser';

test('getUsers returns rows from the database', async () => {
  const mockRows = [
    { id: 1, name: 'Ada Lovelace', email: 'ada@example.com', created_at: '2026-01-01T00:00:00Z' },
  ];

  const mockPool = {
    query: async (sql: string) => {
      assert.match(sql, /SELECT id, name, email, created_at FROM users/i);
      return { rows: mockRows };
    },
  } as unknown as Pool;

  setDbPoolForTest(mockPool);
  try {
    const result = await getUsers();
    assert.deepEqual(result, mockRows);
  } finally {
    setDbPoolForTest(null);
  }
});

test('createUser inserts a trimmed user and returns the created record', async () => {
  let capturedParams: unknown[] = [];
  const created = {
    id: 2,
    name: 'Grace Hopper',
    email: 'grace@example.com',
    created_at: '2026-01-01T00:00:00Z',
  };

  const mockPool = {
    query: async (sql: string, params: unknown[]) => {
      assert.match(sql, /INSERT INTO users/i);
      capturedParams = params;
      return { rows: [created] };
    },
  } as unknown as Pool;

  setDbPoolForTest(mockPool);
  try {
    const result = await createUser({
      arguments: { name: '  Grace Hopper  ', email: '  grace@example.com  ' },
    });
    assert.deepEqual(capturedParams, ['Grace Hopper', 'grace@example.com']);
    assert.deepEqual(result, created);
  } finally {
    setDbPoolForTest(null);
  }
});

test('createUser rejects missing name or email', async () => {
  await assert.rejects(
    () => createUser({ arguments: { name: '   ', email: 'ada@example.com' } }),
    /Both name and email are required/
  );
});
