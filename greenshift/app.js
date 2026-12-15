/* GreenShift — Level 1 engine + scene + charts. Vanilla, offline. */
(function(){
"use strict";
const D=window.PVGIS, N=D.hours;
const $=s=>document.querySelector(s);
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));

/* ---------- tariff & constants ---------- */
const CO2_G_PER_KWH=275;           // BG grid 2025 (Ember)
const PRICE_DAY=0.30, PRICE_NIGHT=0.14, PRICE_FLAT=0.24; // BGN/kWh
const EXPORT_PRICE=0.10;
const HP_MAX_THERMAL=7;             // kW, heat-pump capacity (sized for a renovated house)
const BATT_EFF=0.95;               // one-way (~90% round trip)
const EV_EFF=0.93;
const EV_RESERVE=0.20;             // keep 20% for driving
const EV_COMMUTE=12;               // kWh/day drained
const GROUND_T=10;                 // °C borehole source

/* ---------- household load shapes ---------- */
const BASE_SHAPE=[0.55,0.5,0.46,0.44,0.48,0.7,1.12,1.36,1.15,0.95,0.9,0.96,
                  1.0,0.95,0.9,0.96,1.12,1.38,1.62,1.56,1.36,1.16,0.9,0.7];
const DHW_SHAPE=[0.35,0.3,0.3,0.35,0.6,1.3,2.2,2.6,1.2,1.0,1.2,1.4,
                 1.5,1.3,1.2,1.2,1.4,2.0,2.6,2.4,1.6,1.1,0.7,0.45];
const ANNUAL_BASE=2500;            // kWh/yr appliances (excl. heat & DHW)
const ANNUAL_DHW=1100;             // kWh thermal/yr hot water

/* normalize shapes so the year sums to the annual targets */
const baseProfile=new Float64Array(N), dhwProfile=new Float64Array(N);
(function(){
  let sB=0,sD=0;
  for(let i=0;i<N;i++){const h=i%24; sB+=BASE_SHAPE[h]; sD+=DHW_SHAPE[h];}
  const kB=ANNUAL_BASE/sB, kD=ANNUAL_DHW/sD;
  for(let i=0;i<N;i++){const h=i%24; baseProfile[i]=BASE_SHAPE[h]*kB; dhwProfile[i]=DHW_SHAPE[h]*kD;}
})();

/* ---------- physics ---------- */
function flowTemp(Tout){ return clamp(35+0.55*(15-Tout),28,55); }
function cop(Tout,water,source){
  const Tflow=flowTemp(Tout);
  const Tc=(water?52:Tflow)+273.15;
  const Te=(source==='ground'? GROUND_T : Math.max(-18,Tout-3))+273.15;
  const eta=(source==='ground')?0.40:0.37;
  return Math.max(1.2, eta*Tc/(Tc-Te));
}
const H_FOR=[300,200,140,85];  // W/K by insulation level
const INS_LABEL=['лоша','средна','добра','санирана'];

/* ---------- state ---------- */
const state={ pvKwp:6, battKwh:10, evKwh:60, ins:2, tset:21, source:'ground',
              v2h:true, tou:true, hour:3996, playing:false, speed:24 };

