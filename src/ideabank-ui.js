/* ---------- The Idea bank ----------
   Plans, then Planning resources, then Idea bank. Invitations and provocations for every material, space, interest and
   season, and simple invitations, ready to offer, read from the private records through the signed-in server (ideabank.js).
   How We Offer Ideas and What are you seeing? open first. Cards are browsed by group, searched and filtered by what
   they feed, what they support and their setting. A card shows its educator side or its At home side with one control,
   prints one card to a page through the one print kit, attaches to a plan, and offers possibilities to a team inquiry.
   The director edits, adds, removes and highlights cards, decides educators' suggestions and shares a card's home side.
   This file is set into src/app.html where it is marked, by tools/build.py. */
let ib=null,ibBusy=null;
const IB_OFF_WHY=["Does not show the idea","Weak photo","Wrong card","Other"];
const ibSt=Object.assign({group:"Paint",q:"",needs:[],sups:[],levels:[],sel:"",side:"edu",mode:"card",bq:"",bsel:"",fromPlan:"",newOpen:false,addOpen:false,sugOpen:""},LS.get("tree.ib",{})||{},{fromPlan:"",mode:"card",newOpen:false,addOpen:false,sugOpen:""});
const ibPick=new Set();
const ibKeep=()=>LS.set("tree.ib",{group:ibSt.group,side:ibSt.side,sel:ibSt.sel});
const IB_NAV=[["Materials",["Paint","Drawing","Color and print","Shaping","Building","Paper and joining","Textiles","Elements and mixing","Light and looking","Sound and movement","Story and play","Living things"]],["Bodies",["Movement and risky play"]],["Spaces",["Indoor spaces","Shared spaces","Outdoor spaces"]],["Everyday learning",["Letters and sounds","Numbers and shapes","Time","Community of care"]],["Children",["Children's interests"]],["Seasons",["Across the year on our site"]],["Simple invitations",["Ready to offer"]]];
const IB_KIND={everyday:"Everyday learning",medium:"Material",area:"Space",interest:"Children's interest",year:"Across the year",ready:"Ready to offer"};
const IB_KINDS=[["medium","A material"],["area","A space"],["interest","A children's interest"],["year","Across the year on our site"],["everyday","Everyday learning"],["ready","Ready to offer"]];
// the seven materials guides now open these cards, from their Materials library group, their Classroom area or a plan
// that attached a guide before
const IB_GUIDE={slug:{atelier:"studio-and-class-ateliers",clay:"clay",dramatic:"home-and-dramatic-play-area",noticing:"photography","piazza-tools":"piazza-and-culinary-atelier",workshop:"water",writing:"writing-center"},
  group:{"atelier":"studio-and-class-ateliers","sculpture":"clay","loose parts":"home-and-dramatic-play-area","recording":"photography","culinary":"piazza-and-culinary-atelier","natural":"water","mark-making":"writing-center"},
  area:{"art":"studio-and-class-ateliers","dramatic play":"home-and-dramatic-play-area","science and discovery":"photography","piazza":"piazza-and-culinary-atelier","sensory table":"water","writing center":"writing-center"}};
const IB_STANCE=[["Arrive and stay","Choose a spot and stay in it. Coming and going pulls children's attention with us. Sit at their level, within arm's reach. If you need to raise your voice to be heard, you are too far away."],
  ["Calm travels","Children borrow our regulation. Slow your breath, your hands and your words. A child who is struggling needs a steady adult first. We co-regulate first and offer something new second."],
  ["Describe what you see","Narrate the work. \"You pressed hard and the line got darker.\" Describing tells children we are paying attention and invites them to say more. Words like \"beautiful\" or \"good job\" tend to end the conversation."],
  ["Know your own feelings","Notice how you feel about mud, heights, spills, noise, bugs and broken towers. Children read it on our faces. Name the feeling to yourself and choose your response. When a material is hard for you, ask a colleague to share the space."],
  ["Hands off the product","Model how to care for a brush, wedge clay or thread a needle, then step back. We never draw, fix or finish a child's work. The ideas belong to the children."],
  ["Plan so you can say yes","Set up the space so mess, noise, risk and collapse are welcome. Towers fall, paint mixes to brown and clay cracks. These are part of the work, and our relaxed body tells children so."],
  ["Wonder alongside","Use I notice, I wonder and It reminds me of. Leave room for silence. Discovering alongside children often matters more than knowing the answer."],
  ["Children close the cycle","Setting up and closing belong to the children. They carry materials out, wash their own brushes, wipe the table, sweep, and return every tool to its home for the next friend. We set up so this is easy. A wash bucket or low sink, a damp sponge at each table, a drying rack and a labeled home for each tool. Closing happens on the floor with the children, as part of the work. Nothing waits for an educator to put away later."],
  ["Expected and still guided","Much of what children do fits their age and stage (developmentally appropriate). Twos bite and grab, threes say no, fours test who is in and who is out. We understand the reason, and we still guide, so everyone stays safe and included (socially acceptable). Understanding and guiding go together."],
  ["Connected to","Art of Presence and Language (PD) · The Image of the Child lens"]];
// Unsettled before a leap, two reference sheets drawn from Brazelton and Sparrow's Touchpoints, kept with the code in img/,
// folded under the age and stage question
const IB_WHEEL=`<details class="ibwheel" style="margin-top:10px"><summary>Unsettled before a leap</summary><img src="img/unsettled-before-a-leap-team-1.jpg" alt="Unsettled before a leap, page 1. A child is steady, comes apart for a while (disorganization), gains a new skill (mastery) and is steady at a new level (reorganization), with why it happens and the leaps we often see from two to five." loading="lazy" style="display:block;width:100%;max-width:640px;height:auto;margin:10px 0;border:1px solid #d0d9d3;border-radius:8px"><img src="img/unsettled-before-a-leap-team-2.jpg" alt="Unsettled before a leap, page 2. What we may see, how we respond, what we ask, working with the family, and when to look closer." loading="lazy" style="display:block;width:100%;max-width:640px;height:auto;margin:10px 0;border:1px solid #d0d9d3;border-radius:8px"><a class="btn" style="display:inline-block;text-decoration:none" href="img/unsettled-before-a-leap-team.pdf" target="_blank" rel="noopener">Print</a></details>`;
const IB_DEV_NOTE="A behavior can be expected for a child's age and stage (developmentally appropriate) and still need our guidance, so everyone stays safe and included (socially acceptable). We understand the reason and we still guide.";
const IB_STANCE_LEAD="Every card in the Idea bank begins with us. Children read our faces, our bodies and our voices before they touch a material. How we are present decides whether an invitation opens up or closes.";
(()=>{const st=document.createElement("style");st.textContent=`.ibwrap{display:grid;grid-template-columns:210px minmax(0,330px) minmax(0,1fr);gap:14px;align-items:start}
.ibnav{display:grid;gap:12px}.ibnav .ibh{font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted,#666)}
.ibg{display:flex;justify-content:space-between;width:100%;text-align:left;border:0;background:transparent;padding:7px 9px;border-radius:8px;cursor:pointer;font:inherit;color:inherit}
.ibg[aria-current="true"]{background:var(--moss-soft,#e3ece2);font-weight:700}.ibrow{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border:1px solid var(--line,#ddd);border-radius:10px;margin:0 0 6px}
.ibrow[aria-current="true"]{border-color:var(--moss,#2f5d50)}.ibrow input{margin-top:4px}.ibrow button{flex:1;text-align:left;background:none;border:0;cursor:pointer;font:inherit;color:inherit;padding:0}
.ibcardv{max-width:760px;line-height:1.6}.ibcardv h3{font-size:17px;margin:0 0 6px;color:var(--moss,#2f5d50)}.ibcardv p{margin:0 0 10px}.ibcardv ul,.ibcardv ol{margin:4px 0;padding-left:22px}.ibcardv li{margin:0 0 8px}
.ibphs{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin:10px 0 4px}.ibph{margin:0;min-width:0}.ibph img{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:8px;border:1px solid var(--line)}.ibph figcaption{margin-top:4px;font-size:12.5px;overflow-wrap:anywhere}.ibphcap{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}@media print{.ibphwrap{display:none}}
.ibsec{background:var(--moss-soft,#f1f6ef);border-radius:10px;padding:12px 14px;margin:12px 0}.ibsec p:last-child,.ibsec li:last-child{margin-bottom:0}.ibset{border-left:4px solid var(--moss,#2f5d50);padding:6px 10px;margin:8px 0;background:var(--moss-soft,#f1f6ef);border-radius:6px}
.ibtip{font-size:14px;margin-top:4px}.ibtop{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 12px}.iblines span{display:block;font-style:italic;border-left:3px solid var(--moss,#2f5d50);padding:2px 0 2px 10px;margin:0 0 10px}
.planres{margin-top:4px}.planres>summary{cursor:pointer}.planres .subrow{margin-top:4px}
@media (max-width:900px){.ibwrap{grid-template-columns:minmax(0,1fr)}.ibnav{grid-template-columns:repeat(auto-fill,minmax(150px,1fr))}}`;document.head.appendChild(st)})();
async function ibLoad(force){if(!window.FP_API)return ib;if(ib&&!force)return ib;if(ibBusy)return ibBusy;
  ibBusy=(async()=>{try{ib=await window.FP_API("/api/staff/ideabank",{});ibIndex=null}catch(e){if(!ib)ib=false}finally{ibBusy=null}
    if(["ideabank","inquiries","plans"].includes(view)&&!document.activeElement?.closest?.("#main textarea,#main input"))renderMain();if(view==="search"&&typeof gsResults==="function")gsResults();if(libSheetOn)libSheetPaint();return ib})();
  return ibBusy}
const ibCards=()=>(ib&&ib.cards)||[];
let ibIndex=null;
function ibIdx(){if(!ibIndex){ibIndex=new Map();for(const c of ibCards())ibIndex.set(c.id,(c.title+" "+c.group+" "+(c.summary||"")+" "+(c.sections||[]).map(s=>s.h+" "+(s.text||"")+" "+(s.items||[]).join(" ")).join(" ")).toLowerCase())}return ibIndex}
const ibCard=id=>ibCards().find(c=>c.id===id)||null;
const ibByTitle=t=>{const l=String(t||"").toLowerCase().trim();return ibCards().find(c=>c.title.toLowerCase()===l)||null};
const ibHigh=id=>!!ib&&(ib.highlights||[]).includes(id);
const ibDir=()=>isDirector()&&!VIEW_AS;
function ibLines(s){return s.style==="text"?[s.text||""]:(s.items||[])}
// the parts of a card the editor holds, the same list the server keeps, so a suggestion names the part it changes
function ibFields(c){const out=[["title","Title"],["summary","Summary"]];const sf=(pre,s,i,l)=>s.style==="text"?[`${pre}.${i}.text`,l+s.h]:[`${pre}.${i}.items`,l+s.h+", one on each line","lines"];
  (c.sections||[]).forEach((s,i)=>out.push(sf("sections",s,i,"")));
  out.push(["setting.level","Setting"],["setting.why","Setting, why"],["feeds","What it feeds, one on each line","lines"],["supports","What it supports, one on each line","lines"],["seeks","For a child who seeks more"],["avoids","For a child who finds it too much"],["connected","Connected to, one on each line","lines"]);
  if(c.home){out.push(["home.title","At home, the title"]);(c.home.sections||[]).forEach((s,i)=>out.push(sf("home.sections",s,i,"At home, ")))}return out}
const ibAt=(o,k)=>k.split(".").reduce((t,x)=>t&&typeof t==="object"?t[x]:undefined,o);
// cards ranked by the needs and systems they share, with the line that says why and the seeks or avoids line
function ibMatch(needs,sys,mode,n){const S=sys||{};const names=Object.keys(S);
  return ibCards().map(x=>{const hits=(x.feeds||[]).filter(f=>needs.includes(f)),shits=(x.supports||[]).filter(f=>names.includes(f));
    return {x,hits,shits,score:hits.length*2+shits.length*2+(hits.length&&shits.length?1:0)}}).filter(r=>r.score>0).sort((a,b)=>b.score-a.score||a.x.title.localeCompare(b.x.title)).slice(0,n||12).map(r=>{
    const parts=[];if(r.hits.length)parts.push("Can feed "+r.hits.map(h=>h.toLowerCase()).join(" and ")+".");if(r.shits.length)parts.push("Supports "+r.shits.map(h=>h.toLowerCase()).join(" and ")+".");
    const modes=new Set(r.shits.map(h=>S[h]||mode||"seek"));const tips=[];if(r.shits.length&&(modes.has("seek")||modes.has("both"))&&has(r.x.seeks))tips.push(r.x.seeks);if(r.shits.length&&(modes.has("avoid")||modes.has("both"))&&has(r.x.avoids))tips.push(r.x.avoids);
    return {card:r.x,why:parts.join(" "),tips}})}
