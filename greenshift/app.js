/* GreenShift — Level 1 engine. Vanilla, offline. */
(function(){
"use strict";
const RAW=window.PVGIS, N=RAW.hours;
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));

/* ---------- decode city data ---------- */
function dec(b64){const s=atob(b64),a=new Uint8Array(s.length);
  for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return new Int16Array(a.buffer);}
const CITY={};
for(const k in RAW.cities){const c=RAW.cities[k];CITY[k]={name:c.name,lat:c.lat,lon:c.lon,p:dec(c.p),t:dec(c.t),w:dec(c.w)};}

/* month index for a 8760 (non-leap) year */
const MONTH_OF=new Int8Array(N),MDAYS=[31,28,31,30,31,30,31,31,30,31,30,31];
{let acc=0,m=0;for(let i=0;i<N;i++){if(acc>=MDAYS[m]*24){m=Math.min(11,m+1);acc=0;}MONTH_OF[i]=m;acc++;}}

/* orientation: monthly output relative to south 35° (approximation) */
const ORIENT={
  south:[1,1,1,1,1,1,1,1,1,1,1,1],
  ew:[0.72,0.80,0.86,0.90,0.92,0.92,0.93,0.92,0.90,0.84,0.74,0.68],
  flat:[0.74,0.84,0.93,1.00,1.05,1.07,1.08,1.06,1.00,0.90,0.78,0.70]
};

/* ---------- physics constants ---------- */
const HP_MAX_THERMAL=7, RES_MAX_THERMAL=9;
const BATT_EFF=0.95, INV_EFF=0.96, INV_RATIO=0.85, EV_EFF=0.93;
const GROUND_T=10, CO2_G_PER_KWH=275;
const EV_KWH_PER_KM=0.18;

/* ---------- state ---------- */
const DEF={
  city:'lovech', tilt:'south', terrain:'open', stress:false,
  pvKwp:6, windKw:1.0, battKwh:10, evKwh:60, v2gShare:50,
  ins:2, tset:21, emitter:'floor', source:'ground',
  peakStart:18, peakEnd:22, tou:true, netMeter:false,
  v2h:true, v2g:true, evHome:false, evKm:25, awayStart:8, awayEnd:17, evMinSoc:30,
  capex:false, pvCost:900, battCost:500, hpCost:12000, v2gCost:1500, windCost:1200, wear:0.03,
  peak:0.15, off:0.07, flat:0.12, exp:0.05,
  hour:3996, playing:false, speed:24,
  sys:{pv:true,wind:true,hp:true,batt:true,ev:true},
  app:{boiler:false,ac:false,cook:false}
};
const state=Object.assign({},DEF,{sys:{...DEF.sys},app:{...DEF.app}});

/* ---------- URL state ---------- */
const URLMAP={city:'c',tilt:'t',terrain:'r',pvKwp:'p',windKw:'w',battKwh:'b',evKwh:'e',v2gShare:'g',
  ins:'i',tset:'h',emitter:'m',source:'s',peakStart:'ps',peakEnd:'pe',tou:'tu',netMeter:'nm',
  v2h:'2h',v2g:'2g',evKm:'km',awayStart:'as',awayEnd:'ae',evMinSoc:'ms',capex:'cx',wear:'wr'};
function saveURL(){
  const o={};
  for(const k in URLMAP){const v=state[k];o[URLMAP[k]]=(typeof v==='boolean')?(v?1:0):v;}
  o.pv=state.sys.pv?1:0;o.wd=state.sys.wind?1:0;o.hp=state.sys.hp?1:0;o.bt=state.sys.batt?1:0;o.ev=state.sys.ev?1:0;
  const q=new URLSearchParams({s:btoa(JSON.stringify(o))}).toString();
  history.replaceState(null,'','?'+q);
}
function loadURL(){
  const q=new URLSearchParams(location.search).get('s'); if(!q)return;
  try{
    const o=JSON.parse(atob(q));const rev={};for(const k in URLMAP)rev[URLMAP[k]]=k;
    const BOOL=new Set(['tou','netMeter','v2h','v2g','capex','stress','evHome']);
    const STR=new Set(['city','tilt','terrain','emitter','source']);
    for(const k in o){const key=rev[k];if(!key)continue;
      state[key]=BOOL.has(key)?!!o[k]:STR.has(key)?String(o[k]):Number(o[k]);}
    if('pv'in o)state.sys.pv=!!o.pv; if('wd'in o)state.sys.wind=!!o.wd;
    if('hp'in o)state.sys.hp=!!o.hp; if('bt'in o)state.sys.batt=!!o.bt; if('ev'in o)state.sys.ev=!!o.ev;
    if(!CITY[state.city])state.city='lovech';
  }catch(e){}
}

/* ---------- household profiles ---------- */
const BASE_SHAPE=[0.55,0.5,0.46,0.44,0.48,0.7,1.12,1.36,1.15,0.95,0.9,0.96,
                  1.0,0.95,0.9,0.96,1.12,1.38,1.62,1.56,1.36,1.16,0.9,0.7];
const DHW_SHAPE=[0.35,0.3,0.3,0.35,0.6,1.3,2.2,2.6,1.2,1.0,1.2,1.4,
                 1.5,1.3,1.2,1.2,1.4,2.0,2.6,2.4,1.6,1.1,0.7,0.45];
const ANNUAL_BASE=2500, ANNUAL_DHW=1100;
const wBoiler=new Float64Array(N),wAc=new Float64Array(N),wCook=new Float64Array(N);
const baseShape=new Float64Array(N),dhwShape=new Float64Array(N);
(function(){
  let sB=0,sD=0;for(let i=0;i<N;i++){const h=i%24;sB+=BASE_SHAPE[h];sD+=DHW_SHAPE[h];}
  const kB=ANNUAL_BASE/sB,kD=ANNUAL_DHW/sD;
  for(let i=0;i<N;i++){const h=i%24;baseShape[i]=BASE_SHAPE[h]*kB;dhwShape[i]=DHW_SHAPE[h]*kD;}
})();
function buildApplianceWeights(C){
  let a=0,b=0,c=0;
  const wB=new Float64Array(N),wA=new Float64Array(N),wC=new Float64Array(N);
  for(let i=0;i<N;i++){const T=C.t[i]/10,h=i%24;
    wB[i]=0.35+Math.max(0,(16-T))/16; wA[i]=Math.max(0,(T-23))/8;
    wC[i]=(h===12?2.2:(h>=18&&h<=20?2.6:0.35));
    a+=wB[i];b+=wA[i];c+=wC[i];}
  const ka=1500/Math.max(a,1),kb=900/Math.max(b,1),kc=700/c;
  for(let i=0;i<N;i++){wB[i]*=ka;wA[i]*=kb;wC[i]*=kc;}
  return {b:wB,a:wA,c:wC};
}
let APPW=buildApplianceWeights(CITY[DEF.city]);

/* ---------- heat pump ---------- */
function copOf(Tout,water,source,emitter){
  const base=emitter==='radiator'?52:35;
  const Tflow=clamp(base+0.45*(15-Tout),base-2,base+18);
  const Tc=(water?Math.max(52,Tflow):Tflow)+273.15;
  const Te=(source==='ground'?GROUND_T:Math.max(-18,Tout-3))+273.15;
  let eta=(source==='ground')?0.40:0.37;
  if(source==='air'&&Tout>-2&&Tout<5) eta*=0.85;   // defrost penalty around 0–4°C
  return Math.max(1.2,eta*Tc/(Tc-Te));
}
const H_FOR=[300,200,140,85], INS_LABEL=['лоша','средна','добра','санирана'], INS_LABEL_EN=['poor','average','good','retrofitted'];

/* ---------- wind ---------- */
function windPower(ws10,rated,terrain){
  const tf=terrain==='open'?1.0:0.70;               // urban rooftop loses to turbulence
  const v=ws10*tf;                        // assumes a ~10 m mast (best case)
  if(v<2||v>22)return 0;
  const p=v*v*v,p1=8,p2=512;
  return rated*clamp((p-p1)/(p2-p1),0,1);
}

/* ---------- local time ---------- */
const DST_START=87,DST_END=298;
const utcOffset=i=>{const d=Math.floor(i/24);return (d>=DST_START&&d<DST_END)?3:2;};
function sunGeom(i){
  const lon=CITY[state.city].lat?CITY[state.city].lon:24.71;
  const solar=(i%24)+lon/15, H=(solar-12)*15*Math.PI/180;
  const n=Math.floor(i/24), dec=23.44*Math.sin(2*Math.PI*(284+n)/365)*Math.PI/180;
  const lat=CITY[state.city].lat*Math.PI/180;
  const el=Math.asin(Math.sin(lat)*Math.sin(dec)+Math.cos(lat)*Math.cos(dec)*Math.cos(H));
  return {H,el};
}
function localDate(i){
  const t=new Date(Date.UTC(2020,0,1)+i*3600e3+utcOffset(i)*3600e3);
  return {d:t.getUTCDate(),mo:t.getUTCMonth(),h:t.getUTCHours()};
}
const inPeak=(p,h)=>p.peakStart<=p.peakEnd?(h>=p.peakStart&&h<p.peakEnd):(h>=p.peakStart||h<p.peakEnd);

