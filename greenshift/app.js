/* GreenShift — Level 1 engine + scene + charts. Vanilla, offline. */
(function(){
"use strict";
const D=window.PVGIS, N=D.hours;
const $=s=>document.querySelector(s);
const $$=s=>[...document.querySelectorAll(s)];
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));

/* ---------- prices (EUR; BG adopted € 2026-01-01 @1.95583) ---------- */
const CO2_G_PER_KWH=275;
const PEAK_EUR=0.15, OFFPEAK_EUR=0.07, FLAT_EUR=0.12, EXPORT_EUR=0.05;
const HP_MAX_THERMAL=7, RES_MAX_THERMAL=9;
const BATT_EFF=0.95, EV_EFF=0.93, EV_RESERVE=0.20, EV_COMMUTE=12, GROUND_T=10;
const LAT=43.132*Math.PI/180, LON=24.71;

/* ---------- local time (BG: UTC+2, DST UTC+3 from 29 Mar to 25 Oct 2020) ---------- */
const DST_START=88, DST_END=298;                // zero-based day index
const isDST=i=>{const d=Math.floor(i/24);return d>=DST_START&&d<DST_END;};
const utcOffset=i=>isDST(i)?3:2;
const localHour=i=>((i%24)+utcOffset(i)+24)%24;
function localDate(i){
  const t=new Date(Date.UTC(2020,0,1)+i*3600e3+utcOffset(i)*3600e3);
  return {d:t.getUTCDate(),mo:t.getUTCMonth(),h:t.getUTCHours()};
}

/* ---------- solar geometry (sun position from true solar time) ---------- */
function declRad(i){const n=Math.floor(i/24);return 23.44*Math.sin(2*Math.PI*(284+n)/365)*Math.PI/180;}
function sunGeom(i){
  const solar=(i%24)+LON/15;                    // UTC + longitude → solar time
  const H=(solar-12)*15*Math.PI/180;            // hour angle
  const dec=declRad(i);
  const el=Math.asin(Math.sin(LAT)*Math.sin(dec)+Math.cos(LAT)*Math.cos(dec)*Math.cos(H));
  return {H,el};
}

/* ---------- micro wind turbine power curve ---------- */
function windPower(ws10,rated){                 // ws10 m/s at 10 m, rated kW
  const v=ws10*0.84;                            // hub ~3 m
  if(v<2||v>22) return 0;                       // cut-in 2 m/s, cut-out 22
  const p=Math.pow(v,3), p1=8, p2=Math.pow(8,3);
  return rated*clamp((p-p1)/(p2-p1),0,1);
}

/* ---------- household load shapes ---------- */
const BASE_SHAPE=[0.55,0.5,0.46,0.44,0.48,0.7,1.12,1.36,1.15,0.95,0.9,0.96,
                  1.0,0.95,0.9,0.96,1.12,1.38,1.62,1.56,1.36,1.16,0.9,0.7];
const DHW_SHAPE=[0.35,0.3,0.3,0.35,0.6,1.3,2.2,2.6,1.2,1.0,1.2,1.4,
                 1.5,1.3,1.2,1.2,1.4,2.0,2.6,2.4,1.6,1.1,0.7,0.45];
const ANNUAL_BASE=2500, ANNUAL_DHW=1100;
const baseProfile=new Float64Array(N), dhwProfile=new Float64Array(N);
const wBoiler=new Float64Array(N), wAc=new Float64Array(N), wCook=new Float64Array(N);
(function(){
  let sB=0,sD=0; for(let i=0;i<N;i++){const h=i%24;sB+=BASE_SHAPE[h];sD+=DHW_SHAPE[h];}
  const kB=ANNUAL_BASE/sB,kD=ANNUAL_DHW/sD;
  for(let i=0;i<N;i++){const h=i%24;baseProfile[i]=BASE_SHAPE[h]*kB;dhwProfile[i]=DHW_SHAPE[h]*kD;}
  let a=0,b=0,c=0;
  for(let i=0;i<N;i++){const T=D.t[i]/10,h=i%24;
    wBoiler[i]=0.35+Math.max(0,(16-T))/16;
    wAc[i]=Math.max(0,(T-23))/8;
    wCook[i]=(h===12?2.2:(h>=18&&h<=20?2.6:0.35));
    a+=wBoiler[i];b+=wAc[i];c+=wCook[i];}
  const ka=1500/Math.max(a,1),kb=900/Math.max(b,1),kc=700/c;
  for(let i=0;i<N;i++){wBoiler[i]*=ka;wAc[i]*=kb;wCook[i]*=kc;}
})();

/* ---------- heat pump ---------- */
function flowTemp(Tout){return clamp(35+0.55*(15-Tout),28,55);}
function cop(Tout,water,source){
  const Tflow=flowTemp(Tout);
  const Tc=(water?52:Tflow)+273.15;
  const Te=(source==='ground'?GROUND_T:Math.max(-18,Tout-3))+273.15;
  const eta=(source==='ground')?0.40:0.37;
  return Math.max(1.2,eta*Tc/(Tc-Te));
}
const H_FOR=[300,200,140,85];
const INS_LABEL=['лоша','средна','добра','санирана'];

/* ---------- state ---------- */
const state={ pvKwp:6, windKw:1.0, windSite:1.0, battKwh:10, evKwh:60, ins:2, tset:21, source:'ground',
  v2h:true, v2g:true, v2gShare:50, evHome:false, tou:true, peakStart:18, peakEnd:22,
  hour:3996, playing:false, speed:24,
  sys:{pv:true,wind:true,hp:true,batt:true,ev:true},
  app:{boiler:false,ac:false,cook:false} };
const params=()=>({pvKwp:state.pvKwp,windKw:state.windKw,windSite:state.windSite,battKwh:state.battKwh,evKwh:state.evKwh,
  ins:state.ins,tset:state.tset,source:state.source,v2h:state.v2h,v2g:state.v2g,v2gShare:state.v2gShare,tou:state.tou,
  peakStart:state.peakStart,peakEnd:state.peakEnd,
  sys:{...state.sys},app:{...state.app}});