const ibRowHtml=(r,extra)=>`<div class="prow" style="align-items:flex-start"><div style="min-width:0;display:grid;gap:2px"><div><b>${esc(r.card.title)}</b> <span class="cnt">${esc(IB_KIND[r.card.type]||"")}</span></div><div class="cnt">${esc(r.why)}</div>${r.tips.map(t=>`<div class="ibtip">${esc(t)}</div>`).join("")}</div><div class="actions" style="margin:0;flex-wrap:nowrap"><button class="btn small ghost" data-ibopen="${esc(r.card.id)}">Open card</button>${extra?extra(r):""}</div></div>`;

/* ---------- the list ---------- */
function ibShown(){const st=ibSt,q=st.q.trim().toLowerCase(),I=ibIdx();
  return ibCards().filter(c=>{if(q){if(!q.split(/\s+/).every(w=>I.get(c.id).includes(w)))return false}
    else if(!st.needs.length&&!st.sups.length&&!st.levels.length&&c.group!==st.group)return false;
    if(st.levels.length&&(!c.setting||!st.levels.includes(c.setting.level)))return false;
    if(st.needs.length&&!st.needs.some(n=>(c.feeds||[]).includes(n)))return false;
    if(st.sups.length&&!st.sups.some(n=>(c.supports||[]).includes(n)))return false;return true})}
// the cards that fit a plan, from its own words, its space and its focus
function ibForPlan(p){if(!p)return [];const words=new Set(attWords([...Object.values(p.fields||{}),p.where,...(p.groups||[]),...(p.languages||[])].join(" ")));const where=String(p.where||"").toLowerCase();
  return ibCards().map(c=>{let sc=0;const tw=attWords(c.title+" "+c.group);for(const w of new Set(tw))if(words.has(w))sc+=3;for(const w of new Set(attWords(ibIdx().get(c.id))))if(words.has(w))sc+=.25;
    if(where&&(where.includes(c.title.toLowerCase())||c.title.toLowerCase().includes(where)))sc+=8;if(p.focus==="area"&&IB_GUIDE.area[where]===c.id)sc+=8;return {c,sc}}).filter(r=>r.sc>=3).sort((a,b)=>b.sc-a.sc).slice(0,10).map(r=>r.c)}
