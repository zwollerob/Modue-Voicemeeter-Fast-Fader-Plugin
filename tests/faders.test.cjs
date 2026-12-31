const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const startup=require('../dist/index.js');
function rig(){
  let time=10000, finish, spawns=0;
  let widgets=[], ledWidgets=[], groups=[], lines=[], set=[], children=[];
  function spawn(){
    spawns++;
    const c=new EventEmitter();
    c.stdin=new EventEmitter(); c.stdin.write=s=>{lines.push(s);return true;}; c.stdin.end=()=>{};
    c.stdout=new EventEmitter(); c.stdout.setEncoding=()=>{};
    c.stderr=new EventEmitter(); c.stderr.setEncoding=()=>{};
    c.kill=()=>{};children.push(c);return c;
  }
  function widget(name){const w={name,addDropdown(){return this;},addSwitch(){return this;},addLedColors(){this.nativeColors=true;return this;}}; for(const key of ['Initialize','ConfigurationChange','Change','Deactivate'])w['registerOn'+key+'Handler']=function(fn){this[key]=fn;return this;};return w;}
  const sdk={registerSlider({name}){const w=widget(name);widgets.push(w);return w;},registerLedCluster({name}){const w=widget(name);ledWidgets.push(w);return w;},registerLedSlideLedGroup(g){groups.push(g);}};
  finish=startup(sdk,{}, {info(){},warn(){}},{spawn,now:()=>time});
  const inst={id:'a',configuration:{range:'safe'},isActive:true,set:v=>set.push(v)};
  widgets[0].Initialize(inst);
  const message=m=>children.at(-1).stdout.emit('data',JSON.stringify(m)+'\n');
  const advance=ms=>{time+=ms;};
  return {widgets,ledWidgets,groups,lines,set,inst,message,advance,close:finish,children,spawns:()=>spawns};
}
const delay=()=>new Promise(r=>setTimeout(r,45));
test('Banana initial sync and no write from initial motor echo',async()=>{
 const r=rig();try{assert.equal(r.widgets.length,11);r.message({type:2,gains:{'Strip[0]':-30}});
 await delay();assert.deepEqual(r.set,[50]);r.widgets[0].Change(30,r.inst);r.widgets[0].Change(50,r.inst);assert.equal(r.lines.length,0);
 }finally{r.close();}
});
test('rapid input coalesces, final value wins and stale feedback is suppressed',async()=>{
 const r=rig();try{r.message({type:2,gains:{'Strip[0]':-30}});await delay();r.advance(600);
 for(let i=51;i<=100;i++)r.widgets[0].Change(i,r.inst);
 assert.equal(r.lines.length,1);r.advance(30);await delay();
 assert.equal(r.lines.length,2);assert.equal(r.lines[1],'Strip[0]=0.0\n');
 r.advance(160);await delay();assert.deepEqual(r.set,[50]);
 r.message({gains:{'Strip[0]':0}});r.advance(100);await delay();assert.deepEqual(r.set,[50]);
 }finally{r.close();}
});
test('external gain updates motor; motor trajectory not written back',async()=>{
 const r=rig();try{r.message({type:2,gains:{'Strip[0]':-30}});await delay();r.advance(600);
 r.message({gains:{'Strip[0]':-12}});await delay();assert.deepEqual(r.set,[50,80]);
 for(const p of [52,60,74,80])r.widgets[0].Change(p,r.inst);
 assert.equal(r.lines.length,0);r.widgets[0].Change(70,r.inst);assert.equal(r.lines.length,1);
 }finally{r.close();}
});
test('disconnect clears queued writes and reconnect synchronizes without replay',async()=>{
 const r=rig();try{r.message({type:2,gains:{'Strip[0]':-30}});await delay();r.advance(600);
 r.widgets[0].Change(55,r.inst);r.widgets[0].Change(80,r.inst);r.message({type:0});
 r.advance(40);await delay();assert.equal(r.lines.length,1);
 r.message({type:2,gains:{'Strip[0]':-24}});await delay();assert.equal(r.set.at(-1),60);assert.equal(r.lines.length,1);
 }finally{r.close();}
});
test('second widget shares bridge; deactivation stops pending output',async()=>{
 const r=rig();try{const b={...r.inst,id:'b'};r.widgets[1].Initialize(b);
 assert.equal(r.spawns(),1);
 r.message({type:2,gains:{'Strip[0]':-30,'Strip[1]':-30}});await delay();r.advance(600);
 r.widgets[0].Change(60,r.inst);r.widgets[0].Change(70,r.inst);r.widgets[0].Deactivate('a');
 r.advance(30);await delay();assert.equal(r.lines.length,1);
 }finally{r.close();}
});

