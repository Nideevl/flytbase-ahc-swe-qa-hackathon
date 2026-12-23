import { spawn } from 'node:child_process';

const API_URL = 'http://localhost:4000';
const ALL_BUGS = [
  'duplicateJoin',
  'maskStaleTelemetry',
  'dropPinBroadcast',
  'omitAuditNotes',
  'acceptWriteAfterClose',
] as const;

type BugName = typeof ALL_BUGS[number];

async function setBugs(body: Record<string, unknown>): Promise<void> {
  const response = await fetch(`${API_URL}/api/debug/bugs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`debug bug update returned ${response.status}`);
}

async function runBlindSuite(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(npm, ['run', 'test:blind'], {
      cwd: process.cwd(),
      stdio: 'inherit',
      shell: true,
    });
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      resolve(1);
    }, 150000);
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(code ?? 1);
    });
  });
}

function requestedBugs(): BugName[] {
  const names = process.argv.slice(2);
  if (names.length === 0) return [...ALL_BUGS];

  const invalid = names.filter((name) => !ALL_BUGS.includes(name as BugName));
  if (invalid.length > 0) {
    throw new Error(`Unknown bug(s): ${invalid.join(', ')}. Valid bugs: ${ALL_BUGS.join(', ')}`);
  }
  return [...new Set(names as BugName[])];
}

async function main(): Promise<void> {
  const bugs = requestedBugs();
  const results: Array<{ bug: BugName; exitCode: number }> = [];

  try {
    for (const bug of bugs) {
      console.log('='.repeat(30));
      console.log(`TESTING BUG: ${bug}`);
      await setBugs({ reset: true });
      await setBugs({ [bug]: true });
      results.push({ bug, exitCode: await runBlindSuite() });
    }
  } finally {
    await setBugs({ reset: true });
    console.log('All bug flags reset to false.');
  }

  console.log('='.repeat(30));
  for (const result of results) {
    console.log(`${result.bug}: ${result.exitCode === 0 ? 'PASS' : 'FAIL'} (exit ${result.exitCode})`);
  }

  if (results.some((result) => result.exitCode !== 0)) process.exitCode = 1;
}

await main();
