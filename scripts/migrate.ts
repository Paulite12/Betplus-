import 'dotenv/config';
import { postgresDb as db, isPostgresConfigured } from '../server/postgresDb';
import {
  inspectSchemaAndRlsStatus,
  rollbackLatestStageMigration,
  runAllMigrationsWithLock,
} from '../server/migrations/runner';

async function main() {
  const cmd = process.argv[2] || 'status';
  if (!isPostgresConfigured()) {
    console.log(
      JSON.stringify(
        {
          ok: false,
          command: cmd,
          databaseConfigured: false,
          message: 'SUPABASE_DB_URL / DATABASE_URL not set in environment.',
        },
        null,
        2
      )
    );
    process.exit(cmd === 'status' || cmd === 'diff' || cmd === 'rls-check' ? 0 : 1);
  }

  try {
    if (cmd === 'up') {
      const report = await runAllMigrationsWithLock();
      console.log(JSON.stringify({ ok: true, command: 'up', ...report }, null, 2));
    } else if (cmd === 'down') {
      const target = (process.argv[3] as 'stage4_complete' | 'stage4' | 'stage3') || 'stage4_complete';
      await rollbackLatestStageMigration(target);
      const report = await inspectSchemaAndRlsStatus();
      console.log(JSON.stringify({ ok: true, command: 'down', target, ...report }, null, 2));
    } else {
      const report = await inspectSchemaAndRlsStatus();
      const passed =
        report.pendingVersions.length === 0 &&
        report.missingTables.length === 0 &&
        report.rlsUnprotectedTables.length === 0;
      console.log(JSON.stringify({ ok: passed, command: cmd, ...report }, null, 2));
      if (!passed && cmd === 'rls-check') process.exit(1);
    }
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('[migrate] error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
