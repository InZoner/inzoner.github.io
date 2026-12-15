/* GreenShift — Level 2 engine: 100k city, one winter week, dispatch + frequency. Vanilla, offline. */
(function(){
"use strict";

const RAW=window.PVGIS, N=RAW.hours;
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const lerp=(a,b,t)=>a+(b-a)*t;
const hex=(h)=>[parseInt(h.slice(1,3),16),parseInt(h.slice(3,5),16),parseInt(h.slice(5,7),16)];
const mixc=(c1,c2,t)=>{const A=hex(c1),B=hex(c2);
  return '#'+A.map((v,i)=>Math.round(lerp(v,B[i],clamp(t,0,1))).toString(16).padStart(2,'0')).join('');};

function dec(b64){const s=atob(b64),a=new Uint8Array(s.length);
  for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return new Int16Array(a.buffer);}
const CITY={};
for(const k in RAW.cities){const c=RAW.cities[k];CITY[k]={name:c.name,p:dec(c.p),t:dec(c.t),w:dec(c.w)};}

/* ---------- scale & physical constants ---------- */
const POP=100000, HH=38000, CARS=45000;      // Lovech-shaped city
const ANNUAL_GWH=480;                        // ≈ 4,8 MWh на човек (бит + услуги)
const BASE_MW=ANNUAL_GWH*1000/8760;
const HP_KW_AT0=1.65;                        // средна ел. мощност на домакинство с ТП при 0 °C
const EV_NIGHT_KW=1.4, EV_DAY_KW=0.45, V2G_KW=0.8;

const CO2={pv:45,wind:11,hydro:24,coal:1000,gas:400,imp:275,v2g:0};        // g/kWh
const PRICE={pv:45,wind:60,hydro:55,coal:80,gas:90,imp:120,imp_off:60,v2g:40,un:2000}; // €/MWh
const CARBON_PRICE=80;                                                      // €/t

const SHAPE=[0.70,0.66,0.63,0.62,0.64,0.70,0.80,0.92,0.97,0.93,0.88,0.84,
             0.82,0.82,0.85,0.90,1.00,1.05,1.02,0.95,0.90,0.85,0.79,0.74];
const SHAPE_MEAN=SHAPE.reduce((a,b)=>a+b,0)/24;

const WEEK_START=14*24;           // 14–20 January
const WEEK_LEN=168;

/* ---------- state ---------- */
const DEF={pvMW:60,windMW:40,hydroMW:8,chpMW:60,coalMW:0,bessMWh:120,importCap:80,windSite:3.0,
           hpShare:30,evShare:10,v2g:false,dr:false,dunkel:false,syncon:false,
           pvOn:true,windOn:true,hydroOn:true,chpOn:true,coalOn:false,bessOn:true,arb:false};
const state=Object.assign({},DEF);

/* ---------- wind resource ---------- */
const WVP=[3,4,5,6,7,8,9,10,11,12,25], WCF=[0,0.02,0.06,0.12,0.20,0.30,0.42,0.55,0.70,0.90,1.0];
function windCF(v){
  if(v<3||v>25) return 0;
  for(let i=1;i<WVP.length;i++){
    if(v<=WVP[i]){const f=(v-WVP[i-1])/(WVP[i]-WVP[i-1]);
      return WCF[i-1]+(WCF[i]-WCF[i-1])*f;}
  }
  return 1;
}

/* ---------- simulation ---------- */
function simulate(cfg){
  const D=CITY.lovech, S=WEEK_START, out=[];
  const bessCap=cfg.bessOn?cfg.bessMWh*0.9:0;      // използваем капацитет
  const bessP=bessCap/2;                           // 2 часа
  let soc=bessCap*0.5;
  const ag={demand:0,pv:0,wind:0,hydro:0,coal:0,gas:0,batt:0,v2g:0,imp:0,un:0,cur:0,
            co2kg:0,cost:0,served:0,sync:0,maxRocof:0,shedH:0,riskH:0,dis:0,chg:0,hsum:0,arb:0};

  for(let k=0;k<WEEK_LEN;k++){
    const i=S+k, hod=k%24, T=D.t[i]/10, dow=Math.floor(i/24)%7;
    const wk=(dow===3||dow===4);                    // 2020-01-01 = сряда

    /* --- demand --- */
    let dem=BASE_MW*SHAPE[hod]/SHAPE_MEAN*(wk?0.94:1);
    const hp=cfg.hpShare/100*HH*HP_KW_AT0/1000*clamp((17-T)/8,0.35,2.2);
    const ev=cfg.evShare/100*CARS*((hod>=23||hod<6)?EV_NIGHT_KW:EV_DAY_KW)/1000;
    dem+=hp+ev;
    if(cfg.dr&&hod>=18&&hod<21) dem*=0.95;

    /* --- generation --- */
    const pv=cfg.pvOn?cfg.pvMW*(D.p[i]/1000)*(cfg.dunkel?0.45:1):0;
    const wv=(D.w[i]/10)*cfg.windSite*(cfg.dunkel?0.6:1);  // 10 m → хъб + изложение
    const wind=cfg.windOn?cfg.windMW*windCF(wv):0;
    const hydro=cfg.hydroOn?cfg.hydroMW*0.78:0;     // зимен приток

    /* арбитраж: батерията купува евтин нощен ток и го връща в пика */
    let arbCh=0;
    if(cfg.bessOn&&cfg.arb&&hod>=1&&hod<6&&soc<bessCap*0.92){
      arbCh=Math.max(0,Math.min(bessP,(bessCap-soc)/0.9,cfg.importCap*0.6));
      soc+=arbCh*0.9;
    }
    const chpMin=cfg.chpOn?cfg.chpMW*0.4:0;         // топлинен режим – не може на 0
    const coalMin=cfg.coalOn?cfg.coalMW*0.5:0;      // въглищен блок – дълъг старт
    const g={pv,wind,hydro,coal:coalMin,gas:chpMin,batt:-arbCh,v2g:0,imp:0,un:0,cur:0,arb:arbCh};

    let net=pv+wind+hydro+chpMin+coalMin-dem;

    if(net>0){                                      // излишък → батерия, после отрязване
      const room=Math.min(bessP,(bessCap-soc)/0.9);
      const ch=Math.max(0,Math.min(net,room));
      soc+=ch*0.9; g.batt-=ch; g.cur=net-ch;
    }else{
      let def=-net;
      const dis=arbCh>0?0:Math.max(0,Math.min(def,bessP,soc*0.9));
      soc-=dis/0.9; g.batt+=dis; def-=dis;
      if(cfg.v2g&&def>0.01){                        // парк от коли дава ток
        const v=Math.min(def,cfg.evShare/100*CARS*V2G_KW/1000);
        g.v2g=v; def-=v;
      }
      if(cfg.chpOn&&def>0){const up=Math.min(def,cfg.chpMW-chpMin);g.gas+=up;def-=up;}
      if(cfg.coalOn&&def>0){const up=Math.min(def,cfg.coalMW-coalMin);g.coal+=up;def-=up;}
      if(def>0){const im=Math.min(def,cfg.importCap);g.imp=im;def-=im;}
      if(def>0.001) g.un=def;
    }

    /* --- frequency (swing equation, simplified) --- */
    const sync=g.gas+g.coal+g.hydro;                            // синхронни машини
    const Heq=(g.hydro*3+g.gas*5+g.coal*6)/Math.max(dem,1)+(cfg.syncon?1.2:0); // инерция, s
    const cont=maxOf(g.gas,g.coal,g.imp*0.5,0.25*dem);          // най-голяма загуба
    /* островен режим: ако връзката с националната мрежа падне, инерцията е само местната */
    const rocof=clamp(cont/(2*Math.max(Heq,0.02)*Math.max(dem,1))*50,0,20);

    /* --- accounting --- */
    const served0=dem-g.un;
    const em=(g.pv*CO2.pv+g.wind*CO2.wind+g.hydro*CO2.hydro+g.coal*CO2.coal+
              g.gas*CO2.gas+g.imp*CO2.imp+g.arb*CO2.imp)/1000;    // kg/h
    const cst=(g.pv*PRICE.pv+g.wind*PRICE.wind+g.hydro*PRICE.hydro+g.coal*PRICE.coal+
               g.gas*PRICE.gas+g.imp*PRICE.imp+g.arb*PRICE.imp_off+g.v2g*PRICE.v2g+g.un*PRICE.un)
              +em*CARBON_PRICE/1000
              +(cfg.syncon?served0*2:0);
    const served=served0;

    ag.demand+=dem; ag.pv+=g.pv; ag.wind+=g.wind; ag.hydro+=g.hydro; ag.coal+=g.coal;
    ag.gas+=g.gas; ag.imp+=g.imp; ag.un+=g.un; ag.cur+=g.cur; ag.v2g+=g.v2g;
    ag.co2kg+=em; ag.cost+=cst; ag.served+=served; ag.sync+=sync;
    ag.dis+=(g.batt>0?g.batt:0); ag.chg+=(g.batt<0?-g.batt:0); ag.arb+=g.arb;
    ag.maxRocof=Math.max(ag.maxRocof,rocof); ag.hsum+=Heq;
    if(g.un>served*0.005) ag.shedH++;
    if(rocof>5) ag.riskH++;

    out.push({k,i,hod,T,dem,pv:g.pv,wind:g.wind,hydro:g.hydro,coal:g.coal,gas:g.gas,arb:g.arb,
              batt:g.batt,v2g:g.v2g,imp:g.imp,un:g.un,cur:g.cur,soc,rocof,sync,em,cst});
  }
  return {hours:out,ag,cfg};
}
const maxOf=(...a)=>Math.max(...a);

/* ---------- derived KPIs ---------- */
function kpis(r){
  const a=r.ag, M=WEEK_LEN;
  const unPct=a.un/Math.max(a.demand,1)*100;
  const co2=a.co2kg*1000/Math.max(a.served,1);
  const res=(a.pv+a.wind+a.hydro)/Math.max(a.served,1)*100;
  const cost=a.cost/Math.max(a.served,1);
  const curt=a.cur/Math.max(a.pv+a.wind+a.hydro,1)*100;
  const impPct=a.imp/Math.max(a.served,1)*100;
  const inertia=a.hsum/M;   // средна инерционна константа H, s
  const pm=(a.coal/M*2.2)+(a.gas/M*0.35);
  const land=r.cfg.pvMW*1.8+r.cfg.windMW*1.2;
  const water=(a.coal*1.8+a.gas*0.7)/1000;
  const hhBill=a.cost/HH;                    // € за седмица на домакинство (пропорционално)
  const cap=Math.max(r.cfg.bessOn?r.cfg.bessMWh*0.9:1,1);
  const cycles=a.dis/cap, arb=a.arb, battIn=a.dis+a.chg*0;
  return {unPct,co2,res,cost,curt,impPct,inertia,pm,land,water,hhBill,cycles,arb,battThrough:(a.dis+a.chg),
          maxRocof:a.maxRocof,shedH:a.shedH,riskH:a.riskH,
          demMWh:a.demand,servedMWh:a.served};
}

/* ---------- i18n ---------- */
const BG={};
$$('[data-k]').forEach(el=>{BG[el.dataset.k]=el.textContent;});
const EN={unserved:'Unserved demand',co2:'CO₂ intensity',res:'Renewable share',cost:'System cost',
  rocof:'Frequency (RoCoF)',inertia:'Inertia H (s)',curt:'Curtailed surplus',import:'Imports',cyc:'Battery cycles / grid charge',
  pm:'Air (PM2.5 index)',land:'Land (ha)',water:'Water (m³)',billHH:'Household weekly cost',
  lDemand:'Demand',lWind:'Wind',lHydro:'Hydro',lGas:'Gas',lCoal:'Coal',lBatt:'Battery',lImp:'Imports',lUn:'Unserved',
  pin:'📌 Pin this',cmpHint:'Pin a configuration, then change something — you will see the delta.',
  plants:'Plants',sizes:'Capacities',demand:'Demand',scenario:'Scenario',missions:'Missions',
  v2gLabel:'V2G from cars',drLabel:'Peak shaving',dunkelLabel:'Dunkelflaute (dark, calm)',synLabel:'Synchronous condenser',arbLabel:'Battery: night arbitrage',cyc:'Battery cycles / grid charge',
  wkCold:'Cold week',wkMild:'Mild week',presets:'Ready scenarios',coalTag:'COAL',gasTag:'GAS',
  weektitle:'Week — generation and demand (MW)',
  freqtitle:'Frequency — islanded RoCoF after losing the largest unit (Hz/s)',
  pv:'PV',wind:'Wind',hydro:'Hydro',coal:'Coal',gas:'Gas',batt:'Battery',v2gL:'V2G',imp:'Import',un:'Unserved',load:'Demand'};
let lang='bg';

/* ---------- tooltips ---------- */
const TIPS={
 bg:{unserved:'Процент от търсенето, който нито една централа не успя да покрие — това е реално спиране на тока. Над 1% за седмица е провал.',
  co2:'Грамове CO₂ на произведен kWh, включително вноса. Въглищата са ~1000 g/kWh — 20 пъти повече от солара.',
  res:'Дял на слънце+вятър+хидро в покритото търсене. Висок дял е добре за климата, но създава проблем с честотата.',
  cost:'Среден разход за системата: гориво, въглеродна цена 80 €/t, внос и санкция за недостиг. Не е сметката на потребителя.',
  rocof:'RoCoF при островен режим (ако връзката с националната мрежа падне) — колко бързо пада честотата при загуба на най-големия блок. Над 1,5 Hz/s релетата изключват. Причината: малко въртящи се маси (инерция).',
  inertia:'Дял на синхронните машини (газ, въглища, хидро) в товара. Слънцето и вятърът през инвертор НЕ добавят инерция.',
  cyc:'Цикли на батерията / купен ток',
  curt:'Излишък, който не е могъл да се съхрани или продаде и е изключен от панелите/турбините. Загубена стойност.',
  import:'Внос от съседната мрежа. Дава ток, но увеличава зависимостта и цената.',
  pm:'Индекс на фините прахове от горенето. Въглищата замърсяват ~6 пъти повече от газа на MWh.',
  land:'Земя за централите: PV ~1,8 ha/MWp, вятър ~1,2 ha/MW. ВЕИ искат място.',
  water:'Вода за охлаждане: въглища ~1,8 m³/MWh, газ ~0,7. Хидрото я ползва, но не я губи.',
  billHH:'Колко струва на едно домакинство седмицата — разходът на системата, разделен на домакинствата.',
  plants:'Включвай и изключвай централи. Изключи въглищата и виж цената, емисиите и честотата.',
  sizes:'Колко MW от всяка технология има градът.',
  demand:'Колко електрификация има: термопомпи и електрически коли вдигат зимния товар.',
  scenario:'Дункелфлауте = мрачно, тихо време за дни: почти без слънце и вятър. Точно тогава системата се изпитва.',
  v2g:'Колите връщат ток в мрежата в пика, когато има недостиг.',
  dr:'Пиково управление: 5% намаление на товара 18–21ч вместо пускане на скъпа централа.',
  dunkel:'Намалява слънцето до 45% и вятъра до 60% за цялата седмица — реалният кошмар на ВЕИ системите.',
  pvMW:'Инсталирана слънчева мощност.',windMW:'Инсталирана вятърна мощност (на хребета, ~1,9× вятъра от 10 m).',
  hydroMW:'Малка ВЕЦ, зимен приток ~78% от номинала.',chpMW:'Газова когенерация: дава и ток, и топло за града, не може под 40%.',
  coalMW:'Въглищен блок: скъп, мръсен, но с инерция. Точно обратното на слънцето.',
  bessMWh:'Градска батерия (2-часова). Дава инерция само ако е grid-forming — тук само балансира.',
  importCap:'Колко MW може да се внасят. Съседът не е безкраен.',
  site:'Колко по-силен е вятърът на хъба спрямо 10 m измерване (ръб/планина). В Ловешката долина 10 m вятърът е 1,78 m/s — почти нула; на хребета е използваем.',
  syncon:'Синхронен компенсатор: въртяща се маса без гориво. Добавя инерция (по-бавно падане на честотата) на цена ~2 €/MWh. Реална технология, която България използва.',
  arb:'Арбитраж: батерията купува евтин нощен ток (01–05ч, ~60 €/MWh) и го продава/ползва в пика вместо скъпата централа. Затова батерията има смисъл и без излишък от ВЕИ.',
  cyc:'Колко пълни цикъла прави батерията за седмицата и колко MWh е купила от мрежата за арбитраж. 3–7 цикъла/седмица е нормално за градска батерия, но износва клетките.',
  missions:'Три задачи. Промени конфигурацията, докато и трите светнат зелено.'},
 en:{unserved:'Share of demand no plant could serve — that is a real blackout. Above 1% for a week is a failure.',
  co2:'Grams of CO₂ per kWh delivered, imports included. Coal is ~1000 g/kWh — 20× solar.',
  res:'Solar+wind+hydro share of served demand. Good for climate, hard on frequency.',
  cost:'Average system cost: fuel, carbon price 80 €/t, imports and an unserved penalty. Not the consumer bill.',
  rocof:'Islanded RoCoF — how fast frequency falls if the national tie trips. Above 5 Hz/s relays cascade. Cause: too little spinning mass.',
  inertia:'Share of synchronous machines (gas, coal, hydro) in the load. Solar and wind through inverters add NO inertia.',
  curt:'Surplus that could not be stored or sold and was switched off. Wasted value.',
  import:'Imports from the neighbour grid. Cheap-ish, but raises dependence and cost.',
  pm:'Particulate index from combustion. Coal pollutes ~6× more than gas per MWh.',
  land:'Land for plants: PV ~1.8 ha/MWp, wind ~1.2 ha/MW.',
  water:'Cooling water: coal ~1.8 m³/MWh, gas ~0.7.',
  billHH:'What one week costs each household — system cost divided by households.',
  plants:'Toggle plants on and off. Kill coal and watch cost, emissions and frequency.',
  sizes:'How many MW of each technology the city owns.',
  demand:'Electrification level: heat pumps and EVs raise the winter load.',
  scenario:'Dunkelflaute = dark, calm weather for days. That is when the system is tested.',
  v2g:'Cars push power back into the grid at peak, when supply is short.',
  dr:'Peak shaving: 5% demand cut 18–21h instead of starting an expensive unit.',
  dunkel:'Cuts solar to 45% and wind to 60% for the whole week.',
  pvMW:'Installed solar capacity.',windMW:'Installed wind capacity (on the ridge, ~1.9× the 10 m wind).',
  hydroMW:'Small hydro, winter inflow ~78% of rating.',chpMW:'Gas CHP: makes power and city heat, cannot run below 40%.',
  coalMW:'Coal unit: expensive, dirty, but it carries inertia.',
  bessMWh:'City battery (2-hour). Balances energy; inertia only if grid-forming — not modelled here.',
  importCap:'How many MW can be imported. The neighbour is not infinite.',
  site:'How much stronger the wind is at hub height versus the 10 m measurement (ridge/mountain). In the Lovech valley the 10 m wind is 1.78 m/s — near zero; on the ridge it is usable.',
  syncon:'Synchronous condenser: spinning mass with no fuel. Adds inertia (frequency falls slower) at ~2 €/MWh. A real technology Bulgaria uses.',
  arb:'Arbitrage: the battery buys cheap night power (01–05h, ~60 €/MWh) and uses it at peak instead of the expensive unit. This is why a battery earns its keep even with no renewable surplus.',
  cyc:'Week cycles and MWh bought from the grid for arbitrage. 3–7 cycles/week is normal for a city battery, but it wears the cells.',
  missions:'Three tasks. Change the configuration until all three go green.'}};

const tipsFor=l=>TIPS[l==='en'?'en':'bg'];

const PRESET_BTNS=[];

let tipEl=null;
function showTip(el){const key=el.dataset.tip,t=tipsFor(lang)[key];if(!t)return;
  tipEl.textContent=t;tipEl.style.display='block';
  const r=el.getBoundingClientRect();
  tipEl.style.left=Math.max(8,Math.min(r.left+r.width/2-tipEl.offsetWidth/2,innerWidth-tipEl.offsetWidth-8))+'px';
  tipEl.style.top=(r.bottom+8+tipEl.offsetHeight>innerHeight?r.top-tipEl.offsetHeight-8:r.bottom+8)+'px';}
const hideTip=()=>{if(tipEl)tipEl.style.display='none';};

/* ---------- teacher presets ---------- */
const PRESETS=[
 {id:'pBase', bg:'Базова линия', en:'Baseline',
  set:{pvMW:60,windMW:40,hydroMW:8,chpMW:60,coalMW:60,bessMWh:40,importCap:80,hpShare:30,evShare:10,
       v2g:false,dr:false,dunkel:false,syncon:false,arb:false,pvOn:true,windOn:true,hydroOn:true,
       chpOn:true,coalOn:true,bessOn:true}},
 {id:'pExit', bg:'Изход от въглищата', en:'Coal exit',
  set:{pvMW:150,windMW:100,hydroMW:12,chpMW:60,coalMW:0,bessMWh:200,importCap:80,hpShare:30,evShare:10,
       v2g:true,dr:true,dunkel:false,syncon:true,arb:false,pvOn:true,windOn:true,hydroOn:true,
       chpOn:true,coalOn:false,bessOn:true}},
 {id:'pDunkel', bg:'Дункелфлауте', en:'Dunkelflaute',
  set:{pvMW:150,windMW:100,hydroMW:8,chpMW:60,coalMW:0,bessMWh:100,importCap:80,hpShare:50,evShare:20,
       v2g:true,dr:false,dunkel:true,syncon:false,arb:false,pvOn:true,windOn:true,hydroOn:true,
       chpOn:true,coalOn:false,bessOn:true}},
 {id:'pFull', bg:'100% ВЕИ опит', en:'100% RES attempt',
  set:{pvMW:300,windMW:300,hydroMW:20,chpMW:60,coalMW:0,bessMWh:400,importCap:0,hpShare:30,evShare:10,
       v2g:true,dr:true,dunkel:false,syncon:true,arb:false,pvOn:true,windOn:true,hydroOn:true,
       chpOn:false,coalOn:false,bessOn:true}}];

function applyPreset(p){
  Object.assign(state,p.set);
  syncUI(); refresh();
}

/* ---------- missions ---------- */
function missions(K){
  return [
    {ok:K.unPct<1, t:lang==='bg'?'Оцелей дункелфлауте: недостиг < 1%':'Survive the dunkelflaute: unserved < 1%'},
    {ok:K.co2<250&&K.unPct<1, t:lang==='bg'?'Под 250 g CO₂/kWh при пълно покритие':'Under 250 g CO₂/kWh with full coverage'},
    {ok:K.maxRocof<=5&&K.res>=40, t:lang==='bg'?'ВЕИ ≥ 40% при островен RoCoF ≤ 5 Hz/s':'RES ≥ 40% with islanded RoCoF ≤ 5 Hz/s'}];
}

/* ---------- scene construction ---------- */
const SVGNS='http://www.w3.org/2000/svg';
const el=(n,at)=>{const e=document.createElementNS(SVGNS,n);for(const k in at)e.setAttribute(k,at[k]);return e;};
let rotors=[],smokeGroups={};

function buildScene(){
  const rows=$('#solRows');
  for(let r=0;r<3;r++)for(let c=0;c<7;c++){
    const x=c*28, y=r*17+28;
    rows.appendChild(el('rect',{x,y,width:24,height:7,rx:1.5,fill:'#1f4d6e',
      transform:`skewX(-18)`,class:'pvcell',opacity:0.9}));
    rows.appendChild(el('rect',{x,y:y+7.5,width:3,height:9,fill:'#39424c'}));
  }
  const bess=$('#bessBoxes');
  for(let i=0;i<6;i++){
    const x=i*44;
    bess.appendChild(el('rect',{x,y:0,width:36,height:52,rx:3,fill:'#1b2733',stroke:'#3d5566','stroke-width':1}));
    bess.appendChild(el('rect',{x:x+4,y:44,width:28,height:0,rx:2,fill:'#2fd27e',id:'soc'+i,opacity:0.9}));
  }
  const b=$('#buildings'), w=$('#windows');
  const heights=[64,96,132,88,150,110,74,126,92,70];
  let x=8;
  heights.forEach((h,i)=>{
    b.appendChild(el('rect',{x,y:436-h,width:34,height:h,fill:i%2?'#1e2a35':'#243240',stroke:'#33465a','stroke-width':0.8,rx:2}));
    for(let r=0;r<Math.floor(h/18);r++)for(let c=0;c<3;c++)
      w.appendChild(el('rect',{x:x+6+c*9,y:436-h+8+r*16,width:5,height:7,fill:'#ffd27a',class:'win',opacity:0.25}));
    x+=38;
  });
  const tg=$('#turbines');
  [660,720,780].forEach((tx,i)=>{
    const g=el('g',{transform:`translate(${tx},0)`});
    g.appendChild(el('rect',{x:-3,y:246,width:6,height:110,fill:'#c8d3db',rx:2}));
    const wrap=el('g',{transform:'translate(0,246)'});
    const rot=el('g',{class:'rotor'});
    for(let bl=0;bl<3;bl++){
      const p=el('path',{d:'M0 0 L84 -7 L84 7 Z',fill:'#e8f1f7',opacity:0.92,
        transform:`rotate(${bl*120})`});rot.appendChild(p);
    }
    wrap.appendChild(rot);g.appendChild(wrap);
    const halo=el('circle',{cx:0,cy:246,r:26,fill:'#4ecdc4',opacity:0,id:'halo'+i});
    g.appendChild(halo);
    tg.appendChild(g); rotors.push(rot);
  });
  const st=$('#stars');
  for(let i=0;i<50;i++)st.appendChild(el('circle',{cx:Math.random()*900,cy:Math.random()*280,
    r:Math.random()*1.3+0.4,fill:'#dfe9f5',opacity:Math.random()*0.7+0.2}));
  // smoke slots
  smokeGroups.coal=$('#coalSmoke'); smokeGroups.gas=$('#gasSmoke');
  for(let i=0;i<7;i++){
    smokeGroups.coal.appendChild(el('circle',{cx:0,cy:0,r:9,fill:'#b9c2cc',opacity:0,class:'smk'}));
    smokeGroups.gas.appendChild(el('circle',{cx:0,cy:0,r:6,fill:'#cdd6de',opacity:0,class:'smk'}));
  }
  // import particles
  const ip=$('#importParticles');
  for(let i=0;i<10;i++)ip.appendChild(el('circle',{r:2.6,fill:'#a98ff0',opacity:0,class:'imp'}));
  $('#days').innerHTML=[1,2,3,4,5,6,7].map(d=>`<span>${lang==='bg'?'ден':'day'} ${d}</span>`).join('');
}

/* ---------- rendering ---------- */
let RES=null, K=null, hourIdx=84;

function recompute(){ RES=simulate(state); K=kpis(RES); }

function fmt(v,d=0){return v.toLocaleString('bg-BG',{minimumFractionDigits:d,maximumFractionDigits:d});}

function setDelta(id,txt,good){const e=$(id);if(!e)return;e.textContent=txt||'';
  e.style.color=txt?(good?'#3ddc84':'#ff6b6e'):'var(--muted)';}

function renderMetrics(){
  $('#mUnserved').textContent=K.unPct<0.05?'0 %':fmt(K.unPct,1)+' %';
  $('#mUnserved').style.color=K.unPct>1?'#ff6b6e':(K.unPct>0.1?'#ffb648':'');
  $('#mCo2').textContent=fmt(K.co2)+' g/kWh';
  $('#mCo2').style.color=K.co2>350?'#ff6b6e':(K.co2>150?'#ffb648':'#3ddc84');
  $('#mRes').textContent=fmt(K.res)+' %';
  $('#mCost').textContent=fmt(K.cost)+' €/MWh';
  $('#mRocof').textContent=(K.maxRocof>=19.9?'>20':fmt(K.maxRocof,1))+' Hz/s';
  $('#mRocof').style.color=K.maxRocof>5?'#ff6b6e':(K.maxRocof>2.5?'#ffb648':'#3ddc84');
  $('#mInertia').textContent=fmt(K.inertia,1)+' s';
  $('#mCurt').textContent=fmt(K.curt)+' %';
  $('#mImport').textContent=fmt(K.impPct)+' %';
  $('#mPm').textContent=fmt(K.pm,0);
  $('#mLand').textContent=fmt(K.land,0)+' ha';
  $('#mWater').textContent=fmt(K.water,0)+' m³';
  $('#mBillHH').textContent=fmt(K.hhBill,1)+' €';
  $('#mCyc').textContent=fmt(K.cycles,1)+' / '+fmt(Math.round(K.arb))+' MWh';
  if(pin)renderCompare();
}

function renderMissions(){
  const ms=missions(K), box=$('#missions');
  box.innerHTML=ms.map(m=>`<div class="mrow ${m.ok?'ok':'no'}"><span class="mchk">${m.ok?'✓':'○'}</span>${m.t}</div>`).join('');
}

let pin=null;
function renderCompare(){
  const now=`${fmt(K.unPct,1)}% · ${fmt(K.co2)} g · ${fmt(K.cost)} €/MWh`;
  $('#cmpBody').innerHTML=pin
    ? `<b>${lang==='bg'?'Запомнено':'Pinned'}:</b> ${pin.txt}<br><b>${lang==='bg'?'Сега':'Now'}:</b> ${now}<br>
       <span style="color:${K.co2<pin.co2?'#3ddc84':'#ff6b6e'}">Δ CO₂ ${(K.co2-pin.co2).toFixed(0)} g/kWh</span> ·
       <span style="color:${K.cost<pin.cost?'#3ddc84':'#ff6b6e'}">Δ € ${(K.cost-pin.cost).toFixed(1)}</span>`
    : (lang==='bg'?'Запомни конфигурация, после промени нещо — ще видиш разликата.':'Pin a configuration, then change something — you will see the delta.');
}

/* ---------- charts ---------- */
const SERIES=[['hydro','#4a90d9'],['wind','#4ecdc4'],['pv','#ffd166'],['coal','#6b6b6b'],
              ['gas','#ff8c42'],['v2g','#8ad6a0'],['batt','#7c5cff'],['imp','#b06bd0'],['un','#e5484d']];
function renderWeekChart(){
  const svg=$('#weekChart'), W=900, H=240, PL=44, PB=22;
  svg.innerHTML='';
  const hrs=RES.hours, maxD=Math.max(...hrs.map(h=>h.dem));
  const rawMax=Math.max(maxD, ...hrs.map(h=>h.pv+h.wind+h.hydro+h.gas+h.coal+h.imp+h.un+Math.max(h.batt,0)))*1.06;
  const ymax=Math.ceil(rawMax/20)*20;
  const X=k=>PL+(W-PL-8)*k/(WEEK_LEN-1), Y=v=>H-PB-(H-PB-10)*v/ymax;
  for(let g=0;g<=4;g++){const v=ymax*g/4;
    svg.appendChild(el('line',{x1:PL,y1:Y(v),x2:W-8,y2:Y(v),stroke:'#223040','stroke-width':1}));
    const t=el('text',{x:PL-6,y:Y(v)+3,'text-anchor':'end','font-size':9,fill:'#6b7b8c'});t.textContent=Math.round(v);svg.appendChild(t);}
  const base=new Float64Array(WEEK_LEN);
  SERIES.forEach(([key,col])=>{
    const up=[],dn=[];
    for(let k=0;k<WEEK_LEN;k++){const v=Math.max(0,hrs[k][key]);up.push([X(k),Y(base[k]+v)]);base[k]+=v;}
    const d='M'+up.map(p=>p[0].toFixed(1)+' '+p[1].toFixed(1)).join('L')+
            'L'+X(WEEK_LEN-1)+' '+Y(0)+'L'+X(0)+' '+Y(0)+'Z';
    svg.appendChild(el('path',{d,fill:col,opacity:key==='un'?0.9:0.72}));
  });
  const dline='M'+hrs.map((h,k)=>X(k).toFixed(1)+' '+Y(h.dem).toFixed(1)).join('L');
  svg.appendChild(el('path',{d:dline,fill:'none',stroke:'#ffffff','stroke-width':1.6,'stroke-dasharray':'5 4',opacity:0.85}));
  const cur=el('line',{x1:X(hourIdx),y1:10,x2:X(hourIdx),y2:H-PB,stroke:'#2fd27e','stroke-width':1.5});
  svg.appendChild(cur);
  for(let d=0;d<7;d++){const t=el('text',{x:X(d*24+12),y:H-6,'text-anchor':'middle','font-size':9,fill:'#6b7b8c'});
    t.textContent=(lang==='bg'?'д':'d')+(d+1);svg.appendChild(t);}
  $('#weekLegend').innerHTML=SERIES.map(([k,c])=>
    `<span class="lg" style="color:${c}">■ ${labels()[k]||k}</span>`).join('')+
    `<span class="lg" style="color:#fff">-- ${labels().load}</span>`;
}
function labels(){return lang==='bg'
  ?{pv:'Слънце',wind:'Вятър',hydro:'Хидро',coal:'Въглища',gas:'Газ',batt:'Батерия',v2g:'V2G',imp:'Внос',un:'Недостиг',load:'Товар'}
  :{pv:'Solar',wind:'Wind',hydro:'Hydro',coal:'Coal',gas:'Gas',batt:'Battery',v2g:'V2G',imp:'Import',un:'Unserved',load:'Demand'};}

function renderFreqChart(){
  const svg=$('#freqChart'), W=900, H=150, PL=44, PB=18;
  svg.innerHTML='';
  const ymax=10, X=k=>PL+(W-PL-8)*k/(WEEK_LEN-1), Y=v=>H-PB-(H-PB-12)*Math.min(v,ymax)/ymax;
  [[5,'#e5484d'],[2.5,'#3ddc84']].forEach(([v,c])=>{
    svg.appendChild(el('line',{x1:PL,y1:Y(v),x2:W-8,y2:Y(v),stroke:c,'stroke-width':1,'stroke-dasharray':'4 4',opacity:0.6}));
    const t=el('text',{x:PL-6,y:Y(v)+3,'text-anchor':'end','font-size':9,fill:c});t.textContent=v;svg.appendChild(t);});
  const d='M'+RES.hours.map((h,k)=>X(k).toFixed(1)+' '+Y(h.rocof).toFixed(1)).join('L');
  svg.appendChild(el('path',{d,fill:'none',stroke:'#ffb648','stroke-width':1.8}));
  svg.appendChild(el('line',{x1:X(hourIdx),y1:8,x2:X(hourIdx),y2:H-PB,stroke:'#2fd27e','stroke-width':1.2}));
}

/* ---------- scene animation ---------- */
function renderScene(k){
  const h=RES.hours[k], D=RES.hours;
  const dayF=clamp((h.hod>=8&&h.hod<=17)?1:0,0,1);
  const dirt=clamp((h.coal*1000+h.gas*400+h.imp*275)/Math.max(h.dem,1)/900,0,1);
  $('#skyTop').setAttribute('stop-color',mixc(mixc('#0a1526','#1f4a7a',dayF),'#4a3f33',dirt*0.75));
  $('#skyBot').setAttribute('stop-color',mixc(mixc('#16243a','#7fa8cf',dayF),'#8a7862',dirt*0.65));
  $('#sun').setAttribute('opacity',String(clamp(h.pv/40,0,0.95)));
  $('#stars').setAttribute('opacity',String(dayF<0.5?0.55:0.05));

  // PV brightness
  $$('.pvcell').forEach(c=>c.setAttribute('fill',h.pv>0?'#2f6f9e':'#1b3a4f'));

  // smoke: coal dirty, gas light
  const coalMax=Math.max(state.coalMW,1), gasMax=Math.max(state.chpMW,1);
  const cs=(h.coal/coalMax), gs=(h.gas/gasMax)*0.6;
  smokeGroups.coal.querySelectorAll('.smk').forEach((c,i)=>{
    const t=((perfNow/1400)+i/7)%1;
    c.setAttribute('cx',Math.sin(t*6+i)*8);
    c.setAttribute('cy',-t*70);
    c.setAttribute('r',9+t*13);
    c.setAttribute('opacity',String(cs*0.5*(1-t)));
  });
  smokeGroups.gas.querySelectorAll('.smk').forEach((c,i)=>{
    const t=((perfNow/1700)+i/7)%1;
    c.setAttribute('cx',Math.sin(t*5+i)*5);
    c.setAttribute('cy',-t*52);
    c.setAttribute('r',6+t*9);
    c.setAttribute('opacity',String(gs*0.4*(1-t)));
  });

  // rotors
  const wcf=h.wind/Math.max(state.windMW,1);
  rotors.forEach((r,i)=>{
    const period=wcf<0.03?0:clamp(6/wcf,0.5,8);
    r.style.transformBox='fill-box';
    r.style.transformOrigin='center';
    r.setAttribute('data-spin',period?String(period):'0');
    if(!period)r.removeAttribute('style');
    else r.style.animation=`spin ${period.toFixed(2)}s linear infinite`;
    const halo=$('#halo'+i); if(halo)halo.setAttribute('opacity',String(clamp(wcf,0,0.5)));
  });


  // battery fill
  const socPct=clamp(h.soc/Math.max((state.bessOn?state.bessMWh*0.9:1),1),0,1);
  for(let i=0;i<6;i++){const r=document.getElementById('soc'+i);if(!r)continue;
    r.setAttribute('height',String(Math.max(0,44*socPct)));
    r.setAttribute('y',String(48-44*socPct));
    r.setAttribute('fill',h.batt>0?'#2fd27e':'#4a90d9');}

  // windows lit at night
  const lit=dayF<0.4?0.75:0.18;
  $$('.win').forEach((w,i)=>w.setAttribute('opacity',String(lit*(0.5+((i*37)%50)/100))));

  // import particles along the wire
  const wire=$('#importWire'), imp=clamp(h.imp/Math.max(state.importCap,1),0,1);
  const len=wire.getTotalLength();
  $$('#importParticles circle').forEach((c,i)=>{
    if(imp<=0.01){c.setAttribute('opacity','0');return;}
    const t=((perfNow/1800)+i/10)%1;
    const p=wire.getPointAtLength(t*len);
    c.setAttribute('cx',p.x);c.setAttribute('cy',p.y);
    c.setAttribute('opacity',String(0.25+0.6*imp));
  });

  // live labels
  const setLab=(id,v,unit)=>{const e=$('#'+id);e.textContent=fmt(v)+' '+unit;
    e.setAttribute('fill',v>0.5?'#cfe0ec':'#5a6b7a');};
  setLab('labSolar',h.pv,'MW');
  setLab('labWind',h.wind,'MW');
  setLab('labCoal',h.coal,'MW');
  setLab('labGas',h.gas,'MW');
  setLab('labBess',h.soc,'MWh');
  setLab('labImp',h.imp,'MW');

  // live strip
  $('#lDem').textContent=fmt(h.dem);$('#lPv').textContent=fmt(h.pv);
  $('#lWind').textContent=fmt(h.wind);$('#lHydro').textContent=fmt(h.hydro);
  $('#lGas').textContent=fmt(h.gas);$('#lCoal').textContent=fmt(h.coal);
  $('#lBatt').textContent=fmt(h.batt);$('#lImp').textContent=fmt(h.imp);
  $('#lUn').textContent=fmt(h.un);
  const d=new Date(Date.UTC(2020,0,1)+h.i*3600e3+2*3600e3);
  $('#nowDate').textContent=`${d.getUTCDate()}.01.2020`;
  $('#nowHod').textContent=String(h.hod).padStart(2,'0')+':00';
  const cur=$('#weekChart').querySelector('line[stroke="#2fd27e"]');
  if(cur){cur.setAttribute('x1',String(44+(900-52)*k/(WEEK_LEN-1)));cur.setAttribute('x2',cur.getAttribute('x1'));}
  const cur2=$('#freqChart').querySelector('line[stroke="#2fd27e"]');
  if(cur2){cur2.setAttribute('x1',String(44+(900-52)*k/(WEEK_LEN-1)));cur2.setAttribute('x2',cur2.getAttribute('x1'));}
}

/* ---------- loop ---------- */
let perfNow=0, hourF=84, playing=false, speed=6, lastT=0;
function tick(t){
  const dt=Math.min(0.25,(t-lastT)/1000||0); lastT=t; perfNow=t;
  if(playing){ hourF+=speed*dt; if(hourF>=WEEK_LEN){hourF=0;} hourIdx=Math.floor(hourF); $('#scrub').value=String(hourIdx); }
  renderScene(hourIdx);
  requestAnimationFrame(tick);
}

/* ---------- wiring ---------- */
function syncSwitches(){
  $$('.systog').forEach(el=>{const inp=el.querySelector('input');
    if(inp) el.classList.toggle('on',inp.checked);});
}

function refresh(fromScrub){
  syncSwitches();
  recompute(); renderMetrics(); renderMissions(); renderWeekChart(); renderFreqChart();
  if(fromScrub!==true) hourIdx=Math.min(hourIdx,WEEK_LEN-1);
  renderScene(hourIdx); saveURL();
}

function bindRange(id,key,labelId,suffix){
  const inp=$('#'+id);
  inp.addEventListener('input',()=>{state[key]=+inp.value;
    if(labelId)$('#'+labelId).textContent=inp.value;suffix||refresh();});
}
function bindToggle(id,key){
  const inp=$('#'+id);
  inp.addEventListener('change',()=>{state[key]=inp.checked;refresh();});
}

function syncUI(){
  $('#sPv').value=state.pvMW;$('#vPv').textContent=state.pvMW;
  $('#sWind').value=state.windMW;$('#vWind').textContent=state.windMW;
  $('#sHydro').value=state.hydroMW;$('#vHydro').textContent=state.hydroMW;
  $('#sChp').value=state.chpMW;$('#vChp').textContent=state.chpMW;
  $('#sCoal').value=state.coalMW;$('#vCoal').textContent=state.coalMW;
  $('#sBess').value=state.bessMWh;$('#vBess').textContent=state.bessMWh;
  $('#sImp').value=state.importCap;$('#vImp').textContent=state.importCap;
  $('#sHp').value=state.hpShare;$('#vHp').textContent=state.hpShare;
  $('#sEv').value=state.evShare;$('#vEv').textContent=state.evShare;
  $('#tV2g').checked=state.v2g;$('#tDr').checked=state.dr;$('#tDunkel').checked=state.dunkel;
  $$('#plantTogs input').forEach(i=>{const k=i.dataset.key;if(k)i.checked=!!state[k];});
  $('#sSite').value=state.windSite;$('#vSite').textContent=state.windSite.toFixed(1);
  $('#tSyn').checked=state.syncon;$('#tArb').checked=state.arb;
}

const URLMAP={pv:'pvMW',wind:'windMW',hydro:'hydroMW',chp:'chpMW',coal:'coalMW',bess:'bessMWh',
  imp:'importCap',hp:'hpShare',ev:'evShare',site:'windSite'};
function saveURL(){
  const p=new URLSearchParams();
  for(const q in URLMAP)p.set(q,state[URLMAP[q]]);
  ['v2g','dr','dunkel','coalOn','syncon','arb'].forEach(q=>{if(state[q])p.set(q,1);});
  history.replaceState(null,'','?'+p.toString());
}
function loadURL(){
  const p=new URLSearchParams(location.search);
  for(const q in URLMAP){if(p.has(q)){const v=+p.get(q);if(Number.isFinite(v))state[URLMAP[q]]=v;}}
  ['v2g','dr','dunkel','coalOn','syncon','arb'].forEach(q=>{if(p.has(q))state[q]=true;});
  if(state.coalMW>0)state.coalOn=true;
}

const PLANTS=[['pvOn','solar-panel','pv','pvMW'],['windOn','wind-turbine','wind','windMW'],
  ['hydroOn','i-hydro','hydro','hydroMW'],['chpOn','i-gas','gas','chpMW'],
  ['coalOn','i-coal','coal','coalMW'],['bessOn','battery-storage','batt','bessMWh']];
document.addEventListener('change',e=>{
  const inp=e.target.closest && e.target.closest('.systog input');
  if(inp){const tile=inp.closest('.systog');if(tile)tile.classList.toggle('on',inp.checked);}
},true);

function buildPlants(){
  const box=$('#plantTogs');
  box.innerHTML=PLANTS.map(([key,icon,lab,tip])=>
    `<div class="systog" data-tip="${tip}"><svg class="ic"><use href="#${icon.startsWith('i-')?icon:'i-'+icon}"/></svg>
     <span data-k2="${lab}">${labels()[lab]}</span><input type="checkbox" data-key="${key}" ${state[key]?'checked':''}><i class="sw"></i></div>`).join('');
  $$('#plantTogs input').forEach(i=>i.addEventListener('change',()=>{state[i.dataset.key]=i.checked;refresh();}));
}

function boot(){
  tipEl=$('#tip'); PRESET_BTNS.push(...$$('.presetbtn')); buildScene(); buildPlants(); loadURL(); syncUI();
  bindRange('sPv','pvMW','vPv');bindRange('sWind','windMW','vWind');bindRange('sHydro','hydroMW','vHydro');
  bindRange('sChp','chpMW','vChp');bindRange('sCoal','coalMW','vCoal');bindRange('sBess','bessMWh','vBess');
  bindRange('sImp','importCap','vImp');bindRange('sHp','hpShare','vHp');bindRange('sEv','evShare','vEv');
  $('#sSite').addEventListener('input',()=>{state.windSite=+$('#sSite').value;
    $('#vSite').textContent=state.windSite.toFixed(1);refresh();});
  bindToggle('tV2g','v2g');bindToggle('tDr','dr');bindToggle('tDunkel','dunkel');bindToggle('tSyn','syncon');bindToggle('tArb','arb');
  $('#sCoal').addEventListener('input',()=>{
    if(+$('#sCoal').value>0&&!state.coalOn){state.coalOn=true;
      const b=$$('#plantTogs input').find(i=>i.dataset.key==='coalOn');if(b)b.checked=true;
      refresh();}
    if(+$('#sCoal').value===0&&state.coalOn){state.coalOn=false;
      const b=$$('#plantTogs input').find(i=>i.dataset.key==='coalOn');if(b)b.checked=false;
      refresh();}});

  $('#scrub').addEventListener('input',()=>{hourIdx=+$('#scrub').value;hourF=hourIdx;renderScene(hourIdx);});
  $('#playBtn').addEventListener('click',()=>{playing=!playing;
    $('#playBtn').textContent=playing?'❚❚':'▶';$('#playBtn').classList.toggle('on',playing);});
  $$('.spd').forEach(b=>b.addEventListener('click',()=>{speed=+b.dataset.h;
    $$('.spd').forEach(x=>x.classList.remove('active'));b.classList.add('active');}));
  PRESET_BTNS.forEach((b,idx)=>{
    b.textContent=lang==='bg'?PRESETS[idx].bg:PRESETS[idx].en;
    b.addEventListener('click',()=>applyPreset(PRESETS[idx]));
  });
  $('#wkCold').addEventListener('click',()=>{state.dunkel=true;$('#tDunkel').checked=true;refresh();});
  $('#wkMild').addEventListener('click',()=>{state.dunkel=false;$('#tDunkel').checked=false;refresh();});
  $('#btnPin').addEventListener('click',()=>{pin={txt:`${fmt(K.unPct,1)}% · ${fmt(K.co2)} g · ${fmt(K.cost)} €/MWh`,
    co2:K.co2,cost:K.cost,res:K.res};renderCompare();});
  $('#langBtn').addEventListener('click',()=>{lang=lang==='bg'?'en':'bg';
    $('#langBtn').textContent=lang==='bg'?'EN':'BG';
    $$('[data-k]').forEach(e=>{const v=lang==='bg'?BG[e.dataset.k]:EN[e.dataset.k];if(v!=null)e.textContent=v;});
    $$('[data-k2]').forEach(e=>{const m={pv:'pv',wind:'wind',hydro:'hydro',gas:'gas',coal:'coal',batt:'batt'};
      e.textContent=labels()[e.dataset.k2];});
    $('#days').innerHTML=[1,2,3,4,5,6,7].map(d=>`<span>${lang==='bg'?'ден':'day'} ${d}</span>`).join('');
    PRESET_BTNS.forEach((b,idx)=>{b.textContent=lang==='bg'?PRESETS[idx].bg:PRESETS[idx].en;});
    document.documentElement.lang=lang;refresh();});

  $('#fullBtn').addEventListener('click',()=>document.body.classList.toggle('present'));
  $('#exitPresent').addEventListener('click',()=>document.body.classList.remove('present'));
  $('#shareBtn').addEventListener('click',()=>{
    navigator.clipboard&&navigator.clipboard.writeText(location.href).then(()=>{
      const t=$('#shareBtn');t.textContent='✓';setTimeout(()=>t.textContent='🔗',1200);});});
  $('#helpBtn').addEventListener('click',()=>{
    alert(lang==='bg'
      ?'GreenShift Ниво 2 — Град\n\nТоварът е реален зимен профил за 100 000 жители. Включвай/изключвай централи и виж как се променят недостигът, CO₂, цената и честотата.\n\nДункелфлауте = мрачно и тихо време. Слънцето и вятърът падат точно когато товарът е най-висок — тогава решават батерията, газът и вносът.\n\nЧестота: при загуба на най-големия блок честотата пада с RoCoF. Малко синхронни машини = висок RoCoF = риск от каскаден срив.'
      :'GreenShift Level 2 — City\n\nDemand is a real winter profile for 100,000 people. Toggle plants and watch unserved energy, CO₂, cost and frequency.\n\nDunkelflaute = dark, calm weather. Solar and wind collapse exactly when demand peaks — battery, gas and imports decide.\n\nFrequency: losing the largest unit makes frequency fall at RoCoF. Little synchronous plant = high RoCoF = cascade risk.');});

  addEventListener('scroll',hideTip,{passive:true});
  document.addEventListener('click',e=>{if(!(e.target.closest&&e.target.closest('.info')))hideTip();},true);

  $$('.info,[data-tip]').forEach(b=>{
    b.addEventListener('mouseenter',()=>showTip(b));b.addEventListener('mouseleave',hideTip);
    if(b.classList.contains('info')){b.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();showTip(b);});}
  });

  syncSwitches(); refresh(); requestAnimationFrame(tick);
  window.GS2={simulate,state,kpis,presets:PRESETS,applyPreset,get result(){return RES;},get k(){return K;},missions,
    setHour:v=>{hourIdx=v;$('#scrub').value=String(v);renderScene(v);}};
}

document.addEventListener('DOMContentLoaded',boot);
})();