test('eleven control sets register with matching slide and LED widgets',async()=>{
 const r=rig();try{
 assert.equal(r.groups.length,11);
 assert.equal(r.ledWidgets.length,11);assert.ok(r.ledWidgets.every(w=>w.nativeColors));
 for(const g of r.groups){
  assert.ok(r.widgets.some(w=>w.name===g.slideWidgetName));
  assert.ok(r.ledWidgets.some(w=>w.name===g.leftLedWidgetName));
  assert.equal(g.leftLedWidgetName,g.rightLedWidgetName);
  let fields=[];g.fields({addDropdown(d){fields.push(d.key);return this;},addSwitch(d){fields.push(d.key);return this;}});assert.deepEqual(fields,g.name==='Output Bus Fast Fader'?['range','outputBus','visualizer','visualizerDelay']:['range','visualizer','visualizerDelay']);
 }
 const paints=[];
 r.ledWidgets[0].Initialize({id:'led',numberOfLeds:10,configuration:{range:'safe'},set:v=>paints.push(v)});
 r.message({type:2,gains:{'Strip[0]':-30}});
 await delay();assert.equal(paints.at(-1).filter(Boolean).length,5);
 assert.equal(r.spawns(),1);
 r.message({type:0});await delay();assert.equal(paints.at(-1).filter(Boolean).length,0);
 }finally{r.close();}
});

test('optional visualizer starts after ten seconds, follows peaks, and never moves the motor',async()=>{
 const r=rig();try{
  const levels=[], led={id:'a-led',numberOfLeds:20,configuration:{range:'safe',visualizer:true,visualizerDelay:'10'},setLevel:v=>levels.push(v)};
  r.ledWidgets[0].Initialize(led);
  r.message({type:2,gains:{'Strip[0]':-30}});
  await delay();assert.equal(levels.at(-1),.5);assert.deepEqual(r.set,[50]);
  r.advance(9900);await delay();assert.equal(r.lines.length,0);
  r.advance(100);await delay();assert.deepEqual(r.lines,['meters=Strip[0]\n']);
  r.message({peaks:{'Strip[0]':.1}});await delay();assert.equal(levels.at(-1),.65);
  r.advance(50);r.message({peaks:{'Strip[0]':1}});await delay();assert.equal(levels.at(-1),1);
  r.advance(250);r.message({peaks:{'Strip[0]':0}});await delay();assert.equal(levels.at(-1),0);
  assert.deepEqual(r.set,[50]);assert.equal(r.lines.length,1);
  r.widgets[0].Change(75,r.inst);await delay();
  assert.ok(r.lines.includes('Strip[0]=-15.0\n'));assert.equal(r.lines.at(-1),'meters=\n');assert.equal(levels.at(-1),.75);
 }finally{r.close();}
});
test('visualizer defaults off and can be disabled or reenabled separately per channel',async()=>{
 const r=rig();try{
  const levels=[], led={id:'a-led',numberOfLeds:20,configuration:{range:'safe'},setLevel:v=>levels.push(v)};
  r.ledWidgets[0].Initialize(led);r.message({type:2,gains:{'Strip[0]':-30}});await delay();
  r.advance(15000);await delay();assert.equal(r.lines.length,0);assert.equal(levels.at(-1),.5);
  r.ledWidgets[0].ConfigurationChange({key:'visualizer',value:true},led);
  r.advance(10000);await delay();assert.equal(r.lines.at(-1),'meters=Strip[0]\n');
  r.message({peaks:{'Strip[0]':1}});await delay();assert.equal(levels.at(-1),1);
  r.ledWidgets[0].ConfigurationChange({key:'visualizer',value:false},led);await delay();
  assert.equal(r.lines.at(-1),'meters=\n');assert.equal(levels.at(-1),.5);
  r.advance(15000);await delay();assert.equal(r.lines.length,2);
 }finally{r.close();}
});
test('external volume adjustment resets idle timer and unsubscribes',async()=>{
 const r=rig();try{
  const led={id:'a-led',numberOfLeds:20,configuration:{visualizer:true,visualizerDelay:'5'},setLevel(){}};
  r.ledWidgets[0].Initialize(led);r.message({type:2,gains:{'Strip[0]':-30}});await delay();
  r.advance(5000);await delay();assert.equal(r.lines.at(-1),'meters=Strip[0]\n');
  r.message({gains:{'Strip[0]':-20}});await delay();assert.equal(r.lines.at(-1),'meters=\n');
  r.advance(5000);await delay();assert.equal(r.lines.at(-1),'meters=Strip[0]\n');
 }finally{r.close();}
});

