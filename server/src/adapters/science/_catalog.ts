import type { AdapterContext } from '../../core/adapter.ts';
import { fromOmm, type Elements } from './_orbit.ts';

const HOUR = 3600000;
const mirror = 'https://raw.githubusercontent.com/satvisorcom/satvisor-data/master/celestrak/json/';

export function validElements(records: unknown, now: number): Elements[] {
  if (!Array.isArray(records)) return [];
  const list: Elements[] = [];
  for (const record of records) {
    try {
      const el = fromOmm(record);
      if (!Number.isSafeInteger(el.id) || el.id <= 0 || typeof el.name !== 'string' ||
          ![el.epoch,el.n,el.e,el.i,el.raan,el.argp,el.m,el.bstar].every(Number.isFinite) ||
          el.epoch > now + HOUR || now - el.epoch > 120*HOUR ||
          el.e < 0 || el.e >= 1 || el.n <= 0 || el.n > .08 || 2*Math.PI/el.n >= 225) continue;
      list.push(el);
    } catch { /* Ignore malformed OMM rows without losing a usable group. */ }
  }
  return list;
}

export async function catalog(ctx: AdapterContext, now: number) {
  const read = async (group: string, direct: boolean) => {
    const key = (direct ? 'gp:' : 'mirror:') + group;
    const cached = ctx.cacheGet<unknown[]>(key);
    if (cached) return validElements(cached, now);
    if (ctx.cacheGet(key + ':cooldown')) return [];
    ctx.cacheSet(key + ':cooldown', true, direct ? 2*HOUR : 15*60000);
    const url = direct ? 'https://celestrak.org/NORAD/elements/gp.php?GROUP=' + group + '&FORMAT=json'
      : mirror + group + '.json';
    try {
      const raw = await ctx.json<unknown[]>(url, { timeoutMs: 10000, maxBytes: 1024*1024 });
      const valid = validElements(raw, now);
      if (valid.length) ctx.cacheSet(key, raw, 6*HOUR);
      return valid;
    } catch { return []; }
  };
  const groups = await Promise.all(['stations','visual'].map(async group => {
    const primary = await read(group,true);
    if (primary.length) return {group, via:'CelesTrak', elements:primary};
    const backup = await read(group,false);
    if (backup.length || group === 'stations') return {group, via:'Satvisor', elements:backup};
    // Different coverage, explicitly identified. Never propagate expired visual elements.
    return {group:'science', via:'Satvisor', elements:await read('science',false)};
  }));
  const usable = groups.filter(g=>g.elements.length);
  if (!usable.length) throw new Error('No fresh orbital elements from CelesTrak or Satvisor');
  return usable;
}