function inPeak(p,h){ if(p.peakStart<=p.peakEnd) return h>=p.peakStart&&h<p.peakEnd;
                      return h>=p.peakStart||h<p.peakEnd; }

/* ---------- one full-year simulation ---------- */
function simulate(p){
  const H=H_FOR[p.ins];
  const pv=new Float64Array(N), wind=new Float64Array(N), load=new Float64Array(N), hpEl=new Float64Array(N),
        heatTh=new Float64Array(N), socArr=new Float64Array(N), evArr=new Float64Array(N),
        gridArr=new Float64Array(N), battFlow=new Float64Array(N), evFlow=new Float64Array(N),
        impArr=new Float64Array(N), expArr=new Float64Array(N), v2gArr=new Float64Array(N);
  let soc=p.sys.batt?p.battKwh*0.5:0, evSoc=0.8;
  let pvGen=0,windGen=0,loadTot=0,imp=0,exp=0,bill=0,co2=0,unmet=0,unmetHrs=0;
  let evDis=0,evChg=0,evCost=0,v2hSave=0,v2gEnergy=0,v2gRevenue=0;
  const monthlyPv=new Array(12).fill(0),monthlyWind=new Array(12).fill(0),monthlyHeat=new Array(12).fill(0);
  const mdays=[31,29,31,30,31,30,31,31,30,31,30,31];
  const monthOf=new Int8Array(N); let acc=0,m=0;
  for(let i=0;i<N;i++){ if(acc>=mdays[m]*24){m=Math.min(11,m+1);acc=0;} monthOf[i]=m; acc++; }

  for(let i=0;i<N;i++){
    const Tout=D.t[i]/10, hod=localHour(i), dow=Math.floor(i/24)%7;
    const pvKW=p.sys.pv?(D.p[i]/1000)*p.pvKwp:0;
    const windKW=p.sys.wind?windPower((D.w[i]/10)*(p.windSite||1),p.windKw):0;
    const extra=(p.app.boiler?wBoiler[i]:0)+(p.app.ac?wAc[i]:0)+(p.app.cook?wCook[i]:0);
    const baseEl=baseProfile[i]+extra, dhw=dhwProfile[i];
    const dTh=p.tset-(Tout+2);
    const spaceTh=dTh>0?H*dTh/1000:0;
    const heat=spaceTh+dhw;
    let elHeat,capTh;
    if(p.sys.hp){const cS=cop(Tout,false,p.source),cW=cop(Tout,true,p.source);
      elHeat=spaceTh/cS+dhw/cW;capTh=HP_MAX_THERMAL;}
    else{elHeat=heat;capTh=RES_MAX_THERMAL;}
    if(heat>capTh){unmet+=heat-capTh;unmetHrs++;elHeat*=capTh/heat;}

    const home=p.evHome||(hod>=18||hod<7);
    if(p.sys.ev&&hod===7&&dow<5){evSoc=Math.max(EV_RESERVE,evSoc-EV_COMMUTE/p.evKwh);}
    let loadEl=baseEl+elHeat;
    const night=(hod>=23||hod<5);
    let gridCharge=0;
    if(p.sys.ev&&home&&night&&evSoc<0.9){
      gridCharge=Math.min(3.7,(0.9-evSoc)*p.evKwh/EV_EFF);
      loadEl+=gridCharge; evSoc+=gridCharge*EV_EFF/p.evKwh; evChg+=gridCharge;
    }
    let surplus=pvKW+windKW-loadEl, battF=0;
    if(p.sys.batt&&p.battKwh>0){
      if(surplus>0){const room=(p.battKwh-soc)/BATT_EFF,c=Math.min(surplus,Math.max(0,room));
        soc+=c*BATT_EFF;surplus-=c;battF=-c;}
      else{const need=-surplus,avail=soc*BATT_EFF,d=Math.min(need,avail);
        soc-=d/BATT_EFF;surplus+=d;battF=d;}
    }
    let evF=0;
    if(p.sys.ev&&home){
      if(surplus>0){const room=(1-evSoc)*p.evKwh/EV_EFF,c=Math.min(surplus,Math.max(0,room));
        evSoc+=c*EV_EFF/p.evKwh;surplus-=c;evF=-c;evChg+=c;}
      else if(p.v2h&&!night){
        const need=-surplus,avail=Math.max(0,(evSoc-EV_RESERVE))*p.evKwh*EV_EFF,d=Math.min(need,avail);
        evSoc-=d/(p.evKwh*EV_EFF);surplus+=d;evF=d;evDis+=d;
      }
    }
    // --- V2G: sell part of the pack to the grid during peak (Amber/BYD model) ---
    let v2gE=0;
    const price0=p.tou?(inPeak(p,hod)?PEAK_EUR:OFFPEAK_EUR):FLAT_EUR;
    if(p.sys.ev&&p.v2g&&home&&inPeak(p,hod)){
      const shareCap=(p.v2gShare/100)*p.evKwh;
      const aboveReserve=Math.max(0,evSoc*p.evKwh-EV_RESERVE*p.evKwh);
      const room=Math.min(aboveReserve,shareCap);
      v2gE=Math.min(room,3.7);                       // bidirectional charger ~3.7 kW
      if(v2gE>0){ evSoc-=v2gE/(p.evKwh*EV_EFF); v2gEnergy+=v2gE; v2gRevenue+=v2gE*price0; }
    }
    let gI=0,gE=0; if(surplus>0)gE=surplus; else gI=-surplus;
    const price=price0;
    if(gridCharge>0) evCost+=gridCharge*price;
    if(evF>0) v2hSave+=evF*price;
    bill+=gI*price-gE*EXPORT_EUR-v2gE*price;
    co2+=gI*CO2_G_PER_KWH/1000;
    imp+=gI;exp+=gE;pvGen+=pvKW;windGen+=windKW;loadTot+=loadEl;

    pv[i]=pvKW;wind[i]=windKW;load[i]=loadEl;hpEl[i]=elHeat;heatTh[i]=heat;
    socArr[i]=soc;evArr[i]=evSoc;gridArr[i]=gI-gE;battFlow[i]=battF;evFlow[i]=evF;
    impArr[i]=gI;expArr[i]=gE;v2gArr[i]=v2gE;
    monthlyPv[monthOf[i]]+=pvKW;monthlyWind[monthOf[i]]+=windKW;monthlyHeat[monthOf[i]]+=heat;
  }
  return {pv,wind,load,hpEl,heatTh,socArr,evArr,gridArr,battFlow,evFlow,impArr,expArr,v2gArr,
    pvGen,windGen,loadTot,imp,exp,bill,co2,unmet,unmetHrs,evDis,evChg,evCost,v2hSave,v2gEnergy,v2gRevenue,
    selfsuf:loadTot>0?100*(loadTot-imp)/loadTot:100,
    selfcon:(pvGen+windGen)>0?100*((pvGen+windGen)-exp)/(pvGen+windGen):0,
    comfort:100*(1-unmetHrs/N),monthlyPv,monthlyWind,monthlyHeat,H};
}

