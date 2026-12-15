import { describe, expect, it, vi } from 'vitest';
import { inflateSync } from 'node:zlib';
import { HttpError, type AdapterContext } from '../../../server/src/core/adapter.ts';
import { aircraftInterval } from '../../../server/src/adapters/air/aircraft.ts';
import { catalog, validElements } from '../../../server/src/adapters/science/_catalog.ts';
import regional, { regionalFeed, trains } from '../adapters/transit/metrolinx.ts';
import { railImage } from '../adapters/transit/_rail-image.ts';

const now = Date.UTC(2026,11,15,12);
const omm = {OBJECT_NAME:'Demo', NORAD_CAT_ID:12345, EPOCH:new Date(now-3600000).toISOString(),
  MEAN_MOTION:15, ECCENTRICITY:.001, INCLINATION:51, RA_OF_ASC_NODE:43,
  ARG_OF_PERICENTER:56, MEAN_ANOMALY:12, BSTAR:0};

it('fits the public and anonymous aircraft budgets including full-day use',()=>{
  expect(Math.ceil(86400000/aircraftInterval(undefined,'adhoc'))).toBeLessThanOrEqual(500);
  expect(Math.ceil(86400000/aircraftInterval('anonymous',undefined))).toBeLessThanOrEqual(500);
  expect(Math.ceil(86400000/aircraftInterval('approved','adhoc'))).toBeLessThanOrEqual(1000);
});
it('excludes stale, malformed and unsupported orbital records',()=>{
  expect(validElements([null,{},omm,{...omm,EPOCH:'2020-01-01T00:00:00'},
    {...omm,MEAN_MOTION:1},{...omm,INCLINATION:undefined}],now)).toHaveLength(1);
});
it('uses current station and science groups if primary is down and visual has expired',async()=>{
  const cache = new Map<string,unknown>();
  const ctx = {cacheGet:(k:string)=>cache.get(k),cacheSet:(k:string,v:unknown)=>cache.set(k,v),
    json:vi.fn(async (url:string)=>{
      if(url.startsWith('https://celestrak.org/')) throw new Error('timeout');
      return url.endsWith('visual.json') ? [{...omm,EPOCH:'2021-05-01T00:00:00'}] : [omm];
    })};
  const read = ()=>catalog(ctx as unknown as AdapterContext,now);
  expect((await read()).map(g=>g.group)).toEqual(['stations','science']);
  await read();
  expect(ctx.json).toHaveBeenCalledTimes(5);
});

describe('Regional train display',()=>{
  const feed = (route:string)=>Buffer.from(JSON.stringify({header:{timestamp:String(now/1000)},entity:[
    {id:'train1',vehicle:{trip:{route_id:route},position:{latitude:43.645,longitude:-79.38}}},
    {id:'old',vehicle:{timestamp:(now-200000)/1000,position:{latitude:43.645,longitude:-79.38}}},
    {id:'outside',vehicle:{position:{latitude:44.8,longitude:-78.2}}}
  ]}));
  it('matches GTFS rail IDs while ignoring buses, duplicate vehicles and expired reports',()=>{
    const d = regionalFeed(feed('11260127-BR'));
    d.vehicles.push(d.vehicles[0]);
    expect(trains('GO',d,now).map(t=>t.props.route)).toEqual(['GO-BR']);
    expect(trains('UP',regionalFeed(feed('UP')),now).map(t=>t.props.route)).toEqual(['UP-UP']);
    expect(trains('GO',regionalFeed(feed('11260127-15')),now)).toEqual([]);
    expect(()=>trains('GO',d,now+190000)).toThrow('Stale');
  });
  it('keeps raw positions out of the store and removes expired dots from the PNG',async()=>{
    const setEntities = vi.fn();
    const ctx = {secret:()=> 'test',buffer:async()=>feed('11260127-BR'),setEntities};
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now);
      await regional[0].poll(ctx as unknown as AdapterContext);
      expect(setEntities).not.toHaveBeenCalled();
      const rendered = railImage('GO-BR',now)!;
      expect(rendered.subarray(1,4).toString()).toBe('PNG');
      const pixels=(png:Buffer)=>inflateSync(png.subarray(65,65+png.readUInt32BE(57)));
      expect(pixels(rendered).includes(3)).toBe(true);
      expect(pixels(railImage('GO-BR',now+180000)!).includes(3)).toBe(false);
      expect(railImage('unknown')).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });
  it('redacts upstream URLs and response text from failures',async()=>{
    const ctx = {secret:()=> 'private-value',buffer:async(url:string)=>{throw new HttpError(401,url,1000,url);}};
    await expect(regional[1].poll(ctx as unknown as AdapterContext)).rejects.toMatchObject({
      message:'HTTP 401 api.openmetrolinx.com',url:'https://api.openmetrolinx.com/OpenDataAPI/api/V1/UP/Gtfs/Feed/VehiclePosition',retryAfterMs:1000});
  });
});

it('sets the real aircraft polling interval instead of reporting success on idle ticks',async()=>{
  const {Runner} = await import('../../../server/src/core/runtime.ts');
  const {Store} = await import('../../../server/src/core/store.ts');
  const {default:air} = await import('../../../server/src/adapters/air/aircraft.ts');
  const runner = new Runner(air,new Store(),null,{AIRCRAFT_PROVIDER:'adsb.lol',ADSB_LOL_API_KEY:'anonymous'});
  expect(runner.health.intervalMs).toBe(180000);
  expect(runner.staleAfter).toBeGreaterThan(runner.health.intervalMs);
});
