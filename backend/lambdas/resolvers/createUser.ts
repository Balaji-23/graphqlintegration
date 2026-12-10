import { getDbPool } from '../shared/db';
import { UserRecord } from './getUsers';

export interface CreateUserEvent {
  arguments: {
    name: string;
    email: string;
  };
}

export const handler = async (event: CreateUserEvent): Promise<UserRecord> => {
  const name = event?.arguments?.name?.trim();
  const email = event?.arguments?.email?.trim();

  if (!name || !email) {
    throw new Error('Both name and email are required.');
  }

  const db = await getDbPool();
  const { rows } = await db.query<UserRecord>(
    'INSERT INTO users (name, email) VALUES ($1, $2) RETURNING id, name, email, created_at',
    [name, email]
  );
  return rows[0];
};
