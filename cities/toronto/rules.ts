import type { Entity } from '../../shared/model.ts';
import { distM, localDate } from '../../server/src/core/adapter.ts';
import type { Ctx, Rule } from '../../server/src/intel/engine.ts';

const YYZ = { lat: 43.6759, lon: -79.6294 };
const YTZ = { lat: 43.6275, lon: -79.3962 };
const CN_TOWER = { lat: 43.6426, lon: -79.3871 };
const HARBOUR = { lat: 43.6398, lon: -79.3803 };
const DOWNTOWN = { lat: 43.6532, lon: -79.3832 };
const FERRY_RE = /^(?:(?:mv|ms|ferry) )?(?:ongiara|sam mcbride|william inglis|thomas rennie)$/i;
const formatTorontoTime = (t: number) =>
  new Date(t).toLocaleTimeString('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', minute: '2-digit' });

const mid = (l: { lat?: number; lon?: number }[]) => ({
  lat: l.reduce((s, e) => s + e.lat!, 0) / l.length,
  lon: l.reduce((s, e) => s + e.lon!, 0) / l.length,
});

function knot<T extends { lat?: number; lon?: number }>(list: T[], r = 700): T[] {
  let best: T[] = [];
  for (const a of list) {
    if (a.lat == null) continue;
    const g = list.filter((b) => b.lat != null && distM(a.lat!, a.lon!, b.lat!, b.lon!) < r);
    if (g.length > best.length) best = g;
  }
  return best;
}

const ORDINARY =
  /^(A31|A32|A20N|A21N|A19N|B73|B38|B39|B3[79]M|E17|E19|E75|E90|E29|CRJ|BCS|C402|P212|DH8|AT[47]|B75|B76|A33|B77|B78|A35|C17|C20|PC12|SR2|P28|BE|C5|C6|C7|GL|CL|E5|E55|LJ|F2T|F9|FA|H25|G[1-9]|GA|EC|A109|A139|B06|B407|B429|S76|R44|PC24|HDJT|SF50|C25|C68|PA|DA|M20|TBM|AA5|C82|BD|E3)/;

