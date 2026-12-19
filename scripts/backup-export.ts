import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { isPostgresConfigured, postgresDb as db } from '../server/postgresDb';
import { computeBackupChecksum } from '../server/ops/retentionAndPerf';

async function main() {
  if (!isPostgresConfigured()) {
    console.error('[backup-export] SUPABASE_DB_URL / DATABASE_URL not set.');
    process.exit(1);
  }
  const outArg = process.argv.find((a) => a.startsWith('--out='))?.slice('--out='.length);
  const outPath =
    outArg || path.resolve(process.cwd(), `.backups/betpulse-backup-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const tablesToExport = [
    'schema_migrations',
    'daily_reports',
    'daily_immutable_reports',
    'raw_predictions',
    'analyzed_predictions',
    'betpulse_tickets',
    'betpulse_ticket_legs',
    'sportybet_slips',
    'result_logs',
    'settlement_corrections',
    'safety_audit_logs',
  ];

  const tableDump: Record<string, unknown[]> = {};
  for (const t of tablesToExport) {
    const rows = await db
      .prepare(`SELECT * FROM ${t} LIMIT 50000`)
      .all()
      .catch(() => []);
    tableDump[t] = rows;
  }

  const checksumSha256 = computeBackupChecksum(tableDump);
  const payload = {
    exportedAt: new Date().toISOString(),
    checksumSha256,
    tables: tableDump,
  };

  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf8');
  console.log(
    JSON.stringify(
      {
        ok: true,
        outPath,
        checksumSha256,
        tableCounts: Object.fromEntries(Object.entries(tableDump).map(([k, v]) => [k, v.length])),
      },
      null,
      2
    )
  );
  await db.close();
}

main().catch((err) => {
  console.error('[backup-export] error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
