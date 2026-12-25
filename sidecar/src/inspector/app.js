"use strict";
let token = "";
let snapshot = null;
let commitments = null;
let loadSequence = 0;
const $ = (id) => document.getElementById(id);
const labels = {cross_session_memory:"Cross-session human memory",observation_callback:"Observation-based callback",natural_language_group:"Natural-language group formation",lfg_dungeon_run:"Full LFG and dungeon run",opposite_personas:"Opposite persona comparison"};
const count = (type) => Number(snapshot?.counts?.[type] || 0);
const ago = (value) => value ? new Intl.RelativeTimeFormat("en",{numeric:"auto"}).format(-Math.max(0,Math.round((Date.now()-new Date(value).getTime())/60000)),"minute") : "never";
function clear(node){while(node.firstChild)node.removeChild(node.firstChild)}
function node(tag,className,text){const el=document.createElement(tag);if(className)el.className=className;if(text!=null)el.textContent=String(text);return el}

async function load(){
  if(!token)return;
  const loadId=++loadSequence,requestToken=token;
  const hours=$("hours").value;
  try{
    const options={headers:{Authorization:`Bearer ${requestToken}`},cache:"no-store"};
    const [response,workResponse]=await Promise.all([
      fetch(`/inspector/api/snapshot?hours=${encodeURIComponent(hours)}&limit=250`,options),
      fetch(`/inspector/api/commitments?hours=${encodeURIComponent(hours)}&limit=100`,options).catch(()=>null)
    ]);
    if(loadId!==loadSequence)return;
    if(!response.ok)throw new Error(response.status===401?"Token rejected":`Inspector returned ${response.status}`);
    if(workResponse?.status===401)throw new Error("Token rejected");
    const next=await response.json(),work=workResponse?.ok?await workResponse.json():null;
    if(loadId!==loadSequence)return;
    snapshot=next;commitments=work;render();setStatus(true,`Live · ${snapshot.population?.online_bodies??snapshot.souls.filter(s=>s.online).length} souls online`);
  }catch(error){if(loadId!==loadSequence)return;commitments=null;snapshot=null;renderEmpty();setStatus(false,error.message);}
}
function setStatus(live,message){$("status-dot").classList.toggle("live",live);$("status").textContent=message;$("updated").textContent=live?`Updated ${new Date().toLocaleTimeString()}`:"No private data loaded"}
function renderEmpty(){for(const id of ["kpis","activity-bars","population-mix","evidence","timeline","left-soul","right-soul","comparison","souls","commitments"])clear($(id));$("overnight-copy").textContent="Connect to load durable activity.";$("commitment-status").textContent="No private commitment data loaded."}
function render(){renderKpis();renderBars();renderPopulationMix();renderEvidence();renderTimeline();fillSelects();renderComparison();renderSouls();renderCommitments();}
function renderCommitments(){
  const root=$("commitments");clear(root);
  if(!commitments?.available){$("commitment-status").textContent="Commitment evidence unavailable—not zero activity.";return;}
  $("commitment-status").textContent=`${commitments.commitments.length} recently updated commitments${commitments.truncated?" (sample capped)":""} · ${commitments.window_hours}h window`;
  for(const item of commitments.commitments){
    const row=node("tr"),state=node("td","",item.state),progress=node("td");
    if(item.agreement){
      const labels={quest:"Shared quest",dungeon:"Dungeon",raid:"Raid",service:"Service",training:"Training",reagent_purchase:"Reagent purchase",craft_production:"Craft production",material_trade:"Material trade",rendezvous:"Meeting"};
      state.append(node("div","muted",labels[item.agreement.kind]||"Agreement"));
      progress.append(node("div","muted",item.agreement.outcome_scope));
    }else state.append(node("div","muted","Agreement details unavailable"));
    if(item.deadline_ms<Date.now()&&!["fulfilled","failed","declined","cancelled","expired","quarantined"].includes(item.state))state.append(node("div","muted","Overdue · reconciliation required"));
    if(item.progress){
      const p=item.progress;
      progress.append(node("div","",`Quest ${p.quest_id} · observed ${ago(p.observed_ms)}`));
      for(const member of p.participants){
        const credit=member.objective_counts.map(c=>`${c.entry}: ${c.count}`).join(", ");
        progress.append(node("div","muted",`Soul ${member.soul_id}: ${member.quest_status} · credit ${credit||"not recorded"}`));
      }
      progress.append(node("small","muted",`Evidence ${p.evidence_id} · contribution not certified`));
    }else if(item.economy){
      const e=item.economy;
      const stages={dispatch_unresolved:"Dispatch unresolved · do not replay",production_quarantined_unknown:"Native outcome unknown · quarantined permanently · do not replay",production_recorded:"Production recorded · buyer delivery not certified",transfer_settled:"Transfer settled · not an earned-sale certification"};
      progress.append(node("div","",stages[e.stage]||"Economic evidence unavailable"));
      progress.append(node("div","muted",`Item ${e.item_id} × ${e.count} · historical journal`));
      if(e.craft_obligation){
        const obligations={quarantined_unknown:"Production unknown · no credit · do not replay",awaiting_delivery:"Produced · delivery still owed",delivery_reserved_unconfirmed:"Delivery reserved · outcome unconfirmed · do not replay",delivery_recorded:"Delivery recorded · earned provenance not certified"};
        progress.append(node("div","",obligations[e.craft_obligation.status]||"Delivery obligation unavailable"));
      }
      progress.append(node("small","muted","Current inventory, earned provenance and completed community job not certified."));
    }else progress.append(node("span","muted","No validated native progress evidence"));
    row.append(node("td","",`${item.id} · v${item.version}`),state,node("td","",`${item.accepted_participants}/${item.participants} accepted · ${item.reserved_participants} reserved`),progress);root.append(row);
  }
}
function renderKpis(){const spend=Number(snapshot.model_usage?.estimated_cost_usd||0),population=snapshot.population||{};const items=[[population.online_bodies||0,"Bodies online"],[population.tiers?.hot||0,"Hot agents"],[population.tiers?.simulated||0,"Simulated souls"],[count("public_chat.posted"),"Public posts"],[`$${spend.toFixed(2)}`,"Estimated model spend"]];const root=$("kpis");clear(root);for(const [value,label] of items){const card=node("article","kpi");card.append(node("strong","",value),node("span","",label));root.append(card)}}
function renderPopulationMix(){const root=$("population-mix");clear(root);const modes=snapshot.population?.profiles||{player_like:0,mixed:0,character_rp:0};for(const [key,value] of Object.entries(modes)){const row=node("div","mix-row");row.append(node("strong","",key.replaceAll("_"," ")),node("span","",value));root.append(row)}root.append(node("small","","All profiles are disclosed synthetic players; background details are fictional."))}
function renderBars(){const root=$("activity-bars");clear(root);const values=snapshot.hourly||[];const max=Math.max(1,...values.map(v=>v.count));for(const item of values){const bar=node("div","bar");bar.style.height=`${Math.max(4,(item.count/max)*100)}%`;bar.dataset.label=`${new Date(item.hour).toLocaleString()}: ${item.count}`;root.append(bar)}const total=values.reduce((sum,v)=>sum+v.count,0);$("overnight-copy").textContent=`${total} recorded decisions and observations across the last ${snapshot.window_hours} hours.`}
function renderEvidence(){const root=$("evidence");clear(root);for(const item of snapshot.evidence){const row=node("div",`gate ${item.status}`);row.append(node("i"));const copy=node("div");copy.append(node("strong","",labels[item.scenario]||item.scenario),node("span","",item.status==="passed"?(item.evidence_note||`Verified ${ago(item.verified_at)}`):item.status));row.append(copy);root.append(row)}}
function renderTimeline(){const root=$("timeline");clear(root);const filter=$("event-filter").value;for(const event of snapshot.events.filter(e=>filter==="all"||e.type.startsWith(filter)).slice(0,100)){const li=node("li",`event ${event.source}`);li.append(node("span","event-marker"));const copy=node("div");copy.append(node("strong","",`${event.soul_name||"World"} · ${event.type}`),node("p","",event.summary));li.append(copy,node("time","",ago(event.occurred_at)));root.append(li)}if(!root.children.length)root.append(node("li","muted","No recorded activity in this window."))}
function fillSelects(){for(const id of ["left-soul","right-soul"]){const select=$(id),prior=select.value,hasPrior=prior&&snapshot.souls.some(s=>String(s.id)===prior);clear(select);for(const soul of snapshot.souls){const option=node("option","",soul.name);option.value=String(soul.id);select.append(option)}if(hasPrior)select.value=prior;else if(id==="right-soul"&&snapshot.souls.length>1)select.selectedIndex=1}}
function numericTraits(soul){return Object.entries(soul?.program?.dispositions||{}).filter(([,v])=>typeof v==="number").slice(0,8)}
function personaCard(soul){const card=node("section","persona");card.append(node("h3","",soul?.name||"Select a soul"));if(!soul)return card;const profile=soul.player_profile;if(profile){card.append(node("p","profile-badge",`${profile.mode.replaceAll("_"," ")} · RP ${profile.rp_intensity}/100`),node("p","",`${profile.fictional_region} · ${profile.age_band} · ${profile.fictional_occupation}`),node("p","",profile.life_context))}for(const [key,value] of Object.entries(soul.persona||{})){card.append(node("p","persona-detail",`${key.replaceAll("_"," ")}: ${String(value)}`))}for(const [key,value] of numericTraits(soul)){const item=node("div","trait"),label=node("label");label.append(node("span","",key),node("span","",value));const meter=node("div","meter"),fill=node("span");fill.style.width=`${Math.max(0,Math.min(100,Number(value)<=1?Number(value)*100:Number(value)))}%`;meter.append(fill);item.append(label,meter);card.append(item)}card.append(node("p","",soul.program?.objective?.target_text||soul.goal||"No compiled objective"));return card}
function objectivePanel(soul){
  const panel=node("section","native-objective"),button=node("button","","Inspect native objective"),output=node("div","muted","No native sample loaded.");
  button.type="button";button.disabled=!soul.online;
  if(!soul.online)output.textContent="Body offline; native objective unavailable.";
  button.addEventListener("click",()=>loadObjective(soul.id,button,output));
  const activityButton=node("button","","Inspect activity gates"),activityOutput=node("div","muted","No activity sample loaded.");
  activityButton.type="button";activityButton.disabled=!soul.online;
  activityButton.addEventListener("click",()=>loadActivity(soul.id,activityButton,activityOutput));
  const professionButton=node("button","","Inspect saved profession choices"),professionOutput=node("div","muted","No saved profession choices loaded.");
  professionButton.type="button";
  professionButton.addEventListener("click",()=>loadProfessions(soul.id,professionButton,professionOutput));
  const demandButton=node("button","","Inspect recorded item needs"),demandOutput=node("div","muted","No item needs loaded.");
  demandButton.type="button";
  demandButton.addEventListener("click",()=>loadDemand(soul.id,demandButton,demandOutput));
  const purchaseButton=node("button","","Inspect settled purchases"),purchaseOutput=node("div","muted","No purchase history loaded.");
  purchaseButton.type="button";
  purchaseButton.addEventListener("click",()=>loadPurchases(soul.id,purchaseButton,purchaseOutput));
  const meetingButton=node("button","","Inspect meeting choices"),meetingOutput=node("div","muted","No meeting choices loaded.");
  meetingButton.type="button";
  meetingButton.addEventListener("click",()=>loadMeetingChoices(soul.id,meetingButton,meetingOutput));
  const authorityButton=node("button","","Inspect soul decisions"),authorityOutput=node("pre","muted","No decision sample loaded.");
  authorityButton.type="button";
  authorityButton.addEventListener("click",()=>loadAuthority(soul.id,authorityButton,authorityOutput));
  const lifeButton=node("button","","Inspect continuous life"),lifeOutput=node("pre","muted","No continuous-life trace loaded.");
  lifeButton.type="button";
  lifeButton.addEventListener("click",()=>loadLife(soul.id,lifeButton,lifeOutput));
  panel.append(button,output,activityButton,activityOutput,professionButton,professionOutput,demandButton,demandOutput,purchaseButton,purchaseOutput,meetingButton,meetingOutput,authorityButton,authorityOutput,lifeButton,lifeOutput);return panel;
}
async function loadLife(soulId,button,output){
  if(!token||button.disabled)return;
  const requestToken=token,sequence=loadSequence;
  button.disabled=true;output.textContent="Reading continuous-life trace…";
  try{
    const response=await fetch(`/inspector/api/life/${encodeURIComponent(soulId)}`,{headers:{Authorization:`Bearer ${requestToken}`},cache:"no-store"});
    if(!response.ok)throw new Error(`Continuous-life inspection unavailable (${response.status})`);
    const data=await response.json();
    if(token!==requestToken||sequence!==loadSequence)return;
    output.textContent=JSON.stringify(data,null,2);
  }catch(error){if(token===requestToken&&sequence===loadSequence)output.textContent=error.message;}
  finally{button.disabled=false;}
}
async function loadAuthority(soulId,button,output){
  if(!token||button.disabled)return;
  const requestToken=token,sequence=loadSequence;
  button.disabled=true;
  try{
    const response=await fetch(`/inspector/api/authority/${encodeURIComponent(soulId)}`,{headers:{Authorization:`Bearer ${requestToken}`},cache:"no-store"});
    if(!response.ok)throw new Error(`Decision inspection unavailable (${response.status})`);
    const data=await response.json();
    if(token!==requestToken||sequence!==loadSequence)return;
    output.textContent=JSON.stringify(data,null,2);
  }catch(error){if(token===requestToken&&sequence===loadSequence)output.textContent=error.message;}
  finally{button.disabled=false;}
}
async function loadMeetingChoices(soulId,button,output){
  if(!token||button.disabled)return;
  const requestToken=token,sequence=loadSequence;
  button.disabled=true;output.textContent="Reading meeting choices…";
  try{
    const response=await fetch(`/inspector/api/meeting-choices/${encodeURIComponent(soulId)}`,{headers:{Authorization:`Bearer ${requestToken}`},cache:"no-store"});
    const sample=response.ok?await response.json():null;
    if(token!==requestToken||sequence!==loadSequence)return;
    if(response.status===401){loadSequence++;snapshot=null;commitments=null;renderEmpty();setStatus(false,"Token rejected");return;}
    clear(output);
    if(!sample?.available){output.textContent="Meeting choices unavailable—not evidence of no decisions.";return;}
    if(!sample.records.length)output.append(node("p","","No validated meeting choices in this sample."));
    for(const record of sample.records)output.append(node("p","",`${record.state} · ${record.decision?record.decision.choice+" / "+record.decision.reason:"no completed decision"} · ${new Date(record.created_ms).toISOString()}`));
    if(sample.rejected_records)output.append(node("p","",`${sample.rejected_records} sampled records could not be validated.`));
    output.append(node("p","","Up to three historical model choices. Not native consent, travel, delivery or payment. Expired choices cannot authorize new work."));
  }catch{if(token===requestToken&&sequence===loadSequence)output.textContent="Meeting choices unavailable—not evidence of no decisions.";}
  finally{button.disabled=false;}
}
async function loadPurchases(soulId,button,output){
  if(!token||button.disabled)return;
  const requestToken=token,sequence=loadSequence;
  button.disabled=true;output.textContent="Reading settled purchase history…";
  try{
    const response=await fetch(`/inspector/api/purchases/${encodeURIComponent(soulId)}`,{headers:{Authorization:`Bearer ${requestToken}`},cache:"no-store"});
    const sample=response.ok?await response.json():null;
    if(token!==requestToken||sequence!==loadSequence)return;
    if(response.status===401){loadSequence++;snapshot=null;commitments=null;renderEmpty();setStatus(false,"Token rejected");return;}
    clear(output);
    if(!sample?.available){output.textContent="Purchase history unavailable—not evidence of no purchases.";return;}
    if(!sample.records.length)output.append(node("p","","No verified settled purchases in this sample."));
    for(const record of sample.records){
      output.append(node("p","",`Item ${record.item_id}: received ${record.received_count} · spent ${record.spent_copper} copper`));
      output.append(node("small","",`Observed ${record.observed_at}`));
    }
    if(sample.rejected_records)output.append(node("p","",`${sample.rejected_records} sampled records could not be validated.`));
    output.append(node("p","","Up to three recent records. Same validated history used for private soul recall; not current inventory, earned provenance, crafting or auction-sale certification."));
  }catch{if(token===requestToken&&sequence===loadSequence)output.textContent="Purchase history unavailable—not evidence of no purchases.";}
  finally{button.disabled=false;}
}
async function loadDemand(soulId,button,output){
  if(!token||button.disabled)return;
  const requestToken=token,sequence=loadSequence;
  button.disabled=true;output.textContent="Reading recorded item needs…";
  try{
    const response=await fetch(`/inspector/api/item-demand/${encodeURIComponent(soulId)}`,{headers:{Authorization:`Bearer ${requestToken}`},cache:"no-store"});
    const sample=response.ok?await response.json():null;
    if(token!==requestToken||sequence!==loadSequence)return;
    if(response.status===401){loadSequence++;snapshot=null;commitments=null;renderEmpty();setStatus(false,"Token rejected");return;}
    clear(output);
    if(!sample?.available){output.textContent="Item needs unavailable—not evidence of no demand.";return;}
    if(!sample.demands.length)output.append(node("p","","No item needs recorded. This does not prove the soul needs nothing."));
    const states={active_at_sample:"Active at sample time",expired:"Expired observation",session_unavailable:"Current native session unavailable",no_shortage_observed:"No shortage observed"};
    for(const d of sample.demands){
      output.append(node("p","",`Item ${d.item_id}: ${d.remaining} needed · ${states[d.state]||"Unknown state"} · revision ${d.version}`));
      output.append(node("small","",`Observed ${new Date(d.observed_ms).toISOString()} · expires ${new Date(d.expires_ms).toISOString()}`));
    }
    output.append(node("p","",`Sampled ${new Date(sample.sampled_ms).toISOString()}. Refresh to recheck. Desired stock is not proof of consumption, affordability, a reservation, production or a completed sale.`));
  }catch{if(token===requestToken&&sequence===loadSequence)output.textContent="Item needs unavailable—not evidence of no demand.";}
  finally{button.disabled=false;}
}
async function loadProfessions(soulId,button,output){
  if(!token||button.disabled)return;
  const requestToken=token,sequence=loadSequence;
  button.disabled=true;output.textContent="Reading saved profession choices…";
  try{
    const response=await fetch(`/inspector/api/profession-preferences/${encodeURIComponent(soulId)}`,{headers:{Authorization:`Bearer ${requestToken}`},cache:"no-store"});
    const sample=response.ok?await response.json():null;
    if(token!==requestToken||sequence!==loadSequence)return;
    if(response.status===401){loadSequence++;snapshot=null;commitments=null;renderEmpty();setStatus(false,"Token rejected");return;}
    clear(output);
    if(!sample?.available){output.textContent=sample?.reason==="not_initialized"?"No saved profession choice yet—not a refusal to work.":"Profession choices unavailable—not proof of inactivity.";return;}
    const names={164:"Blacksmithing",165:"Leatherworking",171:"Alchemy",182:"Herbalism",186:"Mining",197:"Tailoring",202:"Engineering",333:"Enchanting",393:"Skinning",755:"Jewelcrafting",773:"Inscription"};
    output.append(node("p","",sample.preferred_skills.length?sample.preferred_skills.map(id=>names[id]||"Unknown profession").join(", "):"Explicit preference: no profession work."));
    output.append(node("small","",`Saved revision ${sample.version} · ${new Date(sample.updated_ms).toISOString()}`));
    output.append(node("p","","Saved preference only. Current work, earned skill gains, crafted goods and completed sales are not certified by this record."));
  }catch{if(token===requestToken&&sequence===loadSequence)output.textContent="Profession choices unavailable—not proof of inactivity.";}
  finally{button.disabled=false;}
}
async function loadActivity(soulId,button,output){
  if(!token||button.disabled)return;
  const requestToken=token,sequence=loadSequence;
  button.disabled=true;output.textContent="Reading cached activity gates…";
  try{
    const response=await fetch(`/inspector/api/native-activity/${encodeURIComponent(soulId)}`,{headers:{Authorization:`Bearer ${requestToken}`},cache:"no-store"});
    const sample=response.ok?await response.json():null;
    if(token!==requestToken||sequence!==loadSequence)return;
    if(response.status===401){loadSequence++;snapshot=null;commitments=null;renderEmpty();setStatus(false,"Token rejected");return;}
    clear(output);
    if(!sample?.available){output.textContent="Activity gates unavailable—not proof of inactivity.";return;}
    const gate=value=>["allowed","blocked","unknown"].includes(value)?value:"unknown";
    output.append(node("p","",`General: ${gate(sample.general)} · party: ${gate(sample.party)} · travel: ${gate(sample.travel)} · detailed movement: ${gate(sample.detailed_move)}`));
    output.append(node("small","","Cached native gates; freshness unknown. Allowed is not action or completion. Unknown is not blocked."));
  }catch{if(token===requestToken&&sequence===loadSequence)output.textContent="Activity gates unavailable—not proof of inactivity.";}
  finally{button.disabled=false;}
}
async function loadObjective(soulId,button,output){
  if(!token||button.disabled)return;
  const requestToken=token,sequence=loadSequence;
  button.disabled=true;output.textContent="Reading native snapshot…";
  try{
    const response=await fetch(`/inspector/api/native-objective/${encodeURIComponent(soulId)}`,{headers:{Authorization:`Bearer ${requestToken}`},cache:"no-store"});
    const sample=response.ok?await response.json():null;
    if(token!==requestToken||sequence!==loadSequence)return;
    if(response.status===401){loadSequence++;snapshot=null;commitments=null;renderEmpty();setStatus(false,"Token rejected");return;}
    clear(output);
    if(!sample?.available){output.textContent="Native objective unavailable—not proof of inactivity.";return;}
    output.append(node("p","",`Quest ${sample.quest_id||"none selected"} · objective ${sample.objective_index<0?"none":sample.objective_index}`));
    output.append(node("p","",sample.ownership_observed?`Native commitment: ${sample.commitment_id||"unowned objective"}`:"Native commitment ownership unavailable on this runtime."));
    if(sample.reagent_selection)output.append(node("p","",`Last reagent destination selection: ${sample.reagent_selection.result}${sample.reagent_selection.reason?` — ${sample.reagent_selection.reason.replaceAll("_"," ")}`:""}${sample.reagent_selection.age_ms===null?"":` (${Math.round(sample.reagent_selection.age_ms/1000)} seconds ago)`}. This is not arrival or purchase.`));
    output.append(node("p","",sample.travel?`Travel: ${sample.travel.target_set?`entry ${sample.travel.entry}, ${sample.travel.distance} yards away`:"no same-map target"} · ${sample.travel.forced?"forced intention":"ordinary intention"} · travel strategy ${sample.travel.strategy_enabled?"on":"off"}`:"Native travel target unavailable on this runtime."));
    if(sample.reagent_runtime){
      const runtime=sample.reagent_runtime;
      output.append(node("p","",`Reagent allowance: ${runtime.lease_valid?"valid at capture":"inactive"} · maximum server tick ${runtime.world_tick_max_ms} ms (allowance limit 200 ms).`));
      for(const key of ["all","travel","detailed_move"]){
        const gate=runtime[key];
        output.append(node("small","",`Cached ${key.replaceAll("_"," ")} activity: ${gate.state}${gate.age_ms===null?"":` (${gate.age_ms} ms old at read)`}. `));
      }
    }
    output.append(node("p","",`Target: ${sample.target_set?`${sample.target_distance} m away`:"not selected"} · ${sample.moving?"moving":"not moving"} · ${sample.in_combat?"in combat":"out of combat"}`));
    output.append(node("p","",`Native strategies: quest ${sample.strategy_new_rpg?"on":"off"}, follow ${sample.strategy_follow?"on":"off"} · stuck attempts ${sample.stuck_attempts}`));
    output.append(node("small","",`Snapshot age at read: ${sample.age_ms} ms · read ${new Date().toLocaleTimeString()}. Point-in-time observation; completion not certified.`));
    if(sample.summon_on_group)output.append(node("p","","Group auto-summoning enabled; group arrival is not normal-travel evidence."));
  }catch{if(token===requestToken&&sequence===loadSequence)output.textContent="Native objective unavailable—not proof of inactivity.";}
  finally{button.disabled=false;}
}
function renderComparison(){const left=snapshot.souls.find(s=>String(s.id)===$("left-soul").value),right=snapshot.souls.find(s=>String(s.id)===$("right-soul").value);const root=$("comparison");clear(root);for(const soul of [left,right]){const card=personaCard(soul);if(soul)card.append(objectivePanel(soul));root.append(card)}}
function renderSouls(){const query=$("soul-search").value.trim().toLowerCase(),root=$("souls");clear(root);for(const soul of snapshot.souls.filter(s=>!query||s.name.toLowerCase().includes(query)||String(s.character_name||"").toLowerCase().includes(query))){const tr=node("tr");const identity=node("td");identity.append(node("strong",soul.online?"online":"offline",soul.name),node("div","muted",`${soul.zone} · ${soul.population?.tier||"unknown"}`));const body=node("td");body.append(node("span","",soul.character_name||"Stationary NPC"),node("div","muted",soul.level?`Level ${soul.level}`:""));const profile=node("td");profile.append(node("span","",soul.player_profile?.mode?.replaceAll("_"," ")||"unseeded"),node("div","muted",soul.player_profile?`${soul.player_profile.fictional_region} · RP ${soul.player_profile.rp_intensity}`:""));const goal=node("td","",soul.program?.objective?.target_text||soul.goal||"—");const program=node("td"),strategies=soul.program?.pb_strategies||{enable:[],disable:[]},strategyText=[...(strategies.enable||[]).map(v=>`+${v}`),...(strategies.disable||[]).map(v=>`-${v}`)].slice(0,4).join(", ");program.append(node("code","",soul.model||"not compiled"),node("div","muted",strategyText));tr.append(identity,body,profile,goal,program,node("td","",ago(soul.last_activity)));root.append(tr)}}

$("connect-form").addEventListener("submit",event=>{event.preventDefault();token=$("token").value;$("token").value="";load()});
$("hours").addEventListener("change",load);$("event-filter").addEventListener("change",renderTimeline);$("left-soul").addEventListener("change",renderComparison);$("right-soul").addEventListener("change",renderComparison);$("soul-search").addEventListener("input",renderSouls);
setInterval(()=>{if(token)load()},30000);
