import { spawn } from 'node:child_process';

const API_URL = 'http://127.0.0.1:4000';
const bugs = ['duplicateJoin', 'maskStaleTelemetry', 'dropPinBroadcast', 'omitAuditNotes', 'acceptWriteAfterClose'] as const;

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
  return await new Promise((resolve) => {
    const child = spawn('npm', ['run', 'test:blind'], {
      cwd: process.cwd(),
      stdio: 'inherit',
      shell: true,
    });
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

const hiddenBug = bugs[Math.floor(Math.random() * bugs.length)];
let exitCode = 1;
const watchdog = setTimeout(() => {
  console.error('Mystery demo watchdog timeout after 180s');
  process.exit(2);
}, 180000);
try {
  await setBugs({ reset: true });
  await setBugs({ [hiddenBug]: true });
  exitCode = await runBlindSuite();
} finally {
  clearTimeout(watchdog);
  await setBugs({ reset: true });
  console.log(`Mystery bug revealed: ${hiddenBug}`);
}
process.exit(exitCode);
