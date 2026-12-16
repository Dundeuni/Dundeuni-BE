// Local development only: never migrate an arbitrary DATABASE_URL.
const { readFileSync, writeFileSync, existsSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const { parseEnv } = require('node:util');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
process.chdir(path.resolve(__dirname, '..'));
try {
  if (!existsSync('.env')) {
    const example = readFileSync('.env.example', 'utf8').replace(
      'JWT_ACCESS_SECRET=change-me-to-a-long-random-value',
      `JWT_ACCESS_SECRET=${randomBytes(48).toString('hex')}`,
    );
    writeFileSync('.env', example, { mode: 0o600, flag: 'wx' });
    console.log('Created local .env with a random JWT secret (not displayed).');
  }
  const settings = parseEnv(readFileSync('.env', 'utf8'));
  const db = new URL(settings.DATABASE_URL);
  if (
    !['localhost', '127.0.0.1'].includes(db.hostname) ||
    db.port !== '55432' ||
    db.pathname !== '/dundeuni' ||
    db.username !== 'dundeuni' ||
    db.password !== 'dundeuni' ||
    db.searchParams.get('schema') !== 'public'
  ) {
    throw new Error(
      'local:setup only supports the dedicated local Compose database on port 55432. It will not alter your current database.',
    );
  }
  if (
    !settings.JWT_ACCESS_SECRET ||
    settings.JWT_ACCESS_SECRET === 'change-me-to-a-long-random-value' ||
    Buffer.byteLength(settings.JWT_ACCESS_SECRET) < 32
  ) {
    throw new Error(
      'Set a random JWT_ACCESS_SECRET of at least 32 bytes in .env.',
    );
  }
  execFileSync(
    'docker',
    ['compose', '-f', 'compose.local.yml', 'up', '-d', '--wait', 'postgres', 'mailpit'],
    { stdio: 'inherit' },
  );
  const env = { ...process.env, ...settings };
  for (const command of [['generate'], ['migrate', 'deploy']]) {
    execFileSync(
      process.execPath,
      [path.resolve('node_modules/prisma/build/index.js'), ...command],
      { stdio: 'inherit', env },
    );
  }
  console.log(
    'Local DB is ready. Run npm run start:dev, then open http://localhost:3000/api/docs',
  );
} catch (error) {
  console.error(
    'Local setup failed. Check that Docker Desktop is running and the local port is available.',
  );
  if (error instanceof Error && !('status' in error))
    console.error(error.message);
  process.exitCode = 1;
}