const chipRow=(all,on,key)=>`<div class="chips" style="margin-top:6px">${all.map(n=>`<button class="chip ${on.includes(n)?"on":""}" type="button" aria-pressed="${on.includes(n)}" data-ibchip="${key}" data-val="${esc(n)}">${esc(n)}</button>`).join("")}</div>`;
function ibListHtml(){const st=ibSt,shown=ibShown();const plan=st.fromPlan&&plans.get(st.fromPlan);const fits=plan?ibForPlan(plan):[];
  const row=c=>`<div class="ibrow" aria-current="${st.mode==="card"&&c.id===st.sel}"><input type="checkbox" data-ibpick="${esc(c.id)}" ${ibPick.has(c.id)?"checked":""} aria-label="Select ${esc(c.title)} for printing"><button type="button" data-ibsel="${esc(c.id)}"><b>${esc(c.title)}</b><span class="cnt" style="display:block">${esc(c.group)}${c.setting&&c.setting.level?" · "+esc(c.setting.level):""}</span></button>${ibHigh(c.id)?`<span class="pill" style="pointer-events:none">At school now</span>`:""}</div>`;
  return `<section class="card">${plan?`<div class="ibset"><b>Ideas for ${esc(planTitle(plan))}</b><div class="cnt">From the plan's own words, its space and its focus.</div>${fits.map(row).join("")||`<div class="cnt">No card matches the plan's words yet. Browse the groups or search.</div>`}<div class="actions"><button class="linkbtn" data-ibplanback="1">Back to the plan</button><button class="linkbtn" data-ibplanoff="1">Browse without the plan</button></div></div>`:""}
    <label class="lbl" for="ib-q">Search</label><input type="search" id="ib-q" value="${esc(st.q)}" placeholder="clay, rain, opening things" data-noproof="1">
    <details style="margin-top:8px"><summary class="linkbtn">Filter by what it feeds${st.needs.length?" ("+st.needs.length+")":""}</summary>${chipRow(ib.needs||[],st.needs,"needs")}</details>
    <details><summary class="linkbtn">Filter by what it supports${st.sups.length?" ("+st.sups.length+")":""}</summary>${chipRow(ib.supports||[],st.sups,"sups")}</details>
    <details><summary class="linkbtn">Filter by setting${st.levels.length?" ("+st.levels.length+")":""}</summary>${chipRow(ib.levels||[],st.levels,"levels")}</details>
    ${st.needs.length||st.sups.length||st.levels.length?`<div class="actions"><button class="linkbtn" data-ibclearf="1">Clear the filters</button></div>`:""}
    <div class="actions" style="justify-content:space-between"><span class="cnt">${shown.length} ${shown.length===1?"card":"cards"}</span><button class="btn small ghost" data-ibselall="1">Select all shown</button></div>
    ${ibPick.size?`<div class="ibset"><b>${ibPick.size} selected for printing</b><div class="actions">${printBtns("ibcards",esc(st.side+"|"+[...ibPick].join(",")),"Print selected",true)}${printBtns("ibcards",esc(st.side+"-full|"+[...ibPick].join(",")),"Print the whole cards")}<button class="linkbtn" data-ibclearsel="1">Clear</button></div><div class="cnt">${st.side==="home"?"The At home side prints":"The educator side prints"}, one card to a page.</div></div>`:""}
    <div style="margin-top:8px">${shown.map(row).join("")||`<div class="empty">No card fits. Try other words or clear the filters.</div>`}</div></section>`}

/* ---------- a card ---------- */
/* A Connected to entry opens the very thing it names. A card opens the card. An artist, a book, a recipe or a song opens
   over the page as Search opens it. A museum opens its page showing that place, a lens opens the lens and a PD module
   opens the module. A line about a kind of recipe or song links each one that fits. */
const ibNorm=t=>String(t||"").toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g," ").replace(/\s+/g," ").trim();
const IB_STOP=new Set(["the","and","for","with","our","from","songs","song","recipes","recipe","about","days","cold","wet","fresh","in","of","a"]);
function ibLibFits(kind,words){if(typeof attachPool!=="function")return [];const W=ibNorm(words).split(" ").filter(w=>w.length>2&&!IB_STOP.has(w)).map(w=>w.replace(/(ies)$/,"y").replace(/s$/,""));if(!W.length)return [];
  return attachPool().filter(a=>a.kind===kind).map(a=>{const t=ibNorm(a.title);return {a,n:W.filter(w=>t.includes(w)).length}}).filter(x=>x.n).sort((x,y)=>y.n-x.n).slice(0,4).map(x=>x.a)}
const ibLibBtn=(kind,id,label)=>`<button class="linkbtn" data-libopen="${esc(kind+"|"+id)}">${esc(label)}</button>`;
function ibConnHtml(k){const hit=ibByTitle(k);if(hit)return `<button class="linkbtn" data-ibopen="${esc(hit.id)}">${esc(k)}</button>`;
  const page=(go,label)=>`<button class="linkbtn" data-tview="${go}">${esc(label||k)}</button>`;
  if(typeof libData!=="undefined"&&!libData&&typeof loadLibrary==="function")loadLibrary();
  // an artist, by the name before on the Artists page
  const am=k.match(/^(.+?) on the Artists page\b(.*)$/);
  if(am){const c=(typeof artCards==="function"?artCards():[]).find(x=>ibNorm(x.name)===ibNorm(am[1]))||(typeof artCards==="function"?artCards():[]).find(x=>ibNorm(x.name).includes(ibNorm(am[1]))||ibNorm(am[1]).includes(ibNorm(x.name)));
    return c?`${ibLibBtn("artist",c.id,am[1])}${esc(" on the Artists page"+am[2])}`:page("artists")}
  // the book collection, the recipe library and the song book, with each item the line names or fits linked
  const lm=k.match(/^(?:The )?(Book collection|Recipe library|Song book)(?:, for (.+))?$/i);
  if(lm){const kind=/book c/i.test(lm[1])?"book":/recipe/i.test(lm[1])?"recipe":"song",go=kind==="recipe"?"recipes":kind==="book"?"books":"songs";if(!lm[2])return page(go);
    const pool=typeof attachPool==="function"?attachPool().filter(a=>a.kind===kind):[];
    // each title the line names becomes its own link, for books, songs and recipes alike (November 1, 2026)
    {let out=esc(lm[2]),any=false;const bare=b=>String(b.title||"").replace(/^© /,"");for(const b of pool.slice().sort((x,y)=>bare(y).length-bare(x).length)){const t=bare(b);if(!t||lm[2].indexOf(t)<0||out.indexOf(esc(t))<0)continue;out=out.replace(esc(t),ibLibBtn(kind,b.id,t));any=true}
      if(any||kind==="book")return any?`${esc(lm[1])}, for ${out}`:page(go)}
    const fits=ibLibFits(kind,lm[2]);return fits.length?`${esc(k)}. ${fits.map(a=>ibLibBtn(kind,a.id,a.title.replace(/^© /,""))).join(", ")}`:page(go)}
  // a lens, by its name
  const ln=k.match(/^(?:The )?(.+?) lens$/);if(ln&&typeof LENSES!=="undefined"){const L=LENSES.find(l=>ibNorm(l.name)===ibNorm(ln[1])||ibNorm(l.name).includes(ibNorm(ln[1])));return L?`<button class="linkbtn" data-lensgo="${esc(L.id)}">${esc(k)}</button>`:page("lens")}
  // a PD module, by its title
  const pm=k.replace(/ PD module$| \(PD\)$/,"");const mods=(typeof gsPd!=="undefined"&&gsPd.modules)||[];if(typeof gsPdLoad==="function"&&!mods.length)gsPdLoad().then(()=>{if(view==="ideabank")renderMain()});
  const mod=mods.find(m=>m&&m.title&&(ibNorm(m.title)===ibNorm(pm)||ibNorm(m.title).replace(/^the /,"")===ibNorm(pm).replace(/^the /,"")));
  if(mod&&(mod.slug||mod.id))return `<button class="linkbtn" data-tview="stpd" data-stmod="${esc("m:"+(mod.slug||mod.id))}">${esc(k)}</button>`;
  if(/^Garden page$|^The Garden page$/.test(k))return page("garden");
  // a museum or cultural place, by its name, opening the page showing that place
  const places=typeof mqPlaces==="function"&&typeof libData!=="undefined"&&libData&&libData.places?mqPlaces():[];
  const pl=places.find(x=>ibNorm(k).startsWith(ibNorm(x.name)))||places.find(x=>ibNorm(k).includes(ibNorm(x.name)));
  if(pl)return `<button class="linkbtn" data-ibplace="${esc(pl.name)}">${esc(k)}</button>`;
  return /cultural place|Museums and cultural places/.test(k)?page("museums"):esc(k)}
// a long text reads as short paragraphs of one or two sentences, with space between them
function ibParas(t){const ss=String(t||"").replace(/([.!?]["”']?)\s+(?=["“']?[A-Z0-9])/g,"$1\u0001").split("\u0001").filter(x=>x.trim());const out=[];
  for(let i=0;i<ss.length;i+=2)out.push(ss.slice(i,i+2).join(" "));return out.map(x=>`<p>${esc(x)}</p>`).join("")}
function ibSectionHtml(s){return `<div class="ibsec"><h3>${esc(s.h)}</h3>${s.style==="text"?ibParas(s.text):s.style==="numbered"?`<ol>${(s.items||[]).map(t=>`<li>${esc(t)}</li>`).join("")}</ol>`:s.style==="lines"?`<div class="iblines">${(s.items||[]).map(t=>`<span>${esc(t)}</span>`).join("")}</div>`:`<ul>${(s.items||[]).map(t=>`<li>${esc(t)}</li>`).join("")}</ul>`}</div>`}
// a card's print and share choices gather under one Print and share menu, closed until opened (November 3, 2026).
// Printing some or all cards stays in the list, with the boxes beside each card.
function ibShareMenu(c,home,dir){const id=esc((home?"home":"edu")+"|"+c.id),full=esc((home?"home":"edu")+"-full|"+c.id);
  return `<details class="pmenu"><summary class="btn small">Print and share</summary><div class="pmenu-list">
    <button class="linkbtn" data-print="ibcards" data-id="${id}">Print this card</button><button class="linkbtn" data-print="ibcards" data-id="${id}" data-word="1">This card in Word</button>
    <button class="linkbtn" data-print="ibcards" data-id="${full}">Print the whole card</button><button class="linkbtn" data-print="ibcards" data-id="${full}" data-word="1">The whole card in Word</button>
    ${dir&&c.home?`<button class="linkbtn" data-ibhigh="${esc(c.id)}|${ibHigh(c.id)?0:1}">${ibHigh(c.id)?"Highlighted for families, take it off":"Highlight for families"}</button><button class="linkbtn" data-ibshare="${esc(c.id)}">Share</button>`:""}</div></details>`}
// photos on a card, each one of our own kept observations. Educators flag one that does not fit, and the director changes them.
const ibCap=s=>{s=String(s||"").split("\n")[0].trim();if(s.length<=44)return s;const t=s.slice(0,44),i=t.lastIndexOf(" ");return (i>20?t.slice(0,i):t).replace(/[,.;]+$/,"")+"…"};
function ibPhotosHtml(c,home){if(!ib||typeof notices==="undefined")return "";const dir=!home&&ibDir(),L=((ib.photos||{})[c.id]||[]).map(p=>({p,n:p.stock?{stock:p.stock,noticed:p.cap||""}:notices.get(p.obs)})).filter(x=>x.n&&(x.n.stock||(!home&&x.n.photo&&!x.n.deleted)));
  const flags=(ib.photoFlags||[]).filter(f=>f.card===c.id);const pick=ibSt.photoPick===c.id;
  if(!L.length&&!dir)return "";
  const cell=({p,n})=>{const fl=flags.filter(f=>f.obs===p.obs);const full=String(n.noticed||"").split("\n")[0].trim(),title=ibCap(full),src=n.stock?"img/ideabank/"+n.stock:photoSrc(n);
    return `<figure class="ibph"><a href="${esc(src)}" target="_blank" rel="noopener"><img src="${esc(n.stock?src:photoThumb(n))}" alt="${esc(full||"A photo")}" loading="lazy"></a>
      <figcaption class="cnt"><span class="ibphcap" title="${esc(full)}">${esc(title)}</span>${fl.length?`<b>Flagged${dir?" by "+esc(fl.map(f=>f.by).join(", ")):""}</b>${dir&&fl[0].why?". "+esc(fl[0].why):""}`:""}
      <span class="actions" style="margin-top:2px">${dir?(ibSt.offAsk===c.id+"|"+p.obs?`<span class="cnt" style="display:block;margin:2px 0">Why take it off? TREE learns from your answer.</span>${IB_OFF_WHY.map(w=>`<button class="chip-btn" data-ibphwhy="${esc(w)}|${esc(c.id)}|${esc(p.obs)}">${esc(w)}</button>`).join("")}<button class="linkbtn" data-ibphwhy="|${esc(c.id)}|${esc(p.obs)}">Cancel</button>`:`<button class="linkbtn" data-ibph="remove|${esc(c.id)}|${esc(p.obs)}">Take off</button>`)+`${L[0].p!==p?`<button class="linkbtn" data-ibph="first|${esc(c.id)}|${esc(p.obs)}">Make first</button>`:""}${fl.length?`<button class="linkbtn" data-ibph="unflag|${esc(c.id)}|${esc(p.obs)}">Keep it</button>`:""}`
        :home||VIEW_AS||fl.length?"":`<button class="linkbtn" data-ibph="flag|${esc(c.id)}|${esc(p.obs)}">This photo does not fit</button>`}</span></figcaption></figure>`};
  let picker="";
  if(dir&&pick){const q=(ibSt.photoQ||"").trim().toLowerCase(),have=new Set(L.map(x=>x.p.obs));
    const found=q.length<3?[]:[...notices.values()].filter(n=>n&&n.photo&&!n.deleted&&!have.has(n.id)&&((n.noticed||"")+" "+(n.wonder||"")).toLowerCase().includes(q)).sort((a,b)=>(+b.at||0)-(+a.at||0)).slice(0,18);
    picker=`<div class="kfields" style="margin-top:8px"><label>Find one of our observations by a word<input type="text" id="ib-phq" value="${esc(ibSt.photoQ||"")}" placeholder="such as clay"></label></div>
      <div class="actions"><button class="btn small" data-ibphfind="${esc(c.id)}">Find</button><button class="linkbtn" data-ibphpick="">Close</button></div>
      ${q.length>=3?(found.length?`<div class="ibphs">${found.map(n=>`<figure class="ibph"><button type="button" data-ibph="add|${esc(c.id)}|${esc(n.id)}" style="border:0;padding:0;background:none;cursor:pointer"><img src="${esc(photoThumb(n))}" alt="" loading="lazy"></button><figcaption class="cnt"><span class="ibphcap">${esc(ibCap(n.noticed))}</span></figcaption></figure>`).join("")}</div><div class="cnt">Tap a photo to add it.</div>`:`<div class="cnt">No observation with a photo has that word.</div>`):""}`}
  // the written idea and our own photos of it are one tap apart (December 2, 2026)
  const ours=!home&&typeof opForCard==="function"&&opForCard(c);
  return `<div class="ibphwrap">${L.length?`<div class="ibphs">${L.map(cell).join("")}</div>`:""}${(dir&&!pick&&L.length<4)||ours?`<div class="actions">${dir&&!pick&&L.length<4?`<button class="linkbtn" data-ibphpick="${esc(c.id)}">Add a photo</button>`:""}${ours?`<button class="linkbtn" data-ibours="${esc(c.id)}">See all our photos of this, ${ours.n}</button>`:""}</div>`:""}${picker}</div>`}
function ibCardHtml(c){const home=ibSt.side==="home"&&!!c.home,dir=ibDir(),plan=ibSt.fromPlan&&plans.get(ibSt.fromPlan);
  const used=plan&&(plan.attached||[]).some(a=>a.kind==="idea"&&a.id===c.id);const fl=ibFields(c);
  return `<section class="card ibcardv"><span class="eyebrow">${esc(IB_KIND[c.type]||"")} · ${esc(c.group)}</span><h2 style="margin:4px 0 6px">${esc(home?c.home.title:c.title)}</h2>
    <p>${esc(home?"For families to try at home.":c.summary||"")}</p>
    ${ibPhotosHtml(c,home)}
    ${!home&&c.setting&&c.setting.level?`<div class="ibset"><b>${esc(c.setting.level)}</b>${has(c.setting.why)?` <span>${esc(c.setting.why)}</span>`:""}</div>`:""}
    ${c.home?`<div class="seg" role="group" aria-label="Card version"><button data-ibside="edu" aria-pressed="${!home}">For educators</button><button data-ibside="home" aria-pressed="${home}">At home</button></div>`:""}
    <div class="actions">${ibShareMenu(c,home,dir)}${plan?(used?`<span class="cnt">In the plan</span>`:`<button class="btn small" data-ibuse="${esc(c.id)}">Use in plan</button>`):""}
      ${dir?pageEditBtn("staff/library/ideabank/cards.json","Edit",c.id):""}</div>
    ${(home?c.home.sections:c.sections||[]).map(ibSectionHtml).join("")}
    ${home?"":`<h3>Feeds</h3><div class="chips">${(c.feeds||[]).map(f=>`<span class="pill" style="pointer-events:none">${esc(f)}</span>`).join("")}</div>
      ${(c.supports||[]).length?`<h3>Supports</h3><div class="chips">${c.supports.map(f=>`<span class="pill" style="pointer-events:none">${esc(f)}</span>`).join("")}</div>${has(c.seeks)?`<p class="ibtip">${esc(c.seeks)}</p>`:""}${has(c.avoids)?`<p class="ibtip">${esc(c.avoids)}</p>`:""}`:""}
      <h3>Connected to</h3><ul>${(c.connected||[]).map(k=>`<li>${ibConnHtml(k)}</li>`).join("")}</ul>${typeof booksFor==="function"?booksFor(c.title):""}`}
    ${dir?`<div class="actions" style="margin-top:12px"><button class="linkbtn" data-ibremove="${esc(c.id)}">Remove this card</button></div>`
      :!VIEW_AS?`<details style="margin-top:12px" ${ibSt.sugOpen===c.id?"open":""}><summary class="linkbtn">Suggest a change</summary><div class="kfields">
        <label>The part to change<select id="ib-sgf" data-ibsgf="${esc(c.id)}">${fl.map(([k,l])=>`<option value="${esc(k)}">${esc(l)}</option>`).join("")}</select></label>
        <label>The new wording<textarea id="ib-sgt" rows="5">${esc((v=>Array.isArray(v)?v.join("\n"):v||"")(ibAt(c,fl[0][0])))}</textarea></label>
        <label>Why, in a few words<input type="text" id="ib-sgn"></label></div><div class="actions"><button class="btn small" data-ibsgsend="${esc(c.id)}">Send to the director</button></div><div class="cnt">The director approves it or sets it aside.</div></details>`:""}</section>`}
function ibStanceHtml(){return `<section class="card ibcardv"><span class="eyebrow">Before any card</span><h2 style="margin:4px 0 8px">How We Offer Ideas</h2><p>${esc(IB_STANCE_LEAD)}</p>${IB_STANCE.map(([h,t])=>`<div class="ibsec"><h3>${esc(h)}</h3>${ibParas(t)}</div>`).join("")}</section>`}
function ibSeeingHtml(){const B=(ib.behaviors||[]),q=ibSt.bq.trim().toLowerCase();const list=B.filter(b=>!q||(b.label+" "+(b.keywords||[]).join(" ")).toLowerCase().includes(q));const b=B.find(x=>x.id===ibSt.bsel);
  const rows=b?ibMatch(b.needs||[],Object.fromEntries((b.supports||[]).map(s=>[s,b.mode==="avoid"?"avoid":b.mode==="both"?"both":"seek"])),b.mode,12):[];
  return `<section class="card ibcardv"><span class="eyebrow">Search by what is happening</span><h2 style="margin:4px 0 8px">What are you seeing?</h2>
    <p>Behavior is how a child meets a need. These are possibilities to wonder about, never labels. Try the first steps and write down what happened. If it keeps happening after what we tried, open a team inquiry. One hard moment is never an inquiry.</p><p class="ibset">${esc(IB_DEV_NOTE)}</p>
    <label class="lbl" for="ib-bq">Describe it in a word or two</label><input type="search" id="ib-bq" value="${esc(ibSt.bq)}" placeholder="throwing, biting, covering ears, climbing on tables" data-noproof="1">
    <div class="chips" style="margin-top:8px">${list.map(x=>`<button class="chip ${x.id===ibSt.bsel?"on":""}" type="button" data-ibbeh="${esc(x.id)}">${esc(x.label)}</button>`).join("")||`<span class="cnt">Nothing matches those words. Try another word.</span>`}</div>
    ${b?`<h3>${esc(b.label)}</h3>${ibParas(b.what_we_might_see)}<h3>What the child might be seeking</h3>${ibParas(b.might_be_seeking)}
      ${has(b.development)?`<h3>Where it can fit in development (developmental stage)</h3>${ibParas(b.development)}${(b.sources||[]).length?`<div class="cnt">From ${(b.sources||[]).map(x=>{const a=`<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>`;return typeof window.fpShelfMark==="function"?window.fpShelfMark(a):a}).join(", ")}</div>`:""}`:""}
      <h3>First steps</h3><ul>${(b.first_steps||[]).map(t=>`<li>${esc(t)}</li>`).join("")}</ul><h3>Keeping everyone safe</h3>${ibParas(b.keep_safe)}
      <div class="chips">${[...(b.needs||[]),...(b.supports||[])].map(f=>`<span class="pill" style="pointer-events:none">${esc(f)}</span>`).join("")}</div>
      ${ibFromUsHtml(b.from_us||[])}${ibTriedHtml(b)}
      <h3>Ideas that may help</h3>${rows.map(r=>ibRowHtml(r)).join("")||`<div class="cnt">No card shares these needs yet.</div>`}`:""}</section>`}
// what the child might need from us, each with what it can look like
function ibFromUsHtml(names){const L=(ib.fromUs||[]).filter(u=>names.includes(u.name));if(!L.length)return "";
  return `<h3>What the child might need from us</h3>${L.map(u=>`<p><b>${esc(u.name)}.</b> ${esc(u.look)}</p>`).join("")}`}
// the first steps the class tried for this behavior, on which days, and the way to a team inquiry once there are two days
const ibTriedOf=(b,room)=>(ib.tried||[]).filter(t=>t.behavior===b.id&&(room==null||(t.room||"")===room)).sort((x,y)=>(y.at||0)-(x.at||0));
function ibTriedHtml(b){const dir=isDirector(),room=myRoom()||"";
  const mine=ibTriedOf(b,dir?null:room),ready=ibTriedOf(b,room).some(t=>has(t.happened));
  const rows=mine.map(t=>`<div class="pdir"><b>${esc(t.step)}</b>${has(t.happened)?`<div>${esc(t.happened)}</div>`:""}<div class="cnt">${esc([t.room?t.room+" class":"",t.by,shortDate(t.at)].filter(has).join(", "))}${!VIEW_AS&&(dir||String(t.by||"").toLowerCase()===String(whoAmI()||"").toLowerCase())?` <button class="linkbtn" data-ibuntry="${esc(t.id)}">Remove</button>`:""}</div></div>`).join("");
  const form=VIEW_AS?"":`<details ${ibSt.tryOpen===b.id?"open":""}><summary class="linkbtn" data-ibtryopen="${esc(b.id)}">We tried this</summary><div class="kfields">
    <label>What we tried<select id="ib-trs">${(b.first_steps||[]).map(f=>`<option>${esc(f)}</option>`).join("")}<option value="">Something else, written below</option></select></label>
    <label>Something else<input type="text" id="ib-tro"></label>
    <label>What happened<textarea id="ib-trh" rows="3"></textarea></label></div>
    <div class="hint">Leave children's names out. Write what you saw.</div><div class="actions"><button class="btn small" data-ibtry="${esc(b.id)}">Save the try</button></div></details>`;
  const inq=VIEW_AS?"":dir?`<button class="btn small" data-ibinq="${esc(b.id)}">Start a team inquiry with this</button>`
    :ready?`<label class="cnt"><input type="checkbox" id="ib-keeps"> It keeps happening after what we tried</label><button class="btn small" data-ibinq="${esc(b.id)}">Open a team inquiry with this</button>`
    :`<span class="cnt">A team inquiry opens once your class has tried the first steps and written what happened.</span>`;
  return `<h3>What we tried</h3><div class="hint">Try the first steps, then write down what happened. The director sees every try.</div>${rows||`<div class="cnt">Nothing written yet.</div>`}${form}<div class="actions">${inq}</div>`}
