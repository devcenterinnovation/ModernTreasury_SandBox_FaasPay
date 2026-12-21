import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres, { Sql } from 'postgres';
import { AppConfig } from '../config/app-config.service';
import { DB, PG, type Database } from './database.tokens';
import * as schema from './schema';

export { DB, PG, type Database };

@Global()
@Module({
  providers: [
    {
      provide: PG,
      inject: [AppConfig],
      useFactory: (config: AppConfig): Sql =>
        postgres(config.get('DATABASE_URL'), { max: 10, idle_timeout: 30, connect_timeout: 10 }),
    },
    {
      provide: DB,
      inject: [PG],
      useFactory: (sql: Sql): Database => drizzle(sql, { schema }),
    },
  ],
  exports: [DB, PG],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(PG) private readonly sql: Sql) {}

  async onApplicationShutdown(): Promise<void> {
    await this.sql.end({ timeout: 5 });
  }
}
