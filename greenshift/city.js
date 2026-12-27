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
const FUEL_GAS=55, FUEL_COAL=35;   // €/MWh_e гориво (без въглеродната цена)
const PRICE={pv:45,wind:60,hydro:55,coal:FUEL_COAL,gas:FUEL_GAS,imp:120,imp_off:60,v2g:40,un:2000}; // €/MWh
const CARBON_PRICE=80;                                                      // €/t CO₂
const HEAT_BASE=45;          // MW_th при 0 °C — районна топлина за целия град (~38 000 домакинства × ~1,2 kW_th)
const HEAT_RATIO=0.55;       // ел. мощност / топлинна мощност на CHP
const RAMP_GAS=0.60, RAMP_COAL=0.25;  // част от мощността за час
const H_GRID=3.0, S_GRID=9000;        // инерция и мощност на националната мрежа, s/MW
const F0=50;                          // Hz

const SHAPE=[0.70,0.66,0.63,0.62,0.64,0.70,0.80,0.92,0.97,0.93,0.88,0.84,
             0.82,0.82,0.85,0.90,1.00,1.05,1.02,0.95,0.90,0.85,0.79,0.74];
const SHAPE_MEAN=SHAPE.reduce((a,b)=>a+b,0)/24;

const WEEK_START=13*24;           // 14–20 January (0-based day 13 = 14 Jan)
const WEEK_LEN=168;

/* ---------- state ---------- */
const DEF={pvMW:60,windMW:40,hydroMW:8,chpMW:60,coalMW:0,bessMWh:120,importCap:80,windSite:3.0,
           hpShare:30,evShare:10,v2g:false,dr:false,dunkel:false,syncon:false,
           pvOn:true,windOn:true,hydroOn:true,chpOn:true,coalOn:false,bessOn:true,arb:false,
           gridMode:'sync',gfm:false,tempOffset:0};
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
  const bessP=bessCap/2;                          // 2-часова батерия
  let soc=bessCap*0.5;
  const island=(cfg.gridMode==='island');
  const impCap=island?0:cfg.importCap;            // островен режим: вносът е физически 0
  const rampGas=cfg.chpMW*RAMP_GAS, rampCoal=cfg.coalMW*RAMP_COAL;
  let prevGas=0, prevCoal=0;

  /* --- предварителен проход: товар и топлинна нужда --- */
  const demArr=new Float64Array(WEEK_LEN), heatArr=new Float64Array(WEEK_LEN);
  let Sbase=0;
  for(let k=0;k<WEEK_LEN;k++){
    const i0=S+k, hod=k%24, T=D.t[i0]/10+cfg.tempOffset, dow=Math.floor(i0/24)%7;
    const wk=(dow===3||dow===4);
    let dem=BASE_MW*SHAPE[hod]/SHAPE_MEAN*(wk?0.94:1);
    dem+=cfg.hpShare/100*HH*HP_KW_AT0/1000*clamp((17-T)/8,0.35,2.2);
    dem+=cfg.evShare/100*CARS*((hod>=23||hod<6)?EV_NIGHT_KW:EV_DAY_KW)/1000;
    if(cfg.dr&&hod>=18&&hod<21) dem*=0.95;
    demArr[k]=dem; heatArr[k]=HEAT_BASE*clamp((17-T)/8,0.30,2.40);
    Sbase=Math.max(Sbase,dem);
  }
  Sbase=Math.max(Sbase,1);

  const ag={demand:0,pv:0,wind:0,hydro:0,coal:0,gas:0,batt:0,v2g:0,imp:0,un:0,cur:0,
            co2kg:0,cost:0,served:0,sync:0,maxRocofI:0,maxRocofS:0,shedH:0,riskH:0,
            dis:0,chg:0,hsum:0,arb:0,peakUn:0,heat:0,lowResH:0,rampH:0};

  for(let k=0;k<WEEK_LEN;k++){
    const i0=S+k, hod=k%24, T=D.t[i0]/10+cfg.tempOffset;
    const dem=demArr[k], heatMW=heatArr[k];

    /* --- генерация --- */
    const pv=cfg.pvOn?cfg.pvMW*(D.p[i0]/1000)*(cfg.dunkel?0.45:1):0;
    const wv=Math.min((D.w[i0]/10)*cfg.windSite*(cfg.dunkel?0.6:1),25);  // cut-out 25 m/s
    const wind=cfg.windOn?Math.min(cfg.windMW,cfg.windMW*windCF(wv)):0;  // таван = номинал
    const hydro=cfg.hydroOn?cfg.hydroMW*0.78:0;                          // зимен приток

    /* --- топлинно-водена газова когенерация --- */
    const chpFloor = cfg.chpOn
      ? Math.min(cfg.chpMW, Math.max(cfg.chpMW*0.4, heatMW*HEAT_RATIO))
      : 0;
    const coalFloor = cfg.coalOn ? cfg.coalMW*0.5 : 0;
    /* пуска се веднага до топлинния минимум; нагоре – колкото позволява рампата */
    let gasOut = chpFloor;
    if(prevGas>0 && chpFloor>prevGas && chpFloor-prevGas>rampGas) gasOut=chpFloor; // топлината е приоритет
    if(prevGas>0 && chpFloor<prevGas && prevGas-chpFloor>rampGas) gasOut=prevGas-rampGas;
    let coalOut = coalFloor;
    if(prevCoal>0 && coalFloor<prevCoal && prevCoal-coalFloor>rampCoal) coalOut=prevCoal-rampCoal;

    /* арбитраж: само в свързана мрежа */
    let arbCh=0;
    if(cfg.bessOn&&cfg.arb&&!island&&hod>=1&&hod<6&&soc<bessCap*0.92){
      arbCh=Math.max(0,Math.min(bessP,(bessCap-soc)/0.9,impCap*0.6));
      soc+=arbCh*0.9;
    }

    const g={pv,wind,hydro,coal:coalOut,gas:gasOut,batt:-arbCh,v2g:0,imp:0,un:0,cur:0,arb:arbCh};
    let net=pv+wind+hydro+gasOut+coalOut-dem;

    if(net>0){                                     // излишък → батерия → отрязване
      const room=Math.min(bessP,(bessCap-soc)/0.9);
      const ch=Math.max(0,Math.min(net,room));
      soc+=ch*0.9; g.batt-=ch; g.cur=net-ch;
    }else{
      let def=-net;
      if(arbCh===0){
        const dis=Math.max(0,Math.min(def,bessP,soc*0.9));
        soc-=dis/0.9; g.batt+=dis; def-=dis;
      }
      if(cfg.v2g&&def>0.01){
        const v=Math.min(def,cfg.evShare/100*CARS*V2G_KW/1000);
        g.v2g=v; def-=v;
      }
      if(cfg.chpOn){
        const up=Math.min(def,cfg.chpMW-gasOut,rampGas);  // газовата рампа ограничава
        g.gas+=up; def-=up;
      }
      if(cfg.coalOn){
        const uc=Math.min(def,cfg.coalMW-coalOut,rampCoal); // въглищната също
        g.coal+=uc; def-=uc;
      }
      if(def>0){const im=Math.min(def,impCap);g.imp=im;def-=im;}
      if(def>0.001) g.un=def;
      if(def>0.5 && impCap>0 && g.imp>=impCap*0.999) ag.rampH++;  // рампата е причината
    }
    prevGas=g.gas; prevCoal=g.coal;

    /* --- честота: два свята --- */
    const syncOut=g.gas+g.coal+g.hydro;
    const Hgfm=(cfg.gfm&&cfg.bessOn)?1.0:0;
    const Hloc=(g.hydro*3+g.gas*5+g.coal*6)/Sbase+(cfg.syncon?1.2:0)+Hgfm;
    const cont=maxOf(g.gas,g.coal,g.hydro,(cfg.gfm&&cfg.bessOn?bessP:0),0.05*dem);
    const rocofI=clamp(cont*F0/(2*Math.max(Hloc,0.05)*Sbase),0,20);            // остров
    const rocofS=clamp(cont*F0/(2*(Hloc+H_GRID)*S_GRID),0,20);                 // свързана мрежа
    /* резерв: топлинен headroom ОГРАНИЧЕН от рампата, батерия — от енергия над минимума,
       внос — само в свързана мрежа */
    const thermRes=Math.min(Math.max(0,cfg.chpMW-g.gas),rampGas)
                 +Math.min(Math.max(0,cfg.coalMW-g.coal),rampCoal);
    const socusable=Math.max(0,soc-bessCap*0.10)*0.9;          // над 10 % минимум
    const battRes=Math.min(bessP,socusable);
    const impRes=island?0:Math.max(0,impCap-g.imp);
    const reserveMW=thermRes+battRes+impRes;
    const resPct=reserveMW/Math.max(dem,1)*100;
    if(resPct<10) ag.lowResH++;

    /* --- отчетност --- */
    const served=dem-g.un;
    const em=(g.pv*CO2.pv+g.wind*CO2.wind+g.hydro*CO2.hydro+g.coal*CO2.coal+
              g.gas*CO2.gas+g.imp*CO2.imp+g.arb*CO2.imp);            // kg/h
    const cst=(g.pv*PRICE.pv+g.wind*PRICE.wind+g.hydro*PRICE.hydro+g.coal*PRICE.coal+
               g.gas*PRICE.gas+g.imp*PRICE.imp+g.arb*PRICE.imp_off+g.v2g*PRICE.v2g+g.un*PRICE.un)
              +em*CARBON_PRICE/1000+(cfg.syncon?served*2:0);

    ag.demand+=dem; ag.pv+=g.pv; ag.wind+=g.wind; ag.hydro+=g.hydro; ag.coal+=g.coal;
    ag.gas+=g.gas; ag.imp+=g.imp; ag.un+=g.un; ag.cur+=g.cur; ag.v2g+=g.v2g; ag.heat+=heatMW;
    ag.co2kg+=em; ag.cost+=cst; ag.served+=served; ag.sync+=syncOut;
    ag.dis+=(g.batt>0?g.batt:0); ag.chg+=(g.batt<0?-g.batt:0); ag.arb+=g.arb;
    ag.maxRocofI=Math.max(ag.maxRocofI,rocofI); ag.maxRocofS=Math.max(ag.maxRocofS,rocofS);
    ag.hsum+=Hloc; ag.peakUn=Math.max(ag.peakUn,g.un);
    if(g.un>served*0.005) ag.shedH++;
    if(rocofI>5) ag.riskH++;

    out.push({k,i:i0,hod,T,dem,heat:heatMW,pv:g.pv,wind:g.wind,hydro:g.hydro,coal:g.coal,gas:g.gas,
              arb:g.arb,batt:g.batt,v2g:g.v2g,imp:g.imp,un:g.un,cur:g.cur,soc,rocof:rocofI,
              rocofS,reserve:resPct,sync:syncOut,em,cst,H:Hloc});
  }
  return {hours:out,ag,cfg,Sbase};
}
const maxOf=(...a)=>Math.max(...a);

