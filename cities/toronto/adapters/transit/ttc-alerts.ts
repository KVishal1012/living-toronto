import { defineAdapter, plain, ts } from '../../../../server/src/core/adapter.ts';
import type { CityEvent } from '../../../../shared/model.ts';

const URL = 'https://alerts.ttc.ca/api/alerts/live-alerts';

const STATIONS: Record<string, [number, number]> = {
  union: [43.6456, -79.3806],
  king: [43.6491, -79.3778],
  queen: [43.6524, -79.3792],
  dundas: [43.6561, -79.3802],
  college: [43.6614, -79.3831],
  wellesley: [43.6654, -79.3838],
  'bloor-yonge': [43.6709, -79.3857],
  bloor: [43.6709, -79.3857],
  yonge: [43.6709, -79.3857],
  rosedale: [43.6768, -79.3887],
  summerhill: [43.682, -79.3908],
  'st clair': [43.6879, -79.3933],
  davisville: [43.6977, -79.3972],
  eglinton: [43.7056, -79.3983],
  lawrence: [43.725, -79.4023],
  'york mills': [43.7441, -79.4067],
  'sheppard-yonge': [43.7615, -79.4109],
  'north york centre': [43.7688, -79.4126],
  finch: [43.7808, -79.4148],
  'st andrew': [43.6476, -79.3848],
  osgoode: [43.6507, -79.3866],
  'st patrick': [43.6548, -79.3883],
  "queen's park": [43.6599, -79.3905],
  museum: [43.6671, -79.3935],
  'st george': [43.6682, -79.3999],
  spadina: [43.6672, -79.4038],
  dupont: [43.6746, -79.4068],
  'st clair west': [43.684, -79.415],
  'eglinton west': [43.6992, -79.4358],
  glencairn: [43.7087, -79.4408],
  'lawrence west': [43.7158, -79.4441],
  yorkdale: [43.7247, -79.4475],
  wilson: [43.7343, -79.4501],
  'sheppard west': [43.7495, -79.4619],
  'downsview park': [43.7537, -79.4785],
  'finch west': [43.7652, -79.4911],
  'york university': [43.7741, -79.4998],
  'pioneer village': [43.7768, -79.5096],
  'highway 407': [43.7834, -79.5236],
  'vaughan metropolitan centre': [43.7942, -79.5275],
  kipling: [43.6375, -79.5356],
  islington: [43.6453, -79.5245],
  'royal york': [43.6482, -79.5113],
  'old mill': [43.6498, -79.495],
  jane: [43.6499, -79.4838],
  runnymede: [43.6517, -79.476],
  'high park': [43.6539, -79.4669],
  keele: [43.6556, -79.4596],
  'dundas west': [43.6572, -79.453],
  lansdowne: [43.659, -79.4429],
  dufferin: [43.6601, -79.4356],
  ossington: [43.6623, -79.4263],
  christie: [43.6641, -79.4184],
  bathurst: [43.6661, -79.4112],
  bay: [43.6701, -79.3901],
  sherbourne: [43.6722, -79.3765],
  'castle frank': [43.6737, -79.3688],
  broadview: [43.6769, -79.3584],
  chester: [43.6782, -79.3525],
  pape: [43.6799, -79.345],
  donlands: [43.681, -79.3378],
  greenwood: [43.6826, -79.3303],
  coxwell: [43.6841, -79.3231],
  woodbine: [43.6863, -79.3128],
  'main street': [43.689, -79.3017],
  'victoria park': [43.6948, -79.2886],
  warden: [43.7113, -79.2797],
  kennedy: [43.7325, -79.2636],
  bayview: [43.7669, -79.3867],
  bessarion: [43.7692, -79.3761],
  leslie: [43.7713, -79.3653],
  'don mills': [43.7755, -79.3463],
};

const STATION_LIST = Object.entries(STATIONS).sort((a, b) => b[0].length - a[0].length);

function findCoords(...texts: (string | undefined | null)[]): [number, number] | undefined {
  for (const raw of texts) {
    const low = String(raw ?? '').toLowerCase();
    if (!low) continue;
    for (const [name, coords] of STATION_LIST) {
      if (low.includes(name)) return coords;
    }
  }
  return undefined;
}

const cleanEnd = (v: unknown) => {
  const t = ts(v);
  return t && t >= Date.UTC(2020, 0, 1) ? t : undefined;
};

export function parseTtcAlerts(data: any, now = Date.now()): CityEvent[] {
  const out: CityEvent[] = [];
  const seen = new Set<string>();

  for (const a of data?.routes ?? []) {
    const id = `ttc-alerts:r-${a.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const start = ts(a.activePeriod?.start);
    const end = cleanEnd(a.activePeriod?.end);
    if (end && end < now) continue;

    const title = plain(a.headerText || a.title || `TTC Route ${a.route}`, 180);
    if (!title) continue;
    const coords = findCoords(a.stopStart, a.stopEnd, title);
    const isSubway = /subway/i.test(String(a.routeType ?? ''));
    const isEmergency = /emergency|unplanned|disruption|delay|detour|suspend/i.test(
      `${a.alertType ?? ''} ${a.effectDesc ?? ''} ${title}`,
    );
    const severity: 0 | 1 | 2 | 3 = isSubway && isEmergency ? 2 : isEmergency || isSubway ? 1 : 0;

    out.push({
      id,
      kind: 'transit-alert',
      source: 'ttc-alerts',
      title,
      detail: plain(a.description || a.effectDesc || '', 400) || undefined,
      ...(coords ? { lat: coords[0], lon: coords[1] } : {}),
      place: [a.stopStart, a.stopEnd].filter(Boolean).join(' – ') || (a.route ? `Route ${a.route}` : undefined),
      t: ts(a.lastUpdated) ?? now,
      start,
      end,
      severity,
      basis: 'observed',
      url: 'https://www.ttc.ca/service-alerts',
      expires: end ?? now + 2 * 3600e3,
      props: {
        route: a.route,
        routeType: a.routeType,
        alertType: a.alertType,
        effect: a.effectDesc,
      },
    });
  }

  for (const a of data?.accessibility ?? []) {
    const id = `ttc-alerts:a-${a.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const start = ts(a.activePeriod?.start);
    const end = cleanEnd(a.activePeriod?.end);
    if (end && end < now) continue;

    const title = plain(a.headerText || a.title, 180);
    if (!title) continue;
    const coords = findCoords(title);

    out.push({
      id,
      kind: 'elevator-outage',
      source: 'ttc-alerts',
      title,
      detail: plain(a.description || a.effectDesc || '', 300) || undefined,
      ...(coords ? { lat: coords[0], lon: coords[1] } : {}),
      place: title.split(':')[0]?.trim() || undefined,
      t: ts(a.lastUpdated) ?? now,
      start,
      end,
      severity: 1,
      basis: 'observed',
      url: 'https://www.ttc.ca/service-alerts/accessibility-alerts',
      expires: end ?? now + 6 * 3600e3,
      props: {
        accessibility: a.accessibility,
        elevator: a.elevatorCode ?? a.escalatorCode,
      },
    });
  }

  return out;
}

/** TTC live service alerts and elevator/escalator accessibility outages. */
export default defineAdapter({
  id: 'ttc-alerts',
  intervalMs: 2 * 60e3,
  staleAfterMs: 12 * 60e3,
  async poll(ctx) {
    const data = await ctx.json<any>(URL);
    ctx.setEvents(parseTtcAlerts(data));
  },
});
