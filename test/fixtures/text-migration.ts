import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

// Exercise the actual pre-#13 schema and the backfill, independent of the
// order of the other suites and of the contents of the migrated test DB.
export async function historicalAnalysis(url: URL, userId: string) {
  if (
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    !/^\/pb23_test_\d+$/.test(url.pathname)
  )
    throw Error('Isolated DB required');
  const schema = 'text13_' + randomUUID().replaceAll('-', '');
  const target = '20261020000000_text_analysis_input';
  const folders = readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n) && n <= target)
    .sort();
  if (folders.at(-1) !== target) throw Error('Text migration missing');
  const migrations = folders.map((n) =>
    readFileSync(
      'prisma/migrations/' + n + '/migration.sql',
      'utf8',
    ).replaceAll('"public"', '"' + schema + '"'),
  );
  const backfill = migrations.pop();
  const id = '00000000-0000-4000-8000-000000000013';
  execFileSync(
    process.env.PSQL_PATH ?? 'psql',
    [
      '-X',
      '-v',
      'ON_ERROR_STOP=1',
      '-v',
      'owner=' + userId,
      '-h',
      url.hostname,
      '-p',
      url.port || '5432',
      '-U',
      decodeURIComponent(url.username),
      '-d',
      url.pathname.slice(1),
    ],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) },
      input: `BEGIN;
    CREATE SCHEMA "${schema}";
    SET LOCAL search_path TO "${schema}";
    ${migrations.join('\n')}
    INSERT INTO analysis_requests (id,"userId",type,"requestHash","createdAt","expiresAt")
      VALUES ('${id}', :'owner','TEXT','baseline','2026-01-01','2099-01-01');
    ${backfill}
    COMMIT;`,
    },
  );
  const scoped = new URL(url);
  scoped.searchParams.set('schema', schema);
  const db = new PrismaClient({ datasourceUrl: scoped.toString() });
  try {
    return await db.analysis.findUniqueOrThrow({
      where: { id },
      select: {
        id: true,
        userId: true,
        updatedAt: true,
        createdAt: true,
        textPreview: true,
        requestHash: true,
      },
    });
  } finally {
    try {
      await db.$executeRawUnsafe('DROP SCHEMA "' + schema + '" CASCADE');
    } finally {
      await db.$disconnect();
    }
  }
}