/* ---------- simulation ---------- */
function simulate(p){
  const C=CITY[p.city], H=H_FOR[p.ins], O=ORIENT[p.tilt]||ORIENT.south;
  const pv=new Float64Array(N),wind=new Float64Array(N),load=new Float64Array(N),hpEl=new Float64Array(N),
    heatTh=new Float64Array(N),socArr=new Float64Array(N),evArr=new Float64Array(N),gridArr=new Float64Array(N),
    battFlow=new Float64Array(N),evFlow=new Float64Array(N),impArr=new Float64Array(N),expArr=new Float64Array(N),v2gArr=new Float64Array(N);
  let soc=p.sys.batt?p.battKwh*0.5:0, evSoc=0.8;
  let pvGen=0,windGen=0,loadTot=0,loadFixed=0,imp=0,exp=0,bill=0,co2=0,unmet=0,unmetHrs=0;
  let evDis=0,evChg=0,evCost=0,v2hSave=0,v2gEnergy=0,v2gRevenue=0,battDis=0,wearCost=0;
  let peakImp=0, winterImp=0;
  const monthlyPv=new Array(12).fill(0),monthlyWind=new Array(12).fill(0),monthlyHeat=new Array(12).fill(0);

  for(let i=0;i<N;i++){
    const mo=MONTH_OF[i];
    let Tout=C.t[i]/10;
    let pvScale=1, wScale=1;
    if(p.stress&&(mo===11||mo===0||mo===1)){Tout-=6;pvScale=0.85;wScale=1.10;}
    const hod=localDate(i).h, dow=Math.floor(i/24)%7;

    // PV with orientation + inverter clipping
    const dc=(C.p[i]/1000)*p.pvKwp*(O[mo]||1)*(p.sys.pv?1:0)*pvScale;
    const invAC=p.pvKwp*INV_RATIO;                     // typical DC/AC oversizing
    const pvKW=p.sys.pv?Math.min(dc,invAC)*INV_EFF:0; // clipping above inverter rating
    const windKW=p.sys.wind?windPower(C.w[i]/10,p.windKw,p.terrain)*wScale:0;

    const extra=(p.app.boiler?APPW.b[i]:0)+(p.app.ac?APPW.a[i]:0)+(p.app.cook?APPW.c[i]:0);
    const baseEl=baseShape[i]+extra, dhw=dhwShape[i];
    const spaceTh=Math.max(0,H*(p.tset-(Tout+2))/1000);
    const heat=spaceTh+dhw;
    let elHeat,capTh;
    if(p.sys.hp){
      const cS=copOf(Tout,false,p.source,p.emitter),cW=copOf(Tout,true,p.source,p.emitter);
      elHeat=spaceTh/cS+dhw/cW; capTh=HP_MAX_THERMAL;
    } else {elHeat=heat;capTh=RES_MAX_THERMAL;}
    if(heat>capTh){unmet+=heat-capTh;unmetHrs++;elHeat*=capTh/heat;}

    // EV presence
    const away=p.awayStart<=p.awayEnd?(hod>=p.awayStart&&hod<p.awayEnd):(hod>=p.awayStart||hod<p.awayEnd);
    const home=p.evHome||!away;
    const commute=p.evKm*EV_KWH_PER_KM;
    const night=(hod>=23||hod<5);
    if(p.sys.ev&&hod===p.awayStart&&dow<5) evSoc=Math.max(0,evSoc-commute/p.evKwh);

    let loadEl=baseEl+elHeat;
    let gridCharge=0;
    if(p.sys.ev&&home&&night&&evSoc<0.9){
      gridCharge=Math.min(3.7,(0.9-evSoc)*p.evKwh/EV_EFF);
      loadEl+=gridCharge; evSoc+=gridCharge*EV_EFF/p.evKwh; evChg+=gridCharge;
    }
    let evF=gridCharge>0?-gridCharge:0;          // negative = charging (visualised)
    let surplus=pvKW+windKW-loadEl,battF=0;
    if(p.sys.batt&&p.battKwh>0){
      if(surplus>0){const room=(p.battKwh-soc)/BATT_EFF,c=Math.min(surplus,Math.max(0,room));
        soc+=c*BATT_EFF;surplus-=c;battF=-c;}
      else{const need=-surplus,avail=soc*BATT_EFF,d=Math.min(need,avail);
        soc-=d/BATT_EFF;surplus+=d;battF=d;battDis+=d;}
    }
    const floorFrac=Math.max(p.evMinSoc/100, commute/Math.max(1,p.evKwh));
    if(p.sys.ev&&home){
      if(surplus>0){const room=(1-evSoc)*p.evKwh/EV_EFF,c=Math.min(surplus,Math.max(0,room));
        evSoc+=c*EV_EFF/p.evKwh;surplus-=c;evF=-c;evChg+=c;}
      else if(p.v2h&&!night){
        const need=-surplus,avail=Math.max(0,(evSoc-floorFrac))*p.evKwh*EV_EFF,d=Math.min(need,avail);
        evSoc-=d/(p.evKwh*EV_EFF);surplus+=d;evF=d;evDis+=d;
      }
    }
    const basePrice=p.tou?(inPeak(p,hod)?p.peak:p.off):p.flat;
    const v2hFlow=evF>0?evF:0;               // real V2H flow (before V2G reuses evF)
    // V2G export
    let v2gE=0;
    if(p.sys.ev&&p.v2g&&home&&inPeak(p,hod)){
      const shareCap=(p.v2gShare/100)*p.evKwh;
      const above=Math.max(0,(evSoc-floorFrac))*p.evKwh;
      const room=Math.min(above,shareCap);
      v2gE=Math.min(room,3.7);
      if(v2gE>0){evSoc-=v2gE/(p.evKwh*EV_EFF);v2gEnergy+=v2gE;v2gRevenue+=v2gE*basePrice;}
    }
    if(v2hFlow+v2gE>0) evF=v2hFlow+v2gE;      // series = total energy leaving the pack
    let gI=0,gE=0; if(surplus>0)gE=surplus; else gI=-surplus;
    const credit=p.netMeter?basePrice:p.exp;
    const wear=(battF>0?battF:0)*p.wear + v2hFlow*p.wear*1.3 + v2gE*p.wear*1.3;
    wearCost+=wear;
    bill+=gI*basePrice-gE*credit-v2gE*basePrice+wear;
    co2+=(gI-gE-v2gE)*CO2_G_PER_KWH/1000;
    imp+=gI;exp+=gE;pvGen+=pvKW;windGen+=windKW;loadTot+=loadEl;loadFixed+=baseEl+elHeat;
    if(inPeak(p,hod))peakImp+=gI;
    if(mo===11||mo===0||mo===1)winterImp+=gI;
    if(gridCharge>0)evCost+=gridCharge*basePrice;
    if(v2hFlow>0)v2hSave+=v2hFlow*basePrice;

    pv[i]=pvKW;wind[i]=windKW;load[i]=loadEl;hpEl[i]=elHeat;heatTh[i]=heat;
    socArr[i]=soc;evArr[i]=evSoc;gridArr[i]=gI-gE;battFlow[i]=battF;evFlow[i]=evF;
    impArr[i]=gI;expArr[i]=gE;v2gArr[i]=v2gE;
    monthlyPv[mo]+=pvKW;monthlyWind[mo]+=windKW;monthlyHeat[mo]+=heat;
  }
  return {pv,wind,load,hpEl,heatTh,socArr,evArr,gridArr,battFlow,evFlow,impArr,expArr,v2gArr,
    pvGen,windGen,loadTot,loadFixed,imp,exp,bill,co2,unmet,unmetHrs,evDis,evChg,evCost,v2hSave,v2gEnergy,v2gRevenue,
    battDis,wearCost,peakImp,winterImp,
    selfsuf:loadTot>0?100*(loadTot-imp)/loadTot:100,
    selfcon:(pvGen+windGen)>0?100*((pvGen+windGen)-exp)/(pvGen+windGen):0,
    comfort:100*(1-unmetHrs/N),monthlyPv,monthlyWind,monthlyHeat,H};
}

/* ---------- results ---------- */
let Y=null,BASE=null;
const bareParams=()=>({...state,sys:{pv:false,wind:false,hp:false,batt:false,ev:false},
  app:{...state.app},v2h:false,v2g:false});
function recompute(){
  Y=simulate(state);
  BASE=simulate(bareParams());
  window.__Y=Y;window.__BASE=BASE;
}