function ibSugHtml(){if(!ib)return "";const dir=ibDir(),L=ib.suggestions||[],done=ib.decided||[];if(!L.length&&!done.length)return "";
  const body=x=>x.kind==="new"?`<b>A new idea, ${esc(x.title)}</b><div class="cnt">${esc((IB_KIND[x.type]||"")+", "+x.group)}</div><div style="white-space:pre-line">${esc(x.text)}</div>`
    :x.kind==="change"?`<b>A change to ${esc(x.cardTitle||"")}, ${esc(x.label||"")}</b><div style="white-space:pre-line">${esc(x.text)}</div>`
    :`<b>A team inquiry about ${esc(x.title||"")}</b><div class="cnt">${esc([...(x.needs||[]),...(x.supports||[])].join(", "))}</div>`;
  return `<section class="card"><div class="lbl">${dir?"Suggestions waiting":"Your suggestions"}</div>
    ${L.map(x=>`<div class="pdir">${body(x)}${has(x.note)?`<div class="cnt">${esc(x.note)}</div>`:""}<div class="cnt">${esc(x.by)}, ${esc(shortDate(x.at))}</div>
      <div class="actions">${dir?`<button class="btn small" data-ibdecide="${esc(x.id)}|1">Approve</button><button class="btn small ghost" data-ibdecide="${esc(x.id)}|0">Set aside</button>${x.card?`<button class="linkbtn" data-ibopen="${esc(x.card)}">Open the card</button>`:""}`:`<span class="cnt">Waiting for the director</span>`}</div></div>`).join("")}
    ${done.map(x=>`<div class="cnt">${esc(x.kind==="change"?x.cardTitle+", "+x.label:x.title)}. ${x.status==="approved"?"Approved":"Set aside"} ${esc(shortDate(x.decidedAt))}.</div>`).join("")}</section>`}
function ibToolsHtml(){const dir=ibDir();if(VIEW_AS)return "";const T=ib.types||{};const kinds=IB_KINDS.map(([k,l])=>`<option value="${k}">${esc(l)}</option>`).join("");const groups=k=>(T[k]||[]).map(g=>`<option>${esc(g)}</option>`).join("");
  const form=(id,btn)=>`<div class="kfields"><label>What kind<select id="${id}-type" data-ibtype="${id}">${kinds}</select></label><label>Its group<select id="${id}-group">${groups("medium")}</select></label><label>Its title<input type="text" id="${id}-title"></label>
    ${id==="ib-new"?`<label>A few lines. The first is what the card offers, and each line after it is one way to offer it.<textarea id="ib-new-text" rows="5"></textarea></label>`:""}</div><div class="actions"><button class="btn small" data-${id==="ib-add"?"ibaddgo":"ibnewgo"}="1">${btn}</button></div>`;
  return dir?`<details ${ibSt.addOpen?"open":""}><summary class="linkbtn">Add a card</summary>${form("ib-add","Add it and write it in Edit")}<div class="cnt">A new card starts from the blank template of its kind.</div></details>
    ${(ib.removed||[]).length?`<details><summary class="linkbtn">Removed cards, ${ib.removed.length}</summary>${ib.removed.map(r=>`<div class="prow"><span>${esc(r.title)} <span class="cnt">${esc(r.by||"")}, ${esc(shortDate(r.at))}</span></span><button class="btn small ghost" data-ibrestore="${esc(r.id)}">Put it back</button></div>`).join("")}</details>`:""}`
    :`<details ${ibSt.newOpen?"open":""}><summary class="linkbtn">Suggest a new idea</summary>${form("ib-new","Send to the director")}<div class="cnt">It waits for the director, who approves it or sets it aside.</div></details>`}
/* ---------- Our photos (December 1, 2026) ----------
   The second tab of the Idea bank. Our own photos of spaces and of invitations, kept as observations, are gathered here
   so an area can be looked up and followed over time. Three rows of buttons choose the kind of photo, the kind of area
   and the class or shared space. One area in one class reads oldest to newest, as a timeline. Any two photos can be set
   side by side, and one worth returning to can be starred. Nothing is copied. Each tile is the observation itself. */
let opSt=Object.assign({tab:"ideas",kind:"",area:"",where:"",q:"",star:false,pick:[],edit:""},LS.get("tree.ourphotos",{})||{},{pick:[],edit:"",q:""});
const opKeep=()=>LS.set("tree.ourphotos",{tab:opSt.tab,kind:opSt.kind,area:opSt.area,where:opSt.where,star:opSt.star});
const opKind=n=>isSpace(n)?"space":n.invitation?(n.provocation?"provocation":"invitation"):"";
const OP_KINDS=[["space","Spaces"],["invitation","Invitations"],["provocation","Provocations"]];
const opAll=()=>[...notices.values()].filter(n=>n&&n.photo&&(n.photo.id||n.photo.data||nPreview.get(n.id))&&opKind(n));
const opWheres=n=>[...new Set([...momentRooms(n),...obsPlaces(n)])];
function opShown(){const q=opSt.q.trim().toLowerCase();
  return opAll().filter(n=>(!opSt.kind||opKind(n)===opSt.kind)&&(!opSt.area||(opSt.area==="none"?!obsAreas(n).length:obsAreas(n).includes(opSt.area)))&&(!opSt.where||opWheres(n).includes(opSt.where))&&(!opSt.star||n.star)&&(!q||(String(n.noticed||"")+" "+obsAreas(n).join(" ")+" "+opWheres(n).join(" ")).toLowerCase().includes(q)))}
// Our photos and the written ideas know about each other (December 2, 2026). A card opens Our photos already set to its
// area or place, and a photo names the cards it is on.
const OP_STOP=new Set(["the","our","and","area","areas","space","spaces","center","nook","table","time","everywhere","at","a","an","of","in","with","for","on","yard","yards","to","home","class","shed","walks","lab"]);
const opNorm=s=>String(s||"").toLowerCase().replace(/[^a-z0-9 ]+/g," ").replace(/\s+/g," ").trim();
const opKeys=t=>opNorm(t).split(" ").filter(w=>w.length>=3&&!OP_STOP.has(w));
const opTagHit=(keys,tag)=>{const tw=opNorm(tag).split(" ");return keys.some(k=>tw.includes(k)||tw.includes(k.replace(/s$/,""))||tw.includes(k+"s"))};
// the filter that shows a card's photos, with how many there are, or null when we have none
function opForCard(c){const keys=opKeys(c.title);if(!keys.length)return null;const all=opAll();
  const area=[...new Set([...AREAS,...all.flatMap(obsAreas)])].find(a=>opTagHit(keys,a))||"",where=area?"":([...new Set(all.flatMap(opWheres))].find(w=>opTagHit(keys,w))||"");
  const q=area||where?"":keys[0];
  const n=all.filter(x=>area?obsAreas(x).includes(area):where?opWheres(x).includes(where):(" "+opNorm(x.noticed)+" ").includes(" "+q)).length;
  return n?{area,where,q,n}:null}
const opCardsOf=id=>!ib||!ib.photos?[]:ibCards().filter(c=>((ib.photos[c.id])||[]).some(p=>p.obs===id));
const opPill=(attr,val,label,on,count,none)=>`<button class="pill${none?" muted":""}" type="button" aria-pressed="${on}" data-${attr}="${esc(val)}">${esc(label)}${count!=null?", "+count:""}</button>`;
function opTile(n){const can=!VIEW_AS&&canRemoveObs(n),ar=obsAreas(n),w=String(n.noticed||"").trim(),picked=opSt.pick.includes(n.id);
  return `<article class="optile" id="op-${esc(n.id)}"><button type="button" class="opimg" data-drzoomu="${esc(photoSrc(n))}" aria-label="See this photo larger"><img src="${esc(photoThumb(n))}" alt="" loading="lazy"></button>
    <div class="opbody"><div class="cnt">${esc(shortDate(n.at))}${momentRoomsText(n)?", "+esc(momentRoomsText(n)):""}</div>
    <div class="cnt">${esc((OP_KINDS.find(k=>k[0]===opKind(n))||["",""])[1].replace(/s$/,""))}${ar.length?", "+esc(ar.join(" and ").toLowerCase()):""}</div>
    ${w?`<div class="opwords">${esc(w.length>140?w.slice(0,140)+"…":w)}</div>`:""}
    ${opCardsOf(n.id).slice(0,3).map(c=>`<div class="cnt">On the card <button class="linkbtn" type="button" data-ibopen="${esc(c.id)}">${esc(c.title)}</button></div>`).join("")}
    ${opSt.edit===n.id?`<div class="cnt" style="margin-top:6px">Kind of area, up to two</div><div class="chips">${[...new Set([...AREAS,...ar])].map(a=>`<button class="chip ${ar.includes(a)?"on":""}" type="button" data-oparea="${esc(n.id)}|${esc(a)}">${esc(a)}</button>`).join("")}</div><div class="actions"><button class="linkbtn" data-opedit="">Done</button></div>`
      :`<div class="actions opacts"><button class="linkbtn" type="button" aria-pressed="${!!n.star}" data-opstar="${esc(n.id)}"${can?"":" disabled"}>${n.star?"Starred":"Star"}</button><button class="linkbtn" type="button" aria-pressed="${picked}" data-oppick="${esc(n.id)}">${picked?"Chosen to compare":"Compare"}</button>${can?`<button class="linkbtn" type="button" data-opedit="${esc(n.id)}">${ar.length?"Change the area":"Add the kind of area"}</button><button class="linkbtn" type="button" data-nwedit="${esc(n.id)}">Open</button>`:""}</div>`}</div></article>`}
function opCompareHtml(){const two=opSt.pick.map(id=>notices.get(id)).filter(Boolean);if(!two.length)return"";
  return `<section class="card" id="opcompare"><div class="secthead"><h3 style="font-size:17px">Compare two</h3><button class="linkbtn" data-opclear="1">Clear</button></div>
    ${two.length<2?`<div class="cnt">Choose one more photo to set beside this one.</div>`:""}
    <div class="opcmp">${two.map(n=>`<div><img src="${esc(photoSrc(n))}" alt=""><div class="cnt">${esc(shortDate(n.at))}${momentRoomsText(n)?", "+esc(momentRoomsText(n)):""}${obsAreas(n).length?", "+esc(obsAreas(n).join(" and ").toLowerCase()):""}</div>${n.noticed?`<div class="opwords">${esc(n.noticed)}</div>`:""}</div>`).join("")}</div></section>`}
