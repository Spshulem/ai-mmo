import {test,expect} from "bun:test";
import {createContext,runInContext} from "node:vm";

// Exercise the actual panel renderer; layout still requires browser verification.
class Element {
  children:Element[]=[]; ownText=""; value=""; className="";style={};dataset={};
  classList={toggle:()=>{}};
  get firstChild(){return this.children[0]??null;}
  get textContent():string{return this.ownText+this.children.map(c=>c.textContent).join(" ");}
  set textContent(value:string){this.ownText=value;this.children=[];}
  append(...nodes:Element[]){this.children.push(...nodes);}
  removeChild(node:Element){this.children=this.children.filter(c=>c!==node);}
  addEventListener(){}
}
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
