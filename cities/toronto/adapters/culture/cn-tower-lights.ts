import { defineAdapter, localTime, plain } from '../../../../server/src/core/adapter.ts';
import type { CityEvent } from '../../../../shared/model.ts';

const URL = 'https://www.cntower.ca/lighting-schedule';
const CN_LAT = 43.6426;
const CN_LON = -79.3871;

const MONTHS: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

const COLOR_MAP: Record<string, string[]> = {
  rainbow: ['#e40303', '#ff8c00', '#ffed00', '#008026', '#004dff', '#750787'],
  'light blue': ['#33ccff'],
  blue: ['#004dff'],
  red: ['#cc0000'],
  white: ['#ffffff'],
  purple: ['#8c35de'],
  green: ['#008026'],
  orange: ['#ff8100'],
  yellow: ['#ffed00'],
  gold: ['#d4af37'],
  pink: ['#ff69b4'],
  teal: ['#008080'],
  black: ['#181a1f'],
  dim: ['#666666'],
};

const COLOR_WORD_RE = /\b(rainbow|light blue|blue|red|white|purple|green|orange|yellow|gold|pink|teal|black|dim)\b/gi;

export interface CnTowerEntry {
  date: string;
  title: string;
  colorText: string;
  colors: string[];
  dim: boolean;
  rainbow: boolean;
}

export interface CnTowerLightingEnv {
  date: string;
  title: string;
  colorText: string;
  colors: string[];
  standard: boolean;
  dim?: boolean;
  rainbow?: boolean;
  next?: {
    date: string;
    title: string;
    colorText: string;
    colors: string[];
  } | null;
  url: string;
}

const torontoDateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function torontoYmd(t = Date.now()): string {
  return torontoDateFmt.format(t);
}

function decodeHtml(raw: string): string {
  return plain(
    raw.replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)))
      .replace(/&lsquo;/g, '‘'),
    240,
  );
}

function normalizeHex(hex: string): string {
  const h = hex.toLowerCase();
  if (h.length === 4) return `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}`;
  return h;
}

