'use strict';
const channels = [
  ['Strip[0]', 'Hardware Input 1'], ['Strip[1]', 'Hardware Input 2'],
  ['Strip[2]', 'Hardware Input 3'], ['Strip[3]', 'Voicemeeter VAIO'],
  ['Strip[4]', 'Voicemeeter AUX'], ['Bus[0]', 'Hardware OUT A1'], ['Bus[1]', 'Hardware OUT A2'],
  ['Bus[2]', 'Hardware OUT A3'], ['Bus[3]', 'Virtual OUT B1'], ['Bus[4]', 'Virtual OUT B2'],
  [null, 'Output Bus']
];
const ranges = {'safe': [-60, 0], 'full': [-60, 12], 'mix': [-40, 12]};
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
function toDb(pos, range) { const [lo, hi] = ranges[range] || ranges.safe; return Math.round((lo + clamp(pos,0,100) / 100 * (hi-lo))*10)/10; }
function toPosition(db, range) { const [lo, hi] = ranges[range] || ranges.safe; return Math.round(clamp((db-lo)/(hi-lo)*100,0,100)*10)/10; }

function startup(sdk, store, log, injected) {
  const spawn = injected?.spawn || require('child_process').spawn;
  const path = require('path');
  const now = injected?.now || Date.now;
  const states = new Map(), leds = new Map(), gains = new Map(), pending = new Map(), local = new Map();
  let child = null, connected = false, blocked = false, disposed = false, retryAt = 0;
  let nextWrite = 0, meterSubscription = "";
  const activity = new Map(), peaks = new Map();
  const warn = msg => { try { log.warn(msg); } catch {} };
  const disconnect = () => {
    connected = false; gains.clear(); pending.clear(); local.clear(); activity.clear(); peaks.clear(); meterSubscription="";
    for (const l of leds.values()) {l.activatedAt=now();l.last=undefined;l.shown=0;}
    for (const s of states.values()) { s.position = undefined; s.motor = null; s.lastMove = -Infinity; }
  };
  function receive(m) {
    if (m.type !== undefined) {
      if (m.type !== 2) { disconnect(); return; }
      if (!connected) { disconnect(); connected = true; log.info('Fast Faders: Banana connected'); }
    }
    if (!connected) return;
    if (m.gains) for (const [k,v] of Object.entries(m.gains)) if (Number.isFinite(v)) {
      if (!gains.has(k)||Math.abs(gains.get(k)-v)>0.09) activity.set(k,now());
      gains.set(k,v);
    }
    if (m.peaks) for(const [k,v] of Object.entries(m.peaks)) if(Number.isFinite(v)&&v>=0)peaks.set(k,{v,at:now()});
    if (m.refused) { local.delete(m.refused); warn('Voicemeeter refused '+m.refused+': '+m.code); }
  }
  function launch() {
    if (disposed || child || (!states.size && !leds.size) || now() < retryAt) return;
    let proc;
    try {
      proc = spawn('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
        path.join(__dirname,'..','helpers','windows','fast.ps1')], {windowsHide:true,stdio:['pipe','pipe','pipe']});
    } catch (e) { retryAt = now()+3000; warn(String(e)); return; }
    child = proc; blocked = false;
    let rest = '', err = '';
    function finished(reason) {
      if (child !== proc) return;
      child = null; blocked = false; disconnect(); retryAt = now()+3000;
      if (reason) warn('Fast Faders bridge: '+reason);
    }
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk => {
      if (proc !== child) return;
      const lines = (rest+chunk).split('\n'); rest = lines.pop();
      if (rest.length > 65536) { rest=''; return; }
      for (const line of lines) try { receive(JSON.parse(line)); } catch {}
    });
    proc.stderr.setEncoding('utf8'); proc.stderr.on('data', s => { err=(err+s).slice(-2000); });
    proc.stdin.on('drain', () => { if (child===proc) blocked=false; });
    proc.stdin.on('error', () => { finished('stdin closed'); try {proc.kill();} catch {} });
    proc.on('error', e => finished(e.message));
    proc.on('exit', code => finished(err.trim() || (code ? 'exit '+code : '')));
  }
  function close() {
    const proc=child; child=null; blocked=false; disconnect();
    if (proc) try {proc.stdin.end();} catch {}
  }
  function flush() {
    if (!connected || !child || blocked || !pending.size || now()<nextWrite) return;
    nextWrite=now()+25;
    const batch = [...pending]; pending.clear(); for (const [k,v] of batch) local.set(k,{db:v,at:now()});
    try { blocked = !child.stdin.write(batch.map(([k,v])=>k+'='+v.toFixed(1)).join(';')+'\n'); }
    catch (e) { warn(String(e)); close(); retryAt=now()+3000; }
  }
  function sync(s) {
    if (!connected || !gains.has(s.channel) || s.instance.isActive === false) return;
    const t=now();
    if (t-s.lastMove<140) return;
    const desired=local.get(s.channel);
    // Keep stale Remote API readback from driving the motor while a recent write settles.
    if (desired && (pending.has(s.channel) || t-desired.at<220) && Math.abs(gains.get(s.channel)-desired.db)>0.21) return;
    if (desired && t-desired.at>=220 && !pending.has(s.channel)) local.delete(s.channel);
    const pos=toPosition(gains.get(s.channel),s.range);
    if (s.position!==undefined && Math.abs(s.position-pos)<0.8) return;
    const from=s.position;
    s.position=pos;
    s.motor={from,to:pos,last:from,until:t+550};
    try { s.instance.set(pos); } catch (e) { s.position=undefined; s.motor=null; }
  }
  function move(s,value) {
    if (!s || !connected || !gains.has(s.channel) || s.instance.isActive===false) return;
    const p=Number(value); if (!Number.isFinite(p)) return;
    const pos=clamp(p,0,100), t=now(), m=s.motor;
    if (m && t<=m.until) {
      // Ignore movement along the commanded motor trajectory, including final echo.
      if (m.from===undefined || Math.abs(pos-m.to)<=1) { m.last=pos; return; }
      if (m.from!==undefined && m.last!==undefined) {
        const dir=Math.sign(m.to-m.from);
        if (dir && pos>=Math.min(m.from,m.to)-1 && pos<=Math.max(m.from,m.to)+1 && dir*(pos-m.last)>=-1) {
          m.last=pos; return;
        }
      }
      // A clearly opposed move takes control immediately.
      s.motor=null;
    } else s.motor=null;
    if (s.position!==undefined && Math.abs(pos-s.position)<0.35) return;
    const db=toDb(pos,s.range); s.position=pos; s.lastMove=t;
    pending.set(s.channel,db); local.set(s.channel,{db,at:t}); activity.set(s.channel,t);
    flush();
  }
  function tick() {
    if ((!states.size && !leds.size) || disposed) return;
    launch(); flush();
    for (const s of states.values()) sync(s);
    updateMeterSubscription();
    for (const l of leds.values()) syncLed(l);
  }
  const rangeOptions = () => ({key:'range', name:'Gain range', defaultValue:'safe',source:async()=>[
      {label:'-60 to 0 dB (no boost)',value:'safe'},
      {label:'-60 to +12 dB',value:'full'},
      {label:'-40 to +12 dB',value:'mix'}]});
  function visualizerFields(widget) {
    widget.addSwitch({key:'visualizer',name:'Audio visualizer',description:'Show live audio peaks after the fader has been idle.',defaultValue:false},{});
    widget.addDropdown({key:'visualizerDelay',name:'Switch to visualizer after',defaultValue:'10',source:async()=>[
      {label:'5 seconds',value:'5'},{label:'10 seconds',value:'10'},{label:'15 seconds',value:'15'},{label:'30 seconds',value:'30'}]});
    return widget;
  }
  function delayMs(value) {const n=Number(value);return [5,10,15,30].includes(n)?n*1000:10000;}
  function isVisualizing(l) {
    return connected&&gains.has(l.channel)&&l.instance.isActive!==false&&l.visualizer===true&&
      now()-Math.max(l.activatedAt,activity.get(l.channel)||0)>=l.delay;
  }
  function updateMeterSubscription() {
    if(!connected||!child||blocked)return;
    const channels=[...new Set([...leds.values()].filter(isVisualizing).map(l=>l.channel))].sort();
    const signature=channels.join(',');
    if(signature===meterSubscription)return;
    try {
      blocked=!child.stdin.write('meters='+signature+'\n');meterSubscription=signature;
      for(const k of peaks.keys())if(!channels.includes(k))peaks.delete(k);
    } catch(e){warn(String(e));close();retryAt=now()+3000;}
  }
  function syncLed(l) {
    const count=Math.floor(Number(l.instance.numberOfLeds));
    if (!Number.isFinite(count)||count<=0||count>256||l.instance.isActive===false)return;
    const gain=connected?gains.get(l.channel):undefined;
    const t=now();
    const live=isVisualizing(l);
    let fraction=0;
    if(live) {
      const current=peaks.get(l.channel);
      const peak=current&&t-current.at<350?current.v:0;
      const target=peak>0?clamp((20*Math.log10(peak)+60)/60,0,1):0;
      // Fast attack, gentle ~120ms decay. Only the LEDs read this value.
      if(!l.wasLive)l.shown=target;
      else l.shown=target>=l.shown?target:Math.max(target,l.shown-Math.min(200,Math.max(0,t-l.paintAt))/200);
      fraction=l.shown;
    } else {
      const request=local.get(l.channel);
      const displayGain=request&&(pending.has(l.channel)||t-request.at<220)?request.db:gain;
      fraction=connected&&Number.isFinite(displayGain)?toPosition(displayGain,l.range)/100:0;
      l.shown=0;
    }
    l.wasLive=live;l.paintAt=t;
    // Quantize to actual LED steps and avoid redundant USB updates.
    const lit=Math.round(clamp(fraction,0,1)*count);
    const key=count+':'+lit;
    if (l.last===key)return;
    try {
      if(typeof l.instance.setLevel==='function')l.instance.setLevel(lit/count);
      else l.instance.set(Array.from({length:count},(_,i)=>i>=lit?null:i/count<0.33?'#00FF00FF':i/count<0.66?'#0080FFFF':'#FF0000FF'));
      l.last=key;
    } catch {}
  }
  const busChoices = channels.filter(([k])=>k&&k.startsWith('Bus')).map(([value,label])=>({value,label}));
  const outputField = () => ({key:'outputBus',name:'Output channel',defaultValue:'Bus[0]',source:async()=>busChoices});
  const resolveBus = value=>busChoices.some(b=>b.value===value)?value:'Bus[0]';
  for(const [channel,label] of channels) {
    const w=sdk.registerSlider({name:label+' Fast Fader'});
    w.addDropdown(rangeOptions());
    if(channel===null)w.addDropdown(outputField());
    w.registerOnInitializeHandler(instance=>{
      const s={instance,channel:channel??resolveBus(instance.configuration?.outputBus),range:instance.configuration?.range||'safe',lastMove:-Infinity,position:undefined,motor:null};
      states.set(instance.id,s); launch(); sync(s);
    }).registerOnConfigurationChangeHandler((property,instance)=>{
      const s=states.get(instance.id); if(!s)return;
      s.instance=instance;
      if(property.key==='outputBus'&&channel===null){
        const previous=s.channel; s.channel=resolveBus(property.value);
        if(previous!==s.channel){if(![...states.values()].some(x=>x.channel===previous)){pending.delete(previous);local.delete(previous);}s.position=undefined;s.motor=null;s.lastMove=-Infinity;sync(s);}
      }
      if(property.key==='range') {s.range=property.value;s.position=undefined;s.motor=null;sync(s);}
    }).registerOnChangeHandler((value,instance)=>{
      const s=states.get(instance.id); if(s) {s.instance=instance; move(s,value);}
    }).registerOnDeactivateHandler(id=>{
      const s=states.get(id); states.delete(id);
      if(s && ![...states.values()].some(x=>x.channel===s.channel)) {pending.delete(s.channel);local.delete(s.channel);}
      if (!states.size && !leds.size) close();
    });
  }
  const groupDefs=[];
  for (const [channel,label] of channels) {
    const name=label+' Fast Fader', ledName=label+' Gain LEDs';
    const led=sdk.registerLedCluster({name:ledName});
    led.addDropdown(rangeOptions());
    if(channel===null)led.addDropdown(outputField());
    visualizerFields(led);
    if(typeof led.addLedColors==="function")led.addLedColors();
    led.registerOnInitializeHandler(instance=>{
      const l={instance,channel:channel??resolveBus(instance.configuration?.outputBus),range:instance.configuration?.range||'safe',visualizer:instance.configuration?.visualizer===true,
        delay:delayMs(instance.configuration?.visualizerDelay),activatedAt:now(),shown:0,paintAt:now()};
      leds.set(instance.id,l);launch();syncLed(l);
    }).registerOnConfigurationChangeHandler((property,instance)=>{
      const l=leds.get(instance.id);if(!l)return;l.instance=instance;
      if(property.key==='outputBus'&&channel===null){l.channel=resolveBus(property.value);l.activatedAt=now();l.shown=0;l.wasLive=false;}
      if(property.key==='range'){l.range=property.value;l.activatedAt=now();}
      if(property.key==='visualizer'){l.visualizer=property.value===true;l.activatedAt=now();}
      if(property.key==='visualizerDelay'){l.delay=delayMs(property.value);l.activatedAt=now();}
      l.last=undefined;updateMeterSubscription();syncLed(l);
    }).registerOnDeactivateHandler(id=>{
      leds.delete(id);if(!states.size&&!leds.size)close();
    });
    groupDefs.push({
      name, slideWidgetName:name, leftLedWidgetName:ledName, rightLedWidgetName:ledName,
      fields:set=>{set.addDropdown(rangeOptions());if(channel===null)set.addDropdown(outputField());return visualizerFields(set);},
      ...(channel==='Strip[0]'?{default:true}:{})
    });
  }
  // Put the selectable output set first so output buses are easy to find.
  sdk.registerLedSlideLedGroup(groupDefs.pop());
  for(const g of groupDefs)sdk.registerLedSlideLedGroup(g);
  const timer=setInterval(tick,20);
  return ()=>{disposed=true;clearInterval(timer);states.clear();leds.clear();close();};
}
module.exports=startup;