/* ---------- one full-year simulation ---------- */
let Y=null; // result store
function simulate(){
  const p=state, H=H_FOR[p.ins];
  const pv=new Float64Array(N), load=new Float64Array(N), hpEl=new Float64Array(N),
        heatTh=new Float64Array(N), socArr=new Float64Array(N), evArr=new Float64Array(N),
        gridArr=new Float64Array(N), battFlow=new Float64Array(N), evFlow=new Float64Array(N);
  let soc=p.battKwh*0.5;     // start half full
  let evSoc=0.8;
  let pvGen=0,loadTot=0,imp=0,exp=0,bill=0,co2=0,unmet=0,unmetHrs=0,impE=0,expE=0;
  const monthlyPv=new Array(12).fill(0), monthlyHeat=new Array(12).fill(0);
  let month=0, mStartDay=0;
  const mdays=[31,29,31,30,31,30,31,31,30,31,30,31]; // 2020 leap
  const monthOf=new Int8Array(N);
  let acc=0,m=0; for(let i=0;i<N;i++){ if(acc>=mdays[m]*24){m++;acc=0;} monthOf[i]=m; acc++; }

  for(let i=0;i<N;i++){
    const Tout=D.t[i]/10, hod=i%24, dow=Math.floor(i/24)%7;
    const pvKW=(D.p[i]/1000)*p.pvKwp;
    const baseEl=baseProfile[i];
    const dhw=dhwProfile[i];
    const dTh=(p.tset-(Tout+2));                 // driving temperature difference
    const spaceTh=dTh>0? H*dTh/1000 : 0;         // kWh thermal this hour
    let heat=spaceTh+dhw;
    const cS=cop(Tout,false,p.source), cW=cop(Tout,true,p.source);
    let hpTh=Math.min(heat,HP_MAX_THERMAL);
    if(heat>HP_MAX_THERMAL){unmet+=heat-HP_MAX_THERMAL;unmetHrs++;}
    // electricity: split proportionally between space & water COPs
    let elHeat = (spaceTh/cS + dhw/cW);
    if(heat>HP_MAX_THERMAL){ elHeat*=HP_MAX_THERMAL/heat; }
    const loadEl=baseEl+elHeat;

    let surplus=pvKW-loadEl;
    let battF=0;
    // home battery
    if(surplus>0){
      const room=(p.battKwh-soc)/BATT_EFF;
      const c=Math.min(surplus,Math.max(0,room));
      soc+=c*BATT_EFF; surplus-=c; battF=-c;         // charging
    } else {
      const need=-surplus, avail=soc*BATT_EFF;
      const d=Math.min(need,avail);
      soc-=d/BATT_EFF; surplus+=d; battF=d;          // discharging
    }
    // EV: home 18:00-06:59; drives at 07:00 on weekdays
    const home=(hod>=18||hod<7);
    if(hod===7 && dow<5){ evSoc=Math.max(EV_RESERVE, evSoc-EV_COMMUTE/p.evKwh); }
    let evF=0;
    if(home){
      if(surplus>0){
        const room=(1-evSoc)*p.evKwh/EV_EFF; const c=Math.min(surplus,Math.max(0,room));
        evSoc+=c*EV_EFF/p.evKwh; surplus-=c; evF=-c;
      } else if(p.v2h){
        const need=-surplus, avail=Math.max(0,(evSoc-EV_RESERVE))*p.evKwh*EV_EFF;
        const d=Math.min(need,avail);
        evSoc-=d/(p.evKwh*EV_EFF); surplus+=d; evF=d;
      }
    }
    let gI=0,gE=0;
    if(surplus>0){ gE=surplus; } else { gI=-surplus; }
    // money
    let price;
    if(p.tou){ price=(hod>=23||hod<6)?PRICE_NIGHT:PRICE_DAY; } else { price=PRICE_FLAT; }
    bill += gI*price - gE*EXPORT_PRICE;
    co2  += gI*CO2_G_PER_KWH/1000; // kg
    imp+=gI; exp+=gE; pvGen+=pvKW; loadTot+=loadEl; impE+=gI; expE+=gE;

    pv[i]=pvKW; load[i]=loadEl; hpEl[i]=elHeat; heatTh[i]=heat;
    socArr[i]=soc; evArr[i]=evSoc; gridArr[i]=gI-gE; battFlow[i]=battF; evFlow[i]=evF;
    monthlyPv[monthOf[i]]+=pvKW; monthlyHeat[monthOf[i]]+=heat;
  }
  Y={pv,load,hpEl,heatTh,socArr,evArr,gridArr,battFlow,evFlow,
     pvGen,loadTot,imp:impE,exp:expE,bill,co2,unmet,unmetHrs,
     selfsuf: loadTot>0?100*(loadTot-impE)/loadTot:0,
     selfcon: pvGen>0?100*(pvGen-expE)/pvGen:0,
     comfort: 100*(1-unmetHrs/N),
     monthlyPv,monthlyHeat,H};
  if(typeof window!=='undefined')window.__Y=Y;
}

/* ---------- formatting ---------- */
const fmt=(v,d=0)=>v.toLocaleString('bg-BG',{minimumFractionDigits:d,maximumFractionDigits:d});