test('all five named bus faders write to the matching output and never to input',async()=>{
 const r=rig();try{
  const outputs=['Hardware OUT A1','Hardware OUT A2','Hardware OUT A3','Virtual OUT B1','Virtual OUT B2'];
  assert.equal(r.groups[0].name,'Output Bus Fast Fader');
  for(let i=0;i<5;i++){
    const name=outputs[i]+' Fast Fader'; const w=r.widgets.find(w=>w.name===name);
    assert.ok(w);assert.ok(r.groups.some(g=>g.name===name));
    const actual=[], instance={id:'bus'+i,configuration:{range:'safe'},set:v=>actual.push(v)};
    w.Initialize(instance);r.message({type:2,gains:{['Bus['+i+']']:-30}});await delay();assert.equal(actual.at(-1),50);
    r.advance(600);w.Change(80,instance);assert.equal(r.lines.at(-1),'Bus['+i+']=-12.0\n');
  }
 }finally{r.close();}
});
test('selectable output fader switches to a different bus and LEDs track selected output',async()=>{
 const r=rig();try{
  const w=r.widgets.find(w=>w.name==='Output Bus Fast Fader'),led=r.ledWidgets.find(w=>w.name==='Output Bus Gain LEDs');
  const actual=[],levels=[],instance={id:'bus',configuration:{range:'safe',outputBus:'Bus[4]'},set:v=>actual.push(v)};
  const l={id:'bus-led',numberOfLeds:20,configuration:{range:'safe',outputBus:'Bus[4]',visualizer:true},setLevel:v=>levels.push(v)};
  w.Initialize(instance);led.Initialize(l);r.message({type:2,gains:{'Bus[4]':-30,'Bus[1]':-15}});await delay();assert.equal(actual.at(-1),50);
  r.advance(10000);await delay();assert.equal(r.lines.at(-1),'meters=Bus[4]\n');
  w.ConfigurationChange({key:'outputBus',value:'Bus[1]'},instance);
  led.ConfigurationChange({key:'outputBus',value:'Bus[1]'},l);
  await delay();assert.equal(actual.at(-1),75);assert.equal(levels.at(-1),.75);assert.equal(r.lines.at(-1),'meters=\n');
  r.advance(600);w.Change(50,instance);assert.equal(r.lines.at(-1),'Bus[1]=-30.0\n');
 }finally{r.close();}
});