/* ---------- results ---------- */
let Y=null,BASE=null;
function recompute(){
  Y=simulate(params());
  BASE=simulate({...params(),sys:{pv:false,wind:false,hp:false,batt:false,ev:false}});
  if(typeof window!=='undefined'){window.__Y=Y;window.__BASE=BASE;}
}

/* ---------- formatting ---------- */
const fmt=(v,d=0)=>v.toLocaleString('bg-BG',{minimumFractionDigits:d,maximumFractionDigits:d});
const eur=v=>fmt(v,0)+' €';
const fmtK=v=>{const a=Math.abs(v);return a>=1000?fmt(v/1000,1)+' хил':fmt(v,0);};

/* ---------- metrics ---------- */
function setDelta(el,txt,good){el.textContent=txt;el.style.color=txt?(good?'#3ddc84':'#ff6b6e'):'var(--muted)';}
function renderMetrics(){
  $('#mSelfsuf').textContent=fmt(Y.selfsuf,0)+'%';
  $('#mSelfcon').textContent=fmt(Y.selfcon,0)+'%';
  $('#mBill').textContent=eur(Y.bill);
  $('#mCo2').textContent=fmt(Y.co2/1000,1)+' т';
  $('#mComfort').textContent=fmt(Y.comfort,1)+'%';
  $('#mComfort').style.color=(Y.comfort<95?'#ff6b6e':Y.comfort<99.5?'#ffb020':'#e8eef4');
  $('#mV2h').textContent=fmtK(Y.evDis)+' kWh';
  $('#mImp').textContent=fmtK(Y.imp)+' kWh';
  $('#mExp').textContent=fmtK(Y.exp)+' kWh';
  const dBill=Y.bill-BASE.bill,dCo2=(Y.co2-BASE.co2)/1000,dSuf=Y.selfsuf-BASE.selfsuf;
  if(Math.abs(dBill)>1) setDelta($('#dBill'),(dBill<0?'−':'+')+eur(Math.abs(dBill))+' спр. гол дом',dBill<0);
  else $('#dBill').textContent='= колкото гол дом';
  if(Math.abs(dCo2)>0.02) setDelta($('#dCo2'),(dCo2<0?'−':'+')+fmt(Math.abs(dCo2),1)+' т',dCo2<0);
  else $('#dCo2').textContent='';
  setDelta($('#dSelfsuf'),(dSuf>0.5?'+':dSuf<-0.5?'−':'')+fmt(Math.abs(dSuf),0)+'%',dSuf>0);
  // EV economics: charging cost vs V2H saving
  if(Y.evChg>1||Y.evDis>1||Y.v2gEnergy>1){
    const parts=['заряд '+eur(Y.evCost)+'/г'];
    if(Y.evDis>1) parts.push('V2H '+eur(Y.v2hSave));
    if(Y.v2gEnergy>1) parts.push('V2G приход '+eur(Y.v2gRevenue));
    setDelta($('#dV2h'),parts.join(' · '),(Y.v2hSave+Y.v2gRevenue)>Y.evCost);
  } else $('#dV2h').textContent='';
}

/* ---------- live + scene ---------- */
let cur={},fanRot=0,windRot=0,curIdx=0;
function updateLive(){
  const i0=clamp(Math.round(state.hour),0,N-1);
  const pv=Y.pv[i0],wind=Y.wind[i0],hp=Y.hpEl[i0],load=Y.load[i0];
  const gI=Y.impArr[i0],gE=Y.expArr[i0];
  const soc=Y.socArr[i0],ev=Y.evArr[i0]*100,heat=Y.heatTh[i0];
  const v2h=(Y.evFlow[i0]>0?Y.evFlow[i0]:0), v2g=(Y.v2gArr[i0]||0);
  cur={pv,wind,hp,load,imp:gI,exp:gE,soc,ev,heat,v2h,v2g,grid:gI-gE};
  $('#lPv').textContent=fmt(pv,1)+' kW';
  $('#lWind').textContent=fmt(wind,2)+' kW';
  $('#lHp').textContent=fmt(hp,1)+' kW';
  $('#lLoad').textContent=fmt(load,1)+' kW';
  $('#lImp').textContent=fmt(gI,1)+' kW';
  $('#lExp').textContent=fmt(gE,1)+' kW';
  $('#lV2h').textContent=fmt(v2h,1)+' kW'; $('#lV2g').textContent=fmt(v2g,1)+' kW';
  const ld=localDate(i0);
  const mn=['ян','фев','мар','апр','май','юни','юли','авг','сеп','окт','ное','дек'];
  $('#nowDate').textContent=`${ld.d} ${mn[ld.mo]} 2020`;
  $('#nowHod').textContent=String(ld.h).padStart(2,'0')+':00';
  renderScene(i0);
}

