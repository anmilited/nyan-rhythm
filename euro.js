// Offline stereo synthesizer. Only original waveforms and seeded noise are used.
const EURO_RATE = 32000;
function euroRandom(seed) {
  let x=2166136261;
  for(const c of seed)x=Math.imul(x^c.charCodeAt(0),16777619);
  return ()=>{x^=x<<13;x^=x>>>17;x^=x<<5;return (x>>>0)/4294967296};
}
function euroScore(seed){
  const random=euroRandom('euro1/'+seed), bpm=150+Math.floor(random()*31), beat=60/bpm;
  const root=45+Math.floor(random()*7), scale=[0,2,3,5,7,8,10,12];
  const hook=Array.from({length:8},()=>Math.floor(random()*5));
  const chords=random()<.5?[0,-4,3,-2]:[0,3,-4,-2];
  const events=[], notes=[];
  function play(kind,t,pitch,level,length,lane){
    if(t>=89.95)return;
    events.push({kind,t,pitch,level,length});
    if(lane!==undefined)notes.push({t,lane,pitch,source:kind,special:null,done:false});
  }
  for(let step=0;1+step*beat/4<89.8;step++){
    const t=1+step*beat/4, pos=step%16, bar=Math.floor(step/16), phrase=bar%8;
    const chord=chords[Math.floor(bar/2)%4], bass=root+chord-12;
    const build=phrase===7, cut=build&&pos>=14, main=bar>=2;
    const pitch=root+24+scale[(hook[(pos>>1)%8]+(phrase%4===3?2:0))%8];
    if(pos%4===0&&!cut)play('kick',t,36,.9,.23,0);
    if(pos%8===4&&!cut)play('snare',t,50,.65,.16,3);
    if(build&&pos>=8&&pos%2===0)play('snare',t+.014,50,.25+(pos-8)*.038,.09);
    if(build&&pos===0)play('rise',t,64,.36,beat*3.8);
    if(phrase===0&&pos===0&&main)play('crash',t,70,.32,.75);
    if(cut)continue;
    if(pos%2===0)play('hat',t,82,pos%4===2?.36:.17,pos%4===2?.12:.035,main&&pos===10?1:undefined);
    if(pos%4===2||(main&&pos%8===7))play('bass',t,bass+(pos%8===7?12:0),.68,beat*(pos%4===2?.41:.21));
    if(pos===2||pos===10){
      const third=chord===0?3:4;
      for(const interval of [0,third,7])play('brass',t,root+chord+12+interval,.16,beat*.38);
    }
    if(main&&[0,3,6,8,11,14].includes(pos)){
      play('lead',t,pitch,.44,beat*(pos===0||pos===8?.62:.39),pos===3||pos===11?2:undefined);
      play('echo',t+beat*.75,pitch,.10,beat*.29);
    }
    if(bar>=6&&phrase>=4&&pos%2)play('plucks',t,root+chord+24+[0,7,12,7][pos%8>>1],.14,beat*.2);
  }
  notes.sort((a,b)=>a.t-b.t||a.lane-b.lane);
  let next=1+beat*32, special=0;
  for(const n of notes)if(n.t>=next){n.special=special++%3;next+=beat*32}
  return {seed,bpm,beat,phase:1,root,notes,events,duration:90,mode:'euro'};
}
function renderEuro(score,progress){
  const sr=EURO_RATE, size=90*sr,left=new Float32Array(size),right=new Float32Array(size);
  const drums=new Float32Array(size), cache=new Map(), random=euroRandom('kit-1');
  const tau=2*Math.PI, fract=x=>x-Math.floor(x);
  function voice(kind,pitch,length){
    const key=[kind,pitch,length.toFixed(3)].join('/');
    if(cache.has(key))return cache.get(key);
    const n=Math.ceil(sr*length), l=new Float32Array(n),r=new Float32Array(n);
    const hz=440*2**((pitch-69)/12);
    let low=0,pink=0,previous=0,f1=0,f2=0;
    for(let i=0;i<n;i++){
      const t=i/sr,u=i/n,white=random()*2-1;
      const high=white-previous;previous=white;low+=.16*(white-low);pink+=.025*(white-pink);
      let a=0,b=0;
      if(kind==='kick'){
        const osc=Math.sin(tau*(48*t+111*.032*(1-Math.exp(-t/.032))));
        a=Math.tanh(1.8*osc)*Math.exp(-t*18)+.15*high*Math.exp(-t*240);
      }else if(kind==='snare'){
        const clap=Math.exp(-t*28)+.65*Math.exp(-Math.abs(t-.017)*150)+.5*Math.exp(-Math.abs(t-.032)*150);
        a=(low-pink)*2.2*clap+.32*Math.sin(tau*(162*t+.8*(1-Math.exp(-t*65))))*Math.exp(-t*34)+.16*high*clap;
      }else if(['hat','rise','crash'].includes(kind)){
        a=(.48*high+.12*Math.sign(Math.sin(i*.97)*Math.sin(i*1.39)))*(kind==='rise'?u*u:Math.exp(-4*u));
      }else if(kind==='bass'){
        const phase=tau*hz*t;
        a=Math.tanh(1.4*Math.sin(phase)+.48*Math.sin(2*phase)+.22*Math.sin(3*phase))*Math.exp(-1.6*u);
      }else{
        const saw=ratio=>2*fract(t*hz*ratio)-1;
        const pulse=fract(t*hz)<.38?.48:-.48;
        const env=Math.exp(-(kind==='plucks'?5:1.65)*u);
        const cutoff=(kind==='brass'?.13:.23)+.42*Math.exp(-t*28);
        f1+=cutoff*((saw(.996)+saw(1.001)+pulse)*.43-f1);
        f2+=cutoff*((saw(1.004)+saw(.999)+pulse)*.43-f2);
        a=f1*env;b=f2*env;
      }
      const edge=Math.min(1,i/(kind==='kick'?12:65),(n-i)/100);
      l[i]=a*edge;r[i]=(['lead','echo','brass','plucks'].includes(kind)?b:a)*edge;
    }
    const pair=[l,r];cache.set(key,pair);return pair;
  }
  let count=0;
  for(const e of score.events){
    const [a,b]=voice(e.kind,e.pitch,e.length), offset=Math.round(e.t*sr);
    const percussion=['kick','snare','hat','rise','crash'].includes(e.kind);
    for(let i=0,n=Math.min(a.length,size-offset);i<n;i++){
      const j=offset+i;
      if(percussion)drums[j]+=a[i]*e.level;
      else{left[j]+=a[i]*e.level;right[j]+=b[i]*e.level}
    }
    if(++count%256===0)progress?.(count/score.events.length*.8);
  }
  const kicks=score.events.filter(e=>e.kind==='kick');let k=0,kt=-sr;
  let envelope=0;
  for(let i=0;i<size;i++){
    if(k<kicks.length&&i>=Math.round(kicks[k].t*sr)){kt=i;k++}
    const duck=1-.62*Math.exp(-(i-kt)/(sr*.065));
    const a=drums[i]+left[i]*duck,b=drums[i]+right[i]*duck;
    const peak=Math.max(Math.abs(a),Math.abs(b));
    envelope+=(peak-envelope)*(peak>envelope?.03:.0004);
    const gain=2.2/(1+Math.max(0,envelope-.34)*1.5);
    const fade=Math.min(1,(size-i)/(sr*.38));
    left[i]=.85*Math.tanh(a*gain)*fade;right[i]=.85*Math.tanh(b*gain)*fade;
  }
  return [left,right];
}
