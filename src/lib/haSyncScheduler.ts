/**
 * In-process scheduler for the Home Assistant todo mirror. Started once from
 * src/instrumentation.ts and only when HA_URL + HA_TOKEN are set.
 *
 * Optionally pulls Superlist on the server first (SUPERLIST_AUTOSYNC=true) so
 * a task created in Superlist reaches Home Assistant even when no browser tab
 * is open (the dashboard otherwise only pulls while a tab is visible).
 */
import { runHaTodoSync } from './haTodoSync';
import { getHaConfig } from './homeassistant';

const globalStore = globalThis as unknown as {
  __lifeOsHaScheduler?: { unref?: () => void };
  __lifeOsLastSuperlistPull?: number;
};

function intFromEnv(name: string, fallback: number, min: number): number {
  const n = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

async function pullSuperlist(): Promise<void> {
  const port = process.env.PORT || '3000';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (process.env.API_SECRET_KEY) headers['x-api-key'] = process.env.API_SECRET_KEY;
  const res = await fetch(`http://127.0.0.1:${port}/api/integrations/superlist`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'SYNC_PULL' }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Superlist pull -> ${res.status} ${body.slice(0, 160)}`);
  }
}

async function tick(): Promise<void> {
  const autosync = (process.env.SUPERLIST_AUTOSYNC || 'false').toLowerCase() === 'true';
  if (autosync) {
    const every = intFromEnv('SUPERLIST_AUTOSYNC_SECONDS', 300, 60) * 1000;
    const last = globalStore.__lifeOsLastSuperlistPull || 0;
    if (Date.now() - last >= every) {
      globalStore.__lifeOsLastSuperlistPull = Date.now();
      try {
        await pullSuperlist();
      } catch (e) {
        console.warn('[ha-sync] server-side Superlist pull failed:', (e as Error).message);
      }
    }
  }
  const result = await runHaTodoSync();
  if (!result.ok && !result.errors.includes('A sync is already running')) {
    console.warn('[ha-sync] sync finished with errors:', result.errors.join(' | '));
  }
}

export function ensureHaSyncScheduler(): void {
  if (!getHaConfig()) return;
  if (globalStore.__lifeOsHaScheduler) return;

  const everyMs = intFromEnv('HA_SYNC_INTERVAL_SECONDS', 60, 15) * 1000;
  const run = () => {
    tick().catch((e) => console.error('[ha-sync] tick failed:', e));
  };
  const interval = setInterval(run, everyMs) as unknown as { unref?: () => void };
  interval.unref?.();
  globalStore.__lifeOsHaScheduler = interval;

  const startup = setTimeout(run, 20_000) as unknown as { unref?: () => void };
  startup.unref?.();
  console.log(`[ha-sync] scheduler started (every ${everyMs / 1000}s)`);
}
