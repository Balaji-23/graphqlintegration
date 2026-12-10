import { getDbPool } from '../shared/db';

export interface UserRecord {
  id: number;
  name: string;
  email: string;
  created_at: string;
}

export const handler = async (): Promise<UserRecord[]> => {
  const db = await getDbPool();
  const { rows } = await db.query<UserRecord>(
    'SELECT id, name, email, created_at FROM users ORDER BY id DESC LIMIT 50'
  );
  return rows;
};
