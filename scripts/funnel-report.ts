import 'dotenv/config';
import { getFunnelDiagnosticsReport } from '../server/engine/funnelDiagnostics';
import { postgresDb as db } from '../server/postgresDb';

async function main() {
  const dateArg = process.argv.find((a) => a.startsWith('--date='))?.slice('--date='.length);
  const report = await getFunnelDiagnosticsReport(dateArg);
  console.log(JSON.stringify(report, null, 2));
  await db.close().catch(() => undefined);
}

main().catch((err) => {
  console.error('[funnel-report] error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