/* ---------- metrics ---------- */
function renderMetrics(){
  $('#mSelfsuf').textContent=fmt(Y.selfsuf,0)+'%';
  $('#mSelfcon').textContent=fmt(Y.selfcon,0)+'%';
  $('#mBill').textContent=fmt(Y.bill,0)+' лв';
  $('#mCo2').textContent=fmt(Y.co2/1000,1)+' т';
  const comfortLow=Y.comfort<99.5;
  $('#mComfort').textContent=fmt(Y.comfort,1)+'%';
  $('#mComfort').style.color=comfortLow?(Y.comfort<95?'#e5484d':'#ffb020'):'#e8eef4';
}

/* ---------- live hour readouts + scene ---------- */
let cur={};
function updateLive(i0){
  i0=clamp(Math.round(i0),0,N-1);
  const pv=Y.pv[i0], hp=Y.hpEl[i0], load=Y.load[i0], grid=Y.gridArr[i0];
  const soc=Y.socArr[i0], ev=Y.evArr[i0]*100, heat=Y.heatTh[i0];
  cur={pv,hp,load,grid,soc,ev,heat};
  $('#lPv').textContent=fmt(pv,1);
  $('#lHp').textContent=fmt(hp,1);
  $('#lLoad').textContent=fmt(load,1);
  const gEl=$('#lGrid');
  if(Math.abs(grid)<0.05){ gEl.textContent='0,0'; gEl.style.color='var(--muted)'; }
  else { gEl.textContent=(grid>=0?'+':'−')+fmt(Math.abs(grid),1);
         gEl.style.color=grid>=0?'#ff8a8d':'#7fe0a8'; }
  const d=new Date(2020,0,1); d.setHours(i0);
  const mn=['яну','фев','мар','апр','май','юни','юли','авг','сеп','окт','ное','дек'];
  $('#nowDate').textContent=`${d.getDate()} ${mn[d.getMonth()]} 2020`;
  $('#nowHod').textContent=String(d.getHours()).padStart(2,'0')+':00';
  renderScene(i0,d.getHours());
}

function renderScene(i0,hod){
  const frac=hod/24;
  const dayAmt=clamp(Math.sin((hod-6)/12*Math.PI),0,1); // daylight 6..18
  // sky
  const sky=$('#sky');
  if(dayAmt>0.05){
    sky.setAttribute('fill','url(#skyDay)');
    sky.setAttribute('opacity',1);
    $('#sceneglow').style.boxShadow='inset 0 0 120px rgba(127,178,234,'+(0.10*dayAmt)+')';
  } else {
    sky.setAttribute('fill','url(#skyNight)');
    $('#sceneglow').style.boxShadow='inset 0 0 120px rgba(20,40,80,0.5)';
  }
  // sun arc
  const sun=$('#sun'), ang=(hod-6)/12*Math.PI;
  sun.setAttribute('cx', 90+ (ang/Math.PI)*640);
  sun.setAttribute('cy', 220 - Math.sin(ang)*170);
  sun.setAttribute('opacity', dayAmt>0.03? 0.95:0);
  // pv brightness
  const pvFrac=clamp(cur.pv/Math.max(0.5,state.pvKwp),0,1);
  document.querySelectorAll('.pv').forEach(el=>{
    el.setAttribute('fill', pvFrac>0.02? `rgba(${60+ (255*pvFrac)|0},${120+(255*pvFrac)*0.5|0},${200*pvFrac+30|0},1)` : '#1b2a41');
  });
  // heat pump fan
  const hpFan=$('#hpFan');
  hpFan.style.transformOrigin='218px 268px';
  if(cur.hp>0.05){ fanRot+=cur.hp*6; hpFan.setAttribute('transform',`rotate(${fanRot} 218 268)`); }
  // COP label
  const Tout=D.t[i0]/10;
  const cS=cop(Tout,false,state.source);
  $('#hpCop').textContent='COP '+cS.toFixed(1);
  $('#groundTempTxt').textContent = state.source==='ground'? GROUND_T.toFixed(1)+' °C' : Tout.toFixed(1)+' °C';
  // battery
  const bp=clamp(cur.soc/state.battKwh*100,0,100);
  const bf=$('#battFill'); bf.setAttribute('height', (46*bp/100).toFixed(1));
  bf.setAttribute('y', (266-46*bp/100).toFixed(1));
  $('#battTxt').textContent=bp.toFixed(0)+'%';
  // EV
  $('#evTxt').textContent='EV '+cur.ev.toFixed(0)+'%';
  const evHome=(hod>=18||hod<7);
  $('#evGroup').style.opacity = evHome?1:0.45;
  // grid label
  const gtxt=$('#gridTxt');
  if(Math.abs(cur.grid)<0.05){ gtxt.textContent='—'; gtxt.setAttribute('fill','#8b93a0'); }
  else if(cur.grid>0){ gtxt.textContent='внос '+cur.grid.toFixed(1)+' kW'; gtxt.setAttribute('fill','#ff8a8d'); }
  else { gtxt.textContent='износ '+(-cur.grid).toFixed(1)+' kW'; gtxt.setAttribute('fill','#7fe0a8'); }
}

