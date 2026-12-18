/**
 * Minimal Home Assistant REST client (local, no cloud). Only the `todo`
 * services are needed. Configure with:
 *   HA_URL    e.g. http://homeassistant.home-assistant.svc.cluster.local:8123
 *   HA_TOKEN  Long-Lived Access Token (Profile -> Security)
 *   HA_TODO_ENTITY  e.g. todo.life_os  (a "Local To-do" list)
 */
import type { HaItem, HaStatus } from '@/lib/haTodoPlan';

export interface HaConfig {
  url: string;
  token: string;
  entity: string;
}

export function getHaConfig(): HaConfig | null {
  const url = (process.env.HA_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.HA_TOKEN || '').trim();
  if (!url || !token) return null;
  return { url, token, entity: (process.env.HA_TODO_ENTITY || 'todo.life_os').trim() };
}

async function callService(
  cfg: HaConfig,
  domain: string,
  service: string,
  data: Record<string, unknown>,
  returnResponse = false
): Promise<any> {
  const url = `${cfg.url}/api/services/${domain}/${service}${returnResponse ? '?return_response' : ''}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new Error(`Home Assistant unreachable (${domain}.${service}): ${(e as Error).message}`);
  }
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Home Assistant ${domain}.${service} -> ${res.status}: ${text.slice(0, 300)}`);
  }
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

export async function haGetTodoItems(cfg: HaConfig): Promise<HaItem[]> {
  const resp = await callService(
    cfg,
    'todo',
    'get_items',
    { entity_id: cfg.entity, status: ['needs_action', 'completed'] },
    true
  );
  const raw = resp?.service_response?.[cfg.entity]?.items;
  if (!Array.isArray(raw)) {
    throw new Error(`Unexpected todo.get_items response for ${cfg.entity}`);
  }
  return raw
    .filter((i: any) => i && i.uid)
    .map((i: any) => ({
      uid: String(i.uid),
      summary: String(i.summary ?? ''),
      status: (i.status === 'completed' ? 'completed' : 'needs_action') as HaStatus,
      due: i.due ? String(i.due) : null,
      description: i.description ? String(i.description) : null,
    }));
}

const HA_DATETIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function dueFields(due: string | null): Record<string, unknown> {
  if (due === null) return { due_date: null };
  if (HA_DATETIME_RE.test(due)) return { due_datetime: due };
  return { due_date: due };
}

export async function haAddTodoItem(
  cfg: HaConfig,
  item: { summary: string; due: string | null; description: string }
): Promise<void> {
  await callService(cfg, 'todo', 'add_item', {
    entity_id: cfg.entity,
    item: item.summary,
    description: item.description,
    ...(item.due ? dueFields(item.due) : {}),
  });
}

export async function haUpdateTodoItem(
  cfg: HaConfig,
  uid: string,
  patch: { rename?: string; due?: string | null; description?: string; status?: HaStatus }
): Promise<void> {
  const data: Record<string, unknown> = { entity_id: cfg.entity, item: uid };
  if (patch.rename !== undefined) data.rename = patch.rename;
  if (patch.status !== undefined) data.status = patch.status;
  if (patch.description !== undefined) data.description = patch.description;
  if (patch.due !== undefined) Object.assign(data, dueFields(patch.due));
  await callService(cfg, 'todo', 'update_item', data);
}

export async function haRemoveTodoItem(cfg: HaConfig, uid: string): Promise<void> {
  await callService(cfg, 'todo', 'remove_item', { entity_id: cfg.entity, item: [uid] });
}