/* ---------- formatting ---------- */
/* G5 number contract: BG decimal comma, thousands always grouped (bg-BG CLDR skips 4-digit groups, so
   'always' is explicit), typographic minus U+2212, and no "−0,0" (values that round to zero print as zero). */
const fmt=(v,d=0)=>{if(!Number.isFinite(v))return '—';const k=Math.pow(10,d);if(Math.round(Math.abs(v)*k)===0)v=0;
  return v.toLocaleString('bg-BG',{minimumFractionDigits:d,maximumFractionDigits:d,useGrouping:'always'}).replace(/^-/,'\u2212');};
const tr=(bg,en)=>(typeof lang!=='undefined'&&lang==='en')?en:bg;
const eur=(v,d=0)=>fmt(v,d)+' €';
const fmtK=v=>fmt(v,0);   // G5: full grouped figure ("7 424 kWh"); the old "7,4 хил kWh" broke the unit contract

/* ---------- capex ---------- */
function capex(){
  const p=state;
  let c=0;
  if(p.sys.pv)c+=p.pvKwp*p.pvCost;
  if(p.sys.batt)c+=p.battKwh*p.battCost;
  if(p.sys.hp)c+=p.hpCost;
  if(p.sys.ev&&p.v2g)c+=p.v2gCost;
  if(p.sys.wind)c+=p.windKw*p.windCost;
  return c;
}
function economics(){
  const inv=capex();
  const save=BASE.bill-Y.bill;
  const payback=save>1?inv/save:Infinity;
  const r=0.04, n=20, ann=(1-Math.pow(1+r,-n))/r;
  const npv=save*ann-inv;
  const roi=inv>0?(save*n-inv)/inv*100:0;
  return {inv,save,payback,npv,roi};
}

/* ---------- metrics ---------- */
function setDelta(el,txt,good){el.textContent=txt;el.style.color=txt?(good?'var(--c-good)':'var(--c-bad)'):'var(--muted)';}
function renderMetrics(){
  $('#mSelfsuf').textContent=fmt(Y.selfsuf,0)+'%';
  $('#mSelfcon').textContent=fmt(Y.selfcon,0)+'%';
  $('#mBill').textContent=eur(Y.bill);
  $('#mCo2').textContent=fmt(Y.co2/1000,1)+' '+tr('т','t');
  $('#mComfort').textContent=fmt(Y.comfort,1)+'%';
  GSStatus.set($('#mComfort'),Y.comfort<95?'crit':Y.comfort<99.5?'warn':'ok');
  $('#mV2h').textContent=fmtK(Y.evDis)+' / '+fmtK(Y.v2gEnergy)+' kWh';
  $('#mImp').textContent=fmtK(Y.imp)+' kWh';
  $('#mExp').textContent=fmtK(Y.exp+Y.v2gEnergy)+' kWh';
  const dB=Y.bill-BASE.bill,dC=(Y.co2-BASE.co2)/1000,dS=Y.selfsuf-BASE.selfsuf;
  if(Math.abs(dB)>1)setDelta($('#dBill'),(dB<0?'−':'+')+eur(Math.abs(dB))+tr(' спр. гол дом',' vs bare home'),dB<0); else $('#dBill').textContent=tr('= колкото гол дом','= same as bare home');
  if(Math.abs(dC)>0.02)setDelta($('#dCo2'),(dC<0?'−':'+')+fmt(Math.abs(dC),1)+' '+tr('т','t'),dC<0); else $('#dCo2').textContent='';
  setDelta($('#dSelfsuf'),(dS>0.5?'+':dS<-0.5?'−':'')+fmt(Math.abs(dS),0)+'%',dS>0);
  if(Y.evChg>1||Y.v2gEnergy>1||Y.evDis>1){
    const parts=[tr('заряд ','charging ')+eur(Y.evCost)+'/'+tr('г','y')];
    if(Y.evDis>1)parts.push('V2H '+eur(Y.v2hSave));
    if(Y.v2gEnergy>1)parts.push('V2G '+eur(Y.v2gRevenue));
    setDelta($('#dV2h'),parts.join(' · '),(Y.v2hSave+Y.v2gRevenue)>Y.evCost);
  } else $('#dV2h').textContent='';
  // capex row
  $('#capexRow').hidden=!state.capex;
  if(state.capex){
    const e=economics();
    $('#mCapex').textContent=eur(e.inv);
    $('#mPayback').textContent=isFinite(e.payback)?fmt(e.payback,1)+' '+tr('г','y'):tr('няма','never');
    $('#mNpv').textContent=eur(e.npv);
    $('#mRoi').textContent=fmt(e.roi,0)+'%';
  }
}

/* ---------- live + scene ---------- */
let cur={},fanRot=0,windRot=0,curIdx=0;
function updateLive(){
  const i0=clamp(Math.round(state.hour),0,N-1);
  curIdx=i0;   // G7: syncFlows()/rateFor() read curIdx right after this; waiting for rAF loop() left particles one step behind
  const pv=Y.pv[i0],wind=Y.wind[i0],hp=Y.hpEl[i0],load=Y.load[i0];
  const gI=Y.impArr[i0],gE=Y.expArr[i0],v2g=Y.v2gArr[i0]||0;
  cur={pv,wind,hp,load,imp:gI,exp:gE,soc:Y.socArr[i0],ev:Y.evArr[i0]*100,
    heat:Y.heatTh[i0],v2h:(Y.evFlow[i0]>0?Y.evFlow[i0]:0),v2g,grid:gI-gE};
  $('#lPv').textContent=fmt(pv,1)+' kW';$('#lWind').textContent=fmt(wind,2)+' kW';
  $('#lHp').textContent=fmt(hp,1)+' kW';$('#lLoad').textContent=fmt(load,1)+' kW';
  $('#lImp').textContent=fmt(gI,1)+' kW';$('#lExp').textContent=fmt(gE,1)+' kW';
  $('#lV2h').textContent=fmt(cur.v2h,1)+' kW';$('#lV2g').textContent=fmt(v2g,1)+' kW';
  const ld=localDate(i0),mn=lang==='en'?['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']:['ян','фев','мар','апр','май','юни','юли','авг','сеп','окт','ное','дек'];
  $('#nowDate').textContent=`${ld.d} ${mn[ld.mo]} 2020`;
  $('#nowHod').textContent=String(ld.h).padStart(2,'0')+':00';
  GSClock.set(ld.h,ld.d,ld.mo,lang);
  renderScene(i0);
}
function renderScene(i0){
  const {H,el}=sunGeom(i0), elDeg=el*180/Math.PI;
  const night=elDeg<=-2,dusk=elDeg>-2&&elDeg<=4;
  const sky=$('#sky');
  sky.setAttribute('fill',night?'url(#skyNight)':dusk?'url(#skyDusk)':'url(#skyDay)');
  $('#sceneSvg').dataset.sky=night?'night':dusk?'dusk':'day';   // D1: night tint + lights (presentation)
  const bright=clamp((Y.pv[i0]/Math.max(1,state.pvKwp)),0,1);
  $('#sceneglow').style.boxShadow=night?'inset 0 0 140px rgba(12,26,54,0.6)'
    :'inset 0 0 140px rgba(127,178,234,'+(0.06+0.10*bright).toFixed(2)+')';
  const sun=$('#sun'),gl=$('#sunGlowC');
  if(elDeg>-6){
    const sx=450-Math.sin(H)*340, sy=250-Math.sin(el)*250;
    sun.setAttribute('cx',sx.toFixed(0));sun.setAttribute('cy',Math.max(20,sy).toFixed(0));
    gl.setAttribute('cx',sx.toFixed(0));gl.setAttribute('cy',Math.max(20,sy).toFixed(0));
    sun.setAttribute('fill',dusk?'#ffb072':'#ffe27a');sun.setAttribute('r',dusk?30:26);
    sun.setAttribute('opacity',1);gl.setAttribute('opacity',clamp(0.35+bright*0.6,0.3,0.95));
  }else{sun.setAttribute('opacity',0);gl.setAttribute('opacity',0);}
  const stars=$('#stars');
  if(night&&stars.childNodes.length===0){let s='';for(let k=0;k<46;k++){const x=Math.random()*900,y=Math.random()*230,r=Math.random()*1.3+0.4;
    s+=`<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(1)}" fill="#dbe6ff"/>`;}stars.innerHTML=s;}
  stars.setAttribute('opacity',night?0.85:0);
  const ld=localDate(i0),lit=(ld.h>=17||ld.h<7);
  ['#winLight1','#winLight2'].forEach(id=>{const e2=$(id);if(e2)e2.setAttribute('opacity',lit?0.85:0);});

  const sys=state.sys;
  const pvOn=sys.pv&&state.pvKwp>0;
  $('#pvPanels').style.opacity=pvOn?1:0.18;
  const pf=pvOn?clamp(cur.pv/Math.max(0.5,state.pvKwp),0,1):0;
  $$('.pv polygon').forEach(e2=>e2.setAttribute('fill',pf>0.03?
    `rgba(${(40+215*pf)|0},${(90+150*pf)|0},${(140+60*pf)|0},1)`:'url(#pvG)'));
  const wOn=sys.wind&&state.windKw>0;
  $('#windUnit').style.opacity=wOn?1:0.2;
  $('#windTxt').textContent=wOn?(cur.wind>0?fmt(cur.wind,2)+' kW':fmt(0,2)+' kW · '+tr('тихо','calm')):tr('изкл.','off');
  $('#hpUnit').style.opacity=sys.hp?1:0;$('#hpOffIcon').style.opacity=sys.hp?0:1;
  $('#boreholes').style.opacity=(sys.hp&&state.source==='ground')?1:0;
  const Tout=CITY[state.city].t[i0]/10;
  if(sys.hp){const c=copOf(Tout,false,state.source,state.emitter);
    $('#hpCop').textContent='COP '+fmt(c,1);$('#hpCop').style.color='#7fe0a8';
    if(cur.hp>0.05){fanRot+=cur.hp*7;$('#hpBlades').setAttribute('transform',`rotate(${fanRot} 284 298)`);}}
  else{$('#hpCop').textContent='COP '+fmt(1,1);$('#hpCop').style.color='#ffb020';}
  $('#groundTempTxt').textContent=state.source==='ground'?fmt(GROUND_T,1)+' °C':fmt(Tout,1)+' °C';
  const bOn=sys.batt&&state.battKwh>0;
  $('#battUnit').style.opacity=bOn?1:0.22;
  const bp=bOn?clamp(cur.soc/Math.max(1,state.battKwh)*100,0,100):0;
  $$('#battCells .bc').forEach((c,k)=>c.setAttribute('opacity',bp>=(k+1)*25-8?1:0.12));
  $('#battTxt').textContent=bOn?fmt(bp,0)+'%':tr('изкл.','off');
  const eOn=sys.ev, home=state.evHome||!((state.awayStart<=state.awayEnd)?(ld.h>=state.awayStart&&ld.h<state.awayEnd):(ld.h>=state.awayStart||ld.h<state.awayEnd));
  $('#evGroup').style.opacity=eOn?(home?1:0.4):0.15;
  const evFlow=Y.evFlow[i0]||0, evPct=fmt(cur.ev,0)+'%';
  let evState='';
  if(eOn){ if(!home) evState=' · '+tr('навън','away');
    else if(cur.v2g>0.05) evState=' · → '+tr('мрежа','grid');
    else if(evFlow>0.05) evState=' · → '+tr('дом','home');
    else if(evFlow<-0.05) evState=' · ← '+tr('заряд','charging'); }
  $('#evTxt').textContent=eOn?('EV '+evPct+evState):'EV '+tr('изкл.','off');
  $('#evCable').setAttribute('opacity',(eOn&&home&&state.v2h)?0.9:0);
  const gt=$('#gridTxt');
  if(cur.imp<0.05&&cur.exp<0.05){gt.textContent=fmt(0,1)+' kW';gt.style.color='';}
  else if(cur.imp>=cur.exp){gt.textContent=tr('внос ','import ')+fmt(cur.imp,1)+' kW';gt.style.color='#ff8a8d';}
  else{gt.textContent=tr('износ ','export ')+fmt(cur.exp,1)+' kW';gt.style.color='#7fe0a8';}
}