/* ---------- particle flows ---------- */
let fanRot=0;
const flows=[];
function initFlows(){
  const colors={pGround:'#ff9f43',pHeat:'#ff9f43',pPv:'#ffd93d',pBatt:'#4dabf7',pEv:'#4dabf7',pGrid:'#e5484d'};
  const counts={pGround:5,pHeat:4,pPv:6,pBatt:4,pEv:4,pGrid:6};
  const g=$('#flows');
  Object.keys(colors).forEach(id=>{
    const path=document.getElementById(id);
    const len=path.getTotalLength();
    const arr=[];
    for(let k=0;k<counts[id];k++){
      const c=document.createElementNS('http://www.w3.org/2000/svg','circle');
      c.setAttribute('r',3.2); c.setAttribute('fill',colors[id]); c.setAttribute('filter','url(#glow)');
      c.style.opacity=0; g.appendChild(c);
      arr.push({el:c,phase:k/counts[id]});
    }
    flows.push({id,path,len,arr});
  });
}
function rateFor(id){
  if(!cur) return 0;
  switch(id){
    case 'pGround': case 'pHeat': return clamp(cur.heat,0,20);
    case 'pPv': return clamp(cur.pv,0,20);
    case 'pBatt': return Math.abs(Y.battFlow[curIdx]||0);
    case 'pEv': return Math.abs(Y.evFlow[curIdx]||0);
    case 'pGrid': return Math.abs(cur.grid);
  }
  return 0;
}
let curIdx=0;
function stepParticles(dt){
  for(const f of flows){
    const rate=Math.abs(rateFor(f.id));
    const show=rate>0.03;
    const speed=(0.12+Math.min(rate,10)*0.22); // path-fractions per second
    for(const p of f.arr){
      if(show){ p.phase=(p.phase+speed*dt)%1;
        const pt=f.path.getPointAtLength(p.phase*f.len);
        p.el.setAttribute('cx',pt.x); p.el.setAttribute('cy',pt.y);
        p.el.style.opacity=clamp(0.35+rate*0.06,0.35,1);
      } else p.el.style.opacity=0;
    }
  }
}