/* ---------- derived KPIs ---------- */
function kpis(r){
  const a=r.ag, M=WEEK_LEN;
  const unPct=a.un/Math.max(a.demand,1)*100;
  const co2=a.co2kg/Math.max(a.served,1);
  const res=(a.pv+a.wind+a.hydro)/Math.max(a.served,1)*100;
  const cost=a.cost/Math.max(a.served,1);
  const curt=a.cur/Math.max(a.pv+a.wind+a.hydro,1)*100;
  const impPct=a.imp/Math.max(a.served,1)*100;
  const inertia=a.hsum/M;
  const island=r.cfg.gridMode==='island';
  const rocof=island?a.maxRocofI:a.maxRocofS;
  const pm=(a.coal/M*2.2)+(a.gas/M*0.35);
  const land=r.cfg.pvMW*1.8+r.cfg.windMW*1.2;
  const water=(a.coal*1.8+a.gas*0.7)/1000;
  const hhBill=a.cost/HH;
  const cap=Math.max(r.cfg.bessOn?r.cfg.bessMWh*0.9:1,1);
  const cycles=a.dis/cap;
  return {unPct,unMWh:a.un,peakUn:a.peakUn,co2,res,cost,curt,curtMWh:a.cur,impPct,inertia,
    pm,land,water,hhBill,cycles,arb:a.arb,battThrough:(a.dis+a.chg),
    maxRocof:rocof,rocofI:a.maxRocofI,rocofS:a.maxRocofS,island,
    shedH:a.shedH,riskH:a.riskH,lowResH:a.lowResH,rampH:a.rampH,
    heatMWh:a.heat,avgHeatMW:a.heat/M,
    demMWh:a.demand,servedMWh:a.served,Sbase:r.Sbase};
}