/* ---------- particles ----------
 * Motion is CSS (offset-path), not JS: zero per-frame DOM writes, fully
 * composited. The glow is a radial gradient, never an SVG filter (a filter on a
 * moving node cannot be composited and re-renders every frame).
 * Colours / direction / speed change once per hour, not 60x per second.
 */
const flows=[];
const NS='http://www.w3.org/2000/svg';
const FLOW_CFG={pGround:{c:'#ff9f43',n:5,r:3.4,f:0.3},pHeat:{c:'#ff9f43',n:4,r:3.4,f:0.3},
  pPv:{c:'#ffd93d',n:6,r:3.4,f:0.3},pWind:{c:'#8ffaea',n:8,r:4.6,f:0.65},
  pBatt:{c:'#4dabf7',n:4,r:3.4,f:0.3},pEv:{c:'#4dabf7',n:4,r:3.4,f:0.3},pGrid:{c:'#e5484d',n:6,r:3.4,f:0.3}};
function initFlows(){
  /* A1: particles come from GSMotion (motion.js): 3 depth tiers, jittered speed, size, peak opacity,
     lateral offset, phase and start delay; opacity 0 -> peak -> 0 per loop. Speed = playbackRate. */
  const g=$('#flows'), gh=$('#flowsGlow');
  for(const id in FLOW_CFG){
    const path=document.getElementById(id); if(!path) continue;
    const d=path.getAttribute('d'), cfg=FLOW_CFG[id];
    const mkGrp=parent=>{const grp=document.createElementNS(NS,'g');grp.setAttribute('class','fgrp');grp.dataset.id=id;parent.appendChild(grp);return grp;};
    const cg=mkGrp(g), hg=mkGrp(gh);
    const P=GSMotion.particles(cg,d,{n:cfg.n+3,r:cfg.r,fill:cfg.c,dur:2.4,seed:GSMotion.hash(id),halo:{parent:hg,k:1.9}});
    P.halo.forEach(c=>c.style.color=cfg.c);
    flows.push({id,core:{grp:cg,arr:P.core},halo:{grp:hg,arr:P.halo},flow:P.flow,color:cfg.c,floor:cfg.f,dur:2.4,rate:null});
  }
}
function rateFor(id){
  const i=curIdx;
  switch(id){
    case 'pGround':return state.sys.hp&&state.source==='ground'?clamp(cur.heat||0,0,20):0;
    case 'pHeat':return clamp(cur.heat||0,0,20);
    case 'pPv':return state.sys.pv?clamp(cur.pv||0,0,20):0;
    case 'pWind':return state.sys.wind?clamp((cur.wind||0)*12,0,20):0;
    case 'pBatt':return state.sys.batt?Math.abs(Y.battFlow[i]||0):0;
    case 'pEv':return state.sys.ev?Math.abs(Y.evFlow[i]||0):0;
    case 'pGrid':return Math.abs((cur.imp||0)-(cur.exp||0)-(cur.v2g||0));
  }return 0;
}
/* one write per flow per hour change — never per frame */
function syncFlows(){
  const i=curIdx;
  const netGrid=(cur.imp||0)-(cur.exp||0)-(cur.v2g||0);   // >0 import, <0 export
  for(const f of flows){
    const rate=Math.abs(rateFor(f.id)), show=rate>0.02;
    let col=f.color, dir=1;
    if(f.id==='pGrid'){col=netGrid>0?'#e5484d':'#3ddc84'; dir=netGrid>0?-1:1;}
    else if(f.id==='pEv'){const ev=(Y.evFlow[i]||0); dir=ev>0?-1:1; col=ev>0?'#ffd166':'#4dabf7';}
    else if(f.id==='pBatt'){dir=(Y.battFlow[i]||0)>0?-1:1;}
    const speed=(f.id==='pWind'?0.30:0.12)+Math.min(rate,10)*0.24;   // path lengths / s
    const dur=clamp(1/Math.max(speed,0.06),0.6,9);
    f.dur=dur;
    const op=show?clamp(f.floor+rate*0.09,f.floor,1):0;
    const r=(2.4/dur)*dir;                                         // signed playback rate: reversal decelerates through 0
    if(show&&(f.rate===null||Math.abs(r-f.rate)>0.01)){f.flow.set(r,f.rate===null);f.rate=r;}
    for(const target of [f.core,f.halo]){
      target.grp.style.setProperty('--dur','2.4s');
      target.grp.classList.toggle('rev',dir<0);                    // state only; motion direction = playbackRate sign
      target.grp.classList.toggle('off',!show);
      target.grp.style.opacity=String(target===f.halo?op*0.55:op);  // strength on the group: keyframes own the per-dot fade
      for(const c of target.arr){
        if(target===f.core){ if(c.getAttribute('fill')!==col) c.setAttribute('fill',col); }
        else if(c.style.color!==col) c.style.color=col;
      }
    }
  }
}
const stepParticles=()=>syncFlows();      // kept for GS.tick()/tests
/* ---------- charts ---------- */
function renderDayChart(){
  const svg=$('#dayChart'),W=560,Hh=190,pad=6,base=Math.min(Math.floor(state.hour/24)*24,N-24);
  const off=utcOffset(base),pv=[],wind=[],load=[],imp=[],exp=[];
  for(let lh=0;lh<24;lh++){const utc=(lh-off+48)%24,k=clamp(base+utc,0,N-1);
    pv.push(Y.pv[k]);wind.push(Y.wind[k]);load.push(Y.load[k]);imp.push(Y.impArr[k]);exp.push(Y.expArr[k]);}
  const maxV=Math.max(1,...pv,...wind,...load,...imp,...exp);
  const x=i=>pad+i*(W-2*pad)/23,y=v=>Hh-pad-v*(Hh-2*pad)/maxV;
  let s='';
  const ps=state.peakStart,pe=state.peakEnd,inWin=lh=>ps<=pe?(lh>=ps&&lh<pe):(lh>=ps||lh<pe);
  if(state.tou)for(let lh=0;lh<24;lh++)if(inWin(lh))s+=`<rect x="${x(lh)-6}" y="${pad}" width="12" height="${Hh-2*pad}" fill="rgba(229,72,77,0.07)"/>`;
  for(let q=1;q<=3;q++){const yy=Hh-pad-(Hh-2*pad)*q/4;s+=`<line x1="${pad}" y1="${yy}" x2="${W-pad}" y2="${yy}" stroke="#1a2530"/>`;}
  let dw=`M ${x(0)} ${y(wind[0])}`;for(let i=1;i<24;i++)dw+=` L ${x(i)} ${y(wind[i])}`;
  s+=`<path d="${dw} L ${x(23)} ${Hh-pad} L ${x(0)} ${Hh-pad} Z" fill="rgba(100,210,192,0.20)"/><path d="${dw}" fill="none" stroke="#64d2c0" stroke-width="1.6"/>`;
  let dp=`M ${x(0)} ${y(pv[0])}`;for(let i=1;i<24;i++)dp+=` L ${x(i)} ${y(pv[i])}`;
  s+=`<path d="${dp} L ${x(23)} ${Hh-pad} L ${x(0)} ${Hh-pad} Z" fill="rgba(255,217,61,0.22)"/><path d="${dp}" fill="none" stroke="#ffd93d" stroke-width="2"/>`;
  for(let i=0;i<24;i++){
    if(imp[i]>0.02){const hgt=(Hh-2*pad)*imp[i]/maxV;s+=`<rect x="${x(i)-6}" y="${Hh-pad-hgt}" width="6" height="${hgt}" fill="rgba(229,72,77,0.55)"/>`;}
    if(exp[i]>0.02){const hgt=(Hh-2*pad)*exp[i]/maxV;s+=`<rect x="${x(i)}" y="${Hh-pad-hgt}" width="6" height="${hgt}" fill="rgba(61,220,132,0.5)"/>`;}
  }
  let dl=`M ${x(0)} ${y(load[0])}`;for(let i=1;i<24;i++)dl+=` L ${x(i)} ${y(load[i])}`;
  s+=`<path d="${dl}" fill="none" stroke="#7aa2c8" stroke-width="2"/><line x1="0" y1="${Hh-pad}" x2="${W}" y2="${Hh-pad}" stroke="#243040"/>`;
  svg.innerHTML=s;   // static numeric SVG only
  // G3: tick values at the existing quarter gridlines (same maxV, same y()) — HTML so they stay 12px
  const tv=[0,1,2,3,4].map(q=>maxV*q/4),tl=GSAxis.tickLabels(tv,'kW');
  GSAxis.set(svg,{W,H:Hh,y:tv.map((v,q)=>[Hh-pad-(Hh-2*pad)*q/4,tl[q],q%2===0]),
    note:(lang==='en'?'peak ':'пик ')+`${ps}:00–${pe}:00`});
}
function renderSeasonChart(){
  const svg=$('#seasonChart'),W=560,Hh=190,pad=8,mn=['J','F','M','A','M','J','J','A','S','O','N','D'];
  const pv=Y.monthlyPv,wind=Y.monthlyWind,heat=Y.monthlyHeat;
  const maxV=Math.max(...pv,...wind,...heat,1),gw=(W-2*pad)/12,bw=gw*0.22;
  let s=`<rect x="${pad}" y="${pad}" width="${gw*3}" height="${Hh-2*pad}" fill="rgba(77,171,247,0.05)"/>`;
  for(let q=1;q<=3;q++){const yy=Hh-pad-(Hh-2*pad)*q/4;s+=`<line x1="${pad}" y1="${yy}" x2="${W-pad}" y2="${yy}" stroke="#1a2530"/>`;}
  for(let i=0;i<12;i++){const x0=pad+i*gw;
    const a=(Hh-2*pad)*pv[i]/maxV,b=(Hh-2*pad)*wind[i]/maxV,c=(Hh-2*pad)*heat[i]/maxV;
    s+=`<rect x="${x0+gw*0.06}" y="${Hh-pad-a}" width="${bw}" height="${a}" fill="#ffd93d" rx="2"/>`;
    s+=`<rect x="${x0+gw*0.06+bw+2}" y="${Hh-pad-b}" width="${bw}" height="${b}" fill="#64d2c0" rx="2"/>`;
    s+=`<rect x="${x0+gw*0.06+2*bw+4}" y="${Hh-pad-c}" width="${bw}" height="${c}" fill="#ff9f43" rx="2"/>`;
  }
  svg.innerHTML=s;
  const tv=[0,1,2,3,4].map(q=>maxV*q/4),tl=GSAxis.tickLabels(tv,lang==='en'?'kWh/mo':'kWh/мес');
  GSAxis.set(svg,{W,H:Hh,y:tv.map((v,q)=>[Hh-pad-(Hh-2*pad)*q/4,tl[q],q%2===0]),
    x:mn.map((m,i)=>[pad+i*gw+gw/2,m])});
}