/* ---------- charts ---------- */
function renderDayChart(i0){
  const day=Math.floor(i0/24), svg=$('#dayChart'), W=560,Hh=190,pad=6;
  const base=day*24;
  const pv=[],load=[],imp=[];
  for(let h=0;h<24;h++){const k=base+h; pv.push(Y.pv[k]); load.push(Y.load[k]); imp.push(Math.max(0,Y.gridArr[k]));}
  const maxV=Math.max(1,...pv,...load);
  const x=i=>pad+i*(W-2*pad)/23, y=v=>Hh-pad-v*(Hh-2*pad)/maxV;
  let s='';
  // y gridlines + scale
  for(let q=1;q<=3;q++){const yy=Hh-pad-(Hh-2*pad)*q/4;
    s+=`<line x1="${pad}" y1="${yy}" x2="${W-pad}" y2="${yy}" stroke="#1a2530" stroke-width="1"/>`;}
  s+=`<text x="${pad}" y="${pad+9}" fill="#8592a2" font-size="9" font-family="ui-monospace,monospace">kW · макс ${maxV.toFixed(1)}</text>`;
  // pv area
  let dpath=`M ${x(0)} ${y(pv[0])}`; for(let i=1;i<24;i++) dpath+=` L ${x(i)} ${y(pv[i])}`;
  s+=`<path d="${dpath} L ${x(23)} ${Hh-pad} L ${x(0)} ${Hh-pad} Z" fill="rgba(255,217,61,0.28)"/>`;
  s+=`<path d="${dpath}" fill="none" stroke="#ffd93d" stroke-width="2"/>`;
  // import bars
  for(let i=0;i<24;i++){ if(imp[i]>0.02){ const hgt=(Hh-2*pad)*imp[i]/maxV;
    s+=`<rect x="${x(i)-5}" y="${Hh-pad-hgt}" width="10" height="${hgt}" fill="rgba(229,72,77,0.45)"/>`;}}
  // load line
  let lpath=`M ${x(0)} ${y(load[0])}`; for(let i=1;i<24;i++) lpath+=` L ${x(i)} ${y(load[i])}`;
  s+=`<path d="${lpath}" fill="none" stroke="#7aa2c8" stroke-width="2"/>`;
  // baseline
  s+=`<line x1="0" y1="${Hh-pad}" x2="${W}" y2="${Hh-pad}" stroke="#243040"/>`;
  // static SVG markup from numeric values only — no untrusted input reaches innerHTML
  svg.innerHTML=s;
}
function renderSeasonChart(){
  const svg=$('#seasonChart'),W=560,Hh=190,pad=8;
  const mn=['J','F','M','A','M','J','J','A','S','O','N','D'];
  const pv=Y.monthlyPv, heat=Y.monthlyHeat;
  const maxV=Math.max(...pv,...heat,1);
  const gw=(W-2*pad)/12, bw=gw*0.32;
  let s='';
  // winter emphasis (Dec–Mar region shown as Dec + Jan-Mar shading)
  s+=`<rect x="${pad}" y="${pad}" width="${gw*3}" height="${Hh-2*pad}" fill="rgba(77,171,247,0.05)"/>`;
  // y gridlines at 25/50/75/100%
  for(let q=1;q<=3;q++){const yy=Hh-pad-(Hh-2*pad)*q/4;
    s+=`<line x1="${pad}" y1="${yy}" x2="${W-pad}" y2="${yy}" stroke="#1a2530" stroke-width="1"/>`;}
  s+=`<text x="${pad}" y="${pad+9}" fill="#8592a2" font-size="9" font-family="ui-monospace,monospace">kWh/мес · макс ${Math.round(maxV)}</text>`;
  for(let i=0;i<12;i++){
    const x0=pad+i*gw;
    const hpv=(Hh-2*pad)*pv[i]/maxV, hht=(Hh-2*pad)*heat[i]/maxV;
    s+=`<rect x="${x0+gw*0.08}" y="${Hh-pad-hpv}" width="${bw}" height="${hpv}" fill="#ffd93d" rx="2"/>`;
    s+=`<rect x="${x0+gw*0.08+bw+3}" y="${Hh-pad-hht}" width="${bw}" height="${hht}" fill="#ff9f43" rx="2"/>`;
    s+=`<text x="${x0+gw/2}" y="${Hh-pad+13}" text-anchor="middle" fill="#8592a2" font-size="10">${mn[i]}</text>`;
  }
  svg.innerHTML=s;
}

/* ---------- wiring ---------- */
function refreshAll(){ simulate(); renderMetrics(); renderSeasonChart(); refreshDay(); }
function refreshDay(){ const i=Math.round(state.hour); renderDayChart(i); updateLive(i); }