/* ---------- i18n ---------- */
const BG={};
$$('[data-k]').forEach(el=>{BG[el.dataset.k]=el.textContent;});
const EN={keyBatt:'Battery: height = charge, %',keyImp:'Imports: dots = flow, MW',keyOff:'grey number = 0 MW',keyWarn:'charge < 15 %',keyCrit:'depleted < 2 %',
  unserved:'Unserved demand',co2:'CO₂ intensity',res:'Renewable share',cost:'System cost',
  rocof:'Frequency (RoCoF)',inertia:'Inertia H (s)',reserve:'Spinning reserve',gridMode:'Grid mode',gfmLabel:'Grid-forming battery',curt:'Curtailed surplus',import:'Imports',cyc:'Battery cycles / grid charge',reserve:'Spinning reserve',
  pm:'Air (PM2.5 index)',land:'Land (ha)',water:'Water (m³)',billHH:'Household weekly cost',
  lDemand:'Demand',lWind:'Wind',lHydro:'Hydro',lGas:'Gas',lCoal:'Coal',lBatt:'Battery',lImp:'Imports',lUn:'Unserved',
  pin:'Pin this',cmpHint:'Pin a configuration, then change something — you will see the delta.',
  plants:'Plants',sizes:'Capacities',demand:'Demand',scenario:'Scenario',missions:'Missions',
  v2gLabel:'V2G from cars',drLabel:'Peak shaving',dunkelLabel:'Dunkelflaute (dark, calm)',synLabel:'Synchronous condenser',arbLabel:'Battery: night arbitrage',cyc:'Battery cycles / grid charge',reserve:'Spinning reserve',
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
  cost:'Среден разход за системата: гориво, въглеродна цена 80 €/t CO₂, внос и санкция за недостиг. Не е сметката на потребителя.',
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
  gridMode:'Свързана мрежа: вносът до лимита е разрешен, а честотата се определя от голямата синхронна зона. Островен режим: вносът е физически 0 MW и честотата зависи само от местната инерция — виж колко бързо пада.',
  gfm:'Grid-forming инвертор на батерията: синтетична инерция ~1 s. Без него батерията само балансира енергия и НЕ помага на честотата.',
  reserve:'Спининг резерв = min(свободна мощност, рампа) за газ и въглища + енергията в батерията над 10 % минимум (ограничена от инвертора) + свободен внос (само в свързана мрежа; при остров е 0). Под 10 % от товара е риск.',
  chpFloor:'Газ CHP е топлинно-воден: минимумът му е max(40 % от мощността, топлинна нужда × 0,55). Затова при Студена −5° върти по-високо, при Мека +4° по-ниско — виж „Газ“ в live лентата.',
  preset0:'60 MW въглища · 60 MW газ · 60 MWp PV · внос ≤ 80 MW · свързана мрежа. Мръсна, но сигурна изходна точка.',
  preset1:'0 MW въглища · 150 MWp PV · 100 MW вятър · 200 MWh батерия · синхронен компенсатор · свързана мрежа. Въглеродът пада наполовина.',
  preset2:'Дункелфлауте: слънце 45 %, вятър 60 %, −5 °C, 50 % термопомпи. Газът върши тежката работа.',
  preset3:'Гранични условия: 0 MW въглища · 0 MW газ · внос 0 MW · остров · grid-forming · 300 MWp + 300 MW + 400 MWh. Показва цената на пълната независимост: недостиг в тъмните часове.',
  preset4:'Слънчев и ветровит ден при малка батерия и внос ≤ 20 MW: излишъкът се ограничава. (ENTSO-E Summer Outlook 2026)',
  preset5:'Батерия 400 MWh с нощен арбитраж: зарежда евтино, продава в пика. (electricity.trade, 2026)',
  arb:'Арбитраж: батерията купува евтин нощен ток (01–05ч, ~60 €/MWh) и го продава/ползва в пика вместо скъпата централа. Затова батерията има смисъл и без излишък от ВЕИ.',
  unservedF:'Недостиг = товар − (ВЕИ + газ + въглища + батерия + V2G + внос). Показваме и пика (MW) и общата енергия (MWh, % от седмичния товар). Пикът решава дали релетата изключват; енергията — колко е болезнено.',
  curtF:'Отрязан излишък = ВЕИ, който е спрян, защото не е могъл да се съхрани или изнесе. Мерна единица: MWh за седмицата и % от ВЕИ производството.',
  pmF:'PM2.5 индекс = 2,2 × средни въглищни MW + 0,35 × средни газови MW. Въглищата дават ~6× повече прах на MWh. Вносът НЕ замърсява града (затова не влиза), но CO₂ му се брои.',
  landF:'Земя = 1,8 ha/MWp за PV + 1,2 ha/MW за вятър. Вятърното поле на хребета ползва и пътища/кабели.',
  waterF:'Вода = 1,8 m³/MWh въглища + 0,7 m³/MWh газ (охлаждане). Хидрото ползва водата, но не я губи.',
  costF:'Цена = гориво/LCOE + CO₂ × 80 €/t CO₂ (газ 400 g/kWh → +32 €/MWh; въглища 1000 g → +80) + внос + санкция за недостиг 2000 €/MWh + 2 €/MWh за синхронния компенсатор.',
  cyc:'Колко пълни цикъла прави батерията за седмицата и колко MWh е купила от мрежата за арбитраж. 3–7 цикъла/седмица е нормално за градска батерия, но износва клетките.',
  missions:'Три задачи. Промени конфигурацията, докато и трите светнат зелено.'},
 en:{unserved:'Share of demand no plant could serve — that is a real blackout. Above 1% for a week is a failure.',
  co2:'Grams of CO₂ per kWh delivered, imports included. Coal is ~1000 g/kWh — 20× solar.',
  res:'Solar+wind+hydro share of served demand. Good for climate, hard on frequency.',
  cost:'Average system cost: fuel, carbon price 80 €/t CO₂, imports and an unserved penalty. Not the consumer bill.',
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
  gridMode:'Interconnected: imports up to the cap; frequency is set by the large synchronous area. Islanded: imports are physically 0 MW and frequency depends only on local inertia.',
  gfm:'Grid-forming battery inverter: ~1 s synthetic inertia. Without it the battery only shifts energy and does NOT help frequency.',
  reserve:'Spinning reserve = min(headroom, hourly ramp) for gas and coal + battery energy above a 10 % floor (inverter-limited) + free imports (interconnected only; 0 when islanded). Below 10 % of load is a risk.',
  chpFloor:'Gas CHP is heat-led: its floor is max(40 % of rating, heat demand × 0.55). Cold −5° runs it higher, Mild +4° lower — watch the Gas badge in the live strip.',
  preset0:'60 MW coal · 60 MW gas · 60 MWp PV · imports ≤ 80 MW · interconnected. Dirty but secure starting point.',
  preset1:'0 MW coal · 150 MWp PV · 100 MW wind · 200 MWh battery · synchronous condenser · interconnected. Carbon halves.',
  preset2:'Dunkelflaute: solar 45 %, wind 60 %, −5 °C, 50 % heat pumps. Gas does the heavy lifting.',
  preset3:'0 MW coal · 0 MW gas (CHP off) · imports 0 MW · islanded · grid-forming · 300 MWp + 300 MW + 400 MWh. 99 % weekly RES energy, but the dark hours go unserved.',
  preset4:'Sunny and windy with a small battery and imports ≤ 20 MW: surplus is curtailed. (ENTSO-E Summer Outlook 2026)',
  preset5:'400 MWh battery with night arbitrage: charges cheap, sells at the peak. (electricity.trade, 2026)',
  arb:'Arbitrage: the battery buys cheap night power (01–05h, ~60 €/MWh) and uses it at peak instead of the expensive unit. This is why a battery earns its keep even with no renewable surplus.',
  unservedF:'Unserved = demand − (RES + gas + coal + battery + V2G + imports). We show both the peak (MW) and the total energy (MWh, % of weekly demand).',
  curtF:'Curtailment = renewable energy switched off because it could not be stored or exported. Reported in MWh and % of RES output.',
  pmF:'PM2.5 index = 2.2 × mean coal MW + 0.35 × mean gas MW. Coal emits ~6× the particulates per MWh. Imports do NOT pollute the city (so they are excluded), but their CO₂ is counted.',
  landF:'Land = 1.8 ha/MWp for PV + 1.2 ha/MW for wind.',
  waterF:'Water = 1.8 m³/MWh coal + 0.7 m³/MWh gas (cooling). Hydro borrows water without consuming it.',
  costF:'Cost = fuel/LCOE + CO₂ × 80 €/t CO₂ (gas 400 g/kWh → +32 €/MWh; coal 1000 g → +80) + imports + 2000 €/MWh unserved penalty + 2 €/MWh synchronous condenser.',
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
  d_bg:'Днес: 60 MW въглища, 60 MW газ, 60 MWp PV, внос до 80 MW. Мръсна, но сигурна.',
  d_en:'Today: 60 MW coal, 60 MW gas, 60 MWp PV, imports up to 80 MW. Dirty but secure.',
  set:{pvMW:60,windMW:40,hydroMW:8,chpMW:60,coalMW:60,bessMWh:40,importCap:80,windSite:3.0,
       hpShare:30,evShare:10,v2g:false,dr:false,dunkel:false,syncon:false,arb:false,gfm:false,
       gridMode:'sync',tempOffset:0,pvOn:true,windOn:true,hydroOn:true,chpOn:true,coalOn:true,bessOn:true}},
 {id:'pExit', bg:'Изход от въглищата', en:'Coal exit',
  d_bg:'0 MW въглища · 40 MW газ (топлинно-воден, държи минимума си) · 200 MWp PV · 150 MW вятър · синхронен компенсатор. Въглеродът пада рязко.',
  d_en:'0 MW coal · 40 MW gas (heat-led, holds its minimum) · 200 MWp PV · 150 MW wind · synchronous condenser. Carbon drops sharply.',
  set:{pvMW:200,windMW:150,hydroMW:12,chpMW:40,coalMW:0,bessMWh:200,importCap:80,windSite:3.0,
       hpShare:30,evShare:10,v2g:true,dr:true,dunkel:false,syncon:true,arb:false,gfm:false,
       gridMode:'sync',tempOffset:0,pvOn:true,windOn:true,hydroOn:true,chpOn:true,coalOn:false,bessOn:true}},
 {id:'pDunkel', bg:'Дункелфлауте', en:'Dunkelflaute',
  d_bg:'Мрачно и тихо: слънце до 45 %, вятър до 60 %, студена седмица (−5 °C), 50 % термопомпи.',
  d_en:'Dark and calm: solar to 45 %, wind to 60 %, cold week (−5 °C), 50 % heat pumps.',
  set:{pvMW:150,windMW:100,hydroMW:8,chpMW:60,coalMW:0,bessMWh:100,importCap:80,windSite:3.0,
       hpShare:50,evShare:20,v2g:true,dr:false,dunkel:true,syncon:false,arb:false,gfm:false,
       gridMode:'sync',tempOffset:-5,pvOn:true,windOn:true,hydroOn:true,chpOn:true,coalOn:false,bessOn:true}},
 {id:'pFull', bg:'100% ВЕИ опит', en:'100% RES attempt',
  d_bg:'Гранични условия: 0 MW въглища · 0 MW газ (CHP изключен) · внос 0 MW · островен режим · grid-forming 400 MWh · 300 MWp + 300 MW. Резултат: ~99 % ВЕИ, но ~23 % недостиг в тъмните часове.',
  d_en:'Boundary conditions: 0 MW coal · 0 MW gas (CHP off) · 0 MW imports · islanded · 400 MWh grid-forming · 300 MWp + 300 MW. Result: ~99 % RES, but ~23 % unserved in the dark hours.',
  set:{pvMW:300,windMW:300,hydroMW:20,chpMW:60,coalMW:0,bessMWh:400,importCap:0,windSite:3.0,
       hpShare:30,evShare:10,v2g:true,dr:true,dunkel:false,syncon:true,arb:false,gfm:true,
       gridMode:'island',tempOffset:0,pvOn:true,windOn:true,hydroOn:true,chpOn:false,coalOn:false,bessOn:true}},
 {id:'pCurt', bg:'РЕС ограничаване', en:'RES curtailment',
  d_bg:'Слънчев и ветровит ден: 300 MWp PV · 150 MW вятър · батерия 40 MWh (пълни се бързо) · внос ≤ 20 MW · мека седмица +4 °C. Излишъкът, който не се съхранява, се ограничава. (източник: ENTSO-E Summer Outlook 2026)',
  d_en:'Sunny and windy: 300 MWp PV · 150 MW wind · 40 MWh battery (fills fast) · imports ≤ 20 MW · mild week +4 °C. Surplus that cannot be stored is curtailed. (source: ENTSO-E Summer Outlook 2026)',
  set:{pvMW:300,windMW:150,hydroMW:8,chpMW:20,coalMW:0,bessMWh:40,importCap:20,windSite:3.0,
       hpShare:30,evShare:10,v2g:false,dr:false,dunkel:false,syncon:false,arb:false,gfm:false,
       gridMode:'sync',tempOffset:4,pvOn:true,windOn:true,hydroOn:true,chpOn:true,coalOn:false,bessOn:true}},
 {id:'pArb', bg:'Нощен арбитраж', en:'Night arbitrage',
  d_bg:'Батерия 400 MWh с нощен арбитраж: зарежда се евтино и се разрежда в пика. 150 MWp PV · 100 MW вятър · внос ≤ 80 MW. (източник: electricity.trade, батерии в България, 2026)',
  d_en:'400 MWh battery with night arbitrage: charges cheap, discharges at the peak. 150 MWp PV · 100 MW wind · imports ≤ 80 MW. (source: electricity.trade, Bulgaria batteries, 2026)',
  set:{pvMW:150,windMW:100,hydroMW:8,chpMW:60,coalMW:0,bessMWh:400,importCap:80,windSite:3.0,
       hpShare:30,evShare:10,v2g:true,dr:false,dunkel:false,syncon:false,arb:true,gfm:false,
       gridMode:'sync',tempOffset:0,pvOn:true,windOn:true,hydroOn:true,chpOn:true,coalOn:false,bessOn:true}}];