function ourPhotosHtml(){const all=opAll(),list=opShown();
  const inKind=all.filter(n=>!opSt.kind||opKind(n)===opSt.kind),inArea=inKind.filter(n=>!opSt.area||(opSt.area==="none"?!obsAreas(n).length:obsAreas(n).includes(opSt.area)));
  const areas=[...new Set([...AREAS,...all.flatMap(obsAreas)])],noArea=inKind.filter(n=>!obsAreas(n).length).length;
  const places=[...new Set(all.flatMap(obsPlaces))].filter(x=>!CLASSROOMS.includes(x)).sort();
  const cnt=(arr,f)=>arr.filter(f).length;
  const rows=`<section class="card opfilters"><div class="cnt">Kind of photo</div><div class="filters">${opPill("opkind","","All",!opSt.kind,all.length)}${OP_KINDS.map(([k,l])=>opPill("opkind",k,l,opSt.kind===k,cnt(all,n=>opKind(n)===k))).join("")}</div>
    <div class="cnt">Kind of area</div><div class="filters">${opPill("oparea1","","All",!opSt.area)}${areas.map(a=>{const c=cnt(inKind,n=>obsAreas(n).includes(a));return opPill("oparea1",a,a,opSt.area===a,c,!c)}).join("")}${noArea?opPill("oparea1","none","No area yet",opSt.area==="none",noArea):""}</div>
    <div class="cnt">Class or shared space</div><div class="filters">${opPill("opwhere","","All",!opSt.where)}${[...CLASSROOMS,...places].map(w=>{const c=cnt(inArea,n=>opWheres(n).includes(w));return opPill("opwhere",w,w,opSt.where===w,c,!c)}).join("")}</div>
    <div class="actions" style="margin-top:8px"><input type="search" id="op-q" placeholder="Ramps, mirrors, loose parts" value="${esc(opSt.q)}" aria-label="Search our photos" style="max-width:280px"><button class="pill" type="button" aria-pressed="${opSt.star}" data-opstaronly="1">Starred only</button></div></section>`;
  const timeline=!!(opSt.area&&opSt.area!=="none"&&opSt.where);
  const sorted=list.slice().sort((a,b)=>timeline?(a.at||0)-(b.at||0):(b.at||0)-(a.at||0));
  const title=timeline?`${esc(opSt.area)} in ${CLASSROOMS.includes(opSt.where)?"the "+esc(opSt.where)+" class":esc(opSt.where)}, oldest to newest`:`${sorted.length} ${sorted.length===1?"photo":"photos"}, newest first`;
  let body;
  if(!all.length)body=`<div class="empty">No photos of spaces or invitations are kept yet. On the Observations page, add a photo and choose Classroom space (environment) or Invitation.</div>`;
  else if(!sorted.length)body=`<div class="empty">No photos match. Choose All in a row above to see more.</div>`;
  else if(timeline||opSt.where)body=`<div class="opgrid">${sorted.map(opTile).join("")}</div>`;
  else{const by=new Map();for(const n of sorted){const k=momentRooms(n)[0]||obsPlaces(n)[0]||"No class named";if(!by.has(k))by.set(k,[]);by.get(k).push(n)}
    const order=[...CLASSROOMS,...[...by.keys()].filter(k=>!CLASSROOMS.includes(k))].filter(k=>by.has(k));
    body=order.map(k=>`<div class="lbl" style="margin-top:10px">${esc(CLASSROOMS.includes(k)?k+" class":k)}</div><div class="opgrid">${by.get(k).map(opTile).join("")}</div>`).join("")}
  return rows+opCompareHtml()+`<section class="card"><div class="secthead"><h3 style="font-size:17px">${title}</h3></div>${body}</section>`}
document.addEventListener("click",e=>{if(view==="ideabank"&&e.target.closest("[data-ibopen]"))opSt.tab="ideas";
  const o=e.target.closest("[data-ibours]");if(o&&view==="ideabank"){e.preventDefault();e.stopImmediatePropagation();const c=ibCard(o.dataset.ibours),f=c&&opForCard(c);if(!f)return;
    Object.assign(opSt,{tab:"ours",kind:"",area:f.area,where:f.where,q:f.q,star:false,pick:[],edit:""});opKeep();renderMain();jumpTop()}},true);
document.addEventListener("click",e=>{if(view!=="ideabank")return;const t=e.target.closest("[data-ibtab],[data-opkind],[data-oparea1],[data-opwhere],[data-opstaronly],[data-opstar],[data-oppick],[data-opedit],[data-oparea],[data-opclear]");if(!t)return;
  e.preventDefault();e.stopImmediatePropagation();const d=t.dataset,y=window.scrollY,again=()=>{opKeep();renderMain();window.scrollTo(0,y)};
  if(d.ibtab){opSt.tab=d.ibtab;opKeep();renderMain();return}
  if(d.opkind!=null){opSt.kind=d.opkind;again();return}
  if(d.oparea1!=null){opSt.area=d.oparea1;again();return}
  if(d.opwhere!=null){opSt.where=d.opwhere;again();return}
  if(d.opstaronly){opSt.star=!opSt.star;again();return}
  if(d.opclear){opSt.pick=[];again();return}
  if(d.opedit!=null){opSt.edit=d.opedit;again();return}
  if(d.oppick){const i=opSt.pick.indexOf(d.oppick);if(i>=0)opSt.pick.splice(i,1);else{if(opSt.pick.length>=2)opSt.pick.shift();opSt.pick.push(d.oppick)}renderMain();if(opSt.pick.length===2){const c=$("#opcompare");if(c)c.scrollIntoView({block:"start"})}else window.scrollTo(0,y);return}
  const id=d.opstar||(d.oparea||"").split("|")[0],n=notices.get(id);if(!n||VIEW_AS||!canRemoveObs(n))return;const base=jclone(n);
  if(d.opstar){if(n.star)delete n.star;else n.star=true}
  else{const v=d.oparea.slice(id.length+1),a=obsAreas(n);if(a.includes(v))n.areas=a.filter(x=>x!==v);else if(a.length>=2){toast("Up to two kinds of area.");return}else n.areas=[...a,v];if(!n.areas.length)delete n.areas}
  saveNotice(n,base);again()},true);
let opQT=null;document.addEventListener("input",e=>{if(e.target.id!=="op-q")return;opSt.q=e.target.value;clearTimeout(opQT);opQT=setTimeout(()=>{renderMain();const el=$("#op-q");if(el){el.focus();el.setSelectionRange(el.value.length,el.value.length)}},300)});
function renderIdeaBank(){const m=$("#main");if(!m)return;
  const tabs=`<div class="filters ibtabs" role="tablist" style="margin:10px 0 0">${[["ideas","Written ideas"],["ours","Our photos"]].map(([k,l])=>`<button class="pill" type="button" role="tab" aria-selected="${opSt.tab===k}" aria-pressed="${opSt.tab===k}" data-ibtab="${k}">${l}</button>`).join("")}</div>`;
  const head=`<div class="head"><span class="eyebrow">Plans, Planning resources</span><h2 style="margin-top:4px">Idea bank</h2><div class="sub">${opSt.tab==="ours"?"Our own photos of spaces and invitations. Choose a kind of area and a class to see how it has changed.":"Invitations and provocations for every material, space, interest and season, and simple invitations, ready to offer."}</div>${tabs}</div>`;
  if(opSt.tab==="ours"){m.innerHTML=head+ourPhotosHtml();if(ib===null)ibLoad().then(()=>{if(view==="ideabank"&&opSt.tab==="ours"&&ib)renderMain()});return}
  if(!ib){m.innerHTML=head+`<section class="card"><div class="empty">${ib===false?"The Idea bank could not be opened. Check the connection and try again.":`<span class="spin"></span> Opening the Idea bank`}</div></section>`;if(ib===null)ibLoad();else if(ib===false){ib=null}return}
  const st=ibSt;let c=st.mode==="card"&&(ibCard(st.sel)||ibShown()[0]||ibCards()[0]);if(c)st.sel=c.id;
  const counts={};for(const x of ibCards())counts[x.group]=(counts[x.group]||0)+1;
  const filt=!!(st.q||st.needs.length||st.sups.length||st.levels.length);
  const nav=`<nav class="ibnav" aria-label="Idea bank groups">${IB_NAV.map(([h,gs])=>`<div><div class="ibh">${esc(h)}</div>${gs.filter(g=>counts[g]).map(g=>`<button class="ibg" type="button" data-ibgroup="${esc(g)}" aria-current="${!filt&&st.group===g}"><span>${esc(g)}</span><span class="cnt">${counts[g]}</span></button>`).join("")}</div>`).join("")}</nav>`;
  const top=`<div class="ibtop"><button class="btn small${st.mode==="stance"?"":" ghost"}" data-ibmode="stance">How We Offer Ideas</button><button class="btn small${st.mode==="seeing"?"":" ghost"}" data-ibmode="seeing">What are you seeing?</button></div>`
  const famSwitch=ib&&ib.director&&!VIEW_AS?`<section class="card"><div class="lbl">Ideas to try at home</div><div class="hint">${ib.familyOn?"Families see the At home side of every card on the Family page, with your highlights first.":"Families do not see these ideas yet. Turn them on when you are ready."}</div><div class="actions"><button class="btn small${ib.familyOn?" ghost":""}" data-ibfamily="${ib.familyOn?0:1}">${ib.familyOn?"Turn off for families":"Turn on for families"}</button></div></section>`:"";
  // a card opens only once it is chosen, so the page opens on the list (November 3, 2026)
  const right=st.mode==="stance"?ibStanceHtml():st.mode==="seeing"?ibSeeingHtml():c&&(st.opened||st.picked)?ibCardHtml(c):c?`<section class="card"><div class="cnt">Choose a card to open it.</div></section>`:"";
    m.innerHTML=head+top+famSwitch+ibSugHtml()+`<div class="actions" style="margin:0 0 8px">${ibToolsHtml()}</div>`+((st.mode!=="card"||st.picked)?`<div class="actions"><button class="linkbtn" data-ibmode="list">‹ Back to the cards</button></div><div id="ibright">${right}</div>`
    :`<div class="ibwrap"><div>${nav}</div><div>${ibListHtml()}</div><div id="ibright">${right}</div></div>`)}
// a picked card, the stance or What are you seeing? shows on its own across the page, with Back to the cards
function ibOpen(id,side){const c=ibCard(id);if(!c)return;ibSt.sel=id;ibSt.mode="card";ibSt.picked=true;ibSt.opened=true;if(side)ibSt.side=side;else if(ibSt.side==="home"&&!c.home)ibSt.side="edu";ibKeep();
  if(view!=="ideabank")goView("ideabank");else{renderMain();jumpTop()}}
window.TREE_IDEA_OPEN=ibOpen;
document.addEventListener("input",e=>{const t=e.target;if(view!=="ideabank"||!t)return;
  if(t.id==="ib-q"||t.id==="ib-bq"){if(t.id==="ib-q"){ibSt.q=t.value;ibSt.mode=ibSt.mode==="card"?"card":ibSt.mode}else ibSt.bq=t.value;const at=t.selectionStart,id=t.id;clearTimeout(ibInputT);ibInputT=setTimeout(()=>{renderMain();const q=$("#"+id);if(q){q.focus();try{q.setSelectionRange(at,at)}catch(er){}}},150)}});
let ibInputT=null;
document.addEventListener("change",e=>{const t=e.target;if(!t||!t.dataset)return;
  if(t.dataset.ibpick){if(t.checked)ibPick.add(t.dataset.ibpick);else ibPick.delete(t.dataset.ibpick);renderMain();return}
  if(t.dataset.ibtype){const g=$("#"+t.dataset.ibtype+"-group");if(g&&ib)g.innerHTML=((ib.types||{})[t.value]||[]).map(x=>`<option>${esc(x)}</option>`).join("");return}
  if(t.dataset.ibsgf){const c=ibCard(t.dataset.ibsgf),ta=$("#ib-sgt");if(c&&ta){const v=ibAt(c,t.value);ta.value=Array.isArray(v)?v.join("\n"):v||""}return}});