function renderScene(i0){
  const {H,el}=sunGeom(i0);
  const g=D.g[i0]||0;
  const elDeg=el*180/Math.PI;
  const day=elDeg>4, dusk=elDeg>-2&&elDeg<=4, night=elDeg<=-2;
  // sky
  const sky=$('#sky');
  sky.setAttribute('fill', night?'url(#skyNight)':dusk?'url(#skyDusk)':'url(#skyDay)');
  const bright=clamp(g/500,0,1);
  $('#sceneglow').style.boxShadow=night?'inset 0 0 140px rgba(12,26,54,0.6)'
    :'inset 0 0 140px rgba(127,178,234,'+(0.06+0.10*bright).toFixed(2)+')';
  // sun on real arc
  const sun=$('#sun'),gl=$('#sunGlowC');
  if(elDeg>-6){
    const sx=450-Math.sin(H)*340, sy=250-Math.sin(el)*250;
    sun.setAttribute('cx',sx.toFixed(0)); sun.setAttribute('cy',Math.max(20,sy).toFixed(0));
    gl.setAttribute('cx',sx.toFixed(0)); gl.setAttribute('cy',Math.max(20,sy).toFixed(0));
    sun.setAttribute('fill', dusk?'#ffb072':'#ffe27a');
    sun.setAttribute('r', dusk?30:26);
    sun.setAttribute('opacity',1); gl.setAttribute('opacity',clamp(0.35+bright*0.6,0.3,0.95));
  } else { sun.setAttribute('opacity',0); gl.setAttribute('opacity',0); }
  // stars
  const stars=$('#stars');
  if(night&&stars.childNodes.length===0){let s='';
    for(let k=0;k<46;k++){const x=Math.random()*900,y=Math.random()*230,r=Math.random()*1.3+0.4;
      s+=`<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(1)}" fill="#dbe6ff"/>`;}
    stars.innerHTML=s;}
  stars.setAttribute('opacity', night?0.85:0);
  // windows
  const ld=localDate(i0), lit=(ld.h>=17||ld.h<7);
  ['#winLight1','#winLight2'].forEach(id=>{const e2=$(id);if(e2)e2.setAttribute('opacity',lit?0.85:0);});

  const sys=state.sys;
  // PV
  const pvOn=sys.pv&&state.pvKwp>0;
  $('#pvPanels').style.opacity=pvOn?1:0.18;
  const pvFrac=pvOn?clamp(cur.pv/Math.max(0.5,state.pvKwp),0,1):0;
  $$('.pv polygon').forEach(e2=>{e2.setAttribute('fill',pvFrac>0.03?
    `rgba(${(40+215*pvFrac)|0},${(90+150*pvFrac)|0},${(140+60*pvFrac)|0},1)`:'url(#pvG)');});
  // wind
  const wOn=sys.wind&&state.windKw>0;
  $('#windUnit').style.opacity=wOn?1:0.2;
  $('#windTxt').textContent=wOn?(cur.wind>0?cur.wind.toFixed(2)+' kW':'0.00 kW · тихо'):'—';
  /* blades are animated in the rAF loop */
  // heat pump
  $('#hpUnit').style.opacity=sys.hp?1:0;
  $('#hpOffIcon').style.opacity=sys.hp?0:1;
  $('#boreholes').style.opacity=(sys.hp&&state.source==='ground')?1:0;
  const Tout=D.t[i0]/10;
  if(sys.hp){const cS=cop(Tout,false,state.source);
    $('#hpCop').textContent='COP '+cS.toFixed(1);$('#hpCop').setAttribute('fill','#7fe0a8');
    if(cur.hp>0.05){fanRot+=cur.hp*7;$('#hpBlades').setAttribute('transform',`rotate(${fanRot} 284 298)`);}}
  else{$('#hpCop').textContent='⚡ 1:1';$('#hpCop').setAttribute('fill','#ffb020');}
  $('#groundTempTxt').textContent=state.source==='ground'?GROUND_T.toFixed(1)+' °C':Tout.toFixed(1)+' °C';
  // battery
  const bOn=sys.batt&&state.battKwh>0;
  $('#battUnit').style.opacity=bOn?1:0.22;
  const bp=bOn?clamp(cur.soc/Math.max(1,state.battKwh)*100,0,100):0;
  $$('#battCells .bc').forEach((c,k)=>{c.setAttribute('opacity',bp>=(k+1)*25-8?1:0.12);});
  $('#battTxt').textContent=bOn?bp.toFixed(0)+'%':'—';
  // EV
  const eOn=sys.ev,home=state.evHome||(ld.h>=18||ld.h<7);
  $('#evGroup').style.opacity=eOn?(home?1:0.4):0.15;
  $('#evTxt').textContent=eOn?'EV '+cur.ev.toFixed(0)+'%':'EV —';
  $('#evCable').setAttribute('opacity',(eOn&&home&&state.v2h)?0.9:0);
  // grid
  const gt=$('#gridTxt');
  if(cur.imp<0.05&&cur.exp<0.05){gt.textContent='—';gt.setAttribute('fill','#8b93a0');}
  else if(cur.imp>=cur.exp){gt.textContent='внос '+cur.imp.toFixed(1)+' kW';gt.setAttribute('fill','#ff8a8d');}
  else{gt.textContent='износ '+cur.exp.toFixed(1)+' kW';gt.setAttribute('fill','#7fe0a8');}
}