const KEY_EL={pvMW:'sPv',windMW:'sWind',hydroMW:'sHydro',chpMW:'sChp',coalMW:'sCoal',bessMWh:'sBess',
  importCap:'sImp',windSite:'sSite',hpShare:'sHp',evShare:'sEv',
  v2g:'tV2g',dr:'tDr',dunkel:'tDunkel',syncon:'tSyn',arb:'tArb',gfm:'tGfm',gridMode:'tGrid',
  pvOn:null,windOn:null,hydroOn:null,chpOn:null,coalOn:null,bessOn:null};

let curPreset=0;   // G5: the description shown after a language switch is the active scenario's
function applyPreset(p){
  const before={...state}; curPreset=Math.max(0,PRESETS.indexOf(p));
  Object.assign(state,p.set);
  syncUI(); refresh();
  highlightChanges(before);
  const d=$('#presetDesc');
  if(d){d.textContent=lang==='bg'?p.d_bg:p.d_en;}
}

function highlightChanges(before){
  const marked=[];
  for(const key in KEY_EL){
    if(before[key]===state[key]) continue;
    const id=KEY_EL[key];
    let el=null;
    if(id) el=document.getElementById(id);
    else el=[...document.querySelectorAll('#plantTogs input')].find(i=>i.dataset.key===key);
    if(!el) continue;
    const holder=el.closest('.systog,label.ctrl')||el;
    holder.classList.add('chg'); marked.push(holder);
  }
  clearTimeout(highlightChanges._t);
  highlightChanges._t=setTimeout(()=>marked.forEach(m=>m.classList.remove('chg')),1600);
}

/* ---------- missions ---------- */
function missions(K){
  return [
    {ok:K.unPct<1, t:lang==='bg'?'Оцелей дункелфлауте: недостиг < 1%':'Survive the dunkelflaute: unserved < 1%'},
    {ok:K.co2<250&&K.unPct<1, t:lang==='bg'?'Под 250 g CO₂/kWh при пълно покритие':'Under 250 g CO₂/kWh with full coverage'},
    {ok:K.rocofI<=5&&K.res>=40, t:lang==='bg'?'ВЕИ ≥ 40% при островен RoCoF ≤ 5 Hz/s':'RES ≥ 40% with islanded RoCoF ≤ 5 Hz/s'}];
}

/* ---------- scene construction ---------- */
const SVGNS='http://www.w3.org/2000/svg';
const el=(n,at)=>{const e=document.createElementNS(SVGNS,n);for(const k in at)e.setAttribute(k,at[k]);return e;};
let rotors=[],smokeGroups={},rotorCtl=[],importFlow=null;