/* ---------- missions ---------- */
function renderMissions(){
  const e=economics();
  const ms=[
    {t:tr('Пиков внос ≈ 0 (18–22)','Peak import ≈ 0 (18–22)'),ok:Y.peakImp<5,d:fmt(Y.peakImp,0)+' kWh/'+tr('г','y')},
    {t:tr('Зимен внос −40% спрямо гол дом','Winter import −40% vs bare home'),ok:Y.winterImp<BASE.winterImp*0.6,d:fmt(Y.winterImp,0)+tr(' срещу ',' vs ')+fmt(BASE.winterImp,0)+' kWh'},
    {t:tr('Автономност ≥ 80% при PV ≤ 8 kWp','Self-sufficiency ≥ 80% with PV ≤ 8 kWp'),ok:Y.selfsuf>=80&&state.pvKwp<=8,d:fmt(Y.selfsuf,0)+'% · '+fmt(state.pvKwp,state.pvKwp%1?1:0)+' kWp'},
    {t:tr('Сметка под 100 €/г','Bill under 100 €/y'),ok:Y.bill<100,d:eur(Y.bill)}
  ];
  $('#mcards').innerHTML=ms.map(m=>`<div class="mcard ${m.ok?'ok':'bad'}"><div class="mt">${m.ok?'✓':'○'} ${m.t}</div><div class="md">${m.d}</div></div>`).join('');
}

/* ---------- compare ---------- */
let pin=null;
function renderCompare(){
  const el=$('#cmpBody');
  if(!pin){el.textContent=tr('Запомни конфигурация, после промени нещо — ще видиш разликата.','Pin a configuration, then change something — you will see the difference.');return;}
  const d=(a,b)=>b-a;
  const bill=d(pin.bill,Y.bill),co2=d(pin.co2,Y.co2/1000),suf=d(pin.suf,Y.selfsuf);
  const f=(v,d)=>{const t=fmt(Math.abs(v),d);return (/^0(,0+)?$/.test(t)?'±':v>0?'+':'−')+t;};   // G5: no "−0"
  el.innerHTML=`<span class="cmpchip">${eur(pin.bill)} · ${fmt(pin.suf,0)}% · ${fmt(pin.co2,1)} ${tr('т','t')}</span>
    <span class="cmpdelta ${bill<0?'good':'bad'}">${tr('сметка','bill')} ${f(bill,0)} €</span>
    <span class="cmpdelta ${suf>0?'good':'bad'}">${tr('автон.','self-suff.')} ${f(suf,0)}%</span>
    <span class="cmpdelta ${co2<0?'good':'bad'}">CO₂ ${f(co2,1)} ${tr('т','t')}</span>`;
}