/* ---------- particles ---------- */
const flows=[];
function initFlows(){
  const cfg={pGround:{c:'#ff9f43',n:5,r:3.4,f:0.3},pHeat:{c:'#ff9f43',n:4,r:3.4,f:0.3},
    pPv:{c:'#ffd93d',n:6,r:3.4,f:0.3},pWind:{c:'#8ffaea',n:8,r:4.6,f:0.65},
    pBatt:{c:'#4dabf7',n:4,r:3.4,f:0.3},pEv:{c:'#4dabf7',n:4,r:3.4,f:0.3},
    pGrid:{c:'#e5484d',n:6,r:3.4,f:0.3}};
  const g=$('#flows');
  Object.keys(cfg).forEach(id=>{
    const path=document.getElementById(id);if(!path)return;
    const len=path.getTotalLength(),arr=[];
    for(let k=0;k<cfg[id].n;k++){
      const c=document.createElementNS('http://www.w3.org/2000/svg','circle');
      c.setAttribute('r',cfg[id].r);c.setAttribute('fill',cfg[id].c);c.setAttribute('filter','url(#glow)');
      c.style.opacity=0;g.appendChild(c);arr.push({el:c,phase:k/cfg[id].n});}
    flows.push({id,path,len,arr,color:cfg[id].c,r:cfg[id].r,floor:cfg[id].f});
  });
}
function rateFor(id){
  const i=curIdx;
  switch(id){
    case 'pGround': return state.sys.hp&&state.source==='ground'?clamp(cur.heat||0,0,20):0;
    case 'pHeat': return clamp(cur.heat||0,0,20);
    case 'pPv': return state.sys.pv?clamp(cur.pv||0,0,20):0;
    case 'pWind': return state.sys.wind?clamp((cur.wind||0)*12,0,20):0;
    case 'pBatt': return state.sys.batt?Math.abs(Y.battFlow[i]||0):0;
    case 'pEv': return state.sys.ev?Math.abs(Y.evFlow[i]||0):0;
    case 'pGrid': return Math.abs((cur.imp||0)-(cur.exp||0));
  }
  return 0;
}
function stepParticles(dt){
  for(const f of flows){
    const rate=Math.abs(rateFor(f.id)),show=rate>0.02;
    const speed=(f.id==='pWind'?0.30:0.12)+Math.min(rate,10)*0.24;
    const col=f.id==='pGrid'?((cur.imp||0)>(cur.exp||0)?'#e5484d':'#3ddc84'):f.color;
    for(const p of f.arr){
      if(show){p.phase=(p.phase+speed*dt)%1;
        const pt=f.path.getPointAtLength(p.phase*f.len);
        p.el.setAttribute('cx',pt.x);p.el.setAttribute('cy',pt.y);p.el.setAttribute('fill',col);
        p.el.style.opacity=clamp(f.floor+rate*0.09,f.floor,1);}
      else p.el.style.opacity=0;
    }
  }
}

/* ---------- charts ---------- */
function renderDayChart(){
  const svg=$('#dayChart'),W=560,Hh=190,pad=6,base=Math.min(Math.floor(state.hour/24)*24,N-24);
  const off=utcOffset(base);
  const pv=[],wind=[],load=[],imp=[],exp=[],locals=[];
  for(let lh=0;lh<24;lh++){
    const utc=(lh-off+48)%24, k=clamp(base+utc,0,N-1);
    pv.push(Y.pv[k]);wind.push(Y.wind[k]);load.push(Y.load[k]);
    imp.push(Y.impArr[k]);exp.push(Y.expArr[k]);locals.push(lh);}
  const maxV=Math.max(1,...pv,...wind,...load,...imp,...exp);
  const x=i=>pad+i*(W-2*pad)/23,y=v=>Hh-pad-v*(Hh-2*pad)/maxV;
  let s='';
  // peak window shading (local hours)
  const ps=state.peakStart,pe=state.peakEnd;
  const inWin=lh=>ps<=pe?(lh>=ps&&lh<pe):(lh>=ps||lh<pe);
  for(let lh=0;lh<24;lh++){ if(state.tou&&inWin(lh)){
    s+=`<rect x="${x(lh)-6}" y="${pad}" width="12" height="${Hh-2*pad}" fill="rgba(229,72,77,0.07)"/>`;}}
  for(let q=1;q<=3;q++){const yy=Hh-pad-(Hh-2*pad)*q/4;
    s+=`<line x1="${pad}" y1="${yy}" x2="${W-pad}" y2="${yy}" stroke="#1a2530"/>`;}
  s+=`<text x="${pad}" y="${pad+9}" fill="#8592a2" font-size="9" font-family="ui-monospace,monospace">kW · макс ${maxV.toFixed(1)} · пик ${ps}:00–${pe}:00</text>`;
  // wind area (teal, behind pv)
  let dw=`M ${x(0)} ${y(wind[0])}`;for(let i=1;i<24;i++)dw+=` L ${x(i)} ${y(wind[i])}`;
  s+=`<path d="${dw} L ${x(23)} ${Hh-pad} L ${x(0)} ${Hh-pad} Z" fill="rgba(100,210,192,0.20)"/>`;
  s+=`<path d="${dw}" fill="none" stroke="#64d2c0" stroke-width="1.6"/>`;
  // pv area
  let dp=`M ${x(0)} ${y(pv[0])}`;for(let i=1;i<24;i++)dp+=` L ${x(i)} ${y(pv[i])}`;
  s+=`<path d="${dp} L ${x(23)} ${Hh-pad} L ${x(0)} ${Hh-pad} Z" fill="rgba(255,217,61,0.22)"/>`;
  s+=`<path d="${dp}" fill="none" stroke="#ffd93d" stroke-width="2"/>`;
  // import/export bars
  for(let i=0;i<24;i++){
    if(imp[i]>0.02){const hgt=(Hh-2*pad)*imp[i]/maxV;
      s+=`<rect x="${x(i)-6}" y="${Hh-pad-hgt}" width="6" height="${hgt}" fill="rgba(229,72,77,0.55)"/>`;}
    if(exp[i]>0.02){const hgt=(Hh-2*pad)*exp[i]/maxV;
      s+=`<rect x="${x(i)}" y="${Hh-pad-hgt}" width="6" height="${hgt}" fill="rgba(61,220,132,0.5)"/>`;}
  }
  let dl=`M ${x(0)} ${y(load[0])}`;for(let i=1;i<24;i++)dl+=` L ${x(i)} ${y(load[i])}`;
  s+=`<path d="${dl}" fill="none" stroke="#7aa2c8" stroke-width="2"/>`;
  s+=`<line x1="0" y1="${Hh-pad}" x2="${W}" y2="${Hh-pad}" stroke="#243040"/>`;
  // static SVG from numeric values only — no untrusted input
  svg.innerHTML=s;
}
function renderSeasonChart(){
  const svg=$('#seasonChart'),W=560,Hh=190,pad=8;
  const mn=['J','F','M','A','M','J','J','A','S','O','N','D'];
  const pv=Y.monthlyPv,wind=Y.monthlyWind,heat=Y.monthlyHeat;
  const maxV=Math.max(...pv,...wind,...heat,1);
  const gw=(W-2*pad)/12,bw=gw*0.22;
  let s='';
  s+=`<rect x="${pad}" y="${pad}" width="${gw*3}" height="${Hh-2*pad}" fill="rgba(77,171,247,0.05)"/>`;
  for(let q=1;q<=3;q++){const yy=Hh-pad-(Hh-2*pad)*q/4;
    s+=`<line x1="${pad}" y1="${yy}" x2="${W-pad}" y2="${yy}" stroke="#1a2530"/>`;}
  s+=`<text x="${pad}" y="${pad+9}" fill="#8592a2" font-size="9" font-family="ui-monospace,monospace">kWh/мес · макс ${Math.round(maxV)}</text>`;
  for(let i=0;i<12;i++){
    const x0=pad+i*gw;
    const hp_=(Hh-2*pad)*pv[i]/maxV,hw=(Hh-2*pad)*wind[i]/maxV,ht=(Hh-2*pad)*heat[i]/maxV;
    s+=`<rect x="${x0+gw*0.06}" y="${Hh-pad-hp_}" width="${bw}" height="${hp_}" fill="#ffd93d" rx="2"/>`;
    s+=`<rect x="${x0+gw*0.06+bw+2}" y="${Hh-pad-hw}" width="${bw}" height="${hw}" fill="#64d2c0" rx="2"/>`;
    s+=`<rect x="${x0+gw*0.06+2*bw+4}" y="${Hh-pad-ht}" width="${bw}" height="${ht}" fill="#ff9f43" rx="2"/>`;
    s+=`<text x="${x0+gw/2}" y="${Hh-pad+13}" text-anchor="middle" fill="#8592a2" font-size="10">${mn[i]}</text>`;
  }
  svg.innerHTML=s;
}