function buildScene(){
  /* D1: the scene is drawn here as authored parts (orthographic side elevation, 1–1.5 u ink line,
     gradient bodies). Bound nodes keep their contract: .pvcell (fill = live PV), soc0..5 (SoC fill),
     .win (opacity = night), rotors[] / halo0..2 (spin + glow). */
  const rows=$('#solRows');
  for(let r=0;r<3;r++){
    const by=392+r*17, ox=r%2?9:0, n=r===2?6:7;            // back row highest; staggered tables
    for(let c=0;c<n;c++){
      const x=ox+c*25+r*4, w=21;
      rows.appendChild(el('path',{d:`M${x+5} ${by+8} V${by+16} M${x+w-5} ${by+5} V${by+16}`,stroke:'#59636c','stroke-width':1.4}));
      rows.appendChild(el('path',{d:`M${x} ${by+9} L${x+w} ${by+5} L${x+w} ${by+1} L${x} ${by+4} Z`,class:'pvcell',fill:'#1f4d6e',stroke:'#9fb9d4','stroke-width':0.8,'stroke-linejoin':'round'}));
      rows.appendChild(el('path',{d:`M${x+w/3} ${by+3.3} L${x+w/3} ${by+7.7} M${x+2*w/3} ${by+2.3} L${x+2*w/3} ${by+6.7}`,stroke:'#5f86ad','stroke-width':0.6}));
      rows.appendChild(el('path',{d:`M${x} ${by+4} L${x+w} ${by+1} L${x+w*0.55} ${by+5.5} Z`,fill:'url(#pvSheenC)'}));
    }
  }
  const bess=$('#bessBoxes');
  for(let i=0;i<6;i++){
    const g=el('g',{transform:`translate(${i*44},0)`});
    g.appendChild(el('path',{d:'M0 3 Q0 0 3 0 H33 Q36 0 36 3 V52 H0 Z',fill:'url(#contG)',stroke:'#4b5660','stroke-width':1.1}));
    g.appendChild(el('path',{d:'M8 2 V50 M28 2 V50',stroke:'#9aa6b0','stroke-width':0.8}));
    g.appendChild(el('path',{d:'M3 4 H33 V48 H3 Z',fill:'#1b2733',stroke:'#3d5566','stroke-width':0.8}));
    g.appendChild(el('rect',{x:4,y:44,width:28,height:0,rx:2,fill:'#2fd27e',id:'soc'+i,opacity:0.9}));
    g.appendChild(el('path',{d:'M3 4 H33 L3 22 Z',fill:'#ffffff',opacity:0.06}));
    bess.appendChild(g);
  }
  {const u=el('use',{href:'#i-battery-container',x:-26,y:14,width:22,height:22,color:'#c9d1d8'});bess.appendChild(u);}
  const b=$('#buildings'), w=$('#windows');
  // [width, height, facade, kind]: panel blocks, offices, a tower with a mast, a church-roofed old block
  const BLD=[[30,84,'bldB','panel'],[24,118,'bldA','office'],[34,70,'bldC','old'],[28,150,'bldA','tower'],
             [32,96,'bldB','panel'],[22,128,'bldA','office'],[30,78,'bldC','old'],[26,108,'bldB','panel'],[30,64,'bldC','old']];
  let x=6;
  BLD.forEach(([bw,h,fill,kind])=>{
    const top=426-h;
    b.appendChild(el('rect',{x,y:top,width:bw,height:h,fill:`url(#${fill})`,stroke:'#18212a','stroke-width':1}));
    b.appendChild(el('path',{d:`M${x-1} ${top} H${x+bw+1}`,stroke:'#18212a','stroke-width':2.2,'stroke-linecap':'round'}));
    if(kind==='tower') b.appendChild(el('path',{d:`M${x+bw/2} ${top} V${top-26} M${x+bw/2-4} ${top-12} H${x+bw/2+4}`,stroke:'#8a96a0','stroke-width':1.2}));
    if(kind==='office') b.appendChild(el('rect',{x:x+4,y:top-7,width:9,height:7,fill:'#2a3540',stroke:'#18212a','stroke-width':0.8}));
    if(kind==='old') b.appendChild(el('path',{d:`M${x-2} ${top} L${x+bw/2} ${top-12} L${x+bw+2} ${top} Z`,fill:'#5c3a2e',stroke:'#2a1a14','stroke-width':1,'stroke-linejoin':'round'}));
    if(kind==='panel') b.appendChild(el('path',{d:Array.from({length:Math.floor(h/16)},(_,k)=>`M${x} ${top+16*(k+1)} H${x+bw}`).join(' '),stroke:'#1d2731','stroke-width':0.7}));
    const cols=Math.max(2,Math.floor((bw-4)/8)), gap=(bw-cols*5)/(cols+1);
    for(let r=0;r<Math.floor((h-10)/16);r++)for(let c=0;c<cols;c++)
      w.appendChild(el('rect',{x:+(x+gap+c*(5+gap)).toFixed(1),y:top+7+r*16,width:5,height:7,fill:'#ffd27a',class:'win',opacity:0.25}));
    x+=bw+3;
  });
  const tg=$('#turbines');
  [[652,160,318],[728,142,304],[806,166,314]].forEach(([tx,hy,base],i)=>{
    const g=el('g',{transform:`translate(${tx},0)`});
    g.appendChild(el('path',{d:`M-4.2 ${base} L-2 ${hy+6} H2 L4.2 ${base} Z`,fill:'url(#mastC)',stroke:'#6c7884','stroke-width':0.8}));
    const halo=el('circle',{cx:0,cy:hy,r:30,fill:'#4ecdc4',opacity:0,id:'halo'+i});
    g.appendChild(halo);
    g.appendChild(el('circle',{cx:0,cy:hy,r:6.5,fill:'#cfd7de',stroke:'#6c7884','stroke-width':0.9}));
    const wrap=el('g',{transform:`translate(0,${hy})`});
    const rot=el('g',{class:'rotor gs-rotor'});
    rot.style.animationDelay=(-(i*0.37+0.11)).toFixed(2)+'s';   // A1: turbines never spin in phase
    for(let bl=0;bl<3;bl++){
      // tapered blade: wide root chord near the hub, thin tip, curved leading edge
      rot.appendChild(el('path',{d:'M4 -4.4 C13 -6.2 31 -4 72 -0.8 L73 0.7 C39 3 17 4.6 4 3.3 Z',fill:'url(#bladeC)',
        stroke:'#7d8a96','stroke-width':0.7,'stroke-linejoin':'round',transform:`rotate(${bl*120-90})`}));
    }
    rot.appendChild(el('circle',{cx:0,cy:0,r:4.2,fill:'url(#spinC)',stroke:'#6c7884','stroke-width':0.8}));
    wrap.appendChild(rot);g.appendChild(wrap);
    tg.appendChild(g); rotors.push(rot);
    rotorCtl.push({ctl:GSMotion.rotor(rot),k:[0.94,1.0,1.07][i],target:-1});
  });
  const st=$('#stars');
  for(let i=0;i<50;i++)st.appendChild(el('circle',{cx:Math.random()*900,cy:Math.random()*280,
    r:Math.random()*1.3+0.4,fill:'#dfe9f5',opacity:Math.random()*0.7+0.2}));
  // smoke (A1): soft gradient puffs with per-puff drift, rise, growth, duration and phase — no banding
  smokeGroups.coal=$('#coalSmoke'); smokeGroups.gas=$('#gasSmoke');
  {const svg=smokeGroups.coal.ownerSVGElement; let defs=svg.querySelector('defs'); if(!defs){defs=el('defs',{});svg.insertBefore(defs,svg.firstChild);}
   const rg=el('radialGradient',{id:'puffG'});
   rg.appendChild(el('stop',{offset:'0','stop-color':'currentColor','stop-opacity':'1'}));
   rg.appendChild(el('stop',{offset:'0.5','stop-color':'currentColor','stop-opacity':'0.6'}));
   rg.appendChild(el('stop',{offset:'1','stop-color':'currentColor','stop-opacity':'0'}));
   defs.appendChild(rg);}
  // puffs start at the stack mouth (coal stack top 27,300; gas stack top 32.5,330 in the plant's own
  // coordinates). Before A1 they sat at the group origin (0,0) and rose off the top of the canvas.
  const puffs=(grp,n,r,seed,col,x0,y0)=>{const R=GSMotion.rng(seed); grp.style.color=col;
    for(let i=0;i<n;i++){
      const c=el('circle',{cx:x0,cy:y0-2,r:(r*(0.85+R()*0.3)).toFixed(2),fill:'url(#puffG)',opacity:0,class:'smk'});
      const m=0.82+R()*0.42, phase=(i+R()*0.8)/n;
      c.style.setProperty('--m',m.toFixed(3));
      c.style.setProperty('--dx',(4+R()*16).toFixed(1)+'px');        // drift downwind, varied
      c.style.setProperty('--rise',(-(58+R()*34)).toFixed(1)+'px');
      c.style.setProperty('--s0',(0.45+R()*0.25).toFixed(2));
      c.style.setProperty('--s1',(1.9+R()*1.1).toFixed(2));
      c.style.setProperty('--a',(0.55+R()*0.4).toFixed(2));
      c.style.setProperty('--k',phase.toFixed(3));
      c.style.animationDelay=(-(phase*3.4*m)).toFixed(2)+'s';
      grp.appendChild(c);}};
  puffs(smokeGroups.coal,9,9,11,'#b9c2cc',27,300); puffs(smokeGroups.gas,8,6,23,'#cdd6de',32.5,330);
  // import particles (A1: built by the motion kit; the group was empty before)
  const ip=$('#importParticles');
  {const w=$('#importWire'), d=w&&w.getAttribute('d');
   if(d) importFlow=GSMotion.particles(ip,d,{n:12,r:3.2,fill:'#a98ff0',dur:1.4,spread:1.4,seed:7}).flow;}
  $('#days').innerHTML=[1,2,3,4,5,6,7].map(d=>`<span>${lang==='bg'?'ден':'day'} ${d}</span>`).join('');
}

/* ---------- rendering ---------- */
let RES=null, K=null, hourIdx=84;

function recompute(){ RES=simulate(state); K=kpis(RES); }

/* G5 number contract: decimal comma, thousands always grouped, U+2212 minus, no "−0" */
function fmt(v,d=0){if(!Number.isFinite(v))return '—';const k=Math.pow(10,d);if(Math.round(Math.abs(v)*k)===0)v=0;
  return v.toLocaleString('bg-BG',{minimumFractionDigits:d,maximumFractionDigits:d,useGrouping:'always'}).replace(/^-/,'\u2212');}

function setDelta(id,txt,good){const e=$(id);if(!e)return;e.textContent=txt||'';
  e.style.color=txt?(good?'var(--c-good)':'var(--c-bad)'):'var(--muted)';}

