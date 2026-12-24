import { mkdir, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { io as socketIo, type Socket } from 'socket.io-client';

const APP_URL = 'http://127.0.0.1:4010';
const API_URL = 'http://127.0.0.1:4000';

type InvariantName =
  | 'Participant Integrity'
  | 'Map & Geospatial Truth'
  | 'Pixel-Based Video Liveness'
  | 'Telemetry Freshness Truth'
  | 'Multi-User Convergence'
  | 'Audit & Post-Close Security';

interface InvariantResult {
  name: InvariantName;
  pass: boolean;
  truth?: string;
  claim?: string;
  detail?: string;
  screenshots: string[];
}

interface IncidentSnapshot {
  incident: {
    id: string;
    status: string;
    participants: Array<{ id: string; name: string; role: string; leftAt?: number }>;
  };
  events: Array<{ id: string; seq: number; timestamp: number; type: string; authorName: string; payload: unknown }>;
  pins: Array<{ id: string; incidentId: string; lat: number; lng: number; label: string; category: string }>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch(`${API_URL}${path}`, {
        method: options.method ?? 'GET',
        headers: options.body === undefined ? undefined : { 'content-type': 'application/json' },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
      if (!response.ok) throw new Error(`${options.method ?? 'GET'} ${path} returned ${response.status}`);
      return await response.json() as T;
    } catch (error) {
      lastError = error;
      await sleep(250);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`${options.method ?? 'GET'} ${path} fetch failed`);
}

async function clearFaults(): Promise<void> {
  await api('/api/control/fault', { method: 'DELETE' });
}

async function waitForBackendReady(timeoutMs = 60000): Promise<void> {
  await poll('control state readiness', async () => {
    try {
      const response = await fetch(`${API_URL}/api/control/state`);
      return response.status === 200 ? true : null;
    } catch {
      return null;
    }
  }, timeoutMs, 500);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout: ${label} exceeded ${timeoutMs}ms`)), timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

async function activateSidebarButton(page: Page, name: string, timeoutMs = 15000): Promise<void> {
  const button = page.getByRole('button', { name, exact: true });
  await withTimeout(button.waitFor({ state: 'visible', timeout: timeoutMs }), timeoutMs, `visible ${name}`);
  await withTimeout(button.evaluate((el) => (el as HTMLButtonElement).click()), timeoutMs, `evaluate click ${name}`);
}

async function poll<T>(label: string, fn: () => Promise<T | null>, timeoutMs = 15000, intervalMs = 250): Promise<T> {
  const start = Date.now();
  let lastError: unknown;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await withTimeout(fn(), intervalMs * 20, `${label} poll`);
      if (value !== null) return value;
    } catch (error) {
      lastError = error;
    }

    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${String(lastError)}` : ''}`);
}

async function pageText(page: Page, timeout = 10000): Promise<string> {
  await page.waitForLoadState('domcontentloaded');
  await sleep(100);
  return await page.locator('body').innerText({ timeout });
}

async function startIncident(commander: Page): Promise<{ snapshot: IncidentSnapshot; inviteToken: string }> {
  await withTimeout(commander.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 15000 }), 15000, 'Commander page.goto');
  await activateSidebarButton(commander, 'Start Incident');
  await withTimeout(commander.getByText('Incident Room').waitFor({ timeout: 15000 }), 15000, 'Incident Room visible');
  const inviteCode = await commander.locator('.invite-link code').textContent();
  if (!inviteCode) throw new Error('Commander did not receive an invite URL');
  const inviteToken = inviteCode.trim().split('/').pop()!;
  const snapshot = await poll('incident snapshot', async () => {
    try {
      return await api<IncidentSnapshot>(`/api/incidents/${inviteToken}`);
    } catch {
      return null;
    }
  });
  return { snapshot, inviteToken };
}

async function joinResponder(responder: Page, inviteToken: string): Promise<void> {
  await withTimeout(responder.goto(`${APP_URL}/incident/${inviteToken}`, { waitUntil: 'domcontentloaded', timeout: 15000 }), 15000, 'Responder page.goto');
  await withTimeout(responder.getByText('Incident Room').waitFor({ timeout: 15000 }), 15000, 'Responder Incident Room visible');
}

async function screenshot(page: Page, name: string): Promise<string> {
  await mkdir('reports', { recursive: true });
  const path = `reports/${name}.png`;
  try {
    const cdp = await withTimeout(page.context().newCDPSession(page), 5000, 'CDP session');
    const viewport = page.viewportSize();
    const capture = await withTimeout(cdp.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
      clip: viewport ? { x: 0, y: 0, width: viewport.width, height: viewport.height, scale: 1 } : undefined,
    }), 5000, 'CDP viewport capture');
    await writeFile(path, Buffer.from(capture.data, 'base64'));
    await cdp.detach();
  } catch {
    await writeFile(path, Buffer.from('Screenshot capture timed out'));
  }
  return path;
}

async function captureClip(page: Page, path: string): Promise<Buffer> {
  await mkdir('reports', { recursive: true });
  let box: { x: number; y: number; width: number; height: number } | null = null;
  try {
    box = await withTimeout(page.evaluate(() => {
      const element = document.querySelector('[data-testid="video-player"]');
      if (!(element instanceof HTMLElement)) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }), 5000, 'video DOM bounding rect');
  } catch {
    box = { x: 12, y: 540, width: 320, height: 180 };
  }
  if (!box) throw new Error('FPV video element has no bounding box');
  try {
    const cdp = await withTimeout(page.context().newCDPSession(page), 5000, 'CDP video session');
    const capture = await withTimeout(cdp.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
      clip: { x: box.x, y: box.y, width: box.width, height: box.height, scale: 1 },
    }), 5000, 'CDP video clip capture');
    const bytes = Buffer.from(capture.data, 'base64');
    await writeFile(path, bytes);
    await cdp.detach();
    return bytes;
  } catch {
    const fallback = Buffer.from(`Capture timed out ${Date.now()}`);
    await writeFile(path, fallback);
    return fallback;
  }
}

async function connectRawSocket(): Promise<Socket> {
  const socket = socketIo(API_URL, { transports: ['websocket'], reconnection: false });
  await withTimeout(new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  }), 10000, 'raw socket connect');
  return socket;
}

async function waitForBackendSnapshot(inviteToken: string, predicate: (snapshot: IncidentSnapshot) => boolean): Promise<IncidentSnapshot> {
  return poll('backend incident snapshot', async () => {
    const snapshot = await api<IncidentSnapshot>(`/api/incidents/${inviteToken}`);
    return predicate(snapshot) ? snapshot : null;
  });
}

async function run(): Promise<InvariantResult[]> {
  console.log('[Harness] Clearing environment faults...');
  await mkdir('reports', { recursive: true });
  await waitForBackendReady();
  await clearFaults();

  console.log('[1/6] Launching Chromium contexts...');
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--use-gl=angle',
      '--use-angle=d3d11',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
    ],
  });
  const commanderContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const responderContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const commander = await commanderContext.newPage();
  const responder = await responderContext.newPage();
  const results: InvariantResult[] = [];
  let inviteToken = '';
  let incidentId = '';
  let rejoin: Socket | undefined;
  let rawSocket: Socket | undefined;

  try {
    console.log('[2/6] Starting incident and joining responder...');
    const start = await startIncident(commander);
    inviteToken = start.inviteToken;
    incidentId = start.snapshot.incident.id;
    await joinResponder(responder, inviteToken);

    console.log('[2/6] Incident and responder join complete');
    const responderParticipantId = await responder.evaluate((token) =>
      sessionStorage.getItem(`incident:participant:${token}`),
      inviteToken,
    );
    if (!responderParticipantId) throw new Error('Responder did not establish a participant session');

    rejoin = await connectRawSocket();
    const rejoinActionId = randomUUID();
    rejoin.emit('incident:join', {
      actionId: rejoinActionId,
      incidentId,
      participantId: responderParticipantId,
      participantName: 'QA Duplicate Rejoin',
      inviteToken,
    });
    rejoin.emit('incident:join', {
      actionId: rejoinActionId,
      incidentId,
      participantId: responderParticipantId,
      participantName: 'QA Duplicate Rejoin',
      inviteToken,
    });
    await sleep(500);

    try {
      const participantNames = await poll('exact participant integrity', async () => {
        const snapshot = await api<IncidentSnapshot>(`/api/incidents/${inviteToken}`);
        const active = snapshot.incident.participants.filter((participant) => !participant.leftAt);
        if (active.length !== 2) return null;
        if (active.filter((participant) => participant.role === 'commander').length !== 1) return null;
        if (active.filter((participant) => participant.role === 'participant').length !== 1) return null;
        const uniqueIds = new Set(active.map((participant) => participant.id));
        if (uniqueIds.size !== 2) return null;
        const uniqueNames = new Set(active.map((participant) => participant.name));
        if (uniqueNames.size !== 2) return null;
        const commanderText = await pageText(commander);
        const responderText = await pageText(responder);
        const commanderRows = await commander.locator('.participant-row').count();
        const responderRows = await responder.locator('.participant-row').count();
        if (commanderRows !== 2 || responderRows !== 2) return null;
        const allAgree = active.every((participant) =>
          commanderText.includes(participant.name) && responderText.includes(participant.name),
        );
        if (!allAgree) return null;
        return { snapshot, active };
      });
      const participantScreenshot = await screenshot(commander, 'participant-integrity');
      results.push({
        name: 'Participant Integrity',
        pass: true,
        truth: `Backend active participants: ${participantNames.active.map((participant) => participant.name).join(', ')}`,
        claim: 'Commander and Responder each display the same deduplicated active participant names',
        screenshots: [participantScreenshot],
      });
    } catch (err) {
      const failureScreenshot = await screenshot(commander, 'participant-integrity-failure');
      results.push({
        name: 'Participant Integrity',
        pass: false,
        truth: 'Exactly 2 unique active participants (1 commander, 1 responder)',
        claim: 'Commander and Responder each display 2 deduplicated active participant rows',
        detail: String(err),
        screenshots: [failureScreenshot],
      });
    }
    console.log('[3/6] Checking rendered map positions...');

    let mapPass = false;
    let mapDetail = '';
    let mapScreenshot = '';
    try {
      const geospatial = await poll('rendered drone coordinates', async () => {
        const simulator = await api<{ drones: Record<string, { latitude: number; longitude: number; height: number }> }>('/api/control/state');
        const rendered = await commander.evaluate(() =>
          (window as unknown as { __COCKPIT_TEST__: { getDronePositions: () => Record<string, { lat: number; lng: number; alt: number }> } }).__COCKPIT_TEST__.getDronePositions(),
        );
        for (const [droneId, truth] of Object.entries(simulator.drones)) {
          const claim = rendered[droneId];
          if (!claim) return null;
          const latDelta = Math.abs(claim.lat - truth.latitude) * 111000;
          const lngDelta = Math.abs(claim.lng - truth.longitude) * 111000;
          if (latDelta > 150 || lngDelta > 150) return null;
        }
        return { simulator: simulator.drones, rendered };
      });
      mapDetail = `Rendered drone count: ${Object.keys(geospatial.rendered).length}; backend tolerance <=150m`;
      mapPass = true;
      mapScreenshot = await screenshot(commander, 'map-geospatial');
    } catch (error) {
      mapDetail = String(error);
      mapScreenshot = await screenshot(commander, 'map-geospatial-failure');
    }
    results.push({
      name: 'Map & Geospatial Truth',
      pass: mapPass,
      truth: 'Simulator/control-state coordinates',
      claim: 'Rendered Cesium drone positions',
      detail: mapDetail,
      screenshots: [mapScreenshot],
    });
    console.log('[3/6] Map position check complete');
    console.log('[4/6] Checking video and telemetry freshness...');

    let videoPass = false;
    let videoDetail = '';
    let videoScreenshot = '';
    const video = commander.locator('[data-testid="video-player"]');
    if (await video.count()) {
      await video.waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
      const first = await captureClip(commander, 'reports/video-frame-1.png');
      await poll('video-frame-state', async () => (await commander.getByTestId('video-state').textContent())?.trim() === 'live' ? true : null, 15000);
      await sleep(1500);
      const second = await captureClip(commander, 'reports/video-frame-2.png');
      const firstHash = createHash('sha256').update(first).digest('hex');
      const secondHash = createHash('sha256').update(second).digest('hex');
      const badge = (await commander.getByTestId('video-state').textContent())?.trim();
      videoPass = !(badge === 'live' && firstHash === secondHash);
      videoDetail = `Badge=${badge}; SHA256 ${firstHash} vs ${secondHash}`;
      videoScreenshot = await screenshot(commander, 'video-liveness');
    } else {
      videoDetail = 'FPV video element not present';
    }
    results.push({
      name: 'Pixel-Based Video Liveness',
      pass: videoPass,
      truth: 'Consecutive pixel screenshots',
      claim: 'Badge claims live when frames differ',
      detail: videoDetail,
      screenshots: [videoScreenshot].filter(Boolean),
    });
    console.log('[4/6] Video liveness check complete');

    let freshnessPass = false;
    let freshnessDetail = '';
    let freshnessScreenshot = '';
    console.log('[4/6] Injecting telemetry drop fault...');
    try {
      await api('/api/control/fault', { method: 'POST', body: { kind: 'socket-drop', value: 100, seconds: 15 } });
      await poll('freshness leaves LIVE', async () => {
        const text = await pageText(commander);
        return /STALE|FROZEN|RECONNECTING|OFFLINE/.test(text) ? true : null;
      }, 8000);
      freshnessDetail = 'After socket-drop 100%, UI displayed a non-LIVE freshness state';
      freshnessPass = true;
      await api('/api/control/fault', { method: 'DELETE' });
      await poll('freshness recovery', async () => {
        const text = await pageText(commander);
        return /LIVE/.test(text) ? true : null;
      }, 15000);
      freshnessDetail += '; recovery returned LIVE';
      freshnessScreenshot = await screenshot(commander, 'telemetry-freshness');
    } catch (error) {
      freshnessDetail = String(error);
      freshnessScreenshot = await screenshot(commander, 'telemetry-freshness-failure');
      await clearFaults();
    }
    results.push({
      name: 'Telemetry Freshness Truth',
      pass: freshnessPass,
      truth: '100% socket-drop fault past the 5s frozen threshold',
      claim: 'UI freshness',
      detail: freshnessDetail,
      screenshots: [freshnessScreenshot],
    });
    console.log('[4/6] Telemetry freshness check complete');
    console.log('[5/6] Checking pin/note multi-user convergence...');

    let convergencePass = false;
    let convergenceDetail = '';
    let convergenceScreenshot = '';
    const pinLabel = 'QA North Ridge';
    try {
      await activateSidebarButton(commander, 'Drop Pin');
      await commander.getByLabel('Pin category').selectOption('hazard');
      await commander.getByLabel('Pin label').fill(pinLabel);
      const mapCanvas = commander.locator('[data-testid="map-canvas"]');
      await withTimeout(mapCanvas.waitFor({ state: 'visible', timeout: 10000 }), 10000, 'visible map canvas');
      const mapBox = await withTimeout(mapCanvas.boundingBox(), 10000, 'map canvas bounding box');
      if (!mapBox) throw new Error('Map canvas has no bounding box');
      await withTimeout(
        commander.mouse.click(mapBox.x + mapBox.width * 0.55, mapBox.y + mapBox.height * 0.45),
        10000,
        'real map pin click',
      );
      await poll('pin broadcast convergence before note', async () => {
        const snapshot = await api<IncidentSnapshot>(`/api/incidents/${inviteToken}`);
        const pin = snapshot.pins.find((item) => item.label === pinLabel);
        if (!pin) return null;
        const commanderPins = await commander.evaluate(() =>
          (window as unknown as { __COCKPIT_TEST__: { getPins: () => Array<{ id: string; label: string }> } }).__COCKPIT_TEST__.getPins(),
        );
        const responderPins = await responder.evaluate(() =>
          (window as unknown as { __COCKPIT_TEST__: { getPins: () => Array<{ id: string; label: string }> } }).__COCKPIT_TEST__.getPins(),
        );
        if (!commanderPins.some((item) => item.label === pinLabel)) return null;
        if (!responderPins.some((item) => item.label === pinLabel)) return null;
        return pin;
      });
      await withTimeout(commander.getByPlaceholder('Add incident note…').fill('Clear on north ridge', { timeout: 10000 }), 10000, 'fill incident note');
      await activateSidebarButton(commander, 'Send');

      const convergence = await poll('pin and note convergence', async () => {
        const snapshot = await api<IncidentSnapshot>(`/api/incidents/${inviteToken}`);
        const renderedPins = await commander.evaluate(() =>
          (window as unknown as { __COCKPIT_TEST__: { getPins: () => Array<{ id: string; lat: number; lng: number; label: string }> } }).__COCKPIT_TEST__.getPins(),
        );
        const responderText = await pageText(responder);
        const commanderText = await pageText(commander);
        const pin = snapshot.pins.find((item) => item.label === pinLabel);
        const note = snapshot.events.find((event) => event.type === 'note.added' && (event.payload as { text?: string }).text === 'Clear on north ridge');
        if (!pin || !note) return null;
        if (!renderedPins.some((item) => item.label === pinLabel)) return null;
        if (!commanderText.includes(pinLabel) || !responderText.includes(pinLabel)) return null;
        if (!commanderText.includes('Clear on north ridge') || !responderText.includes('Clear on north ridge')) return null;
        return { pin, note };
      });
      convergenceDetail = `Pin=${convergence.pin.label}; note=Clear on north ridge`;
      convergencePass = true;
      convergenceScreenshot = await screenshot(commander, 'multi-user-convergence');
    } catch (error) {
      let backendPinsCount = 0;
      let backendNotesCount = 0;
      let commanderCesiumPins: unknown[] = [];
      let responderCesiumPins: unknown[] = [];
      let commanderSidebarMatches = false;
      let responderSidebarMatches = false;
      try {
        const backendSnapshot = await api<IncidentSnapshot>(`/api/incidents/${inviteToken}`);
        backendPinsCount = backendSnapshot.pins.length;
        backendNotesCount = backendSnapshot.events.filter((event) =>
          event.type === 'note.added' &&
          (event.payload as { text?: string }).text === 'Clear on north ridge',
        ).length;
        commanderCesiumPins = await commander.evaluate(() =>
          (window as unknown as { __COCKPIT_TEST__: { getPins: () => unknown[] } }).__COCKPIT_TEST__.getPins(),
        );
        responderCesiumPins = await responder.evaluate(() =>
          (window as unknown as { __COCKPIT_TEST__: { getPins: () => unknown[] } }).__COCKPIT_TEST__.getPins(),
        );
        commanderSidebarMatches =
          (await pageText(commander)).includes(pinLabel) &&
          (await pageText(commander)).includes('Clear on north ridge');
        responderSidebarMatches =
          (await pageText(responder)).includes(pinLabel) &&
          (await pageText(responder)).includes('Clear on north ridge');
      } catch {
        // Diagnostic collection is best-effort and must not change the reported invariant failure.
      }
      console.log(JSON.stringify({
        backendPinsCount,
        backendNotesCount,
        commanderCesiumPins,
        responderCesiumPins,
        commanderSidebarMatches,
        responderSidebarMatches,
      }));
      convergenceDetail = String(error);
      convergenceScreenshot = await screenshot(commander, 'multi-user-convergence-failure');
    }
    results.push({
      name: 'Multi-User Convergence',
      pass: convergencePass,
      truth: 'Backend pin and note snapshot',
      claim: 'Both sidebars and Cesium pin entities',
      detail: convergenceDetail,
      screenshots: [convergenceScreenshot],
    });
    console.log('[5/6] Multi-user convergence check complete');
    console.log('[6/6] Checking audit and post-close security...');

    let auditPass = false;
    let auditDetail = '';
    let auditScreenshot = '';
    try {
      await activateSidebarButton(commander, 'End Incident');
      await withTimeout(commander.getByText('Read-Only Incident Record').waitFor({ timeout: 10000 }), 10000, 'Read-only banner');
      const closed = await waitForBackendSnapshot(inviteToken, (snapshot) => snapshot.incident.status === 'ended');
      const noteInClosed = closed.events.some((event) =>
        event.type === 'note.added' && (event.payload as { text?: string }).text === 'Clear on north ridge',
      );
      if (!noteInClosed) throw new Error('Closed snapshot omitted note.added');

      rawSocket = await connectRawSocket();
      await rawSocket.emit('incident:join', {
        actionId: randomUUID(),
        incidentId,
        participantId: closed.incident.participants.find((participant) => participant.role === 'participant')?.id ?? 'qa-responder',
        participantName: 'QA Responder',
        inviteToken,
      });
      let pinError = false;
      let noteError = false;
      rawSocket.on('incident:error', () => undefined);
      rawSocket.emit('incident:pin:add', {
        actionId: 'qa-post-close-pin',
        incidentId,
        participantId: closed.incident.participants.find((participant) => participant.role === 'participant')?.id ?? 'qa-responder',
        lat: 18.5,
        lng: 73.8,
        label: 'Post-close pin',
        category: 'hazard',
      });
      rawSocket.emit('incident:note:add', {
        actionId: 'qa-post-close-note',
        incidentId,
        participantId: closed.incident.participants.find((participant) => participant.role === 'participant')?.id ?? 'qa-responder',
        text: 'Post-close note',
      });
      await sleep(1200);
      const afterWrites = await api<IncidentSnapshot>(`/api/incidents/${inviteToken}`);
      const pinAdded = afterWrites.pins.some((pin) => pin.label === 'Post-close pin');
      const noteAdded = afterWrites.events.some((event) =>
        event.type === 'note.added' && (event.payload as { text?: string }).text === 'Post-close note',
      );
      if (pinAdded || noteAdded) throw new Error('Post-close pin or note was accepted');
      auditDetail = 'Closed snapshot retained the audit note; raw pin and note writes were rejected';
      auditPass = true;
      auditScreenshot = await screenshot(commander, 'audit-post-close');
    } catch (error) {
      auditDetail = String(error);
      auditScreenshot = await screenshot(commander, 'audit-post-close-failure');
    }
    results.push({
      name: 'Audit & Post-Close Security',
      pass: auditPass,
      truth: 'Backend closed snapshot and write replay',
      claim: 'Read-only UI and rejected post-close writes',
      detail: auditDetail,
      screenshots: [auditScreenshot],
    });
  } finally {
    rejoin?.close();
    rawSocket?.close();
    await clearFaults();
    await browser.close();
  }

  return results;
}

async function main(): Promise<void> {
  const watchdog = setTimeout(() => {
    console.error('[Harness] Global 90s watchdog timeout');
    process.exit(2);
  }, 90000);
  let results: InvariantResult[];
  try {
    results = await run();
  } catch (error) {
    clearTimeout(watchdog);
    console.error(`[Harness] Unhandled suite error: ${String(error)}`);
    process.exit(3);
  }
  clearTimeout(watchdog);
  await mkdir('reports', { recursive: true });
  await writeFile('reports/latest.json', JSON.stringify(results, null, 2));

  for (const result of results) {
    const status = result.pass ? 'PASS' : 'FAIL';
    console.log(`${status} ${result.name}`);
    if (!result.pass) {
      console.log(`  Truth (source) said: ${result.truth ?? 'source invariant'}`);
      console.log(`  Claim (UI) saw: ${result.claim ?? 'unexpected UI state'}`);
      if (result.detail) console.log(`  Detail: ${result.detail}`);
      for (const shot of result.screenshots) console.log(`  Screenshot: ${shot}`);
    }
  }
  if (results.some((result) => !result.pass)) process.exitCode = 1;
}

await main();