/* ---------- tooltips ---------- */
const BG_TIPS_EXTRA={pvSize:'Колко kWp панели. 1 kWp ≈ 5 m² покрив; 6 kWp ≈ 30 m². Повече мощност = повече ток, но и повече инвестиция.',
 battSize:'Капацитет на домашната батерия. 10 kWh покрива вечерта на малък дом; 20+ kWh — по-голяма автономност.',
 carSize:'Полезен капацитет на колата. По-голяма батерия = повече ток за V2H/V2G.',
 city:'Метео данни от PVGIS (2005–2016, средно по час) за избрания град. Разликите са реални: Пловдив дава най-много.',
 tilt:'Ориентация на покрива. Юг е максимумът; изток-запад дава ~20% по-малко годишно, но по-равномерно през деня.',
 terrain:'Терен за вятъра. На покрив в града турбуленцията отнема ~30%; в открито поле е пълният ресурс.',
 ins:'Изолация на дома. По-добра изолация = по-малко топлинни загуби = по-малка сметка.',
 tset:'Вътрешна температура. Всяко +1°C увеличава разхода за отопление с около 6%.',
 emitter:'Отоплителни тела. Подовото работи при 35°C, радиаторите при 52°C — по-ниска температура = по-висок COP.',
 peak:'Пикови часове: когато токът от мрежата е скъп. V2G продава точно тогава.',
 km:'Среден дневен пробег (18 kWh/100 km). Определя колко ток „излиза“ от батерията всеки ден.',
 away:'Часове, в които колата я няма — тогава не може да дава ток на дома.',
 minSoc:'Минимален заряд за утрешното тръгване. Под него колата не отдава ток.',
 pricePeak:'Цена на тока от мрежата в пиковите часове (€/kWh).',
 priceOff:'Цена извън пиковите часове (€/kWh) — нощем е най-евтино.',
 priceFlat:'Цена при равна тарифа (без пик/извън пик).',
 priceExport:'Цена, на която продаваш излишъка (€/kWh); обикновено е под покупната.',
 unitPv:'Инвестиция за 1 kWp панели с монтаж.',
 unitBatt:'Инвестиция за 1 kWh домашен капацитет.',
 unitHp:'Инвестиция за термопомпа с монтаж.',
 unitV2g:'Двупосочен (V2G) заряден пост.',
 unitWind:'Инвестиция за 1 kW микро-вятър с мачта.',
 wear:'Износ на батерията: разход за всеки преминал kWh (цикли).',
 netmeter:'Нето-измерване: излишъкът се приспада 1:1 на цената, на която купуваш.',
 capexToggle:'Показва инвестицията и изплащането. Изключено = само годишната сметка.'};
const EN_TIPS_EXTRA={pvSize:'Array size in kWp (1 kWp ≈ 5 m²).',
 battSize:'Home battery capacity.',
 carSize:'Usable car battery.',
 city:'PVGIS weather 2005–2016 hourly mean for the city.',
 tilt:'Roof orientation; south is best.',
 terrain:'Wind terrain; an urban roof loses ~30%.',
 ins:'Insulation quality.',tset:'Indoor temperature (+1°C ≈ +6% heating).',
 emitter:'Emitters: underfloor 35°C vs radiators 52°C.',
 peak:'Peak window (expensive grid power).',km:'Daily distance (18 kWh/100 km).',
 away:'Hours the car is away.',minSoc:'Minimum charge kept for departure.',
 pricePeak:'Peak price €/kWh.',priceOff:'Off-peak price €/kWh.',priceFlat:'Flat price €/kWh.',
 priceExport:'Export price €/kWh.',unitPv:'€ per kWp installed.',unitBatt:'€ per kWh storage.',
 unitHp:'Heat-pump install cost.',unitV2g:'V2G charger cost.',unitWind:'€ per kW micro wind.',
 wear:'Battery wear €/kWh cycled.',netmeter:'Net metering credits export 1:1 at your buying price.',
 capexToggle:'Shows investment and payback.'};
const TIPS={bg:{
 ...BG_TIPS_EXTRA,
 selfsuf:'Автономност: каква част от годишното потребление покриваш сам, вместо да купуваш от мрежата. 100% = никога не купуваш ток.',
 bill:'Годишна сметка само за електричество (opex): платено минус продадено, плюс износ на батериите. НЕ включва инвестицията — включи CAPEX, за да я видиш.',
 co2:'CO₂ от внесения ток (275 g/kWh за България). Собственото производство е нула.',
 comfort:'Дял от часовете, в които отоплението поддържа зададената температура при зададената мощност.',
 selfcon:'Колко от произведеното ползваш сам; останалото се продава.',
 v2h:'V2H = колата дава ток на дома. V2G = продава на мрежата в пика. Показани са годишните kWh двете.',
 imp:'Годишен внос от мрежата.',exp:'Годишен износ към мрежата.',
 systems:'Включвай/изключвай системи. Без термопомпа отоплението е с ток 1:1.',
 apps:'Бойлер (зима), климатик (лято), готвене (вечер) — вдигат сметката.',
 sizing:'Мощност (PV/вятър) и капацитет (батерии). Повече = по-независим, но по-скъпо. Инверторът е 85% от масива — при силно слънце излишъкът се „подрязва“ (clipping).',
 wind:'Микро-вятър. Ловеч е слабо ветровито: ~14 kWh/година при 1 kW в открито поле и ~0 на покрив в града. Вятърът има смисъл само на наистина ветровито място.',
 v2g:'V2G: автоматика зарежда евтино нощем и продава скъпо в пика (модел по Amber × BYD). Оптимистично: продава всеки пик.',
 place:'Град (реални 12-годишни данни), ориентация на покрива и терен за вятъра. „Студена зима“ сваля температурите с 6°C за дек–фев.',
 settings:'Изолация, температура, отоплителни тела (подово е по-ефективно от радиатори) и пикови часове.',
 prices:'Цени: пик, извън пик, равна, изкупуване. Нето-измерване = продаваш на цената на купуване (1:1).',
 capex:'CAPEX = инвестиция. Въведи единични цени, за да видиш изплащане, NPV (20 г., 4%) и ROI. Износът на батерията е в €/kWh.',
 evsched:'График на колата: пробег на ден, часове извън дома и минимален заряд преди тръгване.',
 missions:'Изпълни условията, променяйки настройките. Проверява се автоматично след всяка промяна.',
 preset0:'Студена зима (−6 °C), термопомпа, пик 18–22 ч, без кола. Показва колко тежи вечерният пик за дома. (източник: Novinite/ESO, 2026)',
 preset1:'Колата захранва къщата вечер (V2H/V2G, дял 80 %), без домашна батерия. (източник: IEA, Vehicle-to-grid technology, 2026)',
 preset2:'Лято, 12 kWp, без батерия и кола: излишъкът се продава по цена за износ, без нетно измерване. (източник: bul-pow.com, 2026)'},
en:{
 ...EN_TIPS_EXTRA,
 selfsuf:'Self-sufficiency: share of yearly demand you cover yourself instead of buying from the grid.',
 bill:'Yearly electricity bill (opex): paid minus sold, plus battery wear. Excludes investment — enable CAPEX to see it.',
 co2:'CO₂ from imported power (275 g/kWh for BG). Own generation counts as zero.',
 comfort:'Share of hours heating holds the requested temperature at the given capacity.',
 selfcon:'How much of your generation you use yourself; the rest is sold.',
 v2h:'V2H = car powers the house. V2G = sells to the grid at peak. Values are yearly kWh.',
 imp:'Yearly grid import.',exp:'Yearly grid export.',
 systems:'Switch systems on/off. Without the heat pump, heating is resistive 1:1.',
 apps:'Boiler (winter), AC (summer), cooking (evening) raise the bill.',
 sizing:'Power (PV/wind) and capacity (batteries). More = more independence, more cost. Inverter is 85% of the array — excess is clipped in strong sun.',
 wind:'Micro wind. Lovech is a weak-wind site: ~14 kWh/year at 1 kW in open field and ~0 on an urban roof. Wind only pays off at genuinely windy sites.',
 v2g:'V2G: automation charges cheap at night, sells at peak (Amber × BYD model). Optimistic: sells every peak.',
 place:'City (real 12-year data), roof orientation and wind terrain. “Cold winter” drops temps 6°C for Dec–Feb.',
 settings:'Insulation, temperature, emitters (floor is better than radiators) and peak hours.',
 prices:'Prices: peak, off-peak, flat, export. Net metering = sell at the buying price (1:1).',
 capex:'CAPEX = investment. Enter unit costs to see payback, NPV (20y, 4%) and ROI. Battery wear is €/kWh.',
 evsched:'Car schedule: daily distance, away hours and minimum charge before departure.',
 missions:'Meet the conditions by changing settings. Checked automatically.',
 preset0:'Cold winter (−6 °C), heat pump on, peak 18–22 h, no car. Shows how much the evening peak weighs on the house. (source: Novinite/ESO, 2026)',
 preset1:'The car powers the house in the evening (V2H/V2G, 80 % share), no home battery. (source: IEA, Vehicle-to-grid technology, 2026)',
 preset2:'Summer, 12 kWp, no battery and no car: surplus is sold at the export price, no net metering. (source: bul-pow.com, 2026)'}
};
let tipEl=null;
function showTip(btn){
  const txt=(TIPS[lang]||TIPS.bg)[btn.dataset.tip];if(!txt)return;
  tipEl.textContent=txt;tipEl.style.display='block';
  const r=btn.getBoundingClientRect(),w=Math.min(320,innerWidth-24);
  tipEl.style.width=w+'px';
  let left=clamp(r.left+r.width/2-w/2,12,innerWidth-w-12),top=r.bottom+8;
  if(top+150>innerHeight)top=r.top-8-tipEl.offsetHeight;
  tipEl.style.left=left+'px';tipEl.style.top=Math.max(8,top)+'px';
}
const hideTip=()=>{if(tipEl)tipEl.style.display='none';};