document.addEventListener("click",async e=>{const t=e.target.closest("[data-ibopen],[data-ibgroup],[data-ibsel],[data-ibmode],[data-ibchip],[data-ibclearf],[data-ibselall],[data-ibclearsel],[data-ibside],[data-ibuse],[data-ibhigh],[data-ibremove],[data-ibrestore],[data-ibaddgo],[data-ibnewgo],[data-ibsgsend],[data-ibdecide],[data-ibbeh],[data-ibinq],[data-ibplanback],[data-ibplanoff],[data-ibshare],[data-ibfind],[data-ibfamily],[data-ibplace],[data-ibtry],[data-ibuntry],[data-ibtryopen],[data-ibph],[data-ibphpick],[data-ibphfind],[data-ibphwhy]");if(!t)return;const d=t.dataset;
  if(d.ibopen){e.preventDefault();if(libSheetOn){libSheetOn=null;libSheetPaint()}if(!ib)await ibLoad();ibOpen(d.ibopen);return}
  if(d.ibfind){const p=plans.get(d.ibfind);if(!p)return;ibSt.fromPlan=p.id;ibSt.mode="card";ibSt.q="";ibSt.needs=[];ibSt.sups=[];ibSt.levels=[];ibSt.picked=false;if(!ib)ibLoad();const f=ib?ibForPlan(p)[0]:null;if(f)ibSt.sel=f.id;goView("ideabank",{keepPlan:true});return}
  if(view!=="ideabank"&&!d.ibshare)return;
  if(d.ibgroup){ibSt.opened=false;ibSt.group=d.ibgroup;ibSt.q="";ibSt.needs=[];ibSt.sups=[];ibSt.levels=[];ibSt.mode="card";ibSt.picked=false;ibSt.sel=(ibShown()[0]||{}).id||"";ibKeep();renderMain();return}
  // a card picked in the list shows in the column on the right, and on a narrow screen the page moves to it
  if(d.ibsel){const c=ibCard(d.ibsel);if(!c)return;ibSt.sel=d.ibsel;ibSt.mode="card";ibSt.picked=false;ibSt.opened=true;if(ibSt.side==="home"&&!c.home)ibSt.side="edu";ibKeep();renderMain();
    const r=$("#ibright");if(r&&window.innerWidth<900)r.scrollIntoView({behavior:"smooth",block:"start"});return}
  if(d.ibmode){if(d.ibmode==="list"){ibSt.picked=false;ibSt.mode="card"}else{ibSt.mode=ibSt.mode===d.ibmode?"card":d.ibmode;ibSt.picked=ibSt.mode!=="card"}renderMain();jumpTop();return}
  if(d.ibchip){const k=d.ibchip,a=ibSt[k],i=a.indexOf(d.val);if(i>=0)a.splice(i,1);else a.push(d.val);ibSt.mode="card";renderMain();return}
  if(d.ibclearf){ibSt.needs=[];ibSt.sups=[];ibSt.levels=[];renderMain();return}
  if(d.ibselall){for(const c of ibShown())ibPick.add(c.id);renderMain();return}
  if(d.ibclearsel){ibPick.clear();renderMain();return}
  if(d.ibplace){if(typeof mqQ!=="undefined"){mqQ=d.ibplace;mqArea="All";mqTag="All"}goView("museums");return}
  if(d.ibside){ibSt.side=d.ibside;ibKeep();renderMain();return}
  if(d.ibplanback){const id=ibSt.fromPlan;ibSt.fromPlan="";if(id&&plans.get(id)){currentId=id;goView("plans",{keepPlan:true})}return}
  if(d.ibplanoff){ibSt.fromPlan="";renderMain();return}
  if(d.ibbeh){ibSt.bsel=ibSt.bsel===d.ibbeh?"":d.ibbeh;renderMain();return}
  if(d.ibshare){const c=ibCard(d.ibshare);if(c&&isDirector()&&!VIEW_AS)ideaShare(c);return}
  if(VIEW_AS){toast("Nothing is saved while you see TREE as "+VIEW_AS.name+".");return}
  if(d.ibuse){const p=plans.get(ibSt.fromPlan),c=ibCard(d.ibuse);if(!p||!c)return;if(!(p.attached||[]).some(a=>a.kind==="idea"&&a.id===c.id)){p.attached=[...(p.attached||[]),{kind:"idea",id:c.id,title:c.title}];persist(p)}
    toastAct(c.title+" is attached to the plan.","Back to the plan",()=>{ibSt.fromPlan="";currentId=p.id;goView("plans",{keepPlan:true})});renderMain();return}
  if(d.ibinq){const b=(ib.behaviors||[]).find(x=>x.id===d.ibinq);if(!b)return;const mode=b.mode==="avoid"?"avoid":"seek",dir=isDirector(),room=myRoom()||"";
    const tried=ibTriedOf(b,dir?null:room).slice().reverse().map(t=>({step:t.step,happened:t.happened||"",by:t.by,at:t.at,room:t.room||""}));
    const base={name:b.label,ibNeeds:(b.needs||[]).slice(),ibSys:Object.fromEntries((b.supports||[]).map(s=>[s,mode])),ibMode:mode,ibUs:(b.from_us||[]).slice(),ibFrom:b.id,tried};
    if(dir){startInquiry(base);return}
    if(!ibTriedOf(b,room).some(t=>has(t.happened))){toast("Write what you tried and what happened first.");return}
    if(!$("#ib-keeps")||!$("#ib-keeps").checked){toast("A team inquiry is for something that keeps happening after what we tried. Check the box if it does.");return}
    startInquiry(Object.assign(base,{room,startedBy:whoAmI(),display:false}));return}
  if(d.ibtryopen){ibSt.tryOpen=ibSt.tryOpen===d.ibtryopen?"":d.ibtryopen;return}
  if(d.ibtry){const sel=$("#ib-trs").value,other=($("#ib-tro").value||"").trim(),happened=($("#ib-trh").value||"").trim(),step=other||sel;
    if(!step){toast("Choose or write what you tried.");return}if(!happened){toast("Write what happened when you tried it.");return}
    try{ib=await window.FP_API("/api/staff/ideabank/tried",{behavior:d.ibtry,room:myRoom()||"",step,happened});ibIndex=null;ibSt.tryOpen="";toast("Saved. The team can see what was tried.");renderMain()}catch(er){toast(er&&er.message||"That did not save.")}return}
  if(d.ibuntry){if(!confirm("Remove this try?"))return;try{ib=await window.FP_API("/api/staff/ideabank/untried",{id:d.ibuntry});ibIndex=null;renderMain()}catch(er){toast(er&&er.message||"That did not save.")}return}
  const call=async(path,body,ok)=>{try{ib=await window.FP_API("/api/staff/ideabank/"+path,body);ibIndex=null;if(ok)toast(ok);renderMain();return ib}catch(er){toast(er&&er.message||"That did not save.");return null}};
  if(d.ibphpick!=null){ibSt.photoPick=d.ibphpick;ibSt.photoQ="";renderMain();return}
  if(d.ibphfind){ibSt.photoQ=($("#ib-phq")||{}).value||"";renderMain();return}
  if(d.ibphwhy!=null){const [why,card,obs]=d.ibphwhy.split("|");ibSt.offAsk="";if(!why){renderMain();return}
    await call("photo",{do:"remove",card,obs,why},"Taken off. TREE will remember why.");return}
  if(d.ibph){const [act,card,obs]=d.ibph.split("|");let why="";
    if(act==="flag"){why=prompt("What is off about this photo? A few words help.")||"";}
    // taking a photo off asks for a one tap reason, which TREE learns from (December 2, 2026)
    if(act==="remove"){ibSt.offAsk=card+"|"+obs;renderMain();return}
    await call("photo",{do:act,card,obs,why},act==="flag"?"Flagged. The director will look.":act==="add"?"Added.":act==="remove"?"Taken off.":"");return}
  if(d.ibfamily!=null){await call("family",{on:d.ibfamily==="1"},d.ibfamily==="1"?"Families see Ideas to try at home now.":"Ideas to try at home is hidden from families.");return}
  if(d.ibhigh){const [id,on]=d.ibhigh.split("|");await call("highlight",{id,on:on==="1"},on==="1"?"Highlighted. Families see it first.":"Taken off the highlights.");return}
  if(d.ibremove){if(!confirm("Remove this card? It waits under Removed cards, where you can put it back."))return;const id=d.ibremove;if(await call("remove",{id},"Removed. It waits under Removed cards.")){ibSt.sel="";renderMain()}return}
  if(d.ibrestore){await call("restore",{id:d.ibrestore},"Put back.");return}
  if(d.ibaddgo){const type=$("#ib-add-type").value,group=$("#ib-add-group").value,title=($("#ib-add-title").value||"").trim();if(!title){toast("Give the card a title.");return}
    const r=await call("add",{type,group,title});if(r&&r.id){ibSt.addOpen=false;ibSt.group=group;ibOpen(r.id);window.TREE_EDIT_PAGE({path:"staff/library/ideabank/cards.json",item:r.id},async()=>{await ibLoad(true)})}return}
  if(d.ibnewgo){const type=$("#ib-new-type").value,group=$("#ib-new-group").value,title=($("#ib-new-title").value||"").trim(),text=($("#ib-new-text").value||"").trim();if(!title||!text){toast("Give the idea a title and a few lines about it.");return}
    if(await call("suggest",{kind:"new",type,group,title,text},"Sent. Your idea waits for the director."))ibSt.newOpen=false;return}
  if(d.ibsgsend){const field=$("#ib-sgf").value,text=($("#ib-sgt").value||"").trim(),note=($("#ib-sgn").value||"").trim();if(!text){toast("Write the new wording first.");return}
    await call("suggest",{kind:"change",card:d.ibsgsend,field,text,note},"Sent. Your suggestion waits for the director.");return}
  if(d.ibdecide){const [id,ok]=d.ibdecide.split("|");const x=(ib.suggestions||[]).find(y=>y.id===id);const r=await call("decide",{id,approve:ok==="1"},ok==="1"?"Approved.":"Set aside.");
    if(r&&ok==="1"&&x&&x.kind==="inquiry"){const mode=x.mode==="avoid"?"avoid":"seek";startInquiry({name:x.title||"",room:x.room||"",ibNeeds:x.needs||[],ibSys:Object.fromEntries((x.supports||[]).map(s=>[s,mode])),ibMode:mode,ibFrom:x.behavior||""})}
    else if(r&&r.card)ibOpen(r.card);return}});

/* ---------- printing ---------- */
// one card to a letter page, centred when it fits, with only what matters most, the educator side or the At home side
const IB_PRINT_EDU=["Invitations","A starting point","What it might look like","Through the year","What you need","Set it up"];
// About this material, where a card has it, opens both sides of the one-page card (November 4, 2026)
const IB_ABOUT="About this material";
function ibDoc(c,side){const home=side==="home"&&!!c.home;const S=home?c.home.sections:c.sections||[];const by=h=>S.find(s=>s.h===h);
  const pick=home?[IB_ABOUT,"Ways to try it","Your child's role","Wonder together","What your child is learning"].map(by).filter(Boolean)
    :[by(IB_ABOUT),S.find(s=>IB_PRINT_EDU.includes(s.h)),c.type==="ready"?by("Why it invites children in"):by("The child's role"),by("Wondering alongside")].filter(Boolean);
  const sub=home?"To try at home":[IB_KIND[c.type],c.setting&&c.setting.level].filter(has).join(", ");const title=home?c.home.title:c.title;
  // every item of the parts it shows, and a card with more than fits continues on a second page
  // on paper About this material keeps to its first sentences, about three lines, so the card stays on one page, and each
  // way to try it carries a bullet where it begins
  const blocks=pick.map(s=>s.h===IB_ABOUT&&s.style==="text"?dText(s.h,sentCut(s.text,260)):s.style==="text"?dText(s.h,s.text):Object.assign(dList(s.h,(s.items||[]).filter(Boolean)),{bullets:/^Ways to try it$|^Invitations$/.test(s.h)}));
  const card=asCard({display:true,type:"report",acc:"story",title,meta:[],blocks},{sub});
  // a card that fits one page prints centred, and one longer than a page prints left aligned with room, no part alone on a page
  if(card&&card.centered){card.over=c.group;let one=true;try{if(window.jspdf){const doc=planDoc({unit:"pt",format:"letter"});const F=cFlow(doc,cReady(card),accOf(card.acc)||ACC.story);one=!F.over&&F.pages.length===1}}catch(e){}
    if(one)return card}
  return {display:true,type:"report",acc:"story",onePage:true,title,meta:[sub],blocks}}
// the whole card, every part of that side in order with every item, laid out as a readable sheet over as many pages as
// it needs
function ibFullDoc(c,side){const home=side==="home"&&!!c.home;const S=(home?c.home.sections:c.sections)||[];
  const title=home?c.home.title:c.title;const sub=home?"To try at home":[IB_KIND[c.type],c.group,c.setting&&c.setting.level].filter(has).join(", ");
  const blocks=[];if(!home&&has(c.summary))blocks.push(dText("",c.summary));if(home)blocks.push(dText("","For families to try at home."));
  if(!home&&c.setting&&has(c.setting.level))blocks.push(dText(c.setting.level,c.setting.why||""));
  for(const s of S){if(s.style==="text"){if(has(s.text))blocks.push(dText(s.h,s.text))}else{const it=(s.items||[]).filter(Boolean);if(it.length)blocks.push(dList(s.h,s.style==="numbered"?it.map((t,i)=>(i+1)+". "+t):it))}}
  if(!home){if((c.feeds||[]).length)blocks.push(dText("Feeds",c.feeds.join(", ")));if((c.supports||[]).length)blocks.push(dText("Supports",c.supports.join(", ")));
    if(has(c.seeks))blocks.push(dText("",c.seeks));if(has(c.avoids))blocks.push(dText("",c.avoids));if((c.connected||[]).length)blocks.push(dList("Connected to",c.connected))}
  return {display:true,type:"report",acc:"story",title,meta:[sub].filter(has),blocks}}
async function ibPrintDocs(spec){if(!ib)await ibLoad();const i=String(spec||"").indexOf("|"),side0=spec.slice(0,i),ids=spec.slice(i+1).split(",").filter(Boolean);
  const full=/-full$/.test(side0),side=side0.replace(/-full$/,"");
  if(!window.jspdf)await TREE_KIT.loadScript(TREE_KIT.LIB.jspdf,"jspdf").catch(()=>{});try{await loadPrintFonts()}catch(e){}
  return ids.map(ibCard).filter(Boolean).map(c=>full?ibFullDoc(c,side):ibDoc(c,side))}