function resolveYearDate(monthStr: string, dayStr: string, now: number): string | null {
  const mIdx = MONTHS[monthStr.trim().toLowerCase()];
  const day = Number(dayStr.trim());
  if (mIdx == null || !Number.isInteger(day) || day < 1 || day > 31) return null;
  const nowYear = Number(torontoYmd(now).slice(0, 4));
  let bestYear: number | null = null;
  let bestDiff = Infinity;
  for (const y of [nowYear - 1, nowYear, nowYear + 1]) {
    const dt = new Date(Date.UTC(y, mIdx, day, 12, 0, 0));
    if (dt.getUTCMonth() !== mIdx || dt.getUTCDate() !== day) continue;
    const diff = Math.abs(dt.getTime() - now);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestYear = y;
    }
  }
  if (bestYear == null) return null;
  return `${bestYear}-${String(mIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function colorsFromText(colorText: string): string[] {
  const out: string[] = [];
  for (const m of colorText.matchAll(COLOR_WORD_RE)) {
    const mapped = COLOR_MAP[m[1].toLowerCase()];
    if (!mapped) continue;
    for (const c of mapped) if (!out.includes(c)) out.push(c);
  }
  return out;
}

function extractBarColors(chunk: string, colorText: string): string[] {
  const barIdx = chunk.indexOf('colour-bar');
  const barChunk = barIdx >= 0 ? chunk.slice(barIdx) : chunk;
  const out: string[] = [];
  for (const m of barChunk.matchAll(/<rect\b[^>]*>/gi)) {
    const tag = m[0];
    if (/\bid=["']?grey-border\b/i.test(tag)) continue;
    const fill = /\bfill=["']?(#[0-9a-fA-F]{3,6})\b["']?/i.exec(tag);
    if (!fill) continue;
    const hex = normalizeHex(fill[1]);
    if (!out.includes(hex)) out.push(hex);
  }
  return out.length ? out : colorsFromText(colorText);
}

/** Parse CN Tower lighting event cards from www.cntower.ca/lighting-schedule HTML. */
export function parseCnTowerSchedule(html: string, now = Date.now()): CnTowerEntry[] {
  const blocks = html.split(/<article[^>]*node--type-lighting-event[^>]*>/i).slice(1);
  const out: CnTowerEntry[] = [];
  for (const block of blocks) {
    const end = block.indexOf('</article>');
    const chunk = end >= 0 ? block.slice(0, end) : block;
    const month = /class="month"[^>]*>([^<]+)</i.exec(chunk)?.[1];
    const day = /class="day"[^>]*>([^<]+)</i.exec(chunk)?.[1];
    const titleRaw = /field--name-title[^>]*>([^<]+)</i.exec(chunk)?.[1];
    const colorRaw = /field--name-field-colors[^>]*>([^<]+)</i.exec(chunk)?.[1];
    if (!month || !day || !titleRaw) continue;
    const date = resolveYearDate(decodeHtml(month), decodeHtml(day), now);
    if (!date) continue;
    const title = decodeHtml(titleRaw);
    const colorText = decodeHtml(colorRaw ?? '');
    const colors = extractBarColors(chunk, colorText);
    out.push({
      date,
      title,
      colorText,
      colors,
      dim: /\bdim\b/i.test(colorText),
      rainbow: /\brainbow\b/i.test(colorText),
    });
  }
  return out;
}

/** Determine tonight's active CN Tower lighting state and the next scheduled special lighting. */
export function activeCnTowerLighting(entries: CnTowerEntry[], now = Date.now()): CnTowerLightingEnv {
  const today = torontoYmd(now);
  const matches = entries.filter((e) => e.date === today);
  const nextEntry = [...entries]
    .filter((e) => e.date > today)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  const next = nextEntry
    ? {
        date: nextEntry.date,
        title: nextEntry.title,
        colorText: nextEntry.colorText,
        colors: nextEntry.colors,
      }
    : null;

  if (matches.length > 0) {
    const colors: string[] = [];
    for (const m of matches) {
      for (const c of m.colors) {
        if (!colors.includes(c) && colors.length < 6) colors.push(c);
      }
    }
    const colorTexts = [...new Set(matches.map((m) => m.colorText).filter(Boolean))];
    return {
      date: today,
      title: matches.map((m) => m.title).join(' · '),
      colorText: colorTexts.join(' / '),
      colors,
      standard: false,
      dim: matches.every((m) => m.dim),
      rainbow: matches.some((m) => m.rainbow),
      next,
      url: URL,
    };
  }

  return {
    date: today,
    title: 'Standard nightly lighting',
    colorText: 'Red and White (standard)',
    colors: ['#d7172f', '#ffffff', '#d7172f'],
    standard: true,
    next,
    url: URL,
  };
}

/** Live scheduled CN Tower illumination program and upcoming special lightings. */
export default defineAdapter({
  id: 'cn-tower-lights',
  intervalMs: 6 * 3600e3,
  async poll(ctx) {
    const now = Date.now();
    const html = await ctx.text(URL, { timeoutMs: 15e3 });
    const entries = parseCnTowerSchedule(html, now);
    if (!entries.length) throw new Error('no CN Tower lighting entries parsed');

    const active = activeCnTowerLighting(entries, now);
    ctx.env('cnTowerLights', active, now, 'scheduled');

    const today = torontoYmd(now);
    const maxDate = torontoYmd(now + 14 * 86400e3);
    const events: CityEvent[] = [];
    entries.forEach((entry, idx) => {
      if (entry.date < today || entry.date > maxDate) return;
      events.push({
        id: `cn-tower-lights:${entry.date}:${idx}`,
        kind: 'community',
        source: 'cn-tower-lights',
        title: `CN Tower: ${entry.title}`,
        detail: entry.colorText || undefined,
        lat: CN_LAT,
        lon: CN_LON,
        place: 'CN Tower',
        t: now,
        start: localTime(`${entry.date} 17:00`),
        end: localTime(`${entry.date} 23:59`),
        severity: 0,
        basis: 'scheduled',
        url: URL,
        props: {
          venue: 'cn-tower',
          colors: entry.colors,
          colorText: entry.colorText,
          allDay: true,
        },
      });
    });
    ctx.setEvents(events);
  },
});