/* ---------- wiring ---------- */
function refreshAll(){recompute();renderMetrics();renderSeasonChart();refreshDay();renderMissions();renderCompare();saveURL();}
function refreshDay(){renderDayChart();updateLive();syncFlows();}
function syncUI(){
  const map={sysPv:'pv',sysWind:'wind',sysHp:'hp',sysBatt:'batt',sysEv:'ev'};
  for(const id in map)$('#'+id).checked=state.sys[map[id]];
  const amap={appBoiler:'boiler',appAc:'ac',appCook:'cook'};
  for(const id in amap)$('#'+id).checked=state.app[amap[id]];
  $$('.systog').forEach(el=>{
    const s=el.dataset.sys,a=el.dataset.app;
    el.classList.toggle('on',s?state.sys[s]:state.app[a]);});
  $('#tV2h').checked=state.v2h;$('#tV2g').checked=state.v2g;$('#tTou').checked=state.tou;
  $('#tNet').checked=state.netMeter;$('#tStress').checked=state.stress;$('#tCapex').checked=state.capex;
  $('#tEvHome').checked=state.evHome;
  $('#selCity').value=state.city;$('#selTilt').value=state.tilt;$('#selTerrain').value=state.terrain;
  $('#selEmitter').value=state.emitter;
  $('#sPeakS').value=state.peakStart;$('#sPeakE').value=state.peakEnd;
  $('#sKm').value=state.evKm;$('#sAwayS').value=state.awayStart;$('#sAwayE').value=state.awayEnd;$('#sMinSoc').value=state.evMinSoc;
  $('#sPv').value=state.pvKwp;$('#sWind').value=state.windKw;$('#sBatt').value=state.battKwh;
  $('#sEv').value=state.evKwh;$('#sV2g').value=state.v2gShare;$('#sIns').value=state.ins;$('#sTset').value=state.tset;
  $('#nPeak').value=state.peak;$('#nOff').value=state.off;$('#nFlat').value=state.flat;$('#nExport').value=state.exp;
  $('#nPvCost').value=state.pvCost;$('#nBattCost').value=state.battCost;$('#nHpCost').value=state.hpCost;
  $('#nV2gCost').value=state.v2gCost;$('#nWindCost').value=state.windCost;$('#nWear').value=state.wear;
  // labels
  $('#vPv').textContent=fmt(state.pvKwp,state.pvKwp%1?1:0);$('#vWind').textContent=fmt(state.windKw,1);
  $('#vBatt').textContent=state.battKwh;$('#vEv').textContent=state.evKwh;$('#vV2g').textContent=state.v2gShare;
  $('#vIns').textContent=tr(INS_LABEL[state.ins],INS_LABEL_EN[state.ins]);$('#vTset').textContent=state.tset;
  $('#vPeakS').textContent=state.peakStart;$('#vPeakE').textContent=state.peakEnd;
  $('#vKm').textContent=state.evKm;$('#vAwayS').textContent=state.awayStart;$('#vAwayE').textContent=state.awayEnd;
  $('#vMinSoc').textContent=state.evMinSoc;
  $('#srcGround').checked=state.source==='ground';$('#srcAir').checked=state.source==='air';
}
/* ---------- ready scenarios (cited) ---------- */
const PRESETS_L1=[
  {set:{pvKwp:6,battKwh:10,evKwh:60,v2gShare:50,v2h:false,v2g:false,tou:true,netMeter:false,peakStart:18,peakEnd:22,tset:21,ins:2,city:'lovech',stress:true,hour:354},
   sys:{pv:true,wind:true,hp:true,batt:true,ev:false}},
  {set:{pvKwp:6,battKwh:0,evKwh:60,v2gShare:80,v2h:true,v2g:true,tou:true,netMeter:false,peakStart:18,peakEnd:22,tset:21,ins:2,city:'lovech',stress:false,hour:354},
   sys:{pv:true,wind:false,hp:false,batt:false,ev:true}},
  {set:{pvKwp:12,battKwh:0,evKwh:60,v2gShare:50,v2h:false,v2g:false,tou:true,netMeter:false,peakStart:18,peakEnd:22,tset:21,ins:2,city:'lovech',stress:false,hour:3996},
   sys:{pv:true,wind:false,hp:false,batt:false,ev:false}}
];
let lastPresetL1=null;
function applyPresetL1(i){
  const p=PRESETS_L1[i]; lastPresetL1=i;
  Object.assign(state,p.set); Object.assign(state.sys,p.sys);
  const sc=$('#scrub'); if(sc)sc.value=state.hour;
  syncUI(); refreshAll();
  const d=$('#presetDesc'); if(d)d.textContent=(TIPS[lang]||TIPS.bg)['preset'+i];
}

function bindUI(){
  $$('.presetbtn').forEach((b,i)=>b.addEventListener('click',()=>applyPresetL1(i)));
  const num=(id,key)=>{const el=$(id);if(!el)return;
    const lim=v=>{const lo=el.min===''?-Infinity:+el.min,hi=el.max===''?Infinity:+el.max;return Math.min(hi,Math.max(lo,v));};
    el.addEventListener('input',()=>{const v=parseFloat(el.value);if(!Number.isFinite(v))return;state[key]=lim(v);refreshAll();});
    el.addEventListener('change',()=>{if(+el.value!==state[key])el.value=state[key];});};   // G5: out-of-range input is clamped, the field shows the value used
  const rng=(id,key,lab,dec0)=>{const el=$(id);if(!el)return;
    el.addEventListener('input',()=>{state[key]=parseFloat(el.value);if(lab)$(lab).textContent=dec0?fmt(state[key],state[key]%1?1:0):fmt(state[key],1);refreshAll();});};
  rng('#sPv','pvKwp','#vPv',1);rng('#sWind','windKw','#vWind');rng('#sBatt','battKwh','#vBatt',1);
  rng('#sEv','evKwh','#vEv',1);rng('#sV2g','v2gShare','#vV2g',1);
  rng('#sIns','ins',null,1);rng('#sTset','tset','#vTset',1);
  rng('#sPeakS','peakStart','#vPeakS',1);rng('#sPeakE','peakEnd','#vPeakE',1);
  rng('#sKm','evKm','#vKm',1);rng('#sAwayS','awayStart','#vAwayS',1);rng('#sAwayE','awayEnd','#vAwayE',1);
  rng('#sMinSoc','evMinSoc','#vMinSoc',1);
  $('#sIns').addEventListener('input',()=>$('#vIns').textContent=tr(INS_LABEL[state.ins],INS_LABEL_EN[state.ins]));
  num('#nPeak','peak');num('#nOff','off');num('#nFlat','flat');num('#nExport','exp');
  num('#nPvCost','pvCost');num('#nBattCost','battCost');num('#nHpCost','hpCost');
  num('#nV2gCost','v2gCost');num('#nWindCost','windCost');num('#nWear','wear');
  const chk=(id,key,cb)=>{const el=$(id);if(el)el.addEventListener('change',()=>{state[key]=el.checked;if(cb)cb();refreshAll();});};
  chk('#tV2h','v2h');chk('#tV2g','v2g');chk('#tTou','tou');chk('#tNet','netMeter');
  chk('#tStress','stress');chk('#tEvHome','evHome');
  chk('#tCapex','capex',()=>{});
  ['#sysPv','#sysWind','#sysHp','#sysBatt','#sysEv'].forEach(id=>{
    const k={sysPv:'pv',sysWind:'wind',sysHp:'hp',sysBatt:'batt',sysEv:'ev'}[id.slice(1)];
    $(id).addEventListener('change',()=>{state.sys[k]=$(id).checked;syncUI();refreshAll();});});
  ['#appBoiler','#appAc','#appCook'].forEach(id=>{
    const k={appBoiler:'boiler',appAc:'ac',appCook:'cook'}[id.slice(1)];
    $(id).addEventListener('change',()=>{state.app[k]=$(id).checked;syncUI();refreshAll();});});
  $('#srcGround').addEventListener('change',()=>{state.source='ground';refreshAll();});
  $('#srcAir').addEventListener('change',()=>{state.source='air';refreshAll();});
  $('#selCity').addEventListener('change',()=>{state.city=$('#selCity').value;APPW=buildApplianceWeights(CITY[state.city]);refreshAll();});
  $('#selTilt').addEventListener('change',()=>{state.tilt=$('#selTilt').value;refreshAll();});
  $('#selTerrain').addEventListener('change',()=>{state.terrain=$('#selTerrain').value;refreshAll();});
  $('#selEmitter').addEventListener('change',()=>{state.emitter=$('#selEmitter').value;refreshAll();});
  $('#btnBare').addEventListener('click',()=>{state.sys={pv:false,wind:false,hp:false,batt:false,ev:false};syncUI();refreshAll();});
  $('#btnFull').addEventListener('click',()=>{state.sys={pv:true,wind:true,hp:true,batt:true,ev:true};syncUI();refreshAll();});
  $('#btnPin').addEventListener('click',()=>{pin={bill:Y.bill,co2:Y.co2/1000,suf:Y.selfsuf};renderCompare();});
  $('#shareBtn').addEventListener('click',async()=>{saveURL();
    try{await navigator.clipboard.writeText(location.href);$('#shareBtn').classList.add('done');setTimeout(()=>$('#shareBtn').classList.remove('done'),1200);}catch(e){prompt('Копирай линка:',location.href);}});
  const scrub=$('#scrub');scrub.addEventListener('input',()=>{state.hour=+scrub.value;refreshDay();});
  $('#playBtn').addEventListener('click',()=>{state.playing=!state.playing;$('#playBtn').textContent=state.playing?'❚❚':'▶';$('#playBtn').classList.toggle('on',state.playing);});
  $$('.spd').forEach(b=>b.addEventListener('click',()=>{state.speed=+b.dataset.h;$$('.spd').forEach(x=>x.classList.remove('active'));b.classList.add('active');}));
  $('#months').innerHTML=['ян','фев','мар','апр','май','юни','юли','авг','сеп','окт','ное','дек'].map(n=>`<span>${n}</span>`).join('');
  $('#langBtn').addEventListener('click',toggleLang);
  // G5: in-page dialog instead of a blocking, Bulgarian-only alert(); Esc / backdrop close it (ui-common.js)
  $('#helpBtn').addEventListener('click',()=>{$$('#helpModal [data-lang]').forEach(e=>{e.hidden=e.dataset.lang!==lang;});
    $('#helpTitle').textContent=lang==='bg'?'GreenShift · Ниво 1 — Дом':'GreenShift · Level 1 — Home';
    $('#helpClose').setAttribute('aria-label',lang==='bg'?'Затвори':'Close');$('#helpModal').hidden=false;$('#helpClose').focus();});
  $('#helpClose').addEventListener('click',()=>{$('#helpModal').hidden=true;$('#helpBtn').focus();});
  $('#fullBtn').addEventListener('click',togglePresent);
  $('#exitPresent').addEventListener('click',togglePresent);
  tipEl=$('#tip');
  $$('[data-tip]').forEach(b=>{
    b.addEventListener('mouseenter',()=>showTip(b));
    b.addEventListener('mouseleave',hideTip);
    if(b.classList.contains('info')){                 // only the ⓘ button swallows the click
      b.addEventListener('focus',()=>showTip(b));
      b.addEventListener('blur',hideTip);
      b.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();showTip(b);});
    }
  });
  addEventListener('scroll',hideTip,{passive:true});
}
function togglePresent(){const on=document.body.classList.toggle('present');
  if(on){if(document.documentElement.requestFullscreen)document.documentElement.requestFullscreen().catch(()=>{});}
  else if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});
  setTimeout(refreshDay,60);}
