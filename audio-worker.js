importScripts('euro.js');
function analyse(samples,rate,report){
  // Cascaded low-pass differences isolate bass, snare body and noisy attacks.
  const block=Math.round(rate*.005),dt=block/rate,n=Math.floor(samples.length/block);
  const bands=Array.from({length:4},()=>new Float32Array(n));
  const cutoff=[32,170,900,2800].map(f=>1-Math.exp(-2*Math.PI*f/rate));
  const a=[0,0,0,0],b=[0,0,0,0];
  for(let j=0;j<n;j++){
    const energy=[0,0,0,0];
    for(let i=j*block;i<(j+1)*block;i++){
      const x=samples[i];
      for(let k=0;k<4;k++){a[k]+=cutoff[k]*(x-a[k]);b[k]+=cutoff[k]*(a[k]-b[k])}
      energy[0]+=(b[1]-b[0])**2;energy[1]+=(b[2]-b[1])**2;
      energy[2]+=(b[3]-b[2])**2;energy[3]+=(x-b[3])**2;
    }
    for(let k=0;k<4;k++)bands[k][j]=Math.sqrt(energy[k]/block);
    if(j%2048===0)report(j/n*.6);
  }
  const events=[],onsets=new Float32Array(n);
  for(const [kind,lane] of [['kick',0],['snare',3],['hat',1]]){
    const flux=new Float32Array(n);let avg=.001,last=-99;
    for(let j=1;j<n;j++){
      const prev=Math.max(0,j-3);
      const rise=bands.map(v=>Math.max(0,v[j]-v[prev]));
      flux[j]=kind==='kick'?rise[0]:kind==='snare'?Math.sqrt(rise[1]*(rise[2]+rise[3])):rise[3];
    }
    for(let j=2;j<n-2;j++){
      const f=flux[j],gate=avg*(kind==='hat'?3.6:2.8)+.0018;
      avg+=(f-avg)*.023;
      if(f<gate||f<flux[j-1]||f<flux[j+1]||f<flux[j+2]||j*dt-last<(lane===1?.095:.12))continue;
      if(kind==='snare'&&(bands[2][j]+bands[3][j]<.4*bands[0][j]||bands[1][j]<.22*bands[3][j]||bands[2][j]<.22*bands[3][j]))continue;
      if(kind==='kick'&&bands[0][j]<.55*bands[1][j])continue;
      if(kind==='hat'&&bands[3][j]<.7*bands[1][j])continue;
      let start=j;
      while(start>Math.max(0,j-4)&&flux[start-1]>f*.16)start--;
      last=start*dt;
      events.push({t:last,lane,source:kind,strength:f,confidence:Math.min(1,f/(gate*3))});
      onsets[start]+=Math.min(2,f/(gate+.005))*(lane===1?.28:1);
    }
  }
  if(!events.length)throw Error('打点を検出できませんでした。ドラムの聞こえる曲を選んでください。');
  report(.75);
  const lags=[];
  for(let lag=Math.floor(60/(205*dt));lag<=Math.ceil(60/(65*dt));lag++){
    let sum=0;
    for(let i=lag+1;i<n-1;i++)if(onsets[i])sum+=onsets[i]*(onsets[i-lag]+.65*(onsets[i-lag-1]+onsets[i-lag+1]));
    lags[lag]=sum;
  }
  events.sort((x,y)=>x.t-y.t||x.lane-y.lane);
  let bestLag=0,bestScore=-1;
  for(let l=0;l<lags.length;l++)if(lags[l]!==undefined){
    const score=lags[l]+.28*(lags[l*2]||0);
    if(score>bestScore){bestLag=l;bestScore=score}
  }
  const kicks=events.filter(e=>e.lane===0), intervals=[];
  for(let i=1;i<kicks.length;i++){
    const d=kicks[i].t-kicks[i-1].t;
    if(Math.abs(d-bestLag*dt)<.038)intervals.push(d);
  }
  const fastIntervals=[];
  for(let i=1;i<kicks.length;i++){
    const d=kicks[i].t-kicks[i-1].t;
    if(Math.abs(d-bestLag*dt/2)<.032)fastIntervals.push(d);
  }
  // A steady kick on the intervening half-beats resolves half-tempo ambiguity.
  if(fastIntervals.length>Math.max(5,kicks.length*.62)&&bestLag*dt/2>=60/205){
    intervals.splice(0,intervals.length,...fastIntervals);
  }
  let beat=bestLag*dt;
  if(intervals.length>=4)beat=intervals.reduce((a,b)=>a+b,0)/intervals.length;
  // Refine a uniform pulse against a bounded sample of onsets. The second
  // harmonic survives even when an equally loud bass plays every offbeat.
  const probes=kicks.filter((_,i)=>i%Math.max(1,Math.ceil(kicks.length/700))===0);
  const evidence=e=>{
    const j=Math.round(e.t/dt),band=bands[0],early=band[Math.min(n-1,j+1)],late=band[Math.min(n-1,j+6)];
    return Math.max(.01,early/(late+.015)-.65);
  };
  let bpm=Math.round(600/beat)/10,quality=0;
  const guess=bpm;
  for(let delta=-18;delta<=18;delta++){
    const candidate=guess+delta/10;let x=0,y=0;
    for(const e of probes){
      const angle=e.t*candidate*Math.PI/15;x+=Math.cos(angle);y+=Math.sin(angle);
    }
    const q=Math.hypot(x,y)/Math.max(1,probes.length);
    if(q>quality){quality=q;bpm=candidate}
  }
  bpm=Math.round(bpm*10)/10;beat=60/bpm;
  let x=0,y=0,total=0;
  for(const e of probes){
    const w=evidence(e),angle=e.t/beat*2*Math.PI;
    x+=Math.cos(angle)*w;y+=Math.sin(angle)*w;total+=w;
  }
  const phase=((Math.atan2(y,x)/(2*Math.PI)+1)%1)*beat;
  const stability=Math.hypot(x,y)/(total||1);
  let filtered=events;
  if(quality>.78&&stability>.17&&kicks.length>12){
    // Use the grid only as a confidence prior. Retained hits keep their real timestamps.
    filtered=events.filter(e=>e.lane===1||Math.abs((e.t-phase)/beat-Math.round((e.t-phase)/beat))<.20);
    const backbeat=[[],[]];
    for(const e of filtered)if(e.lane===3){
      const j=Math.min(n-4,Math.round(e.t/dt)),parity=(Math.round((e.t-phase)/beat)%2+2)%2;
      backbeat[parity].push(bands[3][j+3]);
    }
    const sum=backbeat.map(group=>group.reduce((a,b)=>a+b,0));
    if(Math.max(...sum)>Math.min(...sum)*1.28){
      const stronger=sum[1]>sum[0]?1:0;
      filtered=filtered.filter(e=>e.lane!==3||((Math.round((e.t-phase)/beat)%2+2)%2)===stronger);
    }
  }
  report(1);
  return {events:filtered,bpm,phase,confidence:Math.min(1,quality)};

}
onmessage=e=>{
  const d=e.data, progress=value=>postMessage({progress:value});
  try{
    if(d.mode==='euro'){
      const song=euroScore(d.seed), channels=renderEuro(song,progress);
      song.events=[];postMessage({song,channels,rate:EURO_RATE},channels.map(a=>a.buffer));
    }else postMessage({analysis:analyse(d.samples,d.rate,progress)});
  }catch(err){postMessage({error:err.message})}
};