export const RULES: Rule[] = [
  {
    id: 'eccc-weather',
    run(c: Ctx) {
      const w = c.env('weather');
      const alerts = c.events('weather-alert', 'air-quality').filter((e) => e.source === 'eccc-alerts' && (!e.end || e.end > c.now));
      if (alerts.length) {
        const top = [...alerts].sort((a, b) => b.severity - a.severity)[0];
        const precip = w && ((w.precipMmH ?? 0) > 2 || (w.snowMmH ?? 0) > 1);
        const gusts = w && (w.gustMps ?? 0) > 13.8;
        const cond = [gusts && `gusts to ${Math.round(w.gustMps * 3.6)} km/h`, precip && (w.text ?? w.wx)].filter(Boolean).join(', ');
        c.emit({
          id: 'eccc:' + top.id,
          kind: 'weather',
          text: cond ? `${top.title} coincides with ${cond}.` : `${top.title}${top.place ? ` for ${top.place}` : ''}.`,
          certainty: cond ? 'correlation' : 'observed',
          lat: top.lat ?? DOWNTOWN.lat,
          lon: top.lon ?? DOWNTOWN.lon,
          weight: top.severity >= 2 ? 0.9 : 0.7,
          evidence: [top],
          sources: cond ? ['weather-now'] : [],
        });
      }
      if (w && (w.gustMps ?? 0) > 15) {
        const rw = c.env('runways');
        const rws = rw ? [...new Set([...(rw.arrivals ?? []), ...(rw.departures ?? [])])] : [];
        c.emit({
          id: 'wind-gusts',
          kind: 'weather',
          text: `Gusts to ${Math.round(w.gustMps * 3.6)} km/h${rws.length ? ` while Pearson uses runway${rws.length > 1 ? 's' : ''} ${rws.join(', ')}` : ''}.`,
          certainty: rws.length ? 'correlation' : 'observed',
          ...YYZ,
          weight: 0.62,
          sources: ['weather-now'],
        });
      }
    },
  },
  {
    id: 'lake-ontario',
    run(c: Ctx) {
      const t = c.env('tide');
      const w = c.env('weather');
      if (!t || t.levelM == null) return;
      const g = c.entities('gauge').find((e) => e.source === 'water-toronto');
      const onshore = w && (w.windMps ?? 0) > 10 && w.windDir != null && w.windDir >= 70 && w.windDir <= 200;
      if (t.levelM >= 1.2 || Math.abs(t.rateMPerH ?? 0) >= 0.08) {
        c.emit({
          id: 'lake-level',
          kind: 'harbor',
          text: `Lake Ontario at Toronto Harbour is ${t.levelM.toFixed(2)} m above Chart Datum (${t.trend})${onshore ? ` with ${Math.round(w.windMps * 3.6)} km/h onshore wind` : ''}.`,
          certainty: onshore ? 'correlation' : 'observed',
          ...HARBOUR,
          weight: t.levelM >= 1.2 ? 0.72 : 0.52,
          evidence: g ? [g] : [],
          sources: onshore ? ['weather-now'] : [],
        });
      } else {
        c.emit({
          id: 'lake-now',
          kind: 'harbor',
          text: `Lake Ontario is ${t.levelM.toFixed(2)} m above Chart Datum at Toronto Harbour (${t.trend}).`,
          certainty: 'observed',
          ...HARBOUR,
          weight: 0.4,
          evidence: g ? [g] : [],
        });
      }
    },
  },
  {
    id: 'ttc-service',
    run(c: Ctx) {
      const tr = c.entities('bus', 'lightrail').filter((e) => e.source === 'transit-ttc' && c.now - e.t < 4 * 60e3);
      if (tr.length >= 300) {
        const full = tr.filter((e) => /standing room|full|crushed/i.test(String(e.props.occupancy ?? ''))).length;
        if (full >= 20) {
          c.emit({
            id: 'ttc-busy:' + localDate(c.now),
            kind: 'transit',
            text: `${tr.length} TTC vehicles reporting across the city; ${full} report standing room or full.`,
            certainty: 'observed',
            ...DOWNTOWN,
            weight: 0.5,
            evidence: tr.slice(0, 3),
          });
        } else {
          const streetcars = tr.filter((e) => e.kind === 'lightrail').length;
          const buses = tr.filter((e) => e.kind === 'bus').length;
          c.emit({
            id: 'ttc-fleet:' + localDate(c.now),
            kind: 'transit',
            text: `${tr.length.toLocaleString()} TTC vehicles live: ${streetcars} streetcars and ${buses} buses${full ? `, ${full} crowded` : ''}.`,
            certainty: 'observed',
            ...DOWNTOWN,
            weight: 0.56,
            evidence: tr.slice(0, 3),
          });
        }
      } else if (tr.length >= 50) {
        const full = tr.filter((e) => /standing room|full|crushed/i.test(String(e.props.occupancy ?? ''))).length;
        const streetcars = tr.filter((e) => e.kind === 'lightrail').length;
        const buses = tr.filter((e) => e.kind === 'bus').length;
        c.emit({
          id: 'ttc-fleet:' + localDate(c.now),
          kind: 'transit',
          text: `${tr.length.toLocaleString()} TTC vehicles live: ${streetcars} streetcars and ${buses} buses${full ? `, ${full} crowded` : ''}.`,
          certainty: 'observed',
          ...DOWNTOWN,
          weight: 0.56,
          evidence: tr.slice(0, 3),
        });
      }
      const subAlerts = c.events('transit-alert').filter((e) => e.source === 'ttc-alerts' && e.severity >= 2);
      if (subAlerts.length) {
        const top = subAlerts[0];
        c.emit({
          id: 'ttc-sub:' + top.id,
          kind: 'transit',
          text: top.title,
          certainty: 'observed',
          lat: top.lat ?? DOWNTOWN.lat,
          lon: top.lon ?? DOWNTOWN.lon,
          weight: 0.85,
          evidence: [top],
        });
      } else {
        const alerts = c.events('transit-alert').filter((e) => e.source === 'ttc-alerts' && e.severity >= 1);
        if (alerts.length) {
          const top = alerts[0];
          c.emit({
            id: 'ttc-alert:' + top.id,
            kind: 'transit',
            text: top.title,
            certainty: 'observed',
            lat: top.lat ?? DOWNTOWN.lat,
            lon: top.lon ?? DOWNTOWN.lon,
            weight: 0.62,
            evidence: [top],
          });
        }
      }
      const lifts = c.events('elevator-outage').filter((e) => e.source === 'ttc-alerts' && e.lat != null);
      const liftKnot = knot(lifts, 300);
      if (liftKnot.length >= 3) {
        c.emit({
          id: 'ttc-lifts',
          kind: 'transit',
          text: `${liftKnot.length} elevators or escalators out of service near ${liftKnot[0].place ?? 'one TTC station'}.`,
          certainty: 'observed',
          ...mid(liftKnot),
          weight: 0.55,
          evidence: liftKnot.slice(0, 4),
        });
      } else if (lifts.length >= 3) {
        c.emit({
          id: 'ttc-lifts-city',
          kind: 'transit',
          text: `${lifts.length} TTC station elevators or escalators currently out of service.`,
          certainty: 'observed',
          lat: lifts[0].lat,
          lon: lifts[0].lon,
          weight: 0.45,
          evidence: lifts.slice(0, 4),
        });
      }
    },
  },
  {
    id: 'roads-weather',
    run(c: Ctx) {
      const major = c.events('road-closure').filter((e) => e.source === 'toronto-roads' && e.severity >= 2);
      const w = c.env('weather');
      const wet = w && ((w.precipMmH ?? 0) > 2 || (w.snowMmH ?? 0) > 1);
      if (major.length && wet) {
        c.emit({
          id: 'major-closures-wx',
          kind: 'traffic',
          text: `${major.length} major arterial or expressway closures active during ${w.text ?? w.wx ?? 'wet weather'}.`,
          certainty: 'correlation',
          lat: major[0].lat ?? DOWNTOWN.lat,
          lon: major[0].lon ?? DOWNTOWN.lon,
          weight: 0.7,
          evidence: major.slice(0, 4),
          sources: ['weather-now'],
        });
      } else if (major.length >= 1) {
        c.emit({
          id: 'major-closures',
          kind: 'traffic',
          text: `${major.length} major road closure${major.length === 1 ? '' : 's'} active, including ${major[0].title.replace(/\.$/, '')}.`,
          certainty: 'observed',
          lat: major[0].lat ?? DOWNTOWN.lat,
          lon: major[0].lon ?? DOWNTOWN.lon,
          weight: 0.54,
          evidence: major.slice(0, 4),
        });
      }
    },
  },
  {
    id: 'bikeshare-clusters',
    run(c: Ctx) {
      const b = c.entities('bikeshare').filter((e) => e.source === 'bikeshare-toronto');
      if (b.length < 100) return;
      const totalBikes = b.reduce((s, e) => s + (Number(e.props.bikes) || 0), 0);
      const totalEbikes = b.reduce((s, e) => s + (Number(e.props.ebikes) || 0), 0);
      c.emit({
        id: 'bikeshare-pulse',
        kind: 'streets',
        text: `Bike Share Toronto: ${totalBikes.toLocaleString()} bikes available (${totalEbikes.toLocaleString()} e-bikes) across ${b.length.toLocaleString()} stations.`,
        certainty: 'observed',
        ...DOWNTOWN,
        weight: 0.44,
        evidence: b.slice(0, 3),
      });
      const empty = b.filter((e) => !(Number(e.props.bikes) > 0) && Number(e.props.capacity) > 6);
      const zone = knot(empty, 700) as Entity[];
      if (zone.length >= 6) {
        c.emit({
          id: 'bikeshare-empty',
          kind: 'streets',
          text: `${zone.length} Bike Share Toronto docks are empty near ${zone[0].label.split(/ \/ | - /)[0]}.`,
          certainty: 'observed',
          ...mid(zone),
          weight: 0.42,
          evidence: zone.slice(0, 4),
        });
      }
    },
  },
  {
    id: 'cn-tower-lights',
    run(c: Ctx) {
      const l = c.env('cnTowerLights');
      if (!l || !l.date) return;
      const venue = c.store.entities.get('venues:cn-tower');
      c.emit({
        id: 'cn-tower:' + l.date,
        kind: 'culture',
        text: l.standard
          ? `CN Tower is in standard Red and White lighting tonight${l.next ? `; next special lighting: ${l.next.title} (${l.next.date})` : ''}.`
          : `CN Tower is scheduled in ${l.colorText} tonight for ${l.title}.`,
        certainty: 'observed',
        ...CN_TOWER,
        weight: l.standard ? 0.48 : 0.66,
        evidence: venue ? [venue] : [],
        sources: ['cn-tower-lights'],
      });
    },
  },
  {
    id: 'harbour-vessels',
    run(c: Ctx) {
      const vessels = c.entities('vessel');
      for (const v of vessels) {
        const norm = v.label.replace(/[.\/]/g, '').trim().replace(/\s+/g, ' ');
        if (FERRY_RE.test(norm) && (v.speed ?? 0) > 0.5) {
          c.emit({
            id: 'ferry:' + v.id,
            kind: 'harbor',
            text: `Toronto Island ferry ${v.label} is crossing Toronto Harbour.`,
            certainty: 'observed',
            lat: v.lat,
            lon: v.lon,
            weight: 0.62,
            evidence: [v],
          });
          continue;
        }
        const len = Number(v.props.length ?? 0);
        if (len >= 60 && (v.speed ?? 0) > 0.5) {
          c.emit({
            id: 'ship:' + v.id,
            kind: 'harbor',
            text: `${v.label} (${Math.round(len)} m) is moving on Lake Ontario.`,
            certainty: 'observed',
            lat: v.lat,
            lon: v.lon,
            weight: 0.6,
            evidence: [v],
          });
        }
      }
      if (vessels.length >= 3) {
        const underway = vessels.filter((v) => (v.speed ?? 0) > 0.5).length;
        c.emit({
          id: 'harbour-activity',
          kind: 'harbor',
          text: `${vessels.length} vessels reporting on Toronto Harbour and Lake Ontario${underway ? `, ${underway} underway` : ''}.`,
          certainty: 'observed',
          ...HARBOUR,
          weight: 0.46,
          evidence: vessels.slice(0, 4),
        });
      }
    },
  },
  {
    id: 'pearson-air',
    run(c: Ctx) {
      for (const a of c.entities('aircraft')) {
        const ty = String(a.props.type ?? '');
        const d = distM(a.lat, a.lon, YYZ.lat, YYZ.lon);
        const vr = Number(a.props.vr ?? 0);
        if (!ty || d > 55000 || a.props.onGround === true || Number(a.alt) > 3000) continue;
        const big = /^(A38|B74|A34|MD11|A225|A124)/.test(ty);
        const odd = !big && !ORDINARY.test(ty);
        if (!(big || odd) || vr > 1.5) continue;
        c.emit({
          id: 'rare:' + a.id,
          kind: 'air',
          text: `${/^[AEIOU]/.test(String(a.props.typeName ?? ty)) ? 'An' : 'A'} ${a.props.typeName ?? ty}${a.props.from ? ` from ${a.props.from}` : ''} is low near Toronto${vr < -1.5 && d < 40000 ? ', descending' : ''}.`,
          certainty: 'observed',
          lat: a.lat,
          lon: a.lon,
          weight: big ? 0.8 : 0.55,
          evidence: [a],
        });
      }
      const r = c.env('runways');
      const air = c.entities('aircraft').filter((a) => distM(a.lat, a.lon, YYZ.lat, YYZ.lon) < 55000);
      if (r?.arrivals?.length) {
        c.emit({
          id: 'yyz-rwy:' + r.arrivals.join('/') + '>' + (r.departures ?? []).join('/'),
          kind: 'air',
          text: `Pearson is landing on runway ${r.arrivals.join(' and ')}${r.departures?.length ? ` and departing ${r.departures.join(' and ')}` : ''}, judging by tracks.`,
          certainty: 'inferred',
          ...YYZ,
          weight: 0.44,
          evidence: air.slice(0, 3),
        });
      }
      if (air.length >= 5) {
        const ytz = air.filter((a) => distM(a.lat, a.lon, YTZ.lat, YTZ.lon) < 12000).length;
        const descending = air.filter((a) => Number(a.props.vr ?? 0) < -1.5 && a.props.onGround !== true).length;
        c.emit({
          id: 'toronto-air',
          kind: 'air',
          text: `${air.length} aircraft tracked around Toronto${ytz ? ` (${ytz} near Billy Bishop)` : ''}${descending ? `, ${descending} descending` : ''}.`,
          certainty: 'observed',
          ...YYZ,
          weight: 0.48,
          evidence: air.slice(0, 4),
        });
      }
    },
  },
  {
    id: 'sky-events',
    run(c: Ctx) {
      const w = c.env('weather');
      for (const e of c.events('satellite-pass')) {
        if (!e.start || e.start - c.now >= 60 * 60e3 || (e.end ?? e.start) <= c.now) continue;
        if (!/ISS|space station/i.test(e.title) || /unseen|not visible|daylight/i.test(e.title)) continue;
        const clear = (w?.cloud ?? 1) < 0.5;
        c.emit({
          id: 'iss:' + e.id,
          kind: 'sky',
          text: `${e.title.replace(/\.$/, '')}${/\d:\d\d/.test(e.title) ? '' : ` at ${formatTorontoTime(e.start)}`}. ${clear ? 'The sky is clear enough to see it.' : 'Cloud may hide it.'}`,
          certainty: 'inferred',
          ...DOWNTOWN,
          weight: 0.75,
          evidence: [e],
          sources: ['weather-now'],
        });
      }
    },
  },
];
