// Stylized trim tied to the footprints and vertical datum of this specific bake.
// Use the normal tile material so shadows, reflections, lighting and eviction agree.
export function landmarkTrim(version: string, key: string, cx: number, cz: number) {
  if (version !== 'bbfa9d42e2' || !['b-1_-2','b-1_0'].includes(key)) return;
  const p: number[] = [], a: number[] = [], indices: number[] = [];
  function vertex(x: number, y: number, z: number, tint: number) {
    p.push(Math.round((x-cx)*16), Math.round(y*16), Math.round((z-cz)*16), Math.round((y-83)*8));
    a.push(8,63,255,tint);
  }
  function strip(n: number, point: (i: number) => void) {
    for (let i=0; i<=n; i++) {
      const k = p.length/4;
      point(i);
      if (i) indices.push(k-2,k-1,k,k,k-1,k+1);
    }
  }
  if (key === 'b-1_-2') {
    // Flared observation deck rims, communications mast and edge lights.
    const profile = [[335,8],[341,27.6],[343,27.6],[344,26],[357,26],[358,27.7],[360,27.7],[362,25],
      [446,5],[448,9],[450,9],[451,7],[506,2.1],[522,1.8],[522,1.45],[540,1.15],[540,.9],[553.3,.5]];
    for (let j=0; j<profile.length; j+=2) {
      strip(64, i => {
        const angle = i*Math.PI/32;
        for (const [h,r] of [profile[j],profile[j+1]])
          vertex(-311.16+r*Math.cos(angle),83+h,1181.5+r*Math.sin(angle),h>=506?6:9);
      });
    }
  } else {
    // Crown and projecting fins sampled along the two convex concrete arcs.
    const wing = (top: number, arc: number[][]) => {
      strip(arc.length-1, i => {
        for (const y of [top-2,top+1]) vertex(arc[i][0],y,arc[i][1],10);
      });
      for (let i=1; i<arc.length; i++) {
        const [x,z]=arc[i-1], dx=arc[i][0]-x, dz=arc[i][1]-z;
        const len=Math.hypot(dx,dz), count=Math.ceil(len/2.8);
        for (let k=0;k<count;k++) strip(1, j => {
          const t=k/count, offset=(j-.5)*2.3/len;
          for (const y of [104,top]) vertex(x+t*dx+offset*dz,y,z+t*dz-offset*dx,9);
        });
      }
    };
    wing(189,[[-71,-74],[-62,-74],[-53,-73],[-40,-69],[-31,-63],[-26,-57],[-22,-50],[-20,-33],[-21,-24],[-24,-11]]);
    wing(169,[[-82,-67],[-91,-60],[-99,-49],[-103,-33],[-102,-26],[-98,-17],[-92,-8],[-87,-1]]);
  }
  return {p:Int16Array.from(p),a:Uint8Array.from(a),i:Uint16Array.from(indices)};
}
