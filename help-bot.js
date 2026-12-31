/* OddsVault Moderator — free on-site chat moderator. No AI API, no cost.
   Grounded rules-based agent: answers only from data already published on
   this page (LADDER, POOL, YESTERDAY, BOOKIES), guides users, checks pasted
   codes via Converter/Doctor, and enforces site rules in conversation
   (no sure-odds/fixed-match selling, no passwords/OTPs, 18+ responsible
   gambling). It never invents a prediction, code, result or stake, never
   places bets or handles money, and is not a human. Nightly: keep this
   file; answers update themselves from the daily data. */
(function(){
"use strict";
var GLOBALS={pct:1,LADDER:1,LADDER_DATE:1,YESTERDAY:1,YESTERDAY_DATE:1,POOL:1,BOOKIES:1,copyText:1,go:1};
function g(name,fallback){if(!GLOBALS[name])return fallback;
 try{var d=(typeof window!=="undefined"&&window.OV_DATA)||{};
  if(d[name]!==undefined)return d[name];
  var v=(typeof window!=="undefined")?window[name]:undefined;
  return v===undefined?fallback:v}catch(e){return fallback}}
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
function pct(p){var f=g("pct",null);if(typeof f==="function"&&f!==pct)return f(p);
 if(!isFinite(p)||p<=0)return "0%";var v=p*100;
 if(v>=1)return (Math.round(v*10)/10)+"%";if(v>=0.01)return (Math.round(v*100)/100)+"%";
 return (Math.round(v*1000)/1000)+"%"}
function estChance(pick){var legs=pickLegs(pick);if(legs.length)return estP(legs);
 var n=(pick.legs||[]).length||1;var o=pick.combined||pick.odds||0;
 if(!o)return 0;return (1/o)/Math.pow(1.05,n)}
function ladder(){return g("LADDER",[])||[]}
function ladderDate(){return g("LADDER_DATE","today")}
function yesterday(){return g("YESTERDAY",[])||[]}
function yesterdayDate(){return g("YESTERDAY_DATE","yesterday")}
function pool(){return g("POOL",[])||[]}
function bookies(){return g("BOOKIES",[])||[]}
function act(label,kind,value){return '<button type="button" class="ovh-act" data-ovh-act="'+esc(kind)+'" data-ovh-val="'+esc(value)+'">'+esc(label)+'</button>'}
function acts(list){var seen={},out=[];list.forEach(function(x){if(x&&!seen[x]){seen[x]=1;out.push(x)}});
 return out.length?'<div class="ovh-acts">'+out.join("")+'</div>':""}
function fmtOdds(o){var n=Number(o);return isFinite(n)?n.toFixed(2):esc(o)}
function isLocked(p){return !!(p&&(p.locked===true||p.playable===false))}
function pickExpired(p){var legs=pickLegs(p);var expected=(p.legs||[]).length;if(expected>legs.length)return true;if(!legs.length)return true;var ks=legs.map(function(l){return l.kickoff}).filter(Boolean);if(ks.length<legs.length)return true;return Math.min.apply(null,ks)<=Date.now()}
function codeLine(p){var legs=pickLegs(p);var first=legs.length?Math.min.apply(null,legs.map(function(l){return l.kickoff||Infinity})):null;var exp=pickExpired(p);
 var _t=targetsFor(p);
 return '<div class="ovh-code"><span><b>'+(_t.length>1?"Targets "+esc(_t.join("/")):"Target "+esc(p.target))+' \u00b7 actual '+fmtOdds(p.combined)+' odds</b>'+(_t.length>1?" \u00b7 one slip covers "+esc(_t.join("/"))+" targets"+(p.combined<Math.max.apply(null,_t)*0.92?", undershoot":"")+", shown once":"")+' \u00b7 '+(p.legs||[]).length+' games · est. '+pct(estChance(p))+' chance'+(exp?' · <b>expired for new stakes — do not copy</b>':first?' · first game '+esc(kickLabel(first)):'')+'</span><b class="ovh-mono">'+esc(p.code)+'</b></div>'}
/* One code = one entry (owner 2026-12-26): shared code listed once. */
function collapseByCode(arr){var seen={},out=[];(arr||[]).forEach(function(p){if(!p)return;var k=p.code||("__nocode"+out.length);if(seen[k]){if(p.target!=null&&seen[k].targets.indexOf(p.target)<0)seen[k].targets.push(p.target)}else{var e={p:p,targets:p.target!=null?[p.target]:[]};seen[k]=e;out.push(e)}});out.forEach(function(e){e.targets.sort(function(a,b){return a-b})});return out}
function targetsFor(p){var t=[];ladder().forEach(function(x){if(x.code===p.code&&x.target!=null&&t.indexOf(x.target)<0)t.push(x.target)});return t.sort(function(a,b){return a-b})}
function findPick(target){var L=ladder();for(var i=0;i<L.length;i++)if(Number(L[i].target)===Number(target))return L[i];return null}
function watLabel(ms){try{return new Intl.DateTimeFormat("en-GB",{weekday:"short",day:"numeric",month:"short",year:"numeric",timeZone:"Africa/Lagos"}).format(new Date(ms)).replace(/,/g,"")}catch(e){return ""}}
function kickLabel(ms){try{return new Intl.DateTimeFormat("en-GB",{weekday:"short",day:"numeric",month:"short",hour:"numeric",minute:"2-digit",hour12:true,timeZone:"Africa/Lagos"}).format(new Date(ms)).replace(/,/g,"")+" WAT"}catch(e){return ""}}
function backing(x){var sel=String(x.sel||"");
 if(sel==="Home")return x.home+" to win";
 if(sel==="Away")return x.away+" to win";
 if(sel==="Home or Draw")return x.home+" to win or draw";
 if(sel==="Draw or Away")return x.away+" to win or draw";
 if(sel==="Home or Away")return x.home+" or "+x.away+" to win (no draw)";
 return (x.market?x.market+": ":"")+sel}
function safestToday(){var now=Date.now(),d=ladderDate();
 return pool().filter(function(x){return x.kickoff&&x.kickoff>now&&watLabel(x.kickoff)===d})
  .sort(function(a,b){return a.odds-b.odds}).slice(0,3)}

var lastSlip=null;
function legP(l){if(l.p_final>0&&l.p_final<1)return l.p_final;if(l.est>0&&l.est<1)return l.est;return Math.min(.99,1/(l.odds*1.05))}
function combOf(legs){return legs.reduce(function(a,l){return a*l.odds},1)}
function comb(legs){return legs.reduce(function(a,l){return a*l.odds},1)}
function estP(legs){return legs.reduce(function(a,l){return a*legP(l)},1)}
function pickLegs(pick){
 if(!pick)return[];
 var P=pool(),byId={};P.forEach(function(x){byId[x.eventId]=x});
 return (pick.legs||[]).map(function(x){return (x&&typeof x==="object")?x:byId[x]}).filter(function(x){return x&&x.odds>1})}
function setContext(pick){
 var legs=pickLegs(pick);
 lastSlip=legs.length?{target:pick.target,code:pick.code,legs:legs.slice()}:null;
 return lastSlip}
function followActs(){
 return lastSlip&&lastSlip.legs.length>=2?[act("Remove riskiest leg","ask","remove riskiest leg"),act("Make it ~2 odds","ask","make it 2 odds")]:[]}
function slipLines(legs){
 return legs.map(function(l){return '<div class="ovh-code"><span><b>'+esc(l.home)+" vs "+esc(l.away)+"</b><br>"+esc(backing(l))+'</span><b>'+esc(l.odds)+"</b></div>"}).join("")}
function slipCopyText(title,legs){
 return title+"\n"+legs.map(function(l){return l.home+" vs "+l.away+" — "+backing(l)+" @ "+l.odds}).join("\n")
  +"\nCombined odds "+comb(legs).toFixed(2)+", estimated chance "+pct(estP(legs))+". Research, not a guarantee. 18+."}
function removeRiskiestAnswer(){
 if(!lastSlip||lastSlip.legs.length<2)
  return {html:"<p>I do not have a slip in this chat yet, so there is nothing to cut. Paste a booking code here and I will check it, or ask for the least-risk pick first — I will not push you to a bigger, riskier slip.</p>"+acts([act("Show least-risk pick","ask","least-risk pick"),act("Open Slip Doctor","go","doctor")])};
 var legs=lastSlip.legs.slice();
 var wi=legs.reduce(function(best,l,i){return legP(l)<legP(legs[best])?i:best},0),w=legs[wi];
 legs.splice(wi,1);lastSlip={target:lastSlip.target,code:null,legs:legs};
 var h="<p>Removed the riskiest leg: <b>"+esc(w.home)+" vs "+esc(w.away)+"</b> — "+esc(backing(w))+" @ "+esc(w.odds)+" (est. "+Math.round(legP(w)*100)+"%).</p>"
  +"<p>New slip: <b>"+legs.length+" legs · "+comb(legs).toFixed(2)+" odds · estimated chance "+pct(estP(legs))+"</b> (break-even "+pct(1/comb(legs))+"). Still not sure.</p>"
  +slipLines(legs)
  +"<p>This changed slip has no booking code yet — copy it into Slip Doctor or Builder to generate a real code. I will not invent one.</p>";
 return {html:h+acts([act("Copy changed slip","copy",slipCopyText("OddsVault slip — riskiest leg removed",legs)),
  act("Make it ~2 odds","ask","make it 2 odds"),act("Open Slip Doctor","go","doctor")])}}
function makeTwoAnswer(){
 if(!lastSlip||!lastSlip.legs.length)
  var _p2=findPick(2);if(_p2){setContext(_p2);return pickAnswer(2)}return {html:"<p>I do not have a slip in this chat yet. Paste a booking code here and I will check it live, then cut its strongest legs to about 2 odds — or use Builder/Doctor safest cut. I will not start you on a bigger slip just to cut it down.</p>"+acts([act("Show least-risk pick","ask","least-risk pick"),act("Open Builder","go","builder"),act("Open Slip Doctor","go","doctor")])};
 var all=lastSlip.legs.filter(function(l){return l.odds>1});
 var live=all.filter(function(l){return !l.kickoff||l.kickoff>Date.now()});
 if(!live.length)
  return {html:"<p>Every leg on this slip has already started, so no honest ~2-odds version can be made for a new stake. Nothing was invented.</p>"+acts([act("Open Picks","go","picks"),act("Open Builder","go","builder")])};
 var origComb=comb(live);
 if(origComb>=1.7&&origComb<=2.3){
  return {html:"<p>This slip is already about 2 odds: <b>"+live.length+" legs · "+origComb.toFixed(2)+" actual odds · estimated chance "+pct(estP(live))+"</b> (break-even "+pct(1/origComb)+"). Least risk still means no proven edge.</p>"+slipLines(live)
   +acts([act("Copy ~2 odds slip","copy",slipCopyText("OddsVault ~2 odds slip",live)),act("Remove riskiest leg","ask","remove riskiest leg"),act("Open Picks","go","picks")])}}
 /* Choose subset (one per match) maximising estimated chance with combined
    closest to 2.00, preferring 1.70-2.30. Never call 1.21 "about 2". */
 var sorted=live.slice().sort(function(a,b){return legP(b)-legP(a)}),best=null;
 function consider(out){if(!out.length)return;var c=comb(out);if(c>2.3)return;
  var inBand=(c>=1.7&&c<=2.3)?0:1;
  /* highest estimated chance first inside band; closeness to 2.00 only tie-break */
  var score=inBand*10-Math.log(Math.max(1e-9,estP(out)))+Math.abs(Math.log(c/2))*0.02+out.length*0.001;
  if(!best||score<best.score)best={legs:out.slice(),comb:c,score:score}}
 /* exhaustive subsets (one per match) up to 20 legs; beam beyond */
 var pool=[],seenEv={};sorted.forEach(function(l){var k=String(l.eventId||l.home+"|"+l.away);if(!seenEv[k]){seenEv[k]=1;pool.push(l)}});
 if(pool.length<=20){var total=1<<pool.length;for(var mask=1;mask<total;mask++){var out=[],c=1;for(var i=0;i<pool.length;i++)if(mask>>i&1){out.push(pool[i]);c*=pool[i].odds;if(c>2.3)break}if(c<=2.3)consider(out)}}
 else{var states=[[]];pool.forEach(function(l){var next=states.slice();states.forEach(function(st){var o=st.concat([l]);if(comb(o)<=2.3)next.push(o)});next.sort(function(a,b){return estP(b)-estP(a)});states=next.slice(0,400)});states.forEach(consider)}
 if(!best||best.comb<1.5)
  return {html:"<p>No honest ~2-odds version can be made from these legs — the strongest cut only reaches "+(best?best.comb.toFixed(2):"under 1.50")+" odds, and I will not call that \u201cabout 2\u201d. Paste the code in Code Converter or Doctor for the 5/20/50/60 least-risk cuts instead.</p>"+acts([act("Open Code Converter","go","convert"),act("Open Slip Doctor","go","doctor")])};
 var out=best.legs,removed=live.filter(function(x){return out.indexOf(x)<0});
 lastSlip={target:2,code:null,legs:out.slice()};
 var under=best.comb<1.7;
 var h="<p>"+(under?"Undershoot, honestly: strongest cut is <b>"+best.comb.toFixed(2)+" actual odds</b>, below the 1.70-2.30 about-2 band — I will not pretend it is 2.00. ":"Made it about 2 odds: ")+"<b>"+out.length+" legs · "+best.comb.toFixed(2)+" actual odds · estimated chance "+pct(estP(out))+"</b> (break-even "+pct(1/best.comb)+"). Removed "+removed.length+" weaker/started leg(s)"+(removed.length?": "+removed.slice(0,3).map(function(l){return esc(l.home)+" vs "+esc(l.away)}).join("; "):"")+".</p>"
  +slipLines(out)
  +"<p>No booking code yet for this changed slip — tap Generate in Slip Doctor or Code Converter for a real code. Never a fake code.</p>";
 return {html:h+acts([act("Copy ~2 odds slip","copy",slipCopyText("OddsVault ~2 odds cut",out)),
  act("Remove riskiest leg","ask","remove riskiest leg"),act("Open Code Converter","go","convert"),act("Open Slip Doctor","go","doctor")])}}
function allCodesAnswer(){var L=ladder();
 if(!L.length)return {html:"<p>Today's codes are not loaded yet. Pull down to refresh, or check Picks in a moment.</p>"+acts([act("Open Picks","go","picks")])};
 var h="<p>Here are today's published codes for <b>"+esc(ladderDate())+"</b>. Least risk first: <b>1.5 and 2 odds</b> have the highest chance, still below break-even with no proven edge. 30, 50 and 100 odds are high-risk lottery slips.</p>";
 h+=collapseByCode(L).map(function(e){var p=e.p;return codeLine(p)+(isLocked(p)?'<p><b>LOCKED NO BET — do not stake this size.</b> It failed our quality bar and stays locked all day; the code is shown for honest scoring only and copy is disabled.</p>':'')+'<p>SportyBet code: <b class="ovh-mono">'+esc(p.code)+'</b>'+(p.mscode?' · MSport code: <b class="ovh-mono">'+esc(p.mscode)+'</b>':' · MSport: no real code for this slip — copy-slip there, never a fake code')+' · Paripesa/22Bet: real code only where every leg matches in Converter, otherwise copy-slip.</p>'}).join("");
 h+="<p>Chance checked "+esc(ladderDate())+" WAT — same estimate on Picks, Record and chat.</p>";
 h+="<p>Copy buttons are only shown for codes whose first game has not kicked off. Expired codes are labelled and cannot be copied here. Odds can move after a code is made, so check the price before you stake.</p>";
 var _acts=[];collapseByCode(L).forEach(function(e){var p=e.p;if(pickExpired(p)||isLocked(p))return;_acts.push(act("Copy SportyBet "+e.targets.join("/")+" code","copy",p.code));if(p.mscode)_acts.push(act("Copy MSport "+e.targets.join("/")+" code","copy",p.mscode))});h+=acts(_acts.concat([act("Open Picks","go","picks"),act("Open Code Converter","go","convert")]));
 return {html:h}}
function riskAnswer(target){var p=findPick(target);
 var comb=p?(p.combined||target):target,est=p?estChance(p):(1/target)/Math.pow(1.05,8);
 var label=target>=30?"No — "+target+" odds is a high-risk lottery slip, not safe and not recommended for protecting money.":
  target>10?"No — "+target+" odds is high risk, not safe.":
  target>5?"No — "+target+" odds is medium risk, not safe.":
  target>2?"Lower risk than the big sizes, but still not safe — no proven edge.":
  "Least-risk size we publish, but still not safe or guaranteed — no proven edge.";
 var h="<p><b>"+esc(label)+"</b></p><p>Today's "+esc(target)+" odds pick"+(p?" (actual "+esc(comb)+" combined, "+(p.legs||[]).length+" legs, code <b class=\"ovh-mono\">"+esc(p.code)+"</b>)":"")+" has an estimated chance of <b>"+pct(est)+"</b> and needs <b>"+pct(1/comb)+"</b> to break even. It is expected to cut far more often than it lands. Want higher chance? Take 1.5 or 2 odds, stake tiny, or skip.</p>";
 return {html:h+acts([act("Show least-risk pick","ask","least-risk pick"),act("Open Picks","go","picks")])}}
function pickAnswer(target){var p=findPick(target);
 if(!p)return allCodesAnswer();setContext(p);
 var risk=target>=30?" This is a high-risk lottery slip — it cuts far more often than it lands.":target<=2?" This is one of our least-risk sizes — still no proven edge.":"";
 var h="<p>Today's <b>"+esc(p.target)+" odds</b> pick ("+esc(ladderDate())+"):"+risk+"</p>"+codeLine(p);
 if(p.note)h+="<p>"+esc(p.note)+"</p>";
 if(p.mscode)h+="<p>MSport code: <b class=\"ovh-mono\">"+esc(p.mscode)+"</b></p>";
 if(isLocked(p))h+="<p><b>LOCKED NO BET — do not stake this size; copy is disabled.</b> It stays locked for the whole day.</p>";else if(pickExpired(p))h+="<p><b>This code is expired for new stakes, so copy is disabled.</b> Open Picks for a live size or rebuild in Builder.</p>";
 h+=acts(((pickExpired(p)||isLocked(p))?[]:[act("Copy SportyBet code "+p.code,"copy",p.code)].concat(p.mscode?[act("Copy MSport code","copy",p.mscode)]:[])).concat(followActs()).concat([act("Open Picks","go","picks")]));
 return {html:h}}
function safestAnswer(){var top=safestToday();var p15=findPick(1.5),p2=findPick(2);var main=p15||p2;if(main)setContext(main);
 if(!main)return {html:"<p>Today's least-risk slips are not loaded in chat yet. Open Picks — if they show there, pull-refresh once so chat gets the same data.</p>"+acts([act("Open Picks","go","picks")])};
 var legs=pickLegs(main),comb=main.combined||combOf(legs),est=legs.length?estP(legs):estChance(main);
 var h=(isLocked(main)?"<p><b>LOCKED NO BET:</b> today's least-risk size failed our quality bar, so it stays locked all day — do not stake it; copy is disabled. It is shown for honest scoring only.</p>":"")+"<p>Least-risk ready-made slip today ("+esc(ladderDate())+"): <b>target "+esc(main.target)+" odds · actual "+fmtOdds(comb)+" combined · "+legs.length+" legs · estimated chance "+pct(est)+"</b> (break-even "+pct(1/comb)+"). SportyBet code <b class=\"ovh-mono\">"+esc(main.code)+"</b>"+(main.mscode?" · MSport <b class=\"ovh-mono\">"+esc(main.mscode)+"</b>":"")+". Least risk does not mean sure or good value — still below break-even, no proven edge.</p>"+slipLines(legs);
 if(p2&&main!==p2)h+="<p>Next size up: <b>2 odds</b> actual "+esc(p2.combined)+" · code <b class=\"ovh-mono\">"+esc(p2.code)+"</b> · est. "+pct(estChance(p2))+" chance (break-even "+pct(1/(p2.combined||2))+"). Higher odds, lower chance.</p>";
 if(top.length){h+="<p>Strongest single games still to play today:</p>"+top.map(function(x){
   return '<div class="ovh-code"><span><b>'+esc(x.home)+" vs "+esc(x.away)+"</b><br>"+esc(backing(x))+" · "+esc(kickLabel(x.kickoff))+'</span><b>'+esc(x.odds)+"</b></div>"}).join("")}
 if(pickExpired(main))h+="<p><b>This least-risk code is expired for new stakes, so copy is disabled.</b></p>";
 h+=acts(((pickExpired(main)||isLocked(main))?[]:[act("Copy SportyBet code "+main.code,"copy",main.code)]).concat([act("Open Least-risk picks","go","bankers"),act("Open Picks","go","picks")]));
 return {html:h}}
function yesterdayAnswer(){
 return {html:"<p>The full Track Record is private (admin only). Today's codes are on Picks, with estimated chance and break-even on every slip.</p>"+acts([act("Open Picks","go","picks")])}}
function teamAnswer(q){var P=pool(),best=null;
 for(var i=0;i<P.length;i++){var x=P[i];
  [x.home,x.away].forEach(function(t){if(t&&t.length>3&&q.indexOf(t.toLowerCase())>=0)best=x})}
 if(!best)return null;
 var h="<p><b>"+esc(best.home)+" vs "+esc(best.away)+"</b> ("+esc(best.league)+", "+esc(kickLabel(best.kickoff))+")</p>"+
  "<p>Our published backing: <b>"+esc(backing(best))+"</b> at "+esc(best.odds)+".</p>"+
  (best.reason?"<p>Why: "+esc(best.reason)+"</p>":"")+
  "<p>That is research, not a guarantee. Check team news and the current price in your bookie.</p>";
 h+=acts([act("Open Matches","go","matches"),act("Open Least-risk picks","go","bankers")]);
 return {html:h}}
function moderatorRulesAnswer(){
 return {html:"<p><b>OddsVault rules, kept by the moderator:</b></p>"+
 "<p>1. Nothing here is sure or guaranteed — every slip shows its estimated chance and break-even.<br>"+
 "2. No selling “fixed”, “sure” or VIP games, and no scam links. Anyone promising that is not OddsVault.<br>"+
 "3. Never share your password, OTP or bank details — OddsVault will never ask for them.<br>"+
 "4. 18+ only. Stake only what you can afford to lose; never chase a cut slip.<br>"+
 "5. Real codes only for SportyBet, MSport, Paripesa and 22Bet; copy-slip elsewhere, never a fake code.</p>"+
 acts([act("Today's codes","ask","today's codes"),act("Report a problem","ask","report a problem"),act("Open Guide","go","guide")])}}
function reportAnswer(){
 var tpl="OddsVault problem report\nDate: "+ladderDate()+"\nSection: (Home/Picks/Builder/Converter/Record…)\nWhat happened: \nCode involved (if any): \nPhone/browser: ";
 return {html:"<p>Tell me what broke and I will format a clean report you can copy and send to the owner. Include the section, what you tapped, and any booking code involved — <b>never</b> your password, OTP or bank details.</p>"+
 "<p>Tap below to copy the report template, fill it in, and send it through the owner's usual channel. Serious site problems are also picked up by the background moderator checks.</p>"+
 acts([act("Copy report template","copy",tpl),act("Today's codes","ask","today's codes")])}}
function answer(raw){
 var rawStr=String(raw||"").trim(),q=rawStr.toLowerCase();
 if(!q)return {html:"<p>Ask me about today's codes, the least-risk pick, yesterday's results, Builder, Slip Doctor, bookies or notifications.</p>"};
 /* --- Moderator enforcement first (before code/team/record intents) --- */
 if(/lost everything|lost all( my| the)? money|chasing|chase (my|the) loss|borrow.*(bet|stake|gamble)|(can'?t|cannot|can not) stop (betting|gambling)?|addicted|gambling problem/.test(q))
  return {html:"<p><b>Stop and skip betting today.</b> Chasing losses and borrowing to bet only make the hole deeper — no slip here can win it back, and anyone promising that is lying. Put the money you still have somewhere safe, tell someone you trust, and take a real break. If gambling feels out of control, please talk to a trusted person or a local support line in your country. OddsVault will still be here; your money and peace come first. 18+.</p>"+acts([act("Site rules","ask","site rules")])};
 if(/\bpassword\b|\botp\b|\bpin\b|one[- ]time code|bank details|card number/.test(q))
  return {html:"<p><b>Stop — never share that.</b> OddsVault and its moderator will never ask for your password, OTP, PIN or bank details, in chat or anywhere else. Anyone asking is trying to scam you. Close that chat and change your password if you already sent it.</p>"+acts([act("Site rules","ask","site rules")])};
 if(/\bvip\b|guarantee|100%|certain win|sure (odds|game|win|pick|bet|thing)/.test(q))
  return {html:"<p>No — there are no VIP, guaranteed, 100% or certain-win picks here or anywhere honest. Anyone selling that is scamming you. OddsVault picks are free, with the honest chance and break-even shown on every slip, and even the least-risk sizes can cut.</p>"+acts([act("Show least-risk pick","ask","least-risk pick"),act("Site rules","ask","site rules")])};
 if(/fixed match|fixed game|sell.*(sure|fixed|vip)|buy.*(sure|fixed|vip)|admin.*(telegram|whatsapp)|join my (telegram|whatsapp)|dm me for/.test(q))
  return {html:"<p>That is not allowed here. OddsVault does not sell fixed, sure or VIP games, and nobody can honestly guarantee a result. Sellers of “fixed” games take money and disappear. Our picks are free, with honest chances shown — start with the least-risk 1.5 or 2 odds.</p>"+acts([act("Show least-risk pick","ask","least-risk pick"),act("Site rules","ask","site rules")])};
 if((rawStr.match(/https?:\/\//g)||[]).length>=2||/(telegram\.me|wa\.me|bit\.ly)/.test(q))
  return {html:"<p>I cannot open or promote outside links in chat — that is how scam “sure game” sellers recruit. Everything official is on this site: today's codes, Converter and Doctor.</p>"+acts([act("Today's codes","ask","today's codes"),act("Open Code Converter","go","convert")])};
 if(/\b(i am|i'm|im|age)\s*(1[0-7]|[0-9])\b/.test(q)||/under ?18|not yet 18/.test(q))
  return {html:"<p>OddsVault is <b>18+ only</b>. If you are under 18, please do not bet or use booking codes here. Come back when you are of legal age — the record and guide will still be here.</p>"};
 if(/fuck|bastard|idiot|stupid (site|bot)|scam site|thief|fraud/.test(q))
  return {html:"<p>I hear you are frustrated. I will keep it straight with you: chances are never inflated, and no slip is sure. Tell me the exact problem — a dead code, a wrong result, a broken page — and I will help you check it or format a report for the owner.</p>"+acts([act("Report a problem","ask","report a problem"),act("Open Published slips","go","record")])};
 if(/site rules|the rules|moderator|who are you|are you (a )?(human|ai|robot|bot)/.test(q))
  return {html:"<p>I am the <b>OddsVault moderator</b> — a rules-based chat agent built into this site, not a human. I answer from today's published picks and record, guide you to the right section, check pasted codes, and enforce the site rules. A background moderator also watches the site's health, codes and record and alerts the owner when something breaks.</p>"+moderatorRulesAnswer().html};
 if(/report (a )?(problem|issue|bug)|something (is )?broken|page (is )?not working|site (is )?down|error on/.test(q))
  return reportAnswer();
 var shareMatch=rawStr.match(/shareCode=([A-Za-z0-9]{5,8})/i);
 var bareCode=/^[A-Za-z0-9]{5,8}$/.test(rawStr)&&/[A-Za-z]/.test(rawStr)&&/[0-9]/.test(rawStr)?rawStr.toUpperCase():null;
 var codeMatch=shareMatch?[shareMatch[0],shareMatch[1].toUpperCase()]:(bareCode?[bareCode,bareCode]:rawStr.match(/\b([A-Z0-9]{5,8})\b/));
 if(codeMatch&&(bareCode||shareMatch||/(code|check|convert|cut|load|paste|sportybet|msport|paripesa|22bet)/.test(q))&&!/\b(1\.5|2|5|10|20|30|50|100)\b/.test(q)){
  var pasted=codeMatch[1].toUpperCase();
  return {codeCheck:pasted,html:"<p>Got code <b class=\"ovh-mono\">"+esc(pasted)+"</b>. Checking it live now — reading the real legs, not guessing. If the first game has kicked off, the code may already be dead.</p>"+
   acts([act("Copy code "+pasted,"copy",pasted),act("Open Code Converter","go","convert"),act("Open Slip Doctor","go","doctor")])}}
 if(/^(hi|hello|hey|good (morning|afternoon|evening))\b/.test(q))
  return {html:"<p>Hello, I am the OddsVault moderator. I can show today's codes, the least-risk pick, yesterday's results, check a pasted code, and help with Builder, Slip Doctor, bookies and notifications. What do you need?</p>"};
 if(/thank/.test(q))return {html:"<p>You are welcome. Bet small, check the price before you stake, and never chase a cut slip.</p>"};
 if(/least[- ]risk today|today'?s least[- ]risk|least[- ]risk pick|safest pick/.test(q))return safestAnswer();
 if(/make (2|two) odds/.test(q)&&/(all|every).*bookie|bookie codes/.test(q)){var _mt=makeTwoAnswer();var _ac=allCodesAnswer();return {html:_mt.html+"<p><b>All bookie codes today (labelled):</b></p>"+_ac.html}}
 if(/remove (the )?riskiest|drop (the )?weakest/.test(q))return removeRiskiestAnswer();
 if(/make (it )?(about |around )?2 odds|cut (it )?to 2|reduce.*2 odds/.test(q))return makeTwoAnswer();
 var m=q.match(/\b(1\.5|2|5|10|20|30|50|100)\s*(odds|odd|code|pick|slip)\b/)||q.match(/\bcode\s*(for\s*)?(1\.5|2|5|10|20|30|50|100)\b/);
 if(m&&/(safe|risk|recommend|worth|good idea|should i)/.test(q))return riskAnswer(Number(m[1]||m[2]));
 if(m)return pickAnswer(Number(m[1]||m[2]));
 if(/\b(all|today'?s|todays|give me|show me|list).*(code|pick|slip)/.test(q)||/^(codes|picks)$/.test(q))return allCodesAnswer();
 if(/safest|banker|strongest|best pick|sure/.test(q)){
   if(/sure|guarantee|100%|certain/.test(q)&&!/safest/.test(q))
    return {html:"<p>No slip here is sure or guaranteed — anyone who promises that is selling you a story. Our least-risk sizes are 1.5 and 2 odds, and even those can cut. I can show you the least-risk pick and its honest chance.</p>"+acts([act("Show least-risk pick","ask","least-risk pick"),act("Open Least-risk picks","go","bankers")])};
   return safestAnswer()}
 if(/yesterday|record|result|won|lost|hit rate|settled/.test(q))return yesterdayAnswer();
 var team=teamAnswer(q);if(team)return team;
 if(/builder|build|make my own|create.*slip|target odds/.test(q))
  return {html:"<p><b>Builder</b> makes a slip at the odds size you choose. It mixes different markets — double chance, goals, team goals, handicaps and more — and picks the safest market in each game, so the slip has the highest true chance we can build at that size. Fewer, stronger legs beat many tiny ones.</p><p>Honest warning: a big target like 100 odds is still a lottery slip, however carefully it is built.</p>"+acts([act("Open Builder","go","builder")])};
 if(/convert|conversion|change.*code|code.*(sportybet|msport|paripesa|22bet)|safest cut/.test(q))
  return {html:"<p><b>Code Converter</b> takes a SportyBet or MSport booking code, reads its real legs, and mints the same slip on SportyBet, MSport, Paripesa and 22Bet where every leg matches — real codes only, copy-slip where a bookie cannot match. It also cuts the least-risk about 5, 20, 50 and 60 odds versions from the same slip, with honest chances.</p>"+acts([act("Open Code Converter","go","convert")])};
 if(/doctor|check my slip|audit|weak/.test(q))
  return {html:"<p><b>Slip Doctor</b> checks a slip before you stake. Paste a booking code or add the legs, and it shows the true chance, the weakest legs most likely to cut it, and safer swaps.</p>"+acts([act("Open Slip Doctor","go","doctor")])};
 if(/bookie|sportybet|msport|paripesa|22bet|bet9ja|1xbet|betking|copy slip/.test(q)){
  var B=bookies(),real=B.filter(function(b){return b.mode!=="copy"}).map(function(b){return b.name});
  var copy=B.filter(function(b){return b.mode==="copy"}).map(function(b){return b.name});
  var h="<p>Real booking codes: <b>"+esc(real.join(", ")||"SportyBet, MSport, Paripesa, 22Bet")+"</b>. Copy the code, load it in that bookie, check the odds have not moved, then stake.</p>";
  if(copy.length)h+="<p>For "+esc(copy.join(", "))+" we cannot mint a real code yet, so every slip gives a one-tap <b>Copy slip</b> with the games to add — never a fake code.</p>";
  h+="<p>Set <b>My bookie</b> at the top of the page and slips switch to your bookie automatically.</p>";
  return {html:h+acts([act("Open Picks","go","picks")])}}
 if(/notif|notify|alerts/.test(q))
  return {html:"<p>Notifications send <b>picks ready, goal and slip-won</b> alerts.</p><p>Tap <b>Turn on notifications</b> in the Phone notifications card on Home, just under the quick actions (also at the bottom of My Slips). On iPhone, first add OddsVault to your Home Screen, open it from the new icon, then tap Turn on notifications.</p>"+acts([act("Open Home","go","home"),act("Open Guide","go","guide")])};
 if(/live|score/.test(q))
  return {html:"<p><b>Live scores</b> shows scores and minutes, and marks your slip legs green or red as games play.</p>"+acts([act("Open Live scores","go","live")])};
 if(/match|fixture|game.*today|all markets/.test(q))
  return {html:"<p><b>Matches</b> lists games by day and league, with all markets per game and our safest backing where one passes the bar. Games with no safe pick are skipped, not forced.</p>"+acts([act("Open Matches","go","matches")])};
 if(/my slip|saved|save/.test(q))
  return {html:"<p><b>My Slips</b> saves slips on this device and tracks each leg as games play.</p>"+acts([act("Open My Slips","go","myslips")])};
 if(/tool|calculat|kelly|margin|value|return/.test(q))
  return {html:"<p><b>Tools</b> has plain calculators: chance, break-even, margin, value, returns and rollover. They pre-fill from today's picks, so you mostly tap, not type.</p>"+acts([act("Open Tools","go","tools")])};
 if(/rollover/.test(q))
  return {html:"<p>OddsVault does not publish a rollover ticket. <b>Tools</b> has a generic rollover <b>calculator</b> only: it shows what happens if the same odds won every day — and how one losing day ends the whole run. It is maths, not a tip. Never chase a cut slip with a bigger stake.</p>"+acts([act("Open Tools","go","tools"),act("Show least-risk pick","ask","least-risk pick")])};
 if(/market|double chance|btts|over|under|handicap/.test(q))
  return {html:"<p>Each slip mixes different markets to stay safe: double chance covers the draw, goals and team-goals lines avoid picking a winner, handicaps and alt lines soften a favourite. We scan the markets in each game and take the safest one that still adds real odds. Corners, cards, correct score and first scorer are never predicted here — too volatile.</p>"+acts([act("Open Builder","go","builder"),act("Open Matches","go","matches")])};
 if(/chance|why.*low|probability|break even/.test(q))
  return {html:"<p>The chance we show is honest maths: every leg must enter, so chances multiply down fast. A 100-odds slip is around a 1-in-100 shot at best, however safe each game looks. That is why 1.5 and 2 odds are the recommended sizes, and why each slip shows the chance it needs to break even.</p>"+acts([act("Show today's codes","ask","today's codes"),act("Open Tools","go","tools")])};
 if(/stake|how much|amount|deposit|withdraw/.test(q))
  return {html:"<p>Your stake is your own decision — OddsVault never tells you an amount and never handles deposits or withdrawals. Stake only what you can afford to lose, keep big-odds slips tiny or skip them, and never chase a loss. 18+.</p>"+acts([act("Open Guide","go","guide")])};
 if(/how|guide|help|start|new here|confus/.test(q))
  return {html:"<p>Start simple: open <b>Picks</b>, choose 1.5 or 2 odds, copy the code into your bookie, check the price, stake small. The Guide explains every section in plain English.</p>"+acts([act("Open Guide","go","guide"),act("Open Picks","go","picks")])};
 return {html:"<p>I did not catch that. I can answer about today's codes (try “10 odds code”), the least-risk pick, a team in today's games, yesterday's results, Builder, Slip Doctor, bookies, notifications and tools.</p>"+acts([act("Today's codes","ask","today's codes"),act("Safest pick","ask","least-risk pick"),act("Yesterday's results","ask","yesterday results")])};
}
/* ---------- UI ---------- */
var QUICK=["Today's codes","Least-risk today","Convert a code","Check my slip","Build my slip","Check record","What does BTTS mean?","Is 100 odds safe?"];
var QUICK_BY_SECTION={picks:["Today's codes","Least-risk today","Is 100 odds safe?","Check record"],builder:["Build my slip","What is an accumulator?","Least-risk today","Check my slip"],convert:["Convert a code","Check my slip","Today's codes","Which bookies have real codes?"],doctor:["Check my slip","Remove riskiest leg","Make it 2 odds","Convert a code"],matches:["Today's fixtures","What does BTTS mean?","Double chance meaning","Least-risk today"],live:["Live scores now","Today's fixtures","Check record","Today's codes"],record:["Yesterday's results","Can I trust these predictions?","Today's codes","Least-risk today"],tools:["What do decimal odds mean?","Break-even meaning","Kelly meaning","Today's codes"]};
function quickForSection(){try{var h=(location.hash||"").replace("#","");return QUICK_BY_SECTION[h]||QUICK}catch(e){return QUICK}}
var CSS=
"html{scroll-padding-bottom:calc(144px + env(safe-area-inset-bottom))}"+
"#ovh-fab{position:fixed;right:max(12px,env(safe-area-inset-right));bottom:calc(80px + env(safe-area-inset-bottom));z-index:80;display:flex;align-items:center;justify-content:center;gap:7px;width:48px;height:48px;min-width:48px;min-height:48px;padding:0;border:2px solid #0a0f1f;border-radius:12px;background:#c8f73c;color:#0a0f1f;font:inherit;font-weight:700;font-size:13px;box-shadow:none;cursor:pointer}"+
"#ovh-fab:focus-visible{outline:3px solid var(--amber,#f0b35e);outline-offset:2px}"+
"#ovh-fab svg{width:20px;height:20px;flex:none;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}"+
"#ovh-panel{border-top:4px solid #c8f73c;box-shadow:0 10px 28px rgba(22,42,158,.38);position:fixed;left:auto;right:max(12px,env(safe-area-inset-right));bottom:calc(68px + env(safe-area-inset-bottom));z-index:81;width:min(400px,calc(100vw - 16px));max-height:min(560px,calc(100dvh - 84px - env(safe-area-inset-bottom)));display:flex;flex-direction:column;background:var(--surface,#101827);color:var(--text,#f7fafd);border:1px solid var(--border,#22304d);border-radius:18px;overflow:hidden}"+
"#ovh-panel[hidden]{display:none}"+
".ovh-head{display:flex;align-items:center;gap:10px;padding:14px 16px;background:#162a9e;color:#fff;border-bottom:3px solid #c8f73c}.ovh-head span{color:#dbe4ff!important}"+
".ovh-head b{flex:1;font-size:16px}.ovh-head span{display:block;font-size:12px;font-weight:400;color:var(--dim,#b9c8e2)}"+
"#ovh-close,#ovh-clear{min-width:44px;min-height:44px;border:0;border-radius:12px;background:#c8f73c;color:#0a0f1f;font-weight:800;box-shadow:0 2px 0 #0d1c6e;font:inherit;font-size:18px;cursor:pointer}"+
"#ovh-clear{font-size:13px;font-weight:700;padding:0 10px}"+
"#ovh-msgs{flex:1;overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:10px}"+
".ovh-msg{max-width:92%;padding:10px 12px;border-radius:14px;font-size:14px;line-height:1.5;overflow-wrap:anywhere}"+
".ovh-msg p{margin:0 0 8px}.ovh-msg p:last-child{margin-bottom:0}"+
".ovh-bot{align-self:flex-start;background:var(--surface2,#16223a);border:1.5px solid color-mix(in srgb,#2340e8 35%,var(--border,#22304d));border-left:4px solid #2340e8;border-radius:14px}"+
".ovh-user{align-self:flex-end;background:#2340e8;color:#fff;font-weight:600;border-radius:14px;box-shadow:0 3px 0 #162a9e}"+
".ovh-code{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:8px 0;border-top:1px solid var(--border,#22304d);flex-wrap:wrap}.ovh-code>span{flex:1 1 180px;min-width:0;overflow-wrap:anywhere}.ovh-code>b{flex:none;white-space:nowrap}"+
".ovh-mono{font-family:ui-monospace,Menlo,Consolas,monospace;letter-spacing:.04em;white-space:nowrap}"+
".ovh-acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}"+
".ovh-act{min-height:44px;padding:0 14px;border:0;border-radius:999px;background:#2340e8;color:#fff;font-weight:800;box-shadow:0 2px 0 #162a9e;font:inherit;font-size:13px;font-weight:700;cursor:pointer}"+
"#ovh-quick{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:10px 16px;border-top:1px solid var(--border,#22304d)}"+
".ovh-chip{min-height:44px;padding:6px 8px;border:1.5px solid color-mix(in srgb,#2340e8 40%,var(--border,#22304d));border-radius:999px;background:var(--surface2,#16223a);color:var(--text,#f7fafd);font:inherit;font-size:13px;font-weight:700;cursor:pointer;box-shadow:0 2px 0 rgba(22,42,158,.35)}"+
"#ovh-form{display:flex;gap:8px;padding:10px 16px 12px;border-top:1px solid var(--border,#22304d)}"+
"#ovh-input{flex:1;min-width:0;min-height:48px;padding:0 14px;border:1.5px solid color-mix(in srgb,#2340e8 45%,var(--border,#22304d));border-radius:999px;background:var(--surface2,#16223a);color:var(--text,#f7fafd);font:inherit;font-size:16px}"+
"#ovh-send{flex:0 0 76px;min-height:48px;border:0;border-radius:999px;background:#c8f73c;color:#0a0f1f;font:inherit;font-weight:900;cursor:pointer;box-shadow:0 3px 0 #162a9e}"+
"#ovh-input::placeholder{color:var(--dim,#b9c8e2);opacity:1}"+
".ovh-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;font-size:11px;color:var(--dim,#b9c8e2)}"+
".ovh-copy,.ovh-feedback{min-height:32px;border:1px solid var(--border,#22304d);border-radius:8px;background:transparent;color:var(--accent-text,#7fb0ff);font:inherit;font-size:12px;font-weight:700;cursor:pointer;padding:0 9px}"+
".ovh-typing{display:inline-flex;gap:4px}.ovh-typing i{width:7px;height:7px;border-radius:50%;background:var(--dim,#b9c8e2);display:block}";
function init(){
 if(typeof document==="undefined"||!document.body||document.getElementById("ovh-fab"))return;
 var style=document.createElement("style");style.textContent=CSS;document.head.appendChild(style);
 var fab=document.createElement("button");fab.id="ovh-fab";fab.type="button";
 fab.setAttribute("aria-label","Open OddsVault help chat");fab.setAttribute("aria-expanded","false");
 fab.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.4 0-2.8-.3-4-.9L3 21l1.9-5.5A8.5 8.5 0 1 1 21 11.5z" fill="#fff"/><circle cx="8" cy="11.5" r="1.4" fill="#2563eb"/><circle cx="12.5" cy="11.5" r="1.4" fill="#2563eb"/><circle cx="17" cy="11.5" r="1.4" fill="#2563eb"/></svg>';
 var panel=document.createElement("section");panel.id="ovh-panel";panel.hidden=true;
 panel.setAttribute("role","dialog");panel.setAttribute("aria-label","OddsVault Assistant chat");
 panel.innerHTML='<div class="ovh-head"><b>OddsVault Assistant<span>Knows the site, today codes and markets — 18+, nothing sure</span></b>'+
  '<button type="button" id="ovh-clear" aria-label="Clear chat">Clear</button>'+
  '<button type="button" id="ovh-close" aria-label="Close assistant chat">×</button></div>'+
  '<div id="ovh-msgs" aria-live="polite"></div>'+
  '<div id="ovh-quick">'+QUICK.map(function(q){return '<button type="button" class="ovh-chip" data-ovh-ask="'+esc(q)+'">'+esc(q)+'</button>'}).join("")+'</div>'+
  '<form id="ovh-form"><input id="ovh-input" type="text" autocomplete="off" placeholder="Ask, or paste a booking code…" aria-label="Ask OddsVault Assistant"><button type="submit" id="ovh-send">Send</button></form>';
 fab.style.visibility="hidden";document.body.appendChild(fab);document.body.appendChild(panel);
 var msgs=panel.querySelector("#ovh-msgs"),input=panel.querySelector("#ovh-input"),greeted=false,seenScroll=false;
 var MEMORY_KEY="ov-assistant-memory-v1",savedMessages=[];
 function persistMemory(){
  try{sessionStorage.setItem(MEMORY_KEY,JSON.stringify({topic:ovTopic,history:ovHistory,messages:savedMessages.slice(-12)}))}catch(e){}}
 function restoreMemory(){
  try{var raw=sessionStorage.getItem(MEMORY_KEY);if(!raw)return;
   var data=JSON.parse(raw);ovTopic=data.topic||null;ovHistory=Array.isArray(data.history)?data.history.slice(-8):[];
   savedMessages=Array.isArray(data.messages)?data.messages.slice(-12):[];
   savedMessages.forEach(function(m){var d=document.createElement("div");
    d.className="ovh-msg ovh-"+(m.who==="user"?"user":"bot");d.innerHTML=m.html||"";msgs.appendChild(d)});
   if(savedMessages.length)greeted=true;
  }catch(e){}}
 var quickEl=panel.querySelector("#ovh-quick");function hideQuick(){if(quickEl)quickEl.style.display="none"}
 function add(html,who){var d=document.createElement("div");d.className="ovh-msg ovh-"+who;d.innerHTML=html;msgs.appendChild(d);msgs.scrollTop=msgs.scrollHeight;
  if(who==="user"||who==="bot"){savedMessages.push({who:who,html:html});savedMessages=savedMessages.slice(-12);persistMemory()}
  return d}
 function updateSaved(node){if(!node)return;var all=msgs.querySelectorAll(".ovh-msg");
  savedMessages=Array.prototype.slice.call(all).slice(-12).map(function(d){
   return{who:d.classList.contains("ovh-user")?"user":"bot",html:d.innerHTML}});persistMemory()}
 function checkCodeLive(code,node){
  function done(html){node.innerHTML=html;msgs.scrollTop=msgs.scrollHeight;updateSaved(node)}
  function tryBookie(bk,next){
   fetch("/api/read-code?bookmaker="+bk+"&code="+encodeURIComponent(code))
    .then(function(r){return r.json()}).then(function(d){
     if(d&&d.ok&&d.legs&&d.legs.length){
      var legs=d.legs.filter(function(l){return l.odds>1});
      lastSlip={target:null,code:code,legs:legs.slice()};
      var weak=legs.slice().sort(function(a,b){return legP(a)-legP(b)})[0];
      var started=legs.filter(function(l){return l.kickoff&&l.kickoff<=Date.now()}).length;
      done("<p>Checked live on "+(bk==="msport"?"MSport":"SportyBet")+": code <b class=\"ovh-mono\">"+esc(code)+"</b> has <b>"+legs.length+" legs · "+comb(legs).toFixed(2)+" combined odds · estimated chance "+pct(estP(legs))+"</b> (break-even "+pct(1/comb(legs))+")."+(started?" <b>"+started+" leg(s) already started</b> — this code may no longer load for a new stake.":"")+"</p>"
       +(weak?"<p>Weakest leg: <b>"+esc(weak.home)+" vs "+esc(weak.away)+"</b> — "+esc(backing(weak))+" @ "+esc(weak.odds)+" (est. "+Math.round(legP(weak)*100)+"%).</p>":"")
       +slipLines(legs)
       +"<p>Say <b>make it 2 odds</b> or <b>remove riskiest leg</b> and I will cut this slip here. Converter makes the 5/20/50/60 cuts and other-bookie codes.</p>"
       +acts([act("Make it ~2 odds","ask","make it 2 odds"),act("Remove riskiest leg","ask","remove riskiest leg"),act("Open Code Converter","go","convert"),act("Open Slip Doctor","go","doctor")]));
     }else if(next)tryBookie(next,null);
     else done("<p>Code <b class=\"ovh-mono\">"+esc(code)+"</b> could not be read live from SportyBet or MSport — it may be dead, mistyped, or from another bookie. I will not guess its legs. Paste it in Code Converter to retry, or check it in your bookie app.</p>"
       +acts([act("Copy code "+code,"copy",code),act("Open Code Converter","go","convert"),act("Open Slip Doctor","go","doctor")]));
    }).catch(function(){if(next)tryBookie(next,null);
     else done("<p>Live code reader unreachable right now for <b class=\"ovh-mono\">"+esc(code)+"</b>. Try again shortly, or paste it in Code Converter. Nothing was guessed.</p>"
       +acts([act("Open Code Converter","go","convert")]))})}
  tryBookie("sportybet","msport")}
 var ovTopic=null,ovHistory=[];restoreMemory();
 function stamp(){try{return new Intl.DateTimeFormat("en-GB",{hour:"numeric",minute:"2-digit",hour12:true,timeZone:"Africa/Lagos"}).format(new Date())}catch(e){return ""}}
 function addMeta(node,text,intent,topic){var m=document.createElement("div");m.className="ovh-meta";
  m.innerHTML="<span>"+esc(stamp())+" WAT</span>";
  var c=document.createElement("button");c.type="button";c.className="ovh-copy";c.textContent="Copy";
  c.addEventListener("click",function(){var ct=g("copyText",null);
   if(typeof ct==="function")ct(text,"Answer copied");else if(navigator.clipboard)navigator.clipboard.writeText(text);
   c.textContent="Copied"});m.appendChild(c);
  [["Helpful","1"],["Not helpful","0"]].forEach(function(pair){
   var b=document.createElement("button");b.type="button";b.className="ovh-feedback";
   b.textContent=pair[0];b.setAttribute("data-ovh-feedback",pair[1]);
   b.setAttribute("data-ovh-intent",intent||"question");b.setAttribute("data-ovh-topic",topic||ovTopic||"");
   m.appendChild(b)});
  node.appendChild(m);updateSaved(node)}
 function renderServer(node,d){
  var html=esc(d.text||"").replace(/\n\n/g,"</p><p>").replace(/\n/g,"<br>");
  var actsHtml=(d.actions||[]).map(function(a){
   if(a.go)return act(a.label,"go",a.go);if(a.ask)return act(a.label,"ask",a.ask);return ""}).join("");
  node.innerHTML="<p>"+html+"</p>"+(actsHtml?'<div class="ovh-acts">'+actsHtml+"</div>":"");
  if(d.topic)ovTopic=d.topic;
  if(d.memory&&Array.isArray(d.memory.history))ovHistory=d.memory.history.slice(-8);
  addMeta(node,d.text||"",d.intent,d.topic);persistMemory();msgs.scrollTop=msgs.scrollHeight}
 function ask(q){try{if(window.ovTrack)ovTrack("help_ask")}catch(e){}hideQuick();add("<p>"+esc(q)+"</p>","user");
  ovHistory.push({role:"user",text:q});if(ovHistory.length>8)ovHistory=ovHistory.slice(-8);persistMemory();
  var local=answer(q);
  if(local.codeCheck){var n0=add(local.html,"bot");if(typeof fetch==="function")checkCodeLive(local.codeCheck,n0);return}
  /* Safety/moderator answers stay instant and local; everything else goes
     to the grounded server assistant (live data + synced knowledge),
     falling back to the local engine offline. */
  if(/password|otp|\bpin\b|fixed|vip|guarantee|100%|certain win|sure (odds|game|win|pick|bet)|lost everything|chasing|borrow.*bet|can'?t stop|under ?18|site rules|report a problem|remove riskiest|make it 2 odds/i.test(q)){
   var n1=add(local.html,"bot");addMeta(n1,n1.textContent,"local",ovTopic);return}
  var node=add('<span class="ovh-typing" aria-label="Assistant is typing"><i></i><i></i><i></i></span>',"bot");
  if(typeof fetch!=="function"){node.innerHTML=local.html;addMeta(node,node.textContent,"local",ovTopic);return}
  var section="";try{section=(location.hash||"").replace("#","")}catch(e){}
  fetch("/api/daily?assistant=1",{method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({message:q,context:{section:section,topic:ovTopic,history:ovHistory,memory:{topic:ovTopic,history:ovHistory}}})})
   .then(function(r){if(!r.ok)throw new Error("assistant "+r.status);return r.json()})
   .then(function(d){if(!d||!d.text)throw new Error("empty");renderServer(node,d)})
   .catch(function(){node.innerHTML=local.html+
     acts([act("Retry","ask",q)]);addMeta(node,node.textContent);msgs.scrollTop=msgs.scrollHeight})}
 function open(){try{if(window.ovTrack)ovTrack("help_open")}catch(e){}if(quickEl&&quickEl.style.display!=="none")quickEl.innerHTML=quickForSection().map(function(q){return '<button type="button" class="ovh-chip" data-ovh-ask="'+esc(q)+'>'+esc(q)+"</button>"}).join("");panel.hidden=false;fab.style.visibility="hidden";fab.setAttribute("aria-expanded","true");
  if(!greeted){greeted=true;add("<p>Hello, I am the OddsVault Assistant. Ask about today's codes, markets, Builder, Doctor or Converter — or paste a booking code and I will check it live. I remember this chat session for follow-ups; tap Clear to forget it. Nothing here is sure; I will always show the honest chance.</p>","bot")}
  input.focus()}
 function close(){panel.hidden=true;fab.style.visibility="visible";fab.setAttribute("aria-expanded","false");fab.focus()}
 fab.addEventListener("click",function(){panel.hidden?open():close()});
 var lastY=window.scrollY||0;
 /* FAB never sits over content while reading: hide on scroll down,
    show only near top or scrolling up. No idle auto-reshow. */
 window.addEventListener("scroll",function(){var y=window.scrollY||0;seenScroll=true;
  if(!panel.hidden){lastY=y;return}
  if(y<=140)fab.style.visibility="visible";
  else if(y>lastY+2)fab.style.visibility="hidden";
  else if(y<lastY-10)fab.style.visibility="visible";
  lastY=y},{passive:true});
 fab.style.visibility=(window.scrollY||0)<=140?"visible":"hidden";seenScroll=true;
 panel.querySelector("#ovh-close").addEventListener("click",close);
 panel.querySelector("#ovh-clear").addEventListener("click",function(){msgs.innerHTML="";lastSlip=null;ovTopic=null;ovHistory=[];savedMessages=[];greeted=true;
  try{sessionStorage.removeItem(MEMORY_KEY)}catch(e){}
  if(quickEl)quickEl.style.display="";
  add("<p>Chat cleared. Ask for today's codes, paste a code to check, or tap a question below.</p>","bot")});
 document.addEventListener("keydown",function(e){if(e.key==="Escape"&&!panel.hidden)close()});
 panel.addEventListener("click",function(e){
  var fb=e.target.closest("[data-ovh-feedback]");
  if(fb){var helpful=fb.getAttribute("data-ovh-feedback")==="1";
   fb.textContent=helpful?"Thanks":"Noted";fb.disabled=true;
   if(typeof fetch==="function")fetch("/api/daily?assistant=feedback",{method:"POST",
    headers:{"content-type":"application/json"},
    body:JSON.stringify({helpful:helpful,intent:fb.getAttribute("data-ovh-intent")||"question",
     topic:fb.getAttribute("data-ovh-topic")||ovTopic||null})}).catch(function(){});
   return}
  var chip=e.target.closest("[data-ovh-ask]");if(chip){ask(chip.getAttribute("data-ovh-ask"));return}
  var b=e.target.closest("[data-ovh-act]");if(!b)return;
  var kind=b.getAttribute("data-ovh-act"),val=b.getAttribute("data-ovh-val");
  if(kind==="copy"){var ct=g("copyText",null);
   if(typeof ct==="function")ct(val,"Code "+val+" copied");
   else if(navigator.clipboard)navigator.clipboard.writeText(val);
   b.textContent="Copied "+val}
  else if(kind==="go"){var goFn=g("go",null);close();if(typeof goFn==="function")goFn(val)}
  else if(kind==="ask"){ask(val)}});
 panel.querySelector("#ovh-form").addEventListener("submit",function(e){e.preventDefault();
  var v=input.value.trim();if(!v)return;input.value="";ask(v)});
}
if(typeof window!=="undefined")window.OvHelp={answer:answer,quick:QUICK};
if(typeof document!=="undefined"){
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init()}
})();