/* ---------- tooltips ---------- */
const TIPS={
 bg:{selfsuf:'Автономност: каква част от годишното потребление на дома идва от собствените ти системи, вместо от мрежата. 100% значи, че никога не купуваш ток.',
  bill:'Годишна сметка само за електричество: платено на мрежата минус продаденото. НЕ включва покупната цена на панели, батерия или термопомпа — това е инвестиция, отделен разход.',
  co2:'CO₂ от тока, внесен от мрежата (275 g/kWh за България). Собственото производство се брои за нула.',
  comfort:'Дял от часовете, в които отоплението успява да поддържа зададената температура. При слаба изолация и малка мощност пада.',
  selfcon:'Колко от произведеното ползваш ти, вместо да го продаваш. Остатъкът се изнася в мрежата на ниска цена.',
  v2h:'Ток, който колата е върнала на дома. Зарежда се нощем на евтина тарифа и отдава ток вечер. „заряд X“ е цената на зареждането.',
  imp:'Годишно количество ток, купено от мрежата.',exp:'Годишно количество ток, продадено на мрежата.',
  systems:'Включвай и изключвай системи. Изключена термопомпа = отопление с ток 1:1 (скъпо).',
  apps:'Добави уреди, за да видиш как вдигат сметката: бойлер (зима), климатик (лято), готвене (вечер).',
  sizing:'Размери: PV и вятър дават мощност; батериите — капацитет. По-голямо = повече независимост, но по-скъпо.',
  settings:'Изолация, температура, пикови часове и тарифа. В пиковите часове токът от мрежата е скъп (0.15 €), извън тях е 0.07 €.',
  wind:'Микро-вятърна турбина. В Ловеч вятърът е слаб (ср. 1.8 m/s) и тя дава почти нищо — вятърът има смисъл само на ветровити места.',
  site:'Ветровитост: ×1.0 е реалният вятър в Ловеч. Вдигни до ×2, за да видиш турбина на ветровито място (хълм/крайбрежие).',
  v2g:'V2G (кола към мрежата). По модела на пилота Amber Electric × BYD (ARENA, 1000 домакинства): автоматиката зарежда евтино нощем и продава скъпо в пика. Домакинство печели стотици евро на година; при ценови скок — над 1000 AUD за ден. Дялът казва колко от батерията разрешаваш за търговия. Внимание: моделът е оптимистичен — продава всеки пик на фиксирана цена.'},
 en:{selfsuf:'Self-sufficiency: share of the house demand covered by your own systems instead of the grid. 100% = you never buy power.',
  bill:'Annual electricity bill only: paid to the grid minus sold energy. It does NOT include the purchase price of panels, battery or heat pump — those are investments.',
  co2:'CO₂ from electricity imported from the grid (275 g/kWh for Bulgaria). Own generation counts as zero.',
  comfort:'Share of hours the heating keeps the requested temperature. Drops with poor insulation or small capacity.',
  selfcon:'How much of what you generate you use yourself vs. sell at a low price.',
  v2h:'Energy the car gave back to the house. It charges cheap at night and discharges in the evening. “charge X” is the cost of charging.',
  imp:'Yearly energy bought from the grid.',exp:'Yearly energy sold to the grid.',
  systems:'Switch systems on/off. Heat pump off = resistive heating at 1:1 (expensive).',
  apps:'Add appliances to see them raise the bill: boiler (winter), AC (summer), cooking (evening).',
  sizing:'Sizes: PV and wind give power, batteries give capacity. Bigger = more independence, more cost.',
  settings:'Insulation, temperature, peak hours and tariff. Peak grid power is 0.15 €, off-peak 0.07 €.',
  wind:'Micro wind turbine. Lovech is a weak-wind site (avg 1.8 m/s), so it yields almost nothing here; wind pays off only at windy sites.',
  site:'Windiness: ×1.0 is Lovech\'s real wind. Raise to ×2 to model a windy ridge/coastal site.',
  v2g:'V2G (car to grid). Following the Amber Electric × BYD trial (ARENA, 1,000 homes): automation charges cheap at night and sells at the evening peak. Households earn hundreds a year; during a price spike, over A$1,000 in a day. The share sets how much of the pack you allow for trading. Note: the model is optimistic — it sells every peak at a fixed price.'}
};
let tipEl=null;
function showTip(btn){
  const key=btn.dataset.tip, txt=(TIPS[lang]||TIPS.bg)[key]||'';
  if(!txt) return;
  tipEl.innerHTML=''; tipEl.textContent=txt;
  const r=btn.getBoundingClientRect();
  tipEl.style.display='block';
  const w=Math.min(280,window.innerWidth-24);
  tipEl.style.width=w+'px';
  let left=r.left+r.width/2-w/2; left=Math.max(12,Math.min(left,window.innerWidth-w-12));
  let top=r.bottom+8;
  if(top+140>window.innerHeight) top=r.top-8-tipEl.offsetHeight;
  tipEl.style.left=left+'px'; tipEl.style.top=Math.max(8,top)+'px';
}
function hideTip(){ if(tipEl) tipEl.style.display='none'; }

