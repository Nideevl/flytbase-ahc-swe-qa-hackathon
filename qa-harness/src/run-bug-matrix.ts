import { spawn } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';

const API_URL = 'http://127.0.0.1:4000';
const ALL_BUGS = [
  'duplicateJoin',
  'maskStaleTelemetry',
  'dropPinBroadcast',
  'omitAuditNotes',
  'acceptWriteAfterClose',
] as const;

type BugName = typeof ALL_BUGS[number];

async function setBugs(body: Record<string, unknown>): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(`${API_URL}/api/debug/bugs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`debug bug update returned ${response.status}`);
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('debug bug update failed');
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
      resolve(2);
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

const TARGET_INVARIANT: Record<BugName, string> = {
  duplicateJoin: 'Participant Integrity',
  maskStaleTelemetry: 'Telemetry Freshness Truth',
  dropPinBroadcast: 'Multi-User Convergence',
  omitAuditNotes: 'Audit & Post-Close Security',
  acceptWriteAfterClose: 'Audit & Post-Close Security',
};

async function targetInvariantFailed(bug: BugName): Promise<boolean> {
  try {
    const report = JSON.parse(await readFile('reports/latest.json', 'utf8')) as
      Array<{ name: string; pass: boolean }>;
    const target = report.find((result) => result.name === TARGET_INVARIANT[bug]);
    return target?.pass === false;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const bugs = requestedBugs();
  const results: Array<{ bug: BugName; outcome: 'bug-caught' | 'bug-not-caught' | 'timeout' | 'harness-crash' }> = [];

  try {
    for (const bug of bugs) {
      console.log('='.repeat(30));
      console.log(`TESTING BUG: ${bug}`);
      await setBugs({ reset: true });
      await unlink('reports/latest.json').catch(() => undefined);
      await setBugs({ [bug]: true });
      const exitCode = await runBlindSuite();
      let outcome: 'bug-caught' | 'bug-not-caught' | 'timeout' | 'harness-crash';
      if (exitCode === 2) outcome = 'timeout';
      else if (exitCode === 3) outcome = 'harness-crash';
      else if (exitCode === 1) outcome = await targetInvariantFailed(bug) ? 'bug-caught' : 'harness-crash';
      else outcome = 'bug-not-caught';
      results.push({ bug, outcome });
    }
  } finally {
    await setBugs({ reset: true });
    console.log('All bug flags reset to false.');
  }

  console.log('='.repeat(30));
  for (const result of results) {
    console.log(`${result.bug}: ${result.outcome}`);
  }

  if (results.some((result) => result.outcome === 'timeout' || result.outcome === 'harness-crash' || result.outcome === 'bug-not-caught')) {
    process.exitCode = 1;
  }
}

await main();