function renderMetrics(){
  $('#mUnserved').textContent=K.unPct<0.05?'0 %':fmt(K.unPct,1)+' %';
  GSStatus.set($('#mUnserved'),K.unPct>1?'crit':(K.unPct>0.1?'warn':'ok'));
  $('#mUnservedSub').textContent=`${lang==='bg'?'пик':'peak'} ${fmt(K.peakUn,0)} MW · ${fmt(K.unMWh,0)} MWh`;
  $('#mCo2').textContent=fmt(K.co2)+' g/kWh';
  GSStatus.set($('#mCo2'),K.co2>350?'crit':(K.co2>150?'warn':'ok'));
  $('#mRes').textContent=fmt(K.res)+' %';
  $('#mCost').textContent=fmt(K.cost)+' €/MWh';
  $('#mRocof').textContent=(K.maxRocof>=19.9?'>20':fmt(K.maxRocof,K.island?1:2))+' Hz/s';
  GSStatus.set($('#mRocof'),K.island
    ? (K.maxRocof>5?'crit':(K.maxRocof>2.5?'warn':'ok'))
    : (K.maxRocof>0.5?'warn':'ok'));
  $('#mRocofSub').textContent=(K.island?(lang==='bg'?'остров':'island'):(lang==='bg'?'мрежа':'grid'))+' • H '+fmt(K.inertia,1)+' s • S '+fmt(K.Sbase,0)+' MW';
  $('#mInertia').textContent=fmt(K.inertia,1)+' s';
  $('#mReserve').textContent=fmt(K.lowResH?100-K.lowResH/168*100:100,0)+' %';
  GSStatus.set($('#mReserve'),K.lowResH>84?'crit':(K.lowResH>24?'warn':'ok'));
  $('#mReserveSub').textContent=fmt(K.lowResH)+(lang==='bg'?' ч под 10 %':' h below 10 %');
  $('#mCurt').textContent=fmt(K.curtMWh,0)+' MWh';
  $('#mCurtSub').textContent=fmt(K.curt,0)+(lang==='bg'?' % от ВЕИ':' % of RES');
  GSStatus.set($('#mCurt'),K.curt>=20?'crit':(K.curt>=5?'warn':'ok'));   // G3 teaching bands, % of RES
  $('#mImport').textContent=fmt(K.impPct)+' %';
  $('#mPm').textContent=fmt(K.pm,0);
  $('#mLand').textContent=fmt(K.land,0)+' ha';
  $('#mWater').textContent=fmt(K.water,0)+' m³';
  $('#mBillHH').textContent=fmt(K.hhBill,1)+' €';
  $('#mCyc').textContent=fmt(K.cycles,1)+' / '+fmt(Math.round(K.arb))+' MWh';
  const idle = state.bessOn && !state.arb && K.cycles < 1 && state.bessMWh > 0;
  $('#mCycSub').textContent = idle
    ? (lang==='bg' ? 'няма излишък — включи „нощен арбитраж“' : 'no surplus — switch on “night arbitrage”')
    : (K.cycles>0 ? (lang==='bg'?'прави '+fmt(K.battThrough,0)+' MWh обмен':'turns '+fmt(K.battThrough,0)+' MWh') : '');
  GSStatus.set($('#mCycSub'), idle ? 'warn' : 'ok');
  if(pin)renderCompare();
}

function renderMissions(){
  const ms=missions(K), box=$('#missions');
  box.innerHTML=ms.map(m=>`<div class="mrow ${m.ok?'ok':'no'}"><span class="mchk">${m.ok?'✓':'○'}</span>${m.t}</div>`).join('');
}

let pin=null;
function renderCompare(){
  const body=$('#cmpBody');
  if(!pin){
    body.innerHTML=lang==='bg'
      ?'Натисни „Запомни това“, за да запомниш базова линия — след това всяка промяна показва разликата.'
      :'Hit “Pin this” to pin a baseline — every later change will show the delta.';
    return;
  }
  const d=(cur,base,unit,digits=0,betterLow=true)=>{
    const diff=cur-base;
    if(Math.abs(diff)<Math.pow(10,-digits)/2) return `<span class="dflat">0 ${unit}</span>`;
    const good=betterLow?diff<0:diff>0;
    return `<span class="${good?'dgood':'dbad'}">${diff>0?'+':''}${fmt(diff,digits)} ${unit}</span>`;
  };
  body.innerHTML=
    `<div class="dgrid">
       <span class="dk">${lang==='bg'?'CO₂':'CO₂'}</span>${d(K.co2,pin.co2,'g/kWh')}
       <span class="dk">${lang==='bg'?'Цена':'Cost'}</span>${d(K.cost,pin.cost,'€/MWh',1)}
       <span class="dk">${lang==='bg'?'ВЕИ':'RES'}</span>${d(K.res,pin.res,'%',0,false)}
       <span class="dk">${lang==='bg'?'Недостиг':'Unserved'}</span>${d(K.unPct,pin.un,1?'%':'%',1)}
       <span class="dk">${lang==='bg'?'PM2.5':'PM2.5'}</span>${d(K.pm,pin.pm,'')}
     </div>
     <div class="dpin"><span data-k3="pinned">${lang==='bg'?'Запомнено':'Pinned'}</span>: ${fmt(pin.co2)} g · ${fmt(pin.cost,1)} € · ${fmt(pin.res)} % RES</div>`;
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
  }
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
  // G3: tick values on the existing 5 gridlines + day labels, as HTML (12px at every width)
  const tv=[0,1,2,3,4].map(g=>ymax*g/4),tl=GSAxis.tickLabels(tv,'MW');
  GSAxis.set(svg,{W,H,y:tv.map((v,g)=>[Y(v),tl[g],g%2===0]),
    x:Array.from({length:7},(_,d)=>[X(d*24+12),(lang==='bg'?'д':'d')+(d+1)])});
  $('#weekLegend').innerHTML=SERIES.map(([k,c])=>
    `<span class="lg lgi"><i style="color:${c}">■</i> ${labels()[k]||k}</span>`).join('')+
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
  });
  GSAxis.set(svg,{W,H,y:[[Y(0),'0',true],[Y(2.5),'2,5',true],[Y(5),'5',true,'crit'],[Y(ymax),ymax+'\u00a0Hz/s',true]]});
  const d='M'+RES.hours.map((h,k)=>X(k).toFixed(1)+' '+Y(h.rocof).toFixed(1)).join('L');
  svg.appendChild(el('path',{d,fill:'none',stroke:'#ffb648','stroke-width':1.8}));
  svg.appendChild(el('line',{x1:X(hourIdx),y1:8,x2:X(hourIdx),y2:H-PB,stroke:'#2fd27e','stroke-width':1.2}));
}

/* ---------- hour-by-hour carbon-intensity strip (idea: NESO Carbon Intensity; own code) ----------
 * Unit derivation (checked against simulate() ~line 170 and kpis() ~line 197):
 *   em (kg per hour) = Σ P[MW] · c[g/kWh] · 1 h · 1000 kWh/MWh / 1000 g/kg  = Σ P · c   (kg)
 *   served (MWh per hour) = dem − un, both MW averaged over the 1-hour step.
 *   intensity_k [g/kWh] = em_k [kg] / served_k [MWh]  — kg/MWh is numerically g/kWh.
 *   Served-weighted mean over the week = Σ em / Σ served = kpis().co2 (same formula).
 * Hours with served ≤ 0 get 0 in co2Hourly() (zero weight in the mean) and grey in the strip.
 * Colour bands are TEACHING BANDS chosen for this lesson (not official values):
 *   ≤250 g/kWh green → 450 amber → ≥650 red; linear between stops. The stops sit inside the
 *   model's range (gas 400, coal 1000 g/kWh) so the baseline week shows variation, not one colour. */