const ibPrintName=spec=>{const ids=String(spec).split("|")[1].split(",");const one=ids.length===1&&ibCard(ids[0]);const full=/^[a-z]+-full\|/.test(spec);return one?(/^home/.test(spec)&&one.home?one.home.title:one.title+" Idea bank card")+(full?", whole card":""):"Idea bank cards"+(full?", whole cards":"")};

/* ---------- a team inquiry ----------
   What the class tried before the inquiry opened, when it came from What are you seeing?, then three hypothesis
   pickers. What the child might need from us is the third, each choice with what it can look like. The first two are what the child might be trying to get and which senses or body systems might be asking for
   more or for less, saved with the inquiry. Possibilities to try lists matching cards with why each connects, and
   We'll try this adds the card's title and link to What we will try. Nothing is added unless the team chooses. */
function ibInquiryHtml(x,part){if(!ib){ibLoad();if(part&&part!=="dev")return "";return `<section class="card"><div class="lbl">Possibilities to try</div><div class="cnt"><span class="spin"></span> Opening the Idea bank</div></section>`}
  const dir=(typeof iqCan==="function"?iqCan():isDirector())&&!VIEW_AS,needs=x.ibNeeds||[],sys=x.ibSys||{},mode=x.ibMode==="avoid"?"avoid":"seek";
  const sysLabel=n=>sys[n]?n+(sys[n]==="avoid"?", finding it too much":", seeking more"):n;
  const rows=ibMatch(needs,sys,mode,14);const tried=new Set((x.tries||[]).map(t=>t.idea).filter(Boolean));
  const us=x.ibUs||[],before=(x.tried||[]).filter(t=>t&&has(t.step));
  const triedHtml=before.length?`<section class="card"><div class="lbl">What we tried before this inquiry</div><div class="hint">The first steps the class tried and wrote down under What are you seeing?</div>
    ${before.map(t=>`<div class="pdir"><b>${esc(t.step)}</b>${has(t.happened)?`<div>${esc(t.happened)}</div>`:""}<div class="cnt">${esc([t.room?t.room+" class":"",t.by,t.at?shortDate(t.at):""].filter(has).join(", "))}</div></div>`).join("")}</section>`:"";
  const devHtml=`<section class="card"><div class="lbl">Could this fit this child's age and stage (developmental stage)?</div><div class="hint">Think about development first. ${esc(IB_DEV_NOTE)}</div>
    ${typeof ibAgeHtml==="function"?ibAgeHtml(x):""}
    ${typeof scrInquiryHtml==="function"?scrInquiryHtml(x):""}
    ${dir?`<textarea data-ibiqdev="1" rows="3">${esc(x.ibDev||"")}</textarea><div class="actions">${ibBusyMap[x.id+"dev"]?`<span class="cnt"><span class="spin"></span> Drafting</span>`:`<button class="btn small ghost" data-ibdevdraft="1">Draft from the evidence</button>`}</div>`:has(x.ibDev)?`<p>${esc(x.ibDev)}</p>`:`<div class="cnt">The director writes this with the team.</div>`}${IB_WHEEL}</section>`;
  // the first steps from a behavior card show in the inquiry's What we have already tried, so they are not listed twice (November 16, 2026)
  // the parts sit in the inquiry where the team thinks them through. Age and stage, then the needs beside the guesses, then the ideas beside What we will try (November 16, 2026)
  const needsHtml=`<section class="card"><div class="lbl">What might this child be trying to get?</div><div class="hint">Choose one or more. These are the team's hypotheses and can change as we learn.</div>
    <div class="chips">${(ib.needs||[]).map(n=>`<button class="chip ${needs.includes(n)?"on":""}" type="button" aria-pressed="${needs.includes(n)}" data-ibiqneed="${esc(n)}" ${dir?"":"disabled"}>${esc(n)}</button>`).join("")}</div>
    <div class="lbl" style="margin-top:12px">Which senses or body systems might be asking for more, or for less?</div><div class="hint">Also a hypothesis. We describe what we see and never label a child.</div>
    ${dir?`<div class="seg" role="group" aria-label="More or less"><button data-ibiqmode="seek" aria-pressed="${mode==="seek"}">Seeking more</button><button data-ibiqmode="avoid" aria-pressed="${mode==="avoid"}">Finding it too much</button></div>`:""}
    <div class="chips">${(ib.supports||[]).map(n=>`<button class="chip ${sys[n]?"on":""}" type="button" aria-pressed="${!!sys[n]}" data-ibiqsys="${esc(n)}" ${dir?"":"disabled"}>${esc(sysLabel(n))}</button>`).join("")}</div>
    <div class="lbl" style="margin-top:12px">What might this child need from us?</div><div class="hint">Behavior often asks something of the adults. Choose what the team wonders about.</div>
    <div class="chips">${(ib.fromUs||[]).map(u=>`<button class="chip ${us.includes(u.name)?"on":""}" type="button" aria-pressed="${us.includes(u.name)}" data-ibiqus="${esc(u.name)}" ${dir?"":"disabled"}>${esc(u.name)}</button>`).join("")}</div>
    ${(ib.fromUs||[]).filter(u=>us.includes(u.name)).map(u=>`<p class="ibtip"><b>${esc(u.name)}.</b> ${esc(u.look)}</p>`).join("")}
    ${dir?"":`<div class="cnt">The director chooses these with the team.</div>`}</section>`;
  const ideasHtml=`${typeof planResOk==="function"&&!planResOk()?"":`<section class="card"><div class="lbl">Possibilities to try</div><div class="hint">From the Idea bank, matched to what the team chose. Each shows why it connects. The team decides what to try, and what happens goes back into this inquiry.</div>
    ${rows.map(r=>ibRowHtml(r,r=>tried.has(r.card.id)?`<span class="cnt">In What we will try</span>`:VIEW_AS?"":`<button class="btn small" data-ibiqtry="${esc(r.card.id)}">We'll try this</button>`)).join("")||`<div class="cnt">Choose what the child might be trying to get, or a sense, and matching cards show here.</div>`}</section>`}`;
  if(part==="dev")return devHtml;if(part==="needs")return needsHtml;if(part==="ideas")return ideasHtml;return devHtml+needsHtml+ideasHtml}
document.addEventListener("input",e=>{const t=e.target;if(!t.dataset||!t.dataset.ibiqdev||view!=="inquiries"||VIEW_AS||!(typeof iqCan==="function"?iqCan():isDirector()))return;const x=inqId&&inquiries.get(inqId);if(!x)return;x.ibDev=t.value;saveInquirySoon(x)});
document.addEventListener("click",e=>{const t=e.target.closest("[data-ibiqneed],[data-ibiqsys],[data-ibiqmode],[data-ibiqtry],[data-ibiqus]");if(!t||view!=="inquiries")return;const x=inqId&&inquiries.get(inqId);if(!x)return;const d=t.dataset;
  if(VIEW_AS){toast("Nothing is saved while you see TREE as "+VIEW_AS.name+".");return}
  if(d.ibiqtry){const c=ibCard(d.ibiqtry);if(!c||(x.tries||[]).some(o=>o.idea===c.id))return;const r=ibMatch(x.ibNeeds||[],x.ibSys||{},x.ibMode,40).find(y=>y.card.id===c.id);
    x.tries=[...(x.tries||[]),{id:uid(),text:c.title+", from the Idea bank."+(r&&r.why?" "+r.why:""),idea:c.id,by:whoAmI(),at:Date.now(),curriculum:false,result:""}];saveInquiry(x);renderMain();toast("Added to What we will try.");return}
  if(!(typeof iqCan==="function"?iqCan():isDirector()))return;
  if(d.ibiqneed){const a=(x.ibNeeds||[]).slice(),i=a.indexOf(d.ibiqneed);if(i>=0)a.splice(i,1);else a.push(d.ibiqneed);x.ibNeeds=a}
  if(d.ibiqmode)x.ibMode=d.ibiqmode;
  if(d.ibiqus){const a=(x.ibUs||[]).slice(),i=a.indexOf(d.ibiqus);if(i>=0)a.splice(i,1);else a.push(d.ibiqus);x.ibUs=a}
  if(d.ibiqsys){const s=Object.assign({},x.ibSys||{}),mode=x.ibMode==="avoid"?"avoid":"seek";if(s[d.ibiqsys]===mode)delete s[d.ibiqsys];else s[d.ibiqsys]=mode;x.ibSys=s}
  saveInquirySoon(x);renderMain()});

/* ---------- Share, director only ----------
   A card's home side as an Instagram carousel draft through Share. A photo slot the director fills from our
   documentation, checked for faces as every post is, then What children are learning, Try it at home, Wonder together
   and a line inviting families to the family page, with a caption drafted from the same parts. Nothing posts until
   she does. */
function ideaShareParts(c){const hs={};for(const s of (c.home&&c.home.sections)||[])hs[s.h]=s;const learn=hs["What your child is learning"]?String(hs["What your child is learning"].text||""):"";
  const tries=hs["Ways to try it"]?(hs["Ways to try it"].items||[]).slice(0,3):[],wonder=hs["Wonder together"]?(hs["Wonder together"].items||[]).slice(0,2):[];
  const close="Find more ideas to try at home on our family page.";
  return {learn,tries,wonder,close,cards:[{h:"What children are learning",t:shSentences(learn,48),on:true},{h:"Try it at home",t:tries.join(" "),on:true},{h:"Wonder together",t:wonder.join(" "),on:true},{h:"Learning together",t:close,on:true}].filter(x=>has(x.t)),
    caption:[c.title,learn,"Try it at home.\n"+tries.map(t=>"• "+t).join("\n"),wonder.join(" "),close].filter(has).join("\n\n"),tags:"#reggioinspired #naturebasedlearning #learningthroughplay #playislearning #earlychildhoodeducation #santarosa #sonomacounty"}}
function ideaShare(c){if(!c.home){toast("Only a card with an At home side can be shared.");return}const P=ideaShareParts(c),src="idea:"+c.id;const ns=shareGather(src);
  if(shareMade)shareMade.urls.forEach(u=>URL.revokeObjectURL(u));shareMade=null;shareBusy.tried=false;shView=false;shStarting=false;
  shareSt={id:"post"+Date.now().toString(36),status:"draft",createdAt:Date.now(),src,one:true,pick:"",ids:ns.map(n=>n.id),off:[],add:[],titleOn:true,title:c.title,linesOn:false,menuOn:false,farmsOn:false,lines:{},quote:"",quotePhoto:"none",wordsOn:false,words:{},cardsOn:true,cards:P.cards,caption:P.caption,tags:P.tags,at:Date.now()};
  shareSave();goView("share");shareCheckFaces()}
window.TREE_IDEA_SHARE=id=>{const c=ibCard(id);if(c)ideaShare(c)};

/* ---------- ideas suggested from what the team wrote ----------
   Inside What we will try, TREE reads the inquiry's own words, what we are seeing, when and where, the guesses, what was tried
   and what happened, with its observations and threads, and suggests four or five Idea bank cards, each with one line on why it
   connects to this child. A card already tried stays in the list with when it was tried, since a strategy is often tried again.
   Nothing is added unless the team taps We'll try this. The suggestions are kept with the inquiry until its words change
   (November 6, 2026). */
const ibSugBusy={};
function ibSugText(x){return [x.name,x.see,x.whenwhere,x.relation,...(x.hyps||[]).filter(h=>!h.aside).map(h=>h.text),...(x.tries||[]).map(o=>[o.text,o.result].filter(Boolean).join(". ")),x.watch].filter(t=>String(t||"").trim()).join("\n")}
function ibSugKey(x){const s=ibSugText(x);let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))|0;return String(h)}
async function ibSuggest(x){if(!ib||ibSugBusy[x.id]||typeof askRead!=="function"||!sample)return;const words=ibSugText(x).trim();if(words.length<20)return;
  ibSugBusy[x.id]=true;const key=ibSugKey(x);
  try{const cards=ibCards().map(c=>`${c.id} | ${c.title} | ${String(c.summary||"").slice(0,90)}`).join("\n");
    const evid=typeof inqDigest==="function"?inqDigest(x).slice(0,6000):"";
    const prompt=`You are helping the team at Fulton Community School & Farm, a Reggio-inspired, nature-based early childhood program, choose possibilities to try for a team inquiry. A team inquiry is how the team reflects on its own practice and on a child's development. It is never about labeling or fixing a child. Our guidance is relationship-based, positive discipline, connection first, with changes the adults make to the day, the space and the transitions, and guiding with the children. Never suggest time-out, rewards, punishment or leaving a child out.
Choose four or five Idea bank cards from the list below that could help, the clearest first. A card the team has already tried may be chosen again when it still fits, since a strategy often needs to be tried again or offered differently. For each, write one sentence on why it connects to what the team wrote about this child, using only what is written below. Write in plain, warm, professional language, call adults educators, never use em dashes or colons, and never label a child.
Return only JSON {"ideas":[{"id":"a card id from the list","why":"one sentence"}]}

What the team wrote.
${words}
${evid?"\nThe evidence.\n"+evid:""}

The Idea bank cards, id | title | what it is.
${cards}`;
    const out=await askRead(prompt,{purpose:"ideas",cache:false});
    const items=(Array.isArray(out&&out.ideas)?out.ideas:[]).filter(i=>i&&ibCard(String(i.id||"").trim())).slice(0,5).map(i=>({id:String(i.id).trim(),why:String(i.why||"").replace(/\s*[—–]\s*/g,", ").replace(/:\s/g,". ").trim()}));
    x.ibSug={key,at:Date.now(),items};if(typeof saveInquiry==="function")saveInquiry(x);if(view==="inquiries"&&typeof renderMain==="function")renderMain()}
  catch(e){x.ibSug={key,at:Date.now(),items:[],failed:true};if(view==="inquiries"&&typeof renderMain==="function")renderMain()}
  finally{ibSugBusy[x.id]=false}}
