import { crc32, deflateSync } from 'node:zlib';
import { toX, toZ } from '../../../../shared/geo.ts';
import type { Entity } from '../../../../shared/model.ts';
import network from '../../static/transport.json' with { type: 'json' };

// The GO API agreement disallows publishing positions through a feed. Draw a
// north-up route view here. No train coordinates enter the shared entity store.
const routes: Record<string,{paths:number[][]}> = network.regional;
const reports = new Map<string,Entity[]>();
const images = new Map<string,{until:number; png:Buffer}>();
const width = 600, height = 360;

export function updateRailImage(agency: string, list: Entity[]) {
  for (const id of Object.keys(routes)) if (id.startsWith(agency+'-')) {
    reports.set(id,list.filter(e=>e.props.route===id));
    images.delete(id);
  }
}

function chunk(name: string, bytes: Buffer) {
  const out = Buffer.alloc(12+bytes.length);
  out.writeUInt32BE(bytes.length);
  out.write(name,4);
  bytes.copy(out,8);
  out.writeUInt32BE(crc32(out.subarray(4,-4)),8+bytes.length);
  return out;
}

export function railImage(id: string, now = Date.now()) {
  if (!reports.has(id)) return;
  const cache = images.get(id);
  if (cache && cache.until>now) return cache.png;
  const live = reports.get(id)!.filter(e=>e.expires!>now);
  const trains = live.map(e=>[toX(e.lon),toZ(e.lat)]);
  const stops = Object.values(network.stations).filter(s=>(s.lines as string[]).includes(id)).map(s=>s.at);
  const paths = routes[id].paths.map(a=>Array.from({length:a.length/2},(_,i)=>[a[2*i],a[2*i+1]]));
  const all = [...paths.flat(),...stops,...trains];
  const xs=all.map(p=>p[0]), zs=all.map(p=>p[1]);
  const left=Math.min(...xs), right=Math.max(...xs), top=Math.min(...zs), bottom=Math.max(...zs);
  const scale=Math.min((width-48)/(right-left || 1),(height-48)/(bottom-top || 1));
  const project=([x,z]:number[])=>[width/2+(x-(left+right)/2)*scale,height/2+(z-(top+bottom)/2)*scale];
  const pixels = Buffer.alloc((width+1)*height);
  function dot([x,y]:number[],r:number,color:number) {
    for(let j=-r;j<=r;j++) for(let i=-r;i<=r;i++) if(i*i+j*j<=r*r)
      pixels[Math.round(y+j)*(width+1)+1+Math.round(x+i)]=color;
  }
  for (const path of paths) {
    const pts=path.map(project);
    for(let i=1;i<pts.length;i++) {
      const [x,y]=pts[i-1], dx=pts[i][0]-x,dy=pts[i][1]-y,n=Math.ceil(Math.hypot(dx,dy));
      for(let k=0;k<n;k++) dot([x+k*dx/n,y+k*dy/n],3,1);
    }
  }
  for(const pt of stops.map(project)) { dot(pt,8,2); dot(pt,4,0); }
  for(const pt of trains.map(project)) { dot(pt,14,0); dot(pt,10,3); }
  const header=Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height,4);
  header[8]=8; header[9]=3;
  const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('PLTE',Buffer.from('141c2535c9aeffffffFFBE52','hex')),
    chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
  images.set(id,{png,until:Math.min(now+60000,...live.map(e=>e.expires!))});
  return png;
}