const CO2_BANDS=[[250,[61,220,132]],[450,[255,182,72]],[650,[255,107,110]]];
const CO2_GREY='#3a4450';
const rgbHex=c=>'#'+c.map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');
function co2Color(v){
  if(v<=CO2_BANDS[0][0]) return rgbHex(CO2_BANDS[0][1]);
  for(let i=1;i<CO2_BANDS.length;i++){
    const [b,cb]=CO2_BANDS[i], [a,ca]=CO2_BANDS[i-1];
    if(v<=b){const t=(v-a)/(b-a); return rgbHex(ca.map((x,j)=>x+(cb[j]-x)*t));}
  }
  return rgbHex(CO2_BANDS[CO2_BANDS.length-1][1]);
}
/* per-hour g/kWh for the current RES (168 finite numbers ≥ 0) */
function co2Hourly(){
  if(!RES) return [];
  return RES.hours.map(h=>{const s=h.dem-h.un; const v=s>0?h.em/s:0; return Number.isFinite(v)&&v>0?v:0;});
}
function renderCo2Strip(){
  const box=$('#co2Strip'); if(!box||!RES) return;
  const hrs=RES.hours, vals=co2Hourly(), bg=lang==='bg';
  const served=k=>hrs[k].dem-hrs[k].un>0;
  let lo=null, hi=null;
  hrs.forEach((h,k)=>{ if(served(k)){ if(lo===null||vals[k]<vals[lo]) lo=k; if(hi===null||vals[k]>vals[hi]) hi=k; } });
  const dayLbl=k=>(bg?'Ден ':'Day ')+(Math.floor(k/24)+1)+', '+String(k%24).padStart(2,'0')+':00';
  /* innerHTML is safe here: every interpolated value is a number or a fixed string built above (no user input). */
  box.innerHTML=hrs.map((h,k)=>{
    const ok=served(k);
    const tip=ok?`${dayLbl(k)} — ${Math.round(vals[k])} g/kWh`:`${dayLbl(k)} — ${bg?'няма доставка':'no supply'}`;
    return `<div class="co2cell${k%24===0?' co2day':''}" style="background:${ok?co2Color(vals[k]):CO2_GREY}" title="${tip}"></div>`;
  }).join('');
  $('#co2Title').textContent=bg?'Въглероден интензитет по час — седмицата (g CO₂/kWh)':'Carbon intensity by hour — the week (g CO₂/kWh)';
  $('#co2Hint').textContent=bg?'Кога да зареждаш EV или да пускаш термопомпата: търси зелените часове.':'When to charge an EV or run a heat pump: look for the green hours.';
  $('#co2Legend').innerHTML=[[CO2_BANDS[0][0]+' и по-малко',rgbHex(CO2_BANDS[0][1])],[CO2_BANDS[1][0],rgbHex(CO2_BANDS[1][1])],[CO2_BANDS[2][0]+' и повече',rgbHex(CO2_BANDS[2][1])],['—',CO2_GREY]]
    .map(([t,c],i)=>`<span><i class="co2sw" style="background:${c}"></i>${i===3?(bg?'няма доставка':'no supply'):t}</span>`).join('')+
    `<span class="co2note">${bg?'Граници за урока, не официални стойности.':'Teaching bands for this lesson, not official values.'}</span>`;
  $('#co2Caption').textContent=lo===null?'—':(bg
    ?`Най-чист час: ${dayLbl(lo)} (${Math.round(vals[lo])} g/kWh) · Най-мръсен: ${dayLbl(hi)} (${Math.round(vals[hi])} g/kWh)`
    :`Cleanest hour: ${dayLbl(lo)} (${Math.round(vals[lo])} g/kWh) · Dirtiest: ${dayLbl(hi)} (${Math.round(vals[hi])} g/kWh)`);
  $('#co2Credit').textContent='Idea: NESO Carbon Intensity';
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
  $('#citySvg').dataset.sky=dayF<0.5?'night':'day';   // D1: night tint (presentation)

  // PV brightness
  $$('.pvcell').forEach(c=>c.setAttribute('fill',h.pv>0?'#2f6f9e':'#1b3a4f'));

  // smoke: coal dirty, gas light
  const coalMax=Math.max(state.coalMW,1), gasMax=Math.max(state.chpMW,1);
  const cs=(h.coal/coalMax), gs=(h.gas/gasMax)*0.6;
  // smoke is CSS-driven; here we only set the plume strength (once per hour).
  // The opacity ATTRIBUTE is the strength contract (tests + a11y read it);
  // the visible fade comes from the CSS keyframes.
  if(smokeGroups.coal){
    smokeGroups.coal.style.opacity=String(cs>0.02?0.45+0.5*cs:0);   // A1: visible plume; strength contract stays on the attribute
    smokeGroups.coal.querySelectorAll('.smk').forEach(c=>c.setAttribute('opacity',String(cs*0.6)));
  }
  if(smokeGroups.gas){
    smokeGroups.gas.style.opacity=String(gs>0.02?0.35+0.45*gs:0);
    smokeGroups.gas.querySelectorAll('.smk').forEach(c=>c.setAttribute('opacity',String(gs*0.5)));
  }

  // rotors
  const wcf=h.wind/Math.max(state.windMW,1);
  rotors.forEach((r,i)=>{
    const period=wcf<0.03?0:clamp(6/wcf,0.5,8);
    r.setAttribute('data-spin',period?String(period):'0');
    // A1: rate eases toward 1/period with inertia (motion.js, tau 1.2 s); each turbine slightly different
    const rc=rotorCtl[i], tgt=period?rc.k/period:0;
    if(rc&&Math.abs(tgt-rc.target)>0.002){rc.ctl.set(tgt);rc.target=tgt;}
    const halo=$('#halo'+i); if(halo)halo.setAttribute('opacity',String(clamp(wcf,0,0.5)));
  });

  // battery fill
  const socPct=clamp(h.soc/Math.max((state.bessOn?state.bessMWh*0.9:1),1),0,1);
  const bessFlow = Math.abs(h.batt) > 0.5;
  const bw = $('#bessG');
  if(bw) bw.classList.toggle('busy', bessFlow);
  if(bw) bw.dataset.st = state.bessOn ? GSStatus.soc(socPct*100) : 'ok';
  for(let i=0;i<6;i++){const r=document.getElementById('soc'+i);if(!r)continue;
    r.setAttribute('height',String(Math.max(0,44*socPct)));
    r.setAttribute('y',String(48-44*socPct));}   // fill colour: CSS (battery hue, or the --st-* urgency scale)

  // windows lit at night
  const lit=dayF<0.4?0.75:0.18;
  $$('.win').forEach((w,i)=>w.setAttribute('opacity',String(lit*(0.5+((i*37)%50)/100))));

  // import particles: CSS motion path, one write per hour (see styles.css .fgrp)
  const imp=clamp(h.imp/Math.max(state.importCap,1),0,1);
  const ipg=$('#importParticles');
  if(ipg){
    const on=imp>0.01;
    ipg.classList.toggle('off',!on);
    ipg.style.opacity=String(on?0.35+0.6*imp:0);
    if(on){ ipg.style.setProperty('--dur',(1.8-Math.min(imp,1)*0.9).toFixed(2)+'s');
      if(importFlow) importFlow.set(1.4/(1.8-Math.min(imp,1)*0.9)); }   // speed = playbackRate, eased
  }

  // live labels
  const setLab=(id,v,unit)=>{const e=$('#'+id);e.textContent=fmt(v)+' '+unit;
    e.classList.toggle('zero',!(v>0.5));};   // D1: HTML label; grey (= 0 MW) is the .zero class
  setLab('labSolar',h.pv,'MW');
  setLab('labWind',h.wind,'MW');
  setLab('labCoal',h.coal,'MW');
  setLab('labGas',h.gas,'MW');
  const socPct2 = Math.round(clamp(h.soc / Math.max(state.bessOn?state.bessMWh*0.9:1,1),0,1)*100);
  const L2w=(bg,en)=>lang==='bg'?bg:en;
  const bstate = !state.bessOn ? L2w('изкл.','off')
    : h.batt > 0.5 ? L2w('разрежда ','discharging ')+fmt(h.batt)+' MW'
    : h.batt < -0.5 ? L2w('зарежда ','charging ')+fmt(-h.batt)+' MW'
    : socPct2===0 ? L2w('празна','empty') : L2w('в покой','idle');
  setLab('labBess', socPct2, '%');
  $('#labBess').textContent = socPct2+' % · '+bstate;
  $('#labBess').dataset.st = state.bessOn ? GSStatus.soc(socPct2) : 'ok';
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
  GSClock.set(h.hod,d.getUTCDate(),d.getUTCMonth(),lang);
  const cur=$('#weekChart').querySelector('line[stroke="#2fd27e"]');
  if(cur){cur.setAttribute('x1',String(44+(900-52)*k/(WEEK_LEN-1)));cur.setAttribute('x2',cur.getAttribute('x1'));}
  const cur2=$('#freqChart').querySelector('line[stroke="#2fd27e"]');
  if(cur2){cur2.setAttribute('x1',String(44+(900-52)*k/(WEEK_LEN-1)));cur2.setAttribute('x2',cur2.getAttribute('x1'));}
}