function bindUI(){
  const bind=(id,key,parse,after)=>{
    const el=$(id); if(!el)return;
    el.addEventListener('input',()=>{ state[key]=parse(el.value); if(after)after(); refreshAll(); });
  };
  bind('#sPv','pvKwp',v=>+v);
  bind('#sBatt','battKwh',v=>+v);
  bind('#sEv','evKwh',v=>+v);
  bind('#sIns','ins',v=>+v,()=>{ $('#vIns').textContent=INS_LABEL[state.ins]; });
  bind('#sTset','tset',v=>+v);
  ['#sPv','#sBatt','#sEv','#sTset'].forEach(id=>{
    $(id).addEventListener('input',()=>{
      $('#vPv').textContent=state.pvKwp; $('#vBatt').textContent=state.battKwh;
      $('#vEv').textContent=state.evKwh; $('#vTset').textContent=state.tset;
    });
  });
  $('#srcGround').addEventListener('change',()=>{state.source='ground';refreshAll();});
  $('#srcAir').addEventListener('change',()=>{state.source='air';refreshAll();});
  $('#tV2h').addEventListener('change',e=>{state.v2h=e.target.checked;refreshAll();});
  $('#tTou').addEventListener('change',e=>{state.tou=e.target.checked;refreshAll();});
  // scrub
  const scrub=$('#scrub');
  scrub.addEventListener('input',()=>{ state.hour=+scrub.value; refreshDay(); });
  // play
  $('#playBtn').addEventListener('click',togglePlay);
  document.querySelectorAll('.spd').forEach(b=>b.addEventListener('click',()=>{
    state.speed=+b.dataset.h;
    document.querySelectorAll('.spd').forEach(x=>x.classList.remove('active'));
    b.classList.add('active');
  }));
  // months
  const mEl=$('#months'), names=['ян','фев','мар','апр','май','юни','юли','авг','сеп','окт','ное','дек'];
  mEl.innerHTML=names.map(n=>`<span>${n}</span>`).join('');
  // lang toggle (BG default, minimal EN)
  $('#langBtn').addEventListener('click',toggleLang);
  $('#helpBtn').addEventListener('click',()=>alert(
    'GreenShift · Ниво 1 — Дом\n\n'+
    'Плъзгачите променят системата; резултатите се преизчисляват за цяла година с реални данни от PVGIS (2020) за Ловеч.\n'+
    'Ключово наблюдение: PV произвежда най-малко през декември, точно когато термопомпата харчи най-много.'));
}
function togglePlay(){
  state.playing=!state.playing;
  $('#playBtn').textContent=state.playing?'❚❚':'▶';
}

/* ---------- animation loop ---------- */
let last=performance.now(), acc=0;
function loop(t){
  const dt=Math.min(0.1,(t-last)/1000); last=t;
  if(state.playing){
    acc+=dt*state.speed;
    if(acc>=1){
      const step=Math.floor(acc); acc-=step;
      state.hour=(state.hour+step)%N;
      $('#scrub').value=Math.round(state.hour);
      refreshDay();
    }
  }
  curIdx=Math.round(state.hour);
  // keep scene live values fresh for particles
  if(cur){ cur.batt=Math.abs(Y.battFlow[curIdx]||0); cur.evf=Math.abs(Y.evFlow[curIdx]||0); }
  stepParticles(dt);
  requestAnimationFrame(loop);
}

/* ---------- i18n ---------- */
const LANG={bg:{},en:{
  selfsuf:'Self-sufficiency',bill:'Bill / year (net)',co2:'CO₂ / year',comfort:'Comfort',
  selfcon:'Self-consumption',daytitle:'Current day — 24 h',seastitle:'Seasonal mismatch (key!)'
}};
const ORIG={};
let lang='bg';
function toggleLang(){
  lang=lang==='bg'?'en':'bg';
  $('#langBtn').textContent=lang==='bg'?'EN':'BG';
  document.querySelectorAll('[data-k]').forEach(el=>{
    const k=el.dataset.k;
    el.textContent = (lang==='en' && LANG.en[k]) ? LANG.en[k] : (ORIG[k]||el.textContent);
  });
}
function seedI18n(){ document.querySelectorAll('[data-k]').forEach(el=>{ORIG[el.dataset.k]=el.textContent;}); }

/* ---------- boot ---------- */
function boot(){
  // seed slider labels
  $('#vPv').textContent=state.pvKwp;$('#vBatt').textContent=state.battKwh;
  $('#vEv').textContent=state.evKwh;$('#vTset').textContent=state.tset;
  $('#vIns').textContent=INS_LABEL[state.ins];
  $('#scrub').value=state.hour;
  seedI18n();
  initFlows();
  simulate(); renderMetrics(); renderSeasonChart();
  renderDayChart(state.hour); updateLive(state.hour);
  bindUI();
  requestAnimationFrame(loop);
}
document.addEventListener('DOMContentLoaded',boot);
})();
