"use strict";
let token = "";
let snapshot = null;
const $ = (id) => document.getElementById(id);
const labels = {cross_session_memory:"Cross-session human memory",observation_callback:"Observation-based callback",natural_language_group:"Natural-language group formation",lfg_dungeon_run:"Full LFG and dungeon run",opposite_personas:"Opposite persona comparison"};
const count = (type) => Number(snapshot?.counts?.[type] || 0);
const ago = (value) => value ? new Intl.RelativeTimeFormat("en",{numeric:"auto"}).format(-Math.max(0,Math.round((Date.now()-new Date(value).getTime())/60000)),"minute") : "never";
function clear(node){while(node.firstChild)node.removeChild(node.firstChild)}
function node(tag,className,text){const el=document.createElement(tag);if(className)el.className=className;if(text!=null)el.textContent=String(text);return el}

async function load(){
  if(!token)return;
  const hours=$("hours").value;
  try{
    const response=await fetch(`/inspector/api/snapshot?hours=${encodeURIComponent(hours)}&limit=250`,{headers:{Authorization:`Bearer ${token}`},cache:"no-store"});
    if(!response.ok)throw new Error(response.status===401?"Token rejected":`Inspector returned ${response.status}`);
    snapshot=await response.json();render();setStatus(true,`Live · ${snapshot.souls.filter(s=>s.online).length} souls online`);
  }catch(error){snapshot=null;renderEmpty();setStatus(false,error.message);}
}
function setStatus(live,message){$("status-dot").classList.toggle("live",live);$("status").textContent=message;$("updated").textContent=live?`Updated ${new Date().toLocaleTimeString()}`:"No private data loaded"}
function renderEmpty(){for(const id of ["kpis","activity-bars","evidence","timeline","left-soul","right-soul","comparison","souls"])clear($(id));$("overnight-copy").textContent="Connect to load durable activity."}
function render(){renderKpis();renderBars();renderEvidence();renderTimeline();fillSelects();renderComparison();renderSouls();}
function renderKpis(){const items=[[snapshot.souls.filter(s=>s.online).length,"Souls online"],[count("conversation.soul_reply"),"Soul replies"],[count("world.observed"),"Observations"],[count("program.compiled"),"Programs compiled"],[count("group.intent"),"Group intents"]];const root=$("kpis");clear(root);for(const [value,label] of items){const card=node("article","kpi");card.append(node("strong","",value),node("span","",label));root.append(card)}}
function renderBars(){const root=$("activity-bars");clear(root);const values=snapshot.hourly||[];const max=Math.max(1,...values.map(v=>v.count));for(const item of values){const bar=node("div","bar");bar.style.height=`${Math.max(4,(item.count/max)*100)}%`;bar.dataset.label=`${new Date(item.hour).toLocaleString()}: ${item.count}`;root.append(bar)}const total=values.reduce((sum,v)=>sum+v.count,0);$("overnight-copy").textContent=`${total} recorded decisions and observations across the last ${snapshot.window_hours} hours.`}
function renderEvidence(){const root=$("evidence");clear(root);for(const item of snapshot.evidence){const row=node("div",`gate ${item.status}`);row.append(node("i"));const copy=node("div");copy.append(node("strong","",labels[item.scenario]||item.scenario),node("span","",item.status==="passed"?(item.evidence_note||`Verified ${ago(item.verified_at)}`):item.status));row.append(copy);root.append(row)}}
function renderTimeline(){const root=$("timeline");clear(root);const filter=$("event-filter").value;for(const event of snapshot.events.filter(e=>filter==="all"||e.type.startsWith(filter)).slice(0,100)){const li=node("li",`event ${event.source}`);li.append(node("span","event-marker"));const copy=node("div");copy.append(node("strong","",`${event.soul_name||"World"} · ${event.type}`),node("p","",event.summary));li.append(copy,node("time","",ago(event.occurred_at)));root.append(li)}if(!root.children.length)root.append(node("li","muted","No recorded activity in this window."))}
function fillSelects(){for(const id of ["left-soul","right-soul"]){const select=$(id),prior=select.value,hasPrior=prior&&snapshot.souls.some(s=>String(s.id)===prior);clear(select);for(const soul of snapshot.souls){const option=node("option","",soul.name);option.value=String(soul.id);select.append(option)}if(hasPrior)select.value=prior;else if(id==="right-soul"&&snapshot.souls.length>1)select.selectedIndex=1}}
function numericTraits(soul){return Object.entries(soul?.program?.dispositions||{}).filter(([,v])=>typeof v==="number").slice(0,8)}
function personaCard(soul){const card=node("section","persona");card.append(node("h3","",soul?.name||"Select a soul"));if(!soul)return card;for(const [key,value] of numericTraits(soul)){const item=node("div","trait"),label=node("label");label.append(node("span","",key),node("span","",value));const meter=node("div","meter"),fill=node("span");fill.style.width=`${Math.max(0,Math.min(100,Number(value)<=1?Number(value)*100:Number(value)))}%`;meter.append(fill);item.append(label,meter);card.append(item)}card.append(node("p","",soul.program?.objective?.target_text||soul.goal||"No compiled objective"));const persona=Object.values(soul.persona||{}).filter(v=>typeof v==="string").slice(0,2).join(" · ");if(persona)card.append(node("p","",persona));return card}
function renderComparison(){const left=snapshot.souls.find(s=>String(s.id)===$("left-soul").value),right=snapshot.souls.find(s=>String(s.id)===$("right-soul").value);const root=$("comparison");clear(root);root.append(personaCard(left),personaCard(right))}
function renderSouls(){const query=$("soul-search").value.trim().toLowerCase(),root=$("souls");clear(root);for(const soul of snapshot.souls.filter(s=>!query||s.name.toLowerCase().includes(query)||String(s.character_name||"").toLowerCase().includes(query))){const tr=node("tr");const identity=node("td");identity.append(node("strong",soul.online?"online":"offline",soul.name),node("div","muted",soul.zone));const body=node("td");body.append(node("span","",soul.character_name||"Stationary NPC"),node("div","muted",soul.level?`Level ${soul.level}`:""));const goal=node("td","",soul.program?.objective?.target_text||soul.goal||"—");const program=node("td"),strategies=soul.program?.pb_strategies||{enable:[],disable:[]},strategyText=[...(strategies.enable||[]).map(v=>`+${v}`),...(strategies.disable||[]).map(v=>`-${v}`)].slice(0,4).join(", ");program.append(node("code","",soul.model||"not compiled"),node("div","muted",strategyText));tr.append(identity,body,goal,program,node("td","",ago(soul.last_activity)));root.append(tr)}}

$("connect-form").addEventListener("submit",event=>{event.preventDefault();token=$("token").value;$("token").value="";load()});
$("hours").addEventListener("change",load);$("event-filter").addEventListener("change",renderTimeline);$("left-soul").addEventListener("change",renderComparison);$("right-soul").addEventListener("change",renderComparison);$("soul-search").addEventListener("input",renderSouls);
setInterval(()=>{if(token)load()},30000);