/* ---------- loop ---------- */
let perfNow=0, hourF=84, playing=false, speed=6, lastT=0;
let lastSceneHour=-1;
function tick(t){
  const dt=Math.min(0.25,(t-lastT)/1000||0); lastT=t; perfNow=t;
  if(playing){ hourF+=speed*dt; if(hourF>=WEEK_LEN){hourF=0;} hourIdx=Math.floor(hourF); $('#scrub').value=String(hourIdx); }
  if(sceneDirty || hourIdx!==lastSceneHour){ renderScene(hourIdx); lastSceneHour=hourIdx; sceneDirty=false; }
  requestAnimationFrame(tick);
}

/* ---------- wiring ---------- */
function syncSwitches(){
  $$('.systog').forEach(el=>{const inp=el.querySelector('input');
    if(inp) el.classList.toggle('on',inp.checked);});
}

let sceneDirty=true;
function refresh(fromScrub){ sceneDirty=true;
  syncSwitches();
  recompute(); renderMetrics(); renderMissions(); renderWeekChart(); renderFreqChart(); renderCo2Strip();
  if(fromScrub!==true) hourIdx=Math.min(hourIdx,WEEK_LEN-1);
  renderScene(hourIdx); saveURL();
}

function bindRange(id,key,labelId,suffix){
  const inp=$('#'+id);
  inp.addEventListener('input',()=>{state[key]=+inp.value;
    if(labelId)$('#'+labelId).textContent=fmt(+inp.value);suffix||refresh();});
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
  $('#sSite').value=state.windSite;$('#vSite').textContent=fmt(state.windSite,1);
  $('#tSyn').checked=state.syncon;$('#tArb').checked=state.arb;$('#tGfm').checked=state.gfm;
  $$('#gmSeg button').forEach(b=>{const on=b.dataset.mode===state.gridMode;
    b.classList.toggle('active',on);b.setAttribute('aria-pressed',on);});
  $$('#wxSeg button').forEach(b=>{const on=+b.dataset.t===state.tempOffset;
    b.classList.toggle('active',on);b.setAttribute('aria-pressed',on);});
  const imp=$('#sImp'); const isl=state.gridMode==='island';
  imp.disabled=isl; imp.closest('label').classList.toggle('disabled',isl);
}

function hasURLState(){return [...new URLSearchParams(location.search).keys()].length>0;}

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
  tipEl=$('#tip'); PRESET_BTNS.push(...$$('.presetbtn')); buildScene(); buildPlants();
  const hadState=hasURLState();
  loadURL();
  if(!hadState){ Object.assign(state,PRESETS[0].set); }   // Базова линия по подразбиране
  syncUI();
  bindRange('sPv','pvMW','vPv');bindRange('sWind','windMW','vWind');bindRange('sHydro','hydroMW','vHydro');
  bindRange('sChp','chpMW','vChp');bindRange('sCoal','coalMW','vCoal');bindRange('sBess','bessMWh','vBess');
  bindRange('sImp','importCap','vImp');bindRange('sHp','hpShare','vHp');bindRange('sEv','evShare','vEv');
  $('#sSite').addEventListener('input',()=>{state.windSite=+$('#sSite').value;
    $('#vSite').textContent=fmt(state.windSite,1);refresh();});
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
  $$('#wxSeg button').forEach(b=>b.addEventListener('click',()=>{state.tempOffset=+b.dataset.t;syncUI();refresh();}));   // G5: syncUI moves the highlight
  $$('#gmSeg button').forEach(b=>b.addEventListener('click',()=>{state.gridMode=b.dataset.mode;syncUI();refresh();}));
  bindToggle('tGfm','gfm');
  $('#btnPin').addEventListener('click',()=>{pin={txt:`${fmt(K.unPct,1)}% · ${fmt(K.co2)} g · ${fmt(K.cost)} €/MWh`,
    co2:K.co2,cost:K.cost,res:K.res};renderCompare();});
  $('#langBtn').addEventListener('click',()=>{lang=lang==='bg'?'en':'bg';
    $('#langBtn').textContent=lang==='bg'?'EN':'BG';
    $$('[data-k]').forEach(e=>{const v=lang==='bg'?BG[e.dataset.k]:EN[e.dataset.k];if(v!=null)e.textContent=v;});
    $$('[data-k2]').forEach(e=>{const m={pv:'pv',wind:'wind',hydro:'hydro',gas:'gas',coal:'coal',batt:'batt'};
      e.textContent=labels()[e.dataset.k2];});
    $('#days').innerHTML=[1,2,3,4,5,6,7].map(d=>`<span>${lang==='bg'?'ден':'day'} ${d}</span>`).join('');
    PRESET_BTNS.forEach((b,idx)=>{b.textContent=lang==='bg'?PRESETS[idx].bg:PRESETS[idx].en;
      b.dataset.tip=lang==='bg'?'preset'+idx:'preset'+idx;});
    $$('[data-k3]').forEach(e=>{const v=lang==='bg'?BG[e.dataset.k3]:EN[e.dataset.k3];if(v!=null)e.textContent=v;});
    const d=$('#presetDesc'); if(d)d.textContent=lang==='bg'?PRESETS[curPreset].d_bg:PRESETS[curPreset].d_en;
    $$('#helpModal [data-lang]').forEach(e=>{e.hidden=e.dataset.lang!==lang;});
    $('#helpTitle').textContent=lang==='bg'?'GreenShift · Ниво 2 — Град':'GreenShift · Level 2 — City';
    document.documentElement.lang=lang;refresh();});

  $('#fullBtn').addEventListener('click',()=>document.body.classList.toggle('present'));
  $('#exitPresent').addEventListener('click',()=>document.body.classList.remove('present'));
  $('#shareBtn').addEventListener('click',()=>{
    navigator.clipboard&&navigator.clipboard.writeText(location.href).then(()=>{
      const t=$('#shareBtn');t.classList.add('done');setTimeout(()=>t.classList.remove('done'),1200);});});
  $('#helpBtn').addEventListener('click',()=>{$('#helpModal').hidden=false;});
  $('#helpClose').addEventListener('click',()=>{$('#helpModal').hidden=true;});
  $('#helpModal').addEventListener('click',e=>{if(e.target.id==='helpModal')$('#helpModal').hidden=true;});
  addEventListener('keydown',e=>{if(e.key==='Escape')$('#helpModal').hidden=true;});

  addEventListener('scroll',hideTip,{passive:true});
  document.addEventListener('click',e=>{if(!(e.target.closest&&e.target.closest('.info')))hideTip();},true);

  $$('.info,[data-tip]').forEach(b=>{
    b.addEventListener('mouseenter',()=>showTip(b));b.addEventListener('mouseleave',hideTip);
    if(b.classList.contains('info')){b.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();showTip(b);});}
  });

  hourIdx=0; hourF=0; playing=false;
  $('#playBtn').textContent='▶'; $('#playBtn').classList.remove('on');
  $('#scrub').value='0';
  syncSwitches(); refresh();
  pin={co2:K.co2,cost:K.cost,res:K.res,un:K.unPct,pm:K.pm}; renderCompare();
  if(!hadState){const d=$('#presetDesc');if(d)d.textContent=lang==='bg'?PRESETS[0].d_bg:PRESETS[0].d_en;}
  GSMotion.watchNumbers('.metrics .mval, .metrics .msub, .metrics .mdelta, .live b');
  requestAnimationFrame(tick);
  window.GS2={simulate,state,kpis,co2Hourly:()=>co2Hourly(),presets:PRESETS,applyPreset,refresh,
    set:(k,v)=>{state[k]=v;syncUI();refresh();},get result(){return RES;},get k(){return K;},missions,
    setHour:v=>{hourIdx=v;$('#scrub').value=String(v);renderScene(v);}};
}

document.addEventListener('DOMContentLoaded',boot);
})();
