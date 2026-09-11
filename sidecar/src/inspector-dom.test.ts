import {test,expect} from "bun:test";
import {createContext,runInContext} from "node:vm";

// Exercise the actual panel renderer; layout still requires browser verification.
class Element {
  disabled=false;
  children:Element[]=[]; ownText=""; value=""; className="";style={};dataset={};
  classList={toggle:()=>{}};
  get firstChild(){return this.children[0]??null;}
  get textContent():string{return this.ownText+this.children.map(c=>c.textContent).join(" ");}
  set textContent(value:string){this.ownText=value;this.children=[];}
  append(...nodes:Element[]){this.children.push(...nodes);}
  removeChild(node:Element){this.children=this.children.filter(c=>c!==node);}
  addEventListener(){}
}
test('commitment renderer separates economic stages from completed jobs',async()=>{
 const elements=new Map<string,Element>();
 const get=(id:string)=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id)!;};
 const context=createContext({document:{getElementById:get,createElement:()=>new Element()},setInterval:()=>{},Intl,Date});
 runInContext(await Bun.file(new URL('./inspector/app.js',import.meta.url)).text(),context);
 for(const [stage,label] of [['dispatch_unresolved','do not replay'],['production_quarantined_unknown','quarantined permanently'],['production_recorded','buyer delivery not certified'],
  ['transfer_settled','not an earned-sale certification']]){
  context.fixture={available:true,window_hours:24,commitments:[{id:'fixture',state:'fulfilled',version:4,participants:2,
   accepted_participants:2,reserved_participants:0,economy:{stage,item_id:2455,count:1,craft_obligation:{status:'awaiting_delivery'}}}]};
  runInContext('commitments=fixture;renderCommitments()',context);
  expect(get('commitments').textContent).toContain(label!);
  expect(get('commitments').textContent).toContain('Produced · delivery still owed');
  expect(get('commitments').textContent).toContain('Current inventory, earned provenance and completed community job not certified');
 }
});
test('fulfilled meeting remains distinct from delivery in the rendered Inspector',async()=>{
 const elements=new Map<string,Element>();
 const get=(id:string)=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id)!;};
 const context=createContext({document:{getElementById:get,createElement:()=>new Element()},setInterval:()=>{},Intl,Date});
 runInContext(await Bun.file(new URL('./inspector/app.js',import.meta.url)).text(),context);
 context.fixture={available:true,window_hours:24,commitments:[{id:'fixture',state:'fulfilled',version:4,
  participants:2,accepted_participants:2,reserved_participants:0,
  agreement:{kind:'rendezvous',outcome_scope:'Meeting only; delivery and payment require separate receipts.'}}]};
 runInContext('commitments=fixture;renderCommitments()',context);
 expect(get('commitments').textContent).toContain('Meeting only; delivery and payment require separate receipts.');
 expect(get('commitments').textContent).toContain('No validated native progress evidence');
 runInContext('fixture.commitments[0].agreement=null;renderCommitments()',context);
 expect(get('commitments').textContent).toContain('Agreement details unavailable');
 expect(get('commitments').textContent).not.toContain('Meeting only;');
});
test('purchase panel separates history, empty, rejected and unavailable evidence',async()=>{
  const elements=new Map<string,Element>();
  const get=(id:string)=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id)!;};
  const button=new Element(),output=new Element();let reply:(value:unknown)=>void=()=>{};
  const context=createContext({document:{getElementById:get,createElement:()=>new Element()},setInterval:()=>{},Intl,Date,
    button,output,fetch:()=>new Promise(resolve=>{reply=resolve;})});
  runInContext(await Bun.file(new URL('./inspector/app.js',import.meta.url)).text(),context);
  runInContext('token="fixture-token"',context);
  for(const [sample,text] of [
    [{available:true,records:[],rejected_records:0},'No verified settled purchases'],
    [{available:false},'unavailable—not evidence of no purchases'],
    [{available:true,records:[{item_id:3371,received_count:1,spent_copper:20,observed_at:'2026-01-01T00:00:00Z'}],rejected_records:1},'could not be validated'],
  ]){
    const pending=runInContext('loadPurchases(7,button,output)',context);
    reply({ok:true,status:200,json:async()=>sample});await pending;
    expect(output.textContent).toContain(text as string);
    if((sample as {available:boolean}).available)expect(output.textContent).toContain('not current inventory');
  }
  const stale=runInContext('loadPurchases(7,button,output)',context);
  runInContext('loadSequence++',context);output.textContent='new view';
  reply({ok:true,status:200,json:async()=>({available:false})});await stale;
  expect(output.textContent).toBe('new view');
  const denied=runInContext('loadPurchases(7,button,output)',context);
  get('comparison').append(new Element());reply({ok:false,status:401});await denied;
  expect(get('comparison').children).toHaveLength(0);expect(get('status').textContent).toBe('Token rejected');
});
test('item needs panel separates stale and missing evidence and drops obsolete replies',async()=>{
  const elements=new Map<string,Element>();
  const get=(id:string)=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id)!;};
  const button=new Element(),output=new Element();let reply:(value:unknown)=>void=()=>{};
  const context=createContext({document:{getElementById:get,createElement:()=>new Element()},setInterval:()=>{},Intl,Date,
    button,output,fetch:()=>new Promise(resolve=>{reply=resolve;})});
  runInContext(await Bun.file(new URL('./inspector/app.js',import.meta.url)).text(),context);
  runInContext('token="fixture-token"',context);
  for(const [sample,text] of [
    [{available:true,sampled_ms:10000,demands:[]},'does not prove'],
    [{available:false},'not evidence of no demand'],
    [{available:true,sampled_ms:10000,demands:[{item_id:118,remaining:3,version:2,state:'expired',observed_ms:1000,expires_ms:31000}]},'Expired observation'],
  ] as const){
    const pending=runInContext('loadDemand(7,button,output)',context);
    reply({ok:true,status:200,json:async()=>sample});await pending;
    expect(output.textContent).toContain(text);
    if(sample.available)expect(output.textContent).toContain('not proof of consumption');
  }
  const stale=runInContext('loadDemand(7,button,output)',context);
  runInContext('loadSequence++',context);output.textContent='new view';
  reply({ok:true,status:200,json:async()=>({available:false})});await stale;
  expect(output.textContent).toBe('new view');
  const denied=runInContext('loadDemand(7,button,output)',context);
  get('comparison').append(new Element());reply({ok:false,status:401});await denied;
  expect(get('comparison').children).toHaveLength(0);expect(get('status').textContent).toBe('Token rejected');
});
test("profession panel distinguishes preferences from outcomes and drops stale responses",async()=>{
  const elements=new Map<string,Element>();
  const get=(id:string)=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id)!;};
  const button=new Element(),output=new Element();let reply:(value:unknown)=>void=()=>{};
  const context=createContext({document:{getElementById:get,createElement:()=>new Element()},setInterval:()=>{},Intl,Date,
    button,output,fetch:()=>new Promise(resolve=>{reply=resolve;})});
  runInContext(await Bun.file(new URL('./inspector/app.js',import.meta.url)).text(),context);
  runInContext('token="fixture-token"',context);
  for(const [sample,text] of [
    [{available:true,preferred_skills:[171,182],version:2,updated_ms:1000},'Alchemy, Herbalism'],
    [{available:true,preferred_skills:[],version:3,updated_ms:1000},'Explicit preference: no profession work.'],
    [{available:false,reason:'not_initialized'},'not a refusal'],
    [{available:false,reason:'unavailable'},'not proof of inactivity'],
  ] as const){
    const pending=runInContext('loadProfessions(7,button,output)',context);
    reply({ok:true,status:200,json:async()=>sample});await pending;
    expect(output.textContent).toContain(text);
    if(sample.available)expect(output.textContent).toContain('not certified');
  }
  const stale=runInContext('loadProfessions(7,button,output)',context);
  runInContext('loadSequence++',context);output.textContent='new view';
  reply({ok:true,status:200,json:async()=>({available:false})});await stale;
  expect(output.textContent).toBe('new view');expect(button.disabled).toBe(false);
  const denied=runInContext('loadProfessions(7,button,output)',context);
  get('comparison').append(new Element());reply({ok:false,status:401});await denied;
  expect(get('comparison').children).toHaveLength(0);expect(get('status').textContent).toBe('Token rejected');
});
test("activity panel distinguishes cached gates and ignores stale authenticated results",async()=>{
  const elements=new Map<string,Element>();
  const get=(id:string)=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id)!;};
  const button=new Element(),output=new Element();let reply:(value:unknown)=>void=()=>{};
  const context=createContext({document:{getElementById:get,createElement:()=>new Element()},setInterval:()=>{},Intl,Date,
    button,output,fetch:()=>new Promise(resolve=>{reply=resolve;})});
  runInContext(await Bun.file(new URL('./inspector/app.js',import.meta.url)).text(),context);
  runInContext('token="fixture-token"',context);
  const pending=runInContext('loadActivity(7,button,output)',context);
  reply({ok:true,status:200,json:async()=>({available:true,general:"blocked",party:"allowed",travel:"unknown",detailed_move:"unsafe"})});
  await pending;
  expect(output.textContent).toContain('General: blocked');expect(output.textContent).toContain('party: allowed');
  expect(output.textContent).toContain('detailed movement: unknown');expect(output.textContent).toContain('freshness unknown');
  expect(output.textContent).toContain('Allowed is not action or completion');
  const stale=runInContext('loadActivity(7,button,output)',context);
  runInContext('loadSequence++',context);output.textContent='new view';
  reply({ok:true,status:200,json:async()=>({available:true,general:"allowed"})});await stale;
  expect(output.textContent).toBe('new view');expect(button.disabled).toBe(false);
  const denied=runInContext('loadActivity(7,button,output)',context);
  get('comparison').append(new Element());reply({ok:false,status:401});await denied;
  expect(get('comparison').children).toHaveLength(0);expect(get('status').textContent).toBe('Token rejected');
});
test("commitment renderer shows overdue evidence and clears unavailable data",async()=>{
  const elements=new Map<string,Element>();
  const get=(id:string)=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id)!;};
  const context=createContext({document:{getElementById:get,createElement:()=>new Element()},setInterval:()=>{},Intl,Date,
    fixture:{available:true,window_hours:24,truncated:true,commitments:[{id:"test-plan",state:"executing",version:7,deadline_ms:1,
      participants:2,accepted_participants:2,reserved_participants:2,progress:{quest_id:12,observed_ms:1000,evidence_id:"receipt",
        participants:[{soul_id:7,quest_status:"incomplete",objective_counts:[{entry:123,count:0}]}]}}]}});
  runInContext(await Bun.file(new URL('./inspector/app.js',import.meta.url)).text(),context);
  runInContext('commitments=fixture;renderCommitments()',context);
  const text=get('commitments').textContent;
  expect(text).toContain('Overdue');expect(text).toContain('2/2 accepted');expect(text).toContain('123: 0');
  expect(text).toContain('contribution not certified');expect(get('commitment-status').textContent).toContain('sample capped');
  runInContext('commitments=null;renderCommitments()',context);
  expect(get('commitments').children).toHaveLength(0);expect(get('commitment-status').textContent).toContain('unavailable');
});

