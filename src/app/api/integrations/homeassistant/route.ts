export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { validateApiKey } from '@/lib/auth';
import { getHaConfig } from '@/lib/homeassistant';
import { getLastHaSync, runHaTodoSync } from '@/lib/haTodoSync';

/** GET: connection settings (never the token) and the result of the last run. */
export async function GET(req: NextRequest) {
  if (!validateApiKey(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const cfg = getHaConfig();
  return NextResponse.json({
    configured: Boolean(cfg),
    url: cfg?.url ?? null,
    entity: cfg?.entity ?? null,
    scope: (process.env.HA_TODO_SCOPE || 'due').toLowerCase() === 'all' ? 'all' : 'due',
    horizonDays: Number.parseInt(process.env.HA_TODO_HORIZON_DAYS || '7', 10),
    importNewItems: (process.env.HA_IMPORT_NEW_ITEMS || 'false').toLowerCase() === 'true',
    lastSync: await getLastHaSync(),
  });
}

/**
 * POST: run a sync now. Home Assistant can call this from an automation
 * (`todo.item_completed` / `todo.item_added` triggers) with
 * `Authorization: Bearer <API_SECRET_KEY>` so changes show up without
 * waiting for the next scheduled tick.
 */
export async function POST(req: NextRequest) {
  if (!validateApiKey(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!getHaConfig()) {
    return NextResponse.json(
      { error: 'Home Assistant is not configured (HA_URL / HA_TOKEN)' },
      { status: 400 }
    );
  }
  const result = await runHaTodoSync();
  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}