function ibSuggestHtml(x){if(!ib){ibLoad();return ""}if(typeof planResOk==="function"&&!planResOk())return "";
  const fresh=x.ibSug&&x.ibSug.key===ibSugKey(x),dir=(typeof iqCan==="function"?iqCan():isDirector())&&!VIEW_AS;
  if(!fresh&&dir&&!ibSugBusy[x.id]&&ibSugText(x).trim().length>=20)setTimeout(()=>ibSuggest(x),0);
  if(ibSugBusy[x.id]&&!fresh)return `<div class="ref"><div class="lbl">Ideas from what we wrote</div><div class="cnt"><span class="spin"></span> Reading the inquiry</div></div>`;
  const items=(x.ibSug&&x.ibSug.items)||[];if(!items.length)return "";
  const triedAt=id=>(x.tries||[]).filter(o=>o.idea===id).map(o=>o.at).filter(Boolean).sort((a,b)=>b-a)[0];
  return `<div class="ref"><div class="lbl">Ideas from what we wrote</div><div class="hint">Suggested from this inquiry's own words. The team decides what to try.</div>
    ${items.map(i=>{const c=ibCard(i.id);if(!c)return "";const t=triedAt(c.id);return ibRowHtml({card:c,why:i.why+(t?" Tried "+shortDate(t)+".":""),tips:[]},()=>VIEW_AS?"":`<button class="btn small" data-ibsugtry="${esc(c.id)}">${t?"Try it again":"We'll try this"}</button>`)}).join("")}</div>`}
document.addEventListener("click",e=>{const t=e.target.closest("[data-ibsugtry]");if(!t||view!=="inquiries")return;const x=inqId&&inquiries.get(inqId);if(!x)return;
  if(VIEW_AS){toast("Nothing is saved while you see TREE as "+VIEW_AS.name+".");return}
  const c=ibCard(t.dataset.ibsugtry);if(!c)return;const i=((x.ibSug&&x.ibSug.items)||[]).find(y=>y.id===c.id);
  const key=x.ibSug&&x.ibSug.key;x.tries=[...(x.tries||[]),{id:uid(),text:c.title+", from the Idea bank."+(i&&i.why?" "+i.why:""),idea:c.id,by:whoAmI(),at:Date.now(),curriculum:false,result:""}];
  // adding a try changes the inquiry's words, and the suggestions stay as they were until the team writes more
  if(x.ibSug)x.ibSug.key=ibSugKey(x);saveInquiry(x);renderMain();toast("Added to What we will try.")});

/* ---------- age and stage in a team inquiry ----------
   Each child from the inquiry's observations, with their age and class, and what we typically see at that age from The
   Growing Child in our PD, read from the module so it changes when the module does. A draft of the team's note can be made
   from the observations and that part of the module, for the team to edit (November 6, 2026). */
let ibGrow=null,ibGrowAsked=false;const ibBusyMap={};
async function ibGrowLoad(){if(ibGrow||ibGrowAsked||!window.FP_API)return;ibGrowAsked=true;
  try{const j=await window.FP_API("/api/staff/g/modules",{});const m=(j&&j.modules&&j.modules.development)||null;const secs=(m&&m.depth&&m.depth.sections)||[];
    const reading=(secs.find(s=>/^reading$/i.test(s.heading))||{}).body||"";const subs=reading.split(/^###\s+/m).slice(1).map(s=>{const i=s.indexOf("\n");return {h:s.slice(0,i).trim(),b:s.slice(i+1).trim()}});
    ibGrow={subs};if(view==="inquiries"&&typeof renderMain==="function")renderMain()}catch(e){ibGrow={subs:[]}}}
function ibGrowFor(months){if(!ibGrow||months==null)return [];const out=[];
  for(const s of ibGrow.subs){const a=s.h.match(/ages\s+(\d+)\s+to\s+(\d+)(\s+and older)?/i);if(!a)continue;const lo=+a[1]*12,hi=a[3]?999:+a[2]*12-1;if(months>=lo&&months<=hi){out.push(s);break}}
  if(months>=42&&months<=54){const f=ibGrow.subs.find(s=>/social shift at four/i.test(s.h));if(f)out.push(f)}
  return out}
// a markdown table from the module as a plain table, other lines as the guide's own formatting
function ibGrowMd(t){const L=String(t||"").split("\n");let out="",rows=[];const flush=()=>{if(!rows.length)return;const cells=r=>r.replace(/^\s*\||\|\s*$/g,"").split("|").map(c=>c.trim());const body=rows.filter(r=>!/^\s*\|?\s*-{3}/.test(r));
    out+=`<table class="ibgrow" style="width:100%;border-collapse:collapse;margin:6px 0">${body.map((r,i)=>`<tr>${cells(r).map(c=>i?`<td style="vertical-align:top;padding:4px 6px;border-top:1px solid var(--line)">${esc(c).replace(/\*\*(.+?)\*\*/g,"<b>$1</b>")}</td>`:`<th style="text-align:left;padding:4px 6px">${esc(c)}</th>`).join("")}</tr>`).join("")}</table>`;rows=[]};
  let txt=[];const flushTxt=()=>{if(txt.length){out+=guideMd(txt.join("\n"));txt=[]}};
  for(const l of L){if(/^\s*\|/.test(l)){flushTxt();rows.push(l)}else{flush();txt.push(l)}}flush();flushTxt();return out}
// the part of a section on what we typically see, or its opening when it has none
function ibGrowPart(s){const m=s.b.match(/\*\*What we typically see[^*]*\*\*\s*\n([\s\S]*?)(?=\n\*\*[^*\n]+\*\*\s*\n|$)/i);const lead=s.b.split(/\n\s*\n/)[0];return {lead,see:m?m[1].trim():""}}
function ibAgeHtml(x){const kids=typeof inqChildren==="function"?inqChildren(x):[];if(!kids.length)return "";ibGrowLoad();
  return kids.slice(0,6).map(c=>{const mo=kidMonths(c);const age=kidAgeText(c);const parts=ibGrowFor(mo);
    return `<div class="pdir"><b>${esc(c.first||"")}${c.last?" "+esc(c.last[0])+".":""}</b> <span class="cnt">${esc([age,c.room?c.room+" class":""].filter(Boolean).join(", "))}</span>
      ${parts.map(s=>{const p=ibGrowPart(s);return `<details style="margin-top:4px"><summary class="linkbtn">What we typically see, ${esc(s.h.replace(/^.*?,\s*/,"").replace(/^the\s+/i,"")||s.h)}</summary><div class="prose" style="margin-top:6px">${guideMd(p.lead)}${p.see?ibGrowMd(p.see):""}</div><div class="cnt">From The Growing Child in our PD.</div></details>`}).join("")}</div>`}).join("")}
async function ibDevDraft(x){if(typeof askRead!=="function"||!sample)return toast("Drafting needs TREE to be online.");const kids=typeof inqChildren==="function"?inqChildren(x):[];
  const evid=typeof inqDigest==="function"?inqDigest(x).slice(0,6000):"";if(!evid.trim())return toast("Add an observation or a thread first, so there is evidence to draft from.");
  await ibGrowLoad();const ages=kids.map(c=>{const mo=kidMonths(c);const g=ibGrowFor(mo).map(s=>{const p=ibGrowPart(s);return s.h+". "+p.lead+" "+p.see}).join("\n");return `${c.first}, ${kidAgeText(c)}${c.room?", "+c.room+" class":""}.${g?"\nWhat we typically see at this age, from our PD.\n"+g:""}`}).join("\n\n");
  ibBusyMap[x.id+"dev"]=true;renderMain();
  try{const out=await askRead(`You are helping the director of Fulton Community School & Farm, a Reggio-inspired, nature-based early childhood program, write a team inquiry's note on whether what the team is seeing could fit the child's age and stage (developmental stage). A team inquiry is never about labeling or fixing a child. A behavior can be expected for a child's age and stage (developmentally appropriate) and still need our guidance, so everyone stays safe and included (socially acceptable).
Using only the evidence and the ages below, write three or four sentences. Say each child's age, what in the evidence fits what we typically see at that age, and anything in the evidence the team may want to keep watching. Add no new facts, no diagnosis and no label. Use plain, warm, professional language, call adults educators, use both the everyday term and the professional term together when you name a concept, and never use em dashes or colons.
Return only JSON {"note":"the note"}

The children and their ages.
${ages||"No child is named in the observations."}

The evidence.
${evid}`,{purpose:"inquiry",cache:false});
    const t=String((out&&out.note)||"").replace(/\s*[—–]\s*/g,", ").replace(/:\s/g,". ").trim();if(!t)return toast("There was not enough to draft from.");
    x.ibDev=has(x.ibDev)?String(x.ibDev).trim()+"\n\n"+t:t;saveInquiry(x);toast("A draft is in the note. Edit it with the team.")}
  catch(e){toast(typeof assistError==="function"?assistError(e,"Nothing changed."):"Nothing changed.")}finally{ibBusyMap[x.id+"dev"]=false;renderMain()}}
// the lens questions drafted together from the evidence, filling only the ones the team has left empty
async function ibLensDraft(x){if(typeof askRead!=="function"||!sample)return toast("Drafting needs TREE to be online.");const L=(typeof LENSES!=="undefined"?LENSES:[]).find(l=>l.id===x.lensId);if(!L)return;
  const empty=L.questions.filter(q=>!has((x.lensNotes||{})[q]));if(!empty.length)return toast("Every question already has an answer.");
  const evid=typeof inqDigest==="function"?inqDigest(x).slice(0,6000):"";if(!evid.trim())return toast("Add an observation or a thread first, so there is evidence to draft from.");
  ibBusyMap[x.id+"lens"]=true;renderMain();
  try{const out=await askRead(`You are helping the team at Fulton Community School & Farm, a Reggio-inspired, nature-based early childhood program, read a team inquiry through the lens ${L.name}. Answer each question below in one or two sentences using only the evidence. When the evidence does not say, write an empty string for that question. Add no new facts and no label. Use plain, warm, professional language, call adults educators, and never use em dashes or colons.
Return only JSON {"answers":[{"q":"the question exactly","a":"the answer"}]}

The questions.
${empty.join("\n")}

The evidence.
${evid}`,{purpose:"inquiry",cache:false});
    const ans=Array.isArray(out&&out.answers)?out.answers:[];let n=0;x.lensNotes=Object.assign({},x.lensNotes||{});
    for(const q of empty){const a=ans.find(y=>String(y.q||"").trim()===q);const t=String((a&&a.a)||"").replace(/\s*[—–]\s*/g,", ").replace(/:\s/g,". ").trim();if(t){x.lensNotes[q]=t;n++}}
    if(n){saveInquiry(x);toast(n===1?"1 answer drafted. Edit it with the team.":n+" answers drafted. Edit them with the team.")}else toast("The evidence does not say enough for these questions yet.")}
  catch(e){toast(typeof assistError==="function"?assistError(e,"Nothing changed."):"Nothing changed.")}finally{ibBusyMap[x.id+"lens"]=false;renderMain()}}
document.addEventListener("click",e=>{const t=e.target.closest("[data-ibdevdraft],[data-iblensdraft]");if(!t||view!=="inquiries")return;const x=inqId&&inquiries.get(inqId);if(!x)return;
  if(VIEW_AS){toast("Nothing is saved while you see TREE as "+VIEW_AS.name+".");return}if(!(typeof iqCan==="function"?iqCan():isDirector()))return;
  if(t.dataset.ibdevdraft)ibDevDraft(x);else ibLensDraft(x)});
