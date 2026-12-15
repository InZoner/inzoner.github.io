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
const HP_MAX_THERMAL=7;            // kW heat-pump thermal capacity
const RES_MAX_THERMAL=9;           // kW electric-resistance capacity (bare house)
const BATT_EFF=0.95;
const EV_EFF=0.93;
const EV_RESERVE=0.20;
const EV_COMMUTE=12;               // kWh/day drained on weekdays
const GROUND_T=10;                 // °C borehole source

/* ---------- household load shapes ---------- */
const BASE_SHAPE=[0.55,0.5,0.46,0.44,0.48,0.7,1.12,1.36,1.15,0.95,0.9,0.96,
                  1.0,0.95,0.9,0.96,1.12,1.38,1.62,1.56,1.36,1.16,0.9,0.7];
const DHW_SHAPE=[0.35,0.3,0.3,0.35,0.6,1.3,2.2,2.6,1.2,1.0,1.2,1.4,
                 1.5,1.3,1.2,1.2,1.4,2.0,2.6,2.4,1.6,1.1,0.7,0.45];
const ANNUAL_BASE=2500;            // kWh/yr basic appliances + lighting
const ANNUAL_DHW=1100;             // kWh thermal/yr hot water

const baseProfile=new Float64Array(N), dhwProfile=new Float64Array(N);
const wBoiler=new Float64Array(N), wAc=new Float64Array(N), wCook=new Float64Array(N);
(function(){
  let sB=0,sD=0; for(let i=0;i<N;i++){const h=i%24; sB+=BASE_SHAPE[h]; sD+=DHW_SHAPE[h];}
  const kB=ANNUAL_BASE/sB, kD=ANNUAL_DHW/sD;
  for(let i=0;i<N;i++){const h=i%24; baseProfile[i]=BASE_SHAPE[h]*kB; dhwProfile[i]=DHW_SHAPE[h]*kD;}
  // appliance weights (weather-dependent), normalised to their annual kWh
  let sBo=0,sAc=0,sCo=0;
  for(let i=0;i<N;i++){
    const T=D.t[i]/10, h=i%24;
    wBoiler[i]=0.35+Math.max(0,(16-T))/16;            // winter-heavy hot water
    wAc[i]=Math.max(0,(T-23))/8;                       // cooling only on hot hours
    wCook[i]=(h===12?2.2:(h>=18&&h<=20?2.6:0.35));    // cooking peaks
    sBo+=wBoiler[i]; sAc+=wAc[i]; sCo+=wCook[i];
  }
  const kBo=1500/Math.max(sBo,1), kAc=900/Math.max(sAc,1), kCo=700/sCo;
  for(let i=0;i<N;i++){ wBoiler[i]*=kBo; wAc[i]*=kAc; wCook[i]*=kCo; }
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
const H_FOR=[300,200,140,85];
const INS_LABEL=['лоша','средна','добра','санирана'];

/* ---------- state ---------- */
const state={ pvKwp:6, battKwh:10, evKwh:60, ins:2, tset:21, source:'ground',
              v2h:true, tou:true, evHome:false, hour:3996, playing:false, speed:24,
              sys:{pv:true,hp:true,batt:true,ev:true},
              app:{boiler:false,ac:false,cook:false} };
function params(){ return {pvKwp:state.pvKwp,battKwh:state.battKwh,evKwh:state.evKwh,ins:state.ins,
  tset:state.tset,source:state.source,v2h:state.v2h,tou:state.tou,evHome:state.evHome,
  sys:{...state.sys},app:{...state.app}}; }

/* ---------- one full-year simulation (pure: p in, result out) ---------- */
function simulate(p){
  const H=H_FOR[p.ins];
  const pv=new Float64Array(N), load=new Float64Array(N), hpEl=new Float64Array(N),
        heatTh=new Float64Array(N), socArr=new Float64Array(N), evArr=new Float64Array(N),
        gridArr=new Float64Array(N), battFlow=new Float64Array(N), evFlow=new Float64Array(N),
        impArr=new Float64Array(N), expArr=new Float64Array(N);
  let soc=p.sys.batt? p.battKwh*0.5 : 0;
  let evSoc=0.8;
  let pvGen=0,loadTot=0,imp=0,exp=0,bill=0,co2=0,unmet=0,unmetHrs=0,evDis=0,evChg=0;
  const monthlyPv=new Array(12).fill(0), monthlyHeat=new Array(12).fill(0);
  const mdays=[31,29,31,30,31,30,31,31,30,31,30,31];
  const monthOf=new Int8Array(N);
  let acc=0,m=0; for(let i=0;i<N;i++){ if(acc>=mdays[m]*24){m=Math.min(11,m+1);acc=0;} monthOf[i]=m; acc++; }

  for(let i=0;i<N;i++){
    const Tout=D.t[i]/10, hod=i%24, dow=Math.floor(i/24)%7;
    const pvKW=p.sys.pv? (D.p[i]/1000)*p.pvKwp : 0;
    // household electricity
    const extra=(p.app.boiler?wBoiler[i]:0)+(p.app.ac?wAc[i]:0)+(p.app.cook?wCook[i]:0);
    const baseEl=baseProfile[i]+extra;
    const dhw=dhwProfile[i];
    const dTh=(p.tset-(Tout+2));
    const spaceTh=dTh>0? H*dTh/1000 : 0;
    const heat=spaceTh+dhw;
    let elHeat, capTh;
    if(p.sys.hp){
      const cS=cop(Tout,false,p.source), cW=cop(Tout,true,p.source);
      elHeat=spaceTh/cS + dhw/cW; capTh=HP_MAX_THERMAL;
    } else {
      elHeat=heat; capTh=RES_MAX_THERMAL;           // resistive: 1 kWh heat = 1 kWh electricity
    }
    if(heat>capTh){ unmet+=heat-capTh; unmetHrs++; elHeat*=capTh/heat; }
    const home=p.evHome || (hod>=18||hod<7);
    if(p.sys.ev && hod===7 && dow<5){ evSoc=Math.max(EV_RESERVE, evSoc-EV_COMMUTE/p.evKwh); }
    let loadEl=baseEl+elHeat;
    // EV off-peak grid charging (cheap night tariff) so it is ready to give power back (V2H)
    const night=(hod>=23||hod<5);
    if(p.sys.ev && home && night && evSoc<0.9){
      const g=Math.min(3.7,(0.9-evSoc)*p.evKwh/EV_EFF);
      loadEl+=g; evSoc+=g*EV_EFF/p.evKwh; evChg+=g;
    }

    let surplus=pvKW-loadEl;
    let battF=0;
    if(p.sys.batt && p.battKwh>0){
      if(surplus>0){
        const room=(p.battKwh-soc)/BATT_EFF; const c=Math.min(surplus,Math.max(0,room));
        soc+=c*BATT_EFF; surplus-=c; battF=-c;
      } else {
        const need=-surplus, avail=soc*BATT_EFF, d=Math.min(need,avail);
        soc-=d/BATT_EFF; surplus+=d; battF=d;
      }
    }
    let evF=0;
    if(p.sys.ev && home){
      if(surplus>0){
        const room=(1-evSoc)*p.evKwh/EV_EFF; const c=Math.min(surplus,Math.max(0,room));
        evSoc+=c*EV_EFF/p.evKwh; surplus-=c; evF=-c; evChg+=c;
      } else if(p.v2h && !night){
        // give power back during the evening peak / any deficit (not while charging at night)
        const need=-surplus, avail=Math.max(0,(evSoc-EV_RESERVE))*p.evKwh*EV_EFF;
        const d=Math.min(need,avail);
        evSoc-=d/(p.evKwh*EV_EFF); surplus+=d; evF=d; evDis+=d;
      }
    }
    let gI=0,gE=0;
    if(surplus>0) gE=surplus; else gI=-surplus;
    let price = p.tou ? ((hod>=23||hod<6)?PRICE_NIGHT:PRICE_DAY) : PRICE_FLAT;
    bill += gI*price - gE*EXPORT_PRICE;
    co2  += gI*CO2_G_PER_KWH/1000;
    imp+=gI; exp+=gE; pvGen+=pvKW; loadTot+=loadEl;

    pv[i]=pvKW; load[i]=loadEl; hpEl[i]=elHeat; heatTh[i]=heat;
    socArr[i]=soc; evArr[i]=evSoc; gridArr[i]=gI-gE; battFlow[i]=battF; evFlow[i]=evF;
    impArr[i]=gI; expArr[i]=gE;
    monthlyPv[monthOf[i]]+=pvKW; monthlyHeat[monthOf[i]]+=heat;
  }
  return {pv,load,hpEl,heatTh,socArr,evArr,gridArr,battFlow,evFlow,impArr,expArr,
     pvGen,loadTot,imp,exp,bill,co2,unmet,unmetHrs,evDis,evChg,
     selfsuf: loadTot>0?100*(loadTot-imp)/loadTot:100,
     selfcon: pvGen>0?100*(pvGen-exp)/pvGen:0,
     comfort: 100*(1-unmetHrs/N), monthlyPv,monthlyHeat,H};
}

/* ---------- formatting ---------- */
const fmt=(v,d=0)=>v.toLocaleString('bg-BG',{minimumFractionDigits:d,maximumFractionDigits:d});
const fmtK=(v)=>{ const a=Math.abs(v); return a>=1000? fmt(v/1000,1)+' хил' : fmt(v,0); };

/* ---------- results: current + bare-house baseline ---------- */
let Y=null, BASE=null;
function recompute(){
  Y=simulate(params());
  const bare={...params(), sys:{pv:false,hp:false,batt:false,ev:false}};
  BASE=simulate({...bare, _bare:true});
  if(typeof window!=='undefined'){ window.__Y=Y; window.__BASE=BASE; }
}

/* ---------- metrics ---------- */
function setDelta(el, txt, good){
  el.textContent=txt;
  el.style.color = txt? (good?'#3ddc84':'#ff6b6e') : 'var(--muted)';
}
function renderMetrics(){
  $('#mSelfsuf').textContent=fmt(Y.selfsuf,0)+'%';
  $('#mSelfcon').textContent=fmt(Y.selfcon,0)+'%';
  $('#mBill').textContent=fmt(Y.bill,0)+' лв';
  $('#mCo2').textContent=fmt(Y.co2/1000,1)+' т';
  $('#mComfort').textContent=fmt(Y.comfort,1)+'%';
  $('#mComfort').style.color=(Y.comfort<95?'#ff6b6e':Y.comfort<99.5?'#ffb020':'#e8eef4');
  $('#mV2h').textContent=fmtK(Y.evDis)+' kWh';
  $('#mImp').textContent=fmtK(Y.imp)+' kWh';
  $('#mExp').textContent=fmtK(Y.exp)+' kWh';
  // deltas vs bare house
  const dBill=Y.bill-BASE.bill, dCo2=(Y.co2-BASE.co2)/1000, dSuf=Y.selfsuf-BASE.selfsuf;
  if(Math.abs(dBill)>1) setDelta($('#dBill'), (dBill<0?'−':'+')+fmt(Math.abs(dBill),0)+' лв спрямо гол дом', dBill<0);
  else $('#dBill').textContent='= колкото гол дом';
  if(Math.abs(dCo2)>0.02) setDelta($('#dCo2'), (dCo2<0?'−':'+')+fmt(Math.abs(dCo2),1)+' т', dCo2<0);
  else $('#dCo2').textContent='';
  setDelta($('#dSelfsuf'), (dSuf>0.5?'+':dSuf<-0.5?'−':'')+fmt(Math.abs(dSuf),0)+'%', dSuf>0);
  $('#dComfort').textContent='';
}

/* ---------- live hour readouts + scene ---------- */
let cur={};
function updateLive(){
  const i0=clamp(Math.round(state.hour),0,N-1);
  const pv=Y.pv[i0], hp=Y.hpEl[i0], load=Y.load[i0];
  const gI=Y.impArr[i0], gE=Y.expArr[i0];
  const soc=Y.socArr[i0], ev=Y.evArr[i0]*100, heat=Y.heatTh[i0];
  const v2h=(Y.evFlow[i0]>0? Y.evFlow[i0]:0);
  cur={pv,hp,load,imp:gI,exp:gE,soc,ev,heat,v2h,grid:gI-gE};
  $('#lPv').textContent=fmt(pv,1)+' kW';
  $('#lHp').textContent=fmt(hp,1)+' kW';
  $('#lLoad').textContent=fmt(load,1)+' kW';
  $('#lImp').textContent=fmt(gI,1)+' kW';
  $('#lExp').textContent=fmt(gE,1)+' kW';
  $('#lV2h').textContent=fmt(v2h,1)+' kW';
  const d=new Date(2020,0,1); d.setHours(i0);
  const mn=['яну','фев','мар','апр','май','юни','юли','авг','сеп','окт','ное','дек'];
  $('#nowDate').textContent=`${d.getDate()} ${mn[d.getMonth()]} 2020`;
  $('#nowHod').textContent=String(d.getHours()).padStart(2,'0')+':00';
  renderScene(i0,d.getHours());
}

let fanRot=0, curIdx=0;
function renderScene(i0,hod){
  const dayAmt=clamp(Math.sin((hod-6)/12*Math.PI),0,1);
  const night=dayAmt<=0.05;
  const sky=$('#sky');
  sky.setAttribute('fill', night?'url(#skyNight)':'url(#skyDay)');
  $('#sceneglow').style.boxShadow=night?'inset 0 0 130px rgba(16,32,64,0.55)':'inset 0 0 130px rgba(127,178,234,'+(0.10*dayAmt).toFixed(2)+')';
  // sun / moon
  const sun=$('#sun'), glow=$('#sunGlowC');
  const ang=(hod-6)/12*Math.PI;
  const sx=90+(ang/Math.PI)*780, sy=250-Math.sin(ang)*190;
  sun.setAttribute('cx', night?770:sx); sun.setAttribute('cy', night?82:sy);
  sun.setAttribute('fill', night?'#e6eefc':'#ffe27a');
  sun.setAttribute('r', night?20:28);
  sun.setAttribute('opacity',1);
  glow.setAttribute('opacity', night?0.15:0.9);
  // stars
  const stars=$('#stars');
  if(night && stars.childNodes.length===0){
    let s=''; for(let k=0;k<40;k++){const x=Math.random()*900,y=Math.random()*230,r=Math.random()*1.3+0.4;
      s+=`<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(1)}" fill="#dbe6ff"/>`;}
    stars.innerHTML=s;
  }
  stars.setAttribute('opacity', night?0.85:0);
  // window glow in the evening / night
  const lit=(hod>=17||hod<7);
  ['#winLight1','#winLight2'].forEach(id=>{ const el=$(id); if(el) el.setAttribute('opacity', lit?0.85:0); });

  // ---- system visibility ----
  const sys=state.sys;
  // PV
  const pvOn=sys.pv && state.pvKwp>0;
  $('#pvPanels').style.opacity = pvOn?1:0.18;
  const pvFrac=pvOn? clamp(cur.pv/Math.max(0.5,state.pvKwp),0,1):0;
  document.querySelectorAll('.pv polygon').forEach(el=>{
    el.setAttribute('fill', pvFrac>0.03? `rgba(${(40+215*pvFrac)|0},${(90+150*pvFrac)|0},${(140+60*pvFrac)|0},1)`:'url(#pvG)');
  });
  // heat pump vs resistive
  $('#hpUnit').style.opacity = sys.hp?1:0;
  $('#hpOffIcon').style.opacity = sys.hp?0:1;
  $('#boreholes').style.opacity = (sys.hp && state.source==='ground')?1:0;
  const Tout=D.t[i0]/10;
  if(sys.hp){
    const cS=cop(Tout,false,state.source);
    $('#hpCop').textContent='COP '+cS.toFixed(1);
    $('#hpCop').setAttribute('fill','#7fe0a8');
    if(cur.hp>0.05){ fanRot+=cur.hp*7; $('#hpBlades').setAttribute('transform',`rotate(${fanRot} 284 298)`); }
  } else {
    $('#hpCop').textContent='⚡ ток 1:1'; $('#hpCop').setAttribute('fill','#ffb020');
  }
  $('#groundTempTxt').textContent = state.source==='ground'? GROUND_T.toFixed(1)+' °C' : Tout.toFixed(1)+' °C';
  // battery
  const bOn=sys.batt && state.battKwh>0;
  $('#battUnit').style.opacity=bOn?1:0.22;
  const bp=bOn? clamp(cur.soc/Math.max(1,state.battKwh)*100,0,100):0;
  const cells=[...document.querySelectorAll('#battCells .bc')];
  cells.forEach((c,k)=>{ c.setAttribute('opacity', bp>=(k+1)*25-8 ? 1 : 0.12); });
  $('#battTxt').textContent=bOn? bp.toFixed(0)+'%':'—';
  // EV
  const eOn=sys.ev;
  const home=state.evHome || (hod>=18||hod<7);
  $('#evGroup').style.opacity = eOn? (home?1:0.4) : 0.15;
  $('#evTxt').textContent = eOn? 'EV '+cur.ev.toFixed(0)+'%' : 'EV —';
  $('#evCable').setAttribute('opacity', (eOn&&home&&state.v2h)?0.9:0);
  // grid label (both directions)
  const gtxt=$('#gridTxt');
  if(cur.imp<0.05 && cur.exp<0.05){ gtxt.textContent='—'; gtxt.setAttribute('fill','#8b93a0'); }
  else if(cur.imp>=cur.exp){ gtxt.textContent='внос '+cur.imp.toFixed(1)+' kW'; gtxt.setAttribute('fill','#ff8a8d'); }
  else { gtxt.textContent='износ '+cur.exp.toFixed(1)+' kW'; gtxt.setAttribute('fill','#7fe0a8'); }
}

/* ---------- particle flows ---------- */
const flows=[];
function initFlows(){
  const cfg={pGround:{c:'#ff9f43',n:5},pHeat:{c:'#ff9f43',n:4},pPv:{c:'#ffd93d',n:6},
            pBatt:{c:'#4dabf7',n:4},pEv:{c:'#4dabf7',n:4},pGrid:{c:'#e5484d',n:6}};
  const g=$('#flows');
  Object.keys(cfg).forEach(id=>{
    const path=document.getElementById(id), len=path.getTotalLength(), arr=[];
    for(let k=0;k<cfg[id].n;k++){
      const c=document.createElementNS('http://www.w3.org/2000/svg','circle');
      c.setAttribute('r',3.4); c.setAttribute('fill',cfg[id].c); c.setAttribute('filter','url(#glow)');
      c.style.opacity=0; g.appendChild(c); arr.push({el:c,phase:k/cfg[id].n});
    }
    flows.push({id,path,len,arr,color:cfg[id].c});
  });
}
function rateFor(id){
  const i=curIdx;
  switch(id){
    case 'pGround': return state.sys.hp && state.source==='ground' ? clamp(cur.heat||0,0,20):0;
    case 'pHeat':   return clamp(cur.heat||0,0,20);
    case 'pPv':     return state.sys.pv? clamp(cur.pv||0,0,20):0;
    case 'pBatt':   return state.sys.batt? Math.abs(Y.battFlow[i]||0):0;
    case 'pEv':     return state.sys.ev? Math.abs(Y.evFlow[i]||0):0;
    case 'pGrid':   return Math.abs((cur.imp||0)-(cur.exp||0));
  }
  return 0;
}
function stepParticles(dt){
  for(const f of flows){
    let rate=Math.abs(rateFor(f.id));
    const show=rate>0.03;
    const speed=0.12+Math.min(rate,10)*0.22;
    // grid particles: red when importing, green when exporting
    const col = f.id==='pGrid' ? ((cur.imp||0)>(cur.exp||0)?'#e5484d':'#3ddc84') : f.color;
    for(const p of f.arr){
      if(show){
        p.phase=(p.phase+speed*dt)%1;
        const pt=f.path.getPointAtLength(p.phase*f.len);
        p.el.setAttribute('cx',pt.x); p.el.setAttribute('cy',pt.y);
        p.el.setAttribute('fill',col);
        p.el.style.opacity=clamp(0.35+rate*0.06,0.35,1);
      } else p.el.style.opacity=0;
    }
  }
}

/* ---------- charts ---------- */
function renderDayChart(){
  const day=Math.floor(state.hour/24), svg=$('#dayChart'), W=560,Hh=190,pad=6;
  const base=Math.min(day*24, N-24);
  const pv=[],load=[],imp=[],exp=[];
  for(let h=0;h<24;h++){const k=base+h; pv.push(Y.pv[k]); load.push(Y.load[k]); imp.push(Y.impArr[k]); exp.push(Y.expArr[k]);}
  const maxV=Math.max(1,...pv,...load,...imp,...exp);
  const x=i=>pad+i*(W-2*pad)/23, y=v=>Hh-pad-v*(Hh-2*pad)/maxV;
  let s='';
  for(let q=1;q<=3;q++){const yy=Hh-pad-(Hh-2*pad)*q/4;
    s+=`<line x1="${pad}" y1="${yy}" x2="${W-pad}" y2="${yy}" stroke="#1a2530" stroke-width="1"/>`;}
  s+=`<text x="${pad}" y="${pad+9}" fill="#8592a2" font-size="9" font-family="ui-monospace,monospace">kW · макс ${maxV.toFixed(1)}</text>`;
  // PV area
  let d=`M ${x(0)} ${y(pv[0])}`; for(let i=1;i<24;i++) d+=` L ${x(i)} ${y(pv[i])}`;
  s+=`<path d="${d} L ${x(23)} ${Hh-pad} L ${x(0)} ${Hh-pad} Z" fill="rgba(255,217,61,0.22)"/>`;
  s+=`<path d="${d}" fill="none" stroke="#ffd93d" stroke-width="2"/>`;
  // import bars (red, up) and export bars (green, up, lighter)
  for(let i=0;i<24;i++){
    if(imp[i]>0.02){ const hgt=(Hh-2*pad)*imp[i]/maxV;
      s+=`<rect x="${x(i)-6}" y="${Hh-pad-hgt}" width="6" height="${hgt}" fill="rgba(229,72,77,0.55)"/>`;}
    if(exp[i]>0.02){ const hgt=(Hh-2*pad)*exp[i]/maxV;
      s+=`<rect x="${x(i)}" y="${Hh-pad-hgt}" width="6" height="${hgt}" fill="rgba(61,220,132,0.5)"/>`;}
  }
  // load line
  let l=`M ${x(0)} ${y(load[0])}`; for(let i=1;i<24;i++) l+=` L ${x(i)} ${y(load[i])}`;
  s+=`<path d="${l}" fill="none" stroke="#7aa2c8" stroke-width="2"/>`;
  s+=`<line x1="0" y1="${Hh-pad}" x2="${W}" y2="${Hh-pad}" stroke="#243040"/>`;
  // static SVG markup from numeric values only — no untrusted input
  svg.innerHTML=s;
}
function renderSeasonChart(){
  const svg=$('#seasonChart'),W=560,Hh=190,pad=8;
  const mn=['J','F','M','A','M','J','J','A','S','O','N','D'];
  const pv=Y.monthlyPv, heat=Y.monthlyHeat;
  const maxV=Math.max(...pv,...heat,1);
  const gw=(W-2*pad)/12, bw=gw*0.32;
  let s='';
  s+=`<rect x="${pad}" y="${pad}" width="${gw*3}" height="${Hh-2*pad}" fill="rgba(77,171,247,0.05)"/>`;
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
function refreshAll(){ recompute(); renderMetrics(); renderSeasonChart(); refreshDay(); }
function refreshDay(){ renderDayChart(); updateLive(); }

function syncSysUI(){
  $('#sysPv').checked=state.sys.pv; $('#sysHp').checked=state.sys.hp;
  $('#sysBatt').checked=state.sys.batt; $('#sysEv').checked=state.sys.ev;
  $('#appBoiler').checked=state.app.boiler; $('#appAc').checked=state.app.ac; $('#appCook').checked=state.app.cook;
  ['#sysPv','#sysHp','#sysBatt','#sysEv'].forEach((id,k)=>{
    const key=['pv','hp','batt','ev'][k]; $(id).closest('.systog').classList.toggle('on',state.sys[key]);
  });
  ['#appBoiler','#appAc','#appCook'].forEach((id,k)=>{
    const key=['boiler','ac','cook'][k]; $(id).closest('.systog').classList.toggle('on',state.app[key]);
  });
}
function bindUI(){
  const bind=(id,key,parse,after)=>{ const el=$(id); if(!el)return;
    el.addEventListener('input',()=>{ state[key]=parse(el.value); if(after)after(); refreshAll(); }); };
  bind('#sPv','pvKwp',v=>+v); bind('#sBatt','battKwh',v=>+v); bind('#sEv','evKwh',v=>+v);
  bind('#sIns','ins',v=>+v,()=>{$('#vIns').textContent=INS_LABEL[state.ins];});
  bind('#sTset','tset',v=>+v);
  $('#sPv').addEventListener('input',()=>{$('#vPv').textContent=state.pvKwp;});
  $('#sBatt').addEventListener('input',()=>{$('#vBatt').textContent=state.battKwh;});
  $('#sEv').addEventListener('input',()=>{$('#vEv').textContent=state.evKwh;});
  $('#sTset').addEventListener('input',()=>{$('#vTset').textContent=state.tset;});
  // systems
  [['#sysPv','pv'],['#sysHp','hp'],['#sysBatt','batt'],['#sysEv','ev']].forEach(([id,k])=>{
    $(id).addEventListener('change',e=>{ state.sys[k]=e.target.checked; syncSysUI(); refreshAll(); });
  });
  [['#appBoiler','boiler'],['#appAc','ac'],['#appCook','cook']].forEach(([id,k])=>{
    $(id).addEventListener('change',e=>{ state.app[k]=e.target.checked; syncSysUI(); refreshAll(); });
  });
  $('#srcGround').addEventListener('change',()=>{state.source='ground';refreshAll();});
  $('#srcAir').addEventListener('change',()=>{state.source='air';refreshAll();});
  $('#tV2h').addEventListener('change',e=>{state.v2h=e.target.checked;refreshAll();});
  $('#tEvHome').addEventListener('change',e=>{state.evHome=e.target.checked;refreshAll();});
  $('#tTou').addEventListener('change',e=>{state.tou=e.target.checked;refreshAll();});
  $('#btnBare').addEventListener('click',()=>{
    state.sys={pv:false,hp:false,batt:false,ev:false}; syncSysUI(); refreshAll();
  });
  $('#btnFull').addEventListener('click',()=>{
    state.sys={pv:true,hp:true,batt:true,ev:true}; syncSysUI(); refreshAll();
  });
  // timeline
  const scrub=$('#scrub');
  scrub.addEventListener('input',()=>{ state.hour=+scrub.value; refreshDay(); });
  $('#playBtn').addEventListener('click',togglePlay);
  document.querySelectorAll('.spd').forEach(b=>b.addEventListener('click',()=>{
    state.speed=+b.dataset.h;
    document.querySelectorAll('.spd').forEach(x=>x.classList.remove('active'));
    b.classList.add('active');
  }));
  const mEl=$('#months'), names=['ян','фев','мар','апр','май','юни','юли','авг','сеп','окт','ное','дек'];
  mEl.innerHTML=names.map(n=>`<span>${n}</span>`).join('');
  $('#langBtn').addEventListener('click',toggleLang);
  $('#helpBtn').addEventListener('click',()=>alert(
    'GreenShift · Ниво 1 — Дом\n\n'+
    'Изключи всички системи („Гол дом“) и включвай една по една — виж как всяка подобрява сметката и CO₂.\n'+
    'Слънцето произвежда най-малко през декември, точно когато термопомпата харчи най-много.\n\n'+
    'V2H: колата дава ток на дома вечер и през нощта (когато е вкъщи), а се зарежда от излишъка през деня.'));
}
function togglePlay(){ state.playing=!state.playing; $('#playBtn').textContent=state.playing?'❚❚':'▶'; }

/* ---------- animation loop ---------- */
let last=performance.now(), acc=0;
function loop(t){
  const dt=Math.min(0.1,(t-last)/1000); last=t;
  if(state.playing){
    acc+=dt*state.speed;
    if(acc>=1){ const step=Math.floor(acc); acc-=step;
      state.hour=(state.hour+step)%N; $('#scrub').value=Math.round(state.hour); refreshDay(); }
  }
  curIdx=clamp(Math.round(state.hour),0,N-1);
  stepParticles(dt);
  requestAnimationFrame(loop);
}

/* ---------- i18n ---------- */
const LANG={en:{
  selfsuf:'Self-sufficiency',bill:'Bill / year (net)',co2:'CO₂ / year',comfort:'Comfort',
  selfcon:'Self-consumption',v2h:'From the car (V2H)',imp:'Grid import',exp:'Grid export',
  daytitle:'Current day — 24 h',seastitle:'Seasonal mismatch (key!)',
  systems:'Systems — switch on/off',consumption:'Consumption — add appliances',sizing:'Sizes',settings:'Settings'
}};
const ORIG={}; let lang='bg';
function toggleLang(){
  lang=lang==='bg'?'en':'bg'; $('#langBtn').textContent=lang==='bg'?'EN':'BG';
  document.querySelectorAll('[data-k]').forEach(el=>{
    const k=el.dataset.k; el.textContent=(lang==='en'&&LANG.en[k])?LANG.en[k]:(ORIG[k]||el.textContent);
  });
}
function seedI18n(){ document.querySelectorAll('[data-k]').forEach(el=>{ORIG[el.dataset.k]=el.textContent;}); }

/* ---------- boot ---------- */
function boot(){
  if(window.ICONS_HTML){ const d=document.createElement('div'); d.innerHTML=window.ICONS_HTML; document.body.insertBefore(d.firstChild,document.body.firstChild); }
  $('#vPv').textContent=state.pvKwp; $('#vBatt').textContent=state.battKwh;
  $('#vEv').textContent=state.evKwh; $('#vTset').textContent=state.tset;
  $('#vIns').textContent=INS_LABEL[state.ins];
  $('#scrub').value=state.hour;
  seedI18n(); syncSysUI(); initFlows();
  recompute(); renderMetrics(); renderSeasonChart(); renderDayChart(); updateLive();
  bindUI();
  requestAnimationFrame(loop);
}
document.addEventListener('DOMContentLoaded',boot);
})();