/* ---------- wiring ---------- */
function refreshAll(){recompute();renderMetrics();renderSeasonChart();refreshDay();}
function refreshDay(){renderDayChart();updateLive();}
function syncUI(){
  $('#sysPv').checked=state.sys.pv;$('#sysWind').checked=state.sys.wind;$('#sysHp').checked=state.sys.hp;
  $('#sysBatt').checked=state.sys.batt;$('#sysEv').checked=state.sys.ev;
  $('#appBoiler').checked=state.app.boiler;$('#appAc').checked=state.app.ac;$('#appCook').checked=state.app.cook;
  ['pv','wind','hp','batt','ev'].forEach(k=>{
    const el=$('#sys'+k[0].toUpperCase()+k.slice(1)); if(el) el.closest('.systog').classList.toggle('on',state.sys[k]);});
  [['boiler','#appBoiler'],['ac','#appAc'],['cook','#appCook']].forEach(([k,id])=>{
    $(id).closest('.systog').classList.toggle('on',state.app[k]);});
}
function bindUI(){
  const bind=(id,key,parse,after)=>{const el=$(id);if(!el)return;
    el.addEventListener('input',()=>{state[key]=parse(el.value);if(after)after();refreshAll();});};
  bind('#sPv','pvKwp',v=>+v,()=>$('#vPv').textContent=state.pvKwp);
  bind('#sWind','windKw',v=>+v,()=>$('#vWind').textContent=state.windKw.toFixed(1));
  bind('#sSite','windSite',v=>+v,()=>$('#vSite').textContent=state.windSite.toFixed(1));
  bind('#sBatt','battKwh',v=>+v,()=>$('#vBatt').textContent=state.battKwh);
  bind('#sEv','evKwh',v=>+v,()=>$('#vEv').textContent=state.evKwh);
  bind('#sIns','ins',v=>+v,()=>$('#vIns').textContent=INS_LABEL[state.ins]);
  bind('#sTset','tset',v=>+v,()=>$('#vTset').textContent=state.tset);
  bind('#sPeakS','peakStart',v=>+v,()=>{$('#vPeakS').textContent=state.peakStart;});
  bind('#sPeakE','peakEnd',v=>+v,()=>{$('#vPeakE').textContent=state.peakEnd;});
  [['#sysPv','pv'],['#sysWind','wind'],['#sysHp','hp'],['#sysBatt','batt'],['#sysEv','ev']].forEach(([id,k])=>{
    $(id).addEventListener('change',e=>{state.sys[k]=e.target.checked;syncUI();refreshAll();});});
  [['#appBoiler','boiler'],['#appAc','ac'],['#appCook','cook']].forEach(([id,k])=>{
    $(id).addEventListener('change',e=>{state.app[k]=e.target.checked;syncUI();refreshAll();});});
  $('#srcGround').addEventListener('change',()=>{state.source='ground';refreshAll();});
  $('#srcAir').addEventListener('change',()=>{state.source='air';refreshAll();});
  $('#tV2h').addEventListener('change',e=>{state.v2h=e.target.checked;refreshAll();});
  $('#tV2g').addEventListener('change',e=>{state.v2g=e.target.checked;refreshAll();});
  bind('#sV2g','v2gShare',v=>+v,()=>$('#vV2g').textContent=state.v2gShare);
  $('#tEvHome').addEventListener('change',e=>{state.evHome=e.target.checked;refreshAll();});
  $('#tTou').addEventListener('change',e=>{state.tou=e.target.checked;refreshAll();});
  $('#btnBare').addEventListener('click',()=>{state.sys={pv:false,wind:false,hp:false,batt:false,ev:false};syncUI();refreshAll();});
  $('#btnFull').addEventListener('click',()=>{state.sys={pv:true,wind:true,hp:true,batt:true,ev:true};syncUI();refreshAll();});
  const scrub=$('#scrub');
  scrub.addEventListener('input',()=>{state.hour=+scrub.value;refreshDay();});
  $('#playBtn').addEventListener('click',togglePlay);
  $$('.spd').forEach(b=>b.addEventListener('click',()=>{state.speed=+b.dataset.h;
    $$('.spd').forEach(x=>x.classList.remove('active'));b.classList.add('active');}));
  $('#months').innerHTML=['ян','фев','мар','апр','май','юни','юли','авг','сеп','окт','ное','дек'].map(n=>`<span>${n}</span>`).join('');
  $('#langBtn').addEventListener('click',toggleLang);
  $('#helpBtn').addEventListener('click',()=>alert(
    'GreenShift · Ниво 1 — Дом\n\n'+
    'Изключи всичко („Гол дом“) и включвай системите една по една — виж как всяка подобрява сметката и CO₂.\n'+
    'Слънцето грее по реалните часове за Ловеч (декември е тъмно до ~8:00 и от ~16:30).\n'+
    'Натисни ⓘ до всяка стойност за обяснение. ⛶ включва режим за проектор.'));
  // fullscreen / projector
  $('#fullBtn').addEventListener('click',togglePresent);
  $('#exitPresent').addEventListener('click',togglePresent);
  // tooltips
  tipEl=$('#tip');
  $$('.info').forEach(b=>{
    b.addEventListener('mouseenter',()=>showTip(b));
    b.addEventListener('focus',()=>showTip(b));
    b.addEventListener('click',e=>{e.preventDefault();showTip(b);});
    b.addEventListener('mouseleave',hideTip);
    b.addEventListener('blur',hideTip);
  });
  document.addEventListener('scroll',hideTip,{passive:true});
}
function togglePlay(){state.playing=!state.playing;$('#playBtn').textContent=state.playing?'❚❚':'▶';}
function togglePresent(){
  const on=document.body.classList.toggle('present');
  if(on){ if(document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(()=>{}); }
  else if(document.fullscreenElement){ document.exitFullscreen().catch(()=>{}); }
  setTimeout(refreshDay,50);
}
document.addEventListener('fullscreenchange',()=>{ if(!document.fullscreenElement && document.body.classList.contains('present')){
  document.body.classList.remove('present'); setTimeout(refreshDay,50);} });

/* ---------- wind animation ---------- */
function animateWind(dt){
  const on=state.sys.wind&&state.windKw>0;
  const w=on?(Y.wind[curIdx]||0):0;
  const frac=on?clamp(w/Math.max(0.08,state.windKw),0,1):0;
  const deg=(on?8+frac*700:0)*dt;       // gentle idle drift, fast when producing
  if(deg>0){ windRot+=deg; const b=$('#windBlades'); if(b) b.setAttribute('transform',`rotate(${windRot.toFixed(1)} 150 215)`); }
  const halo=$('#windHalo'); if(halo) halo.setAttribute('opacity',(on?0.15+frac*0.55:0).toFixed(2));
}

/* ---------- loop ---------- */
let last=performance.now(),acc=0;
function loop(t){
  const dt=Math.min(0.1,(t-last)/1000);last=t;
  if(state.playing){acc+=dt*state.speed;
    if(acc>=1){const step=Math.floor(acc);acc-=step;state.hour=(state.hour+step)%N;
      $('#scrub').value=Math.round(state.hour);refreshDay();}}
  curIdx=clamp(Math.round(state.hour),0,N-1);
  stepParticles(dt);
  animateWind(dt);
  requestAnimationFrame(loop);
}

/* ---------- i18n ---------- */
const LANG={en:{
  selfsuf:'Self-sufficiency',bill:'Bill / year (opex)',co2:'CO₂ / year',comfort:'Comfort',
  selfcon:'Self-consumption',v2h:'From the car (V2H, yr)',imp:'Grid import',exp:'Grid export',
  daytitle:'Current day — 24 h',seastitle:'Seasonal mismatch (key!)',
  systems:'Systems',consumption:'Consumption',sizing:'Sizes',settings:'Settings',
  pv:'Solar',wind:'Wind',hp:'Heat pump',batt:'Battery',car:'Car (V2H)'
}};
const ORIG={};let lang='bg';
function toggleLang(){
  lang=lang==='bg'?'en':'bg';$('#langBtn').textContent=lang==='bg'?'EN':'BG';
  $$('[data-k]').forEach(el=>{const k=el.dataset.k;
    el.textContent=(lang==='en'&&LANG.en[k])?LANG.en[k]:(ORIG[k]||el.textContent);});
  hideTip();
}
function seedI18n(){$$('[data-k]').forEach(el=>{ORIG[el.dataset.k]=el.textContent;});}

/* ---------- boot ---------- */
function boot(){
  if(window.ICONS_HTML){const d=document.createElement('div');d.innerHTML=window.ICONS_HTML;
    document.body.insertBefore(d.firstChild,document.body.firstChild);}
  $('#vPv').textContent=state.pvKwp;$('#vWind').textContent=state.windKw.toFixed(1);$('#vSite').textContent=state.windSite.toFixed(1);
  $('#vBatt').textContent=state.battKwh;$('#vEv').textContent=state.evKwh;
  $('#vTset').textContent=state.tset;$('#vIns').textContent=INS_LABEL[state.ins];$('#vV2g').textContent=state.v2gShare;
  $('#vPeakS').textContent=state.peakStart;$('#vPeakE').textContent=state.peakEnd;
  $('#sPeakS').value=state.peakStart;$('#sPeakE').value=state.peakEnd;
  $('#scrub').value=state.hour;
  seedI18n();syncUI();initFlows();
  recompute();renderMetrics();renderSeasonChart();renderDayChart();updateLive();
  bindUI();
  requestAnimationFrame(loop);
}
document.addEventListener('DOMContentLoaded',boot);
})();
