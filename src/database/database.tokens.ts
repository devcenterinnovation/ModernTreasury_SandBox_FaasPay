import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type * as schema from './schema';

export const DB = Symbol('DB');
export const PG = Symbol('PG');
export type Database = PostgresJsDatabase<typeof schema>;
