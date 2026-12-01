// All file data and analysis live in this page and its same-origin Worker.
let task=0, worker=null, rejectJob=null, localTrack=null, cachedEuro=null, source=null;
let musicBus, outputBus, popBus, previewTimer, clickBus, recordKey, judgementShift=0;
let firstNote=0, accentStep=0;
function connectMix(){
  outputBus=AC.createGain(); musicBus=AC.createGain();popBus=AC.createGain();
  const effectLimiter=AC.createDynamicsCompressor();
  const ceiling=AC.createWaveShaper(), curve=new Float32Array(4097);
  for(let i=0;i<curve.length;i++)curve[i]=Math.max(-.89,Math.min(.89,2*i/(curve.length-1)-1));
  ceiling.curve=curve;outputBus.connect(ceiling);ceiling.connect(AC.destination);
  master.connect(effectLimiter);effectLimiter.connect(outputBus);
  musicBus.connect(outputBus);popBus.gain.value=.46;popBus.connect(musicBus);
  adjustMix();
}
function adjustMix(){
  if(!outputBus)return;
  for(const [node,id,scale] of [[outputBus,'volume',1],[musicBus,'musicVolume',1],[master,'seVolume',.55]]){
    node.gain.setTargetAtTime(Number($(id).value)*scale,AC.currentTime,.012);
  }
}
function stopTrack(){
  clearTimeout(previewTimer);
  if(clickBus){clickBus.disconnect();clickBus=null}
  if(source){source.onended=null;try{source.stop()}catch{}source.disconnect();source=null}
}
function startBuffer(buffer,at,offset,length){
  stopTrack();
  source=AC.createBufferSource();source.buffer=buffer;source.connect(musicBus);
  source.start(at,offset,length);
}
function cancelTask(){
  task++;worker?.terminate();worker=null;
  if(rejectJob){rejectJob(new Error('中断しました'));rejectJob=null}
  stopTrack();$('cancelAudio').hidden=true;$('start').disabled=false;
}
function compute(data,transfer,id,label){
  return new Promise((resolve,reject)=>{
    const w=new Worker('audio-worker.js');worker=w;rejectJob=reject;
    function finish(){w.terminate();if(worker===w){worker=null;rejectJob=null}}
    w.onerror=()=>{finish();reject(new Error('音楽の準備に失敗しました。ページを再読み込みしてください。'))};
    w.onmessage=e=>{
      if(task!==id)return;
      if(e.data.progress!==undefined){$('audioStatus').textContent=label+' '+Math.round(e.data.progress*100)+'%';return}
      finish();
      if(e.data.error)reject(new Error(e.data.error));else resolve(e.data);
    };
    w.postMessage(data,transfer);
  });
}
async function readTrack(){
  cancelTask();const id=task,file=$('file').files[0];localTrack=null;
  $('preview').disabled=true;$('audioStatus').textContent='';
  if(!file)return;
  $('cancelAudio').hidden=false;$('start').disabled=true;
  try{
    await openAudio();
    const raw=await file.arrayBuffer();
    if(task!==id)return;
    const digest=await crypto.subtle.digest('SHA-256',raw);
    const buffer=await AC.decodeAudioData(raw);
    if(task!==id)return;
    const rate=12000,ratio=buffer.sampleRate/rate;
    const mono=new Float32Array(Math.floor(buffer.duration*rate));
    const channels=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i));
    for(let start=0;start<mono.length;start+=65536){
      const end=Math.min(start+65536,mono.length);
      for(let j=start;j<end;j++){
        const a=Math.floor(j*ratio),b=Math.min(buffer.length,Math.max(a+1,Math.floor((j+1)*ratio)));
        let sum=0;for(const ch of channels)for(let p=a;p<b;p++)sum+=ch[p];
        mono[j]=sum/((b-a)*channels.length);
      }
      await new Promise(r=>setTimeout(r,0));if(task!==id)return;
    }
    const {analysis}=await compute({samples:mono,rate},[mono.buffer],id,'打点を解析中');
    if(task!==id)return;
    localTrack={buffer,analysis,name:file.name,id:Array.from(new Uint8Array(digest).slice(0,12),n=>n.toString(16).padStart(2,'0')).join('')};
    $('bpmEdit').value=analysis.bpm;$('phaseEdit').value=0;
    $('preview').disabled=false;
    $('audioStatus').textContent='BPM '+analysis.bpm+' ／ 拍の信頼度 '+Math.round(analysis.confidence*100)+'% ／ '+format(buffer.duration);
  }catch(error){if(task===id)$('audioStatus').textContent=error.message||'この音声形式は読み込めません。'}
  finally{if(task===id){$('cancelAudio').hidden=true;$('start').disabled=false}}
}
function localSong(){
  if(!localTrack)throw Error('先に楽曲を読み込んでください。');
  const {analysis,buffer}=localTrack,full=$('lengthMode').value==='full';
  const bpm=Number($('bpmEdit').value),shift=Number($('phaseEdit').value)/1000;
  if(!(bpm>=40&&bpm<=300)||Math.abs(shift)>1)throw Error('BPMは40〜300、拍補正は±1000msで指定してください。');
  const beat=60/bpm,phase=analysis.phase+shift,duration=Math.min(buffer.duration,full?Infinity:90);
  const notes=[],last=[-9,-9,-9,-9];let specialAt=phase+beat*32,special=0,aux=0;
  const recent=[];
  for(const event of analysis.events){
    if(event.t>=duration)break;
    let lane=event.lane,t=event.t;
    if(lane===1){
      const grid=phase+Math.round((t-phase)/(beat/2))*beat/2;
      if(Math.abs(t-grid)>beat*.2||event.confidence<.48)continue;
      t=Math.max(0,t*.75+grid*.25);lane=1+(aux++%2);
      if(recent.some(v=>Math.abs(v-t)<.09))continue;
    }
    if(t>=duration||t-last[lane]<(lane===1||lane===2?beat*.7:.12))continue;
    while(recent.length&&recent[0]<t-.12)recent.shift();
    notes.push({t,lane,pitch:[40,67,72,50][lane],source:event.source,confidence:event.confidence,special:null,done:false});
    last[lane]=t;recent.push(t);
  }
  notes.sort((a,b)=>a.t-b.t||a.lane-b.lane);
  // Prioritise simultaneous drum hits over decorative notes.
  const chart=[];
  for(let i=0;i<notes.length;){
    let j=i+1;while(j<notes.length&&notes[j].t-notes[i].t<.045)j++;
    chart.push(...notes.slice(i,j).sort((a,b)=>Number(b.lane===0||b.lane===3)-Number(a.lane===0||a.lane===3)).slice(0,2));i=j;
  }
  chart.sort((a,b)=>a.t-b.t);
  for(const n of chart)if(n.t>=specialAt){n.special=special++%3;specialAt=n.t+beat*32}
  return {mode:'local',seed:'',notes:chart,events:[],duration,bpm,beat,phase,buffer,
    record:'local1/'+localTrack.id+'/'+[full,bpm,shift].join('/')};
}
async function prepareSong(seed,id){
  const mode=$('musicMode').value;
  if(mode==='local')return localSong();
  if(mode==='pop')return {...makeSong(seed),mode,record:'nyan-rhythm-alpha-best'};
  if(cachedEuro?.seed!==seed){
    const data=await compute({mode,seed},[],id,'ユーロをミックス中');
    if(task!==id)throw Error('中断しました');
    const buffer=AC.createBuffer(2,data.channels[0].length,data.rate);
    data.channels.forEach((v,i)=>buffer.copyToChannel(v,i));
    cachedEuro={...data.song,buffer};
  }
  return {...cachedEuro,notes:cachedEuro.notes.map(n=>({...n})),record:'euro1/'+seed};
}
function refreshMenu(){
  const local=$('musicMode').value==='local';
  $('localOptions').hidden=!local;$('seedbox').hidden=local;
  $('desc').textContent=local?'使える楽曲を選んでね。音声は端末内で解析・再生します。':'90秒間、肉球をリズムに合わせて叩こう！';
}
function showMenu(){
  cancelTask();state='menu';song=null;$('leaveSong').hidden=true;
  $('heading').textContent='にゃんリズム！';$('musicSetup').hidden=false;
  $('again').hidden=true;$('start').textContent='▶ あそぶ！';$('overlay').hidden=false;refreshMenu();
}
async function previewLocal(){
  if(!localTrack)return;
  const id=task;await openAudio();if(task!==id||state!=='menu')return;
  try{
    const track=localSong(), offset=Math.max(0,(track.notes[0]?.t||0)-.15);
    const length=Math.min(8,track.duration-offset),at=AC.currentTime+.04;
    startBuffer(track.buffer,at,offset,length);clickBus=AC.createGain();clickBus.connect(master);
    for(let t=track.phase+Math.ceil((offset-track.phase)/track.beat)*track.beat;t<offset+length;t+=track.beat)
      tone(at+t-offset,90,.045,.14,'sine',clickBus);
    previewTimer=setTimeout(stopTrack,(length+.1)*1000);
  }catch(e){$('audioStatus').textContent=e.message}
}