addEventListener('fullscreenchange',()=>{if(!document.fullscreenElement&&document.body.classList.contains('present')){
  document.body.classList.remove('present');setTimeout(refreshDay,60);}});

/* ---------- wind animation ---------- */
let windRotor=null, windTarget=-1, windHaloOp='';
function animateWind(dt){
  const on=state.sys.wind&&state.windKw>0;
  const w=on?(Y.wind[curIdx]||0):0;
  const frac=on?clamp(w/Math.max(0.08,state.windKw),0,1):0;
  /* A1: rotor = CSS gsSpin (1 rev/s at rate 1); the rate follows the target with inertia (tau 1.2 s,
     motion.js) instead of snapping when the hour changes. Same deg/s law as before: 8 + 700*frac. */
  const target=on?(8+frac*700)/360:0;
  if(!windRotor){const b=$('#windBlades'); if(b){b.removeAttribute('transform'); windRotor=GSMotion.rotor(b);}}
  if(windRotor&&Math.abs(target-windTarget)>0.004){windRotor.set(target);windTarget=target;}
  const halo=$('#windHalo'), op=(on?0.15+frac*0.55:0).toFixed(2);
  if(halo&&op!==windHaloOp){halo.setAttribute('opacity',op);windHaloOp=op;}
}

/* ---------- loop ---------- */
let last=performance.now(),acc=0;
function loop(t){
  const dt=Math.min(0.1,(t-last)/1000);last=t;
  if(state.playing){acc+=dt*state.speed;
    if(acc>=1){const step=Math.floor(acc);acc-=step;state.hour=(state.hour+step)%N;
      $('#scrub').value=Math.round(state.hour);refreshDay();}}
  curIdx=clamp(Math.round(state.hour),0,N-1);
  animateWind(dt);window.__frames++;
  requestAnimationFrame(loop);
}

/* ---------- i18n ---------- */
const LANG={en:{presets:'Ready scenarios',pL1a:'Winter evening, heat pump',pL1b:'V2H evening',pL1c:'Summer solar, no net metering',selfsuf:'Self-sufficiency',bill:'Bill / year (opex)',co2:'CO₂ / year',comfort:'Comfort',
  selfcon:'Self-consumption',v2h:'From the car (V2H/V2G)',imp:'Grid import',exp:'Grid export',
  daytitle:'Current day — 24 h',seastitle:'Seasonal mismatch (key!)',systems:'Systems',consumption:'Consumption',
  sizing:'Sizes',place:'Location & roof',settings:'Settings',prices:'Prices & tariff',evsched:'Car — schedule',
  invest:'Investment',payback:'Payback',npv:'NPV 20y',roi:'ROI',missions:'Missions',
  pv:'Solar',wind:'Wind',hp:'Heat pump',batt:'Battery',car:'Car'}};
const ORIG={};let lang='bg';
function toggleLang(){lang=lang==='bg'?'en':'bg';$('#langBtn').textContent=lang==='bg'?'EN':'BG';
  $$('[data-k]').forEach(el=>{const k=el.dataset.k;el.textContent=(lang==='en'&&LANG.en[k])?LANG.en[k]:(ORIG[k]||el.textContent);});
  document.documentElement.lang=lang;   // G5: ui-common (clock, axis, a11y names) reads the page language from here
  const d=$('#presetDesc'); if(d&&lastPresetL1!=null)d.textContent=(TIPS[lang]||TIPS.bg)['preset'+lastPresetL1];
  $('#vIns').textContent=tr(INS_LABEL[state.ins],INS_LABEL_EN[state.ins]);   // G5b: the insulation word is not a data-k node
  hideTip();refreshAll();}
const seedI18n=()=>$$('[data-k]').forEach(el=>ORIG[el.dataset.k]=el.textContent);

/* ---------- boot ---------- */
function boot(){
  if(window.ICONS_HTML&&!document.getElementById('i-house')){const d=document.createElement('div');d.innerHTML=window.ICONS_HTML;document.body.insertBefore(d.firstChild,document.body.firstChild);}
  loadURL();
  APPW=buildApplianceWeights(CITY[state.city]);
  $$('.systog input,.tog input').forEach(inp=>{
    const t=(inp.closest('.systog,.tog')||{}).textContent||'';
    if(t.trim())inp.setAttribute('aria-label',t.trim());
  });
  seedI18n();syncUI();initFlows();
  recompute();renderMetrics();renderSeasonChart();renderDayChart();updateLive();syncFlows();renderMissions();renderCompare();
  bindUI();
  GSMotion.watchNumbers('.metrics .mval, .metrics .mdelta, .live b');
  requestAnimationFrame(loop);
}
/* ---------- test hooks (read-only helpers for the headless suite) ---------- */
document.addEventListener('DOMContentLoaded',boot);
window.__frames=0;
try{
  window.GS={simulate,state,CITY,tick:(n=4)=>{for(let k=0;k<n;k++)syncFlows();},
    cities:Object.entries(CITY).map(([id,v])=>({id,name:v.name})),
    localHour:i=>localDate(i).h, inPeak, ORIENT, INS_LABEL,
    constants:{BATT_EFF,INV_EFF,INV_RATIO,EV_EFF,HP_MAX_THERMAL,RES_MAX_THERMAL,CO2_G_PER_KWH,EV_KWH_PER_KM}};
}catch(e){ console.warn('GS hook failed', e); }

})();