test("objective panel renders native facts and drops stale authenticated responses",async()=>{
  const elements=new Map<string,Element>();
  const get=(id:string)=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id)!;};
  const button=new Element(),output=new Element();let resolveFetch:(value:unknown)=>void=()=>{};
  const context=createContext({document:{getElementById:get,createElement:()=>new Element()},setInterval:()=>{},Intl,Date,
    button,output,fetch:()=>new Promise(resolve=>{resolveFetch=resolve;})});
  runInContext(await Bun.file(new URL('./inspector/app.js',import.meta.url)).text(),context);
  runInContext('token="fixture-token"',context);
  const pending=runInContext('loadObjective(7,button,output)',context);
  expect(button.disabled).toBe(true);
  resolveFetch({ok:true,status:200,json:async()=>({available:true,quest_id:12,objective_index:0,target_set:true,target_distance:42,
    moving:true,in_combat:false,strategy_new_rpg:true,strategy_follow:false,stuck_attempts:2,age_ms:100,summon_on_group:true})});
  await pending;
  expect(output.textContent).toContain('Quest 12');expect(output.textContent).toContain('42 m away');
  expect(output.textContent).toContain('completion not certified');expect(output.textContent).toContain('not normal-travel evidence');
  expect(output.textContent).toContain('ownership unavailable');
  for(const commitment of [null,'11111111-1111-4111-8111-111111111111']){
    const owned=runInContext('loadObjective(7,button,output)',context);
    resolveFetch({ok:true,status:200,json:async()=>({available:true,quest_id:12,objective_index:0,
      ownership_observed:true,commitment_id:commitment})});
    await owned;
    expect(output.textContent).toContain(`Native commitment: ${commitment??'unowned objective'}`);
  }
  expect(button.disabled).toBe(false);
  const stale=runInContext('loadObjective(7,button,output)',context);
  runInContext('loadSequence++',context);output.textContent='new view';
  resolveFetch({ok:true,status:200,json:async()=>({available:true,quest_id:99})});await stale;
  expect(output.textContent).toBe('new view');
  const denied=runInContext('loadObjective(7,button,output)',context);
  get('comparison').append(new Element());
  resolveFetch({ok:false,status:401});await denied;
  expect(get('comparison').children).toHaveLength(0);expect(get('status').textContent).toBe('Token rejected');
});
