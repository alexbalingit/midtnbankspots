/* ════════════════════════════════════════════════════════════════════════════
   CASTER BITE ENGINE — the single source of truth for the Bite Score.
   Used by:  MAP.html (browser, <script src="lib/bite-engine.js">)  → window.CasterBite
             api/bite.js (Vercel function, require("../lib/bite-engine.js"))
   Every function below is copied VERBATIM from Cast Maps - MAP.html (2026-09-18 vault copy),
   except the two marked NEW, which only package logic that lived inline before:
     · duckClass()      — the Duck @ Columbia GO/CAUTION/SKIP block from updateRiver()
     · biteFrom()       — computeBite() with its inputs passed in instead of read from window
   Change the score HERE, deploy once, and the map + widget move together.
   ════════════════════════════════════════════════════════════════════════════ */
(function(root){
function rivRead(vals){ // latest value + trend. 6h ref @>10%, PLUS 2h ref @>5% to catch the front edge of a rise
  const last=vals[vals.length-1], lastV=+last.value, lastT=new Date(last.dateTime).getTime();
  const at=h=>{for(let i=vals.length-1;i>=0;i--){if(lastT-new Date(vals[i].dateTime).getTime()>=h*3600e3)return +vals[i].value;}return +vals[0].value;};
  const c6=at(6), c2=at(2);
  const p6=c6>0?(lastV-c6)/c6:0, p2=c2>0?(lastV-c2)/c2:0;
  const trend=(p6>0.10||p2>0.05)?'rising':(p6<-0.10?'falling':'steady');
  let peakV=-1,peakT=0,minV=Infinity;                                // spike shape over the fetched window (P3D)
  vals.forEach(v=>{const x=+v.value;if(x>peakV){peakV=x;peakT=new Date(v.dateTime).getTime();}if(x<minV)minV=x;});
  return {cfs:lastV,trend,t:lastT,peakV,peakT,minV};
}
// Explicit water-clarity read — two tiers.
// Tier 1 (meter): Shelbyville turbidity sensor 63680 when it reports. FNU bands: <10 CLEAR · 10-40 STAINED · >=40 MUDDY.
// Tier 2 (est.): inference from flow-vs-seasonal-base ratio + upstream rain + spike recency. Always labeled "(est.)" —
// estimates stay distinct from measured values, never presented as fact.
function rivClarity(col,fnu,rain,baseOvr){ // baseOvr (v3): per-water seasonal base — omitted = Duck's locked monthly table
  if(fnu!=null){
    return {label:fnu>=40?'MUDDY':(fnu>=10?'STAINED':'CLEAR'),est:false,fnu};
  }
  if(!col) return null;
  const BASE=[1800,2000,2400,1800,800,350,300,250,250,300,800,1500]; // ~monthly base cfs @ Columbia (doctrine: seasonal flow read)
  const base=baseOvr!=null?baseOvr:BASE[new Date().getMonth()];
  if(!(base>0)) return null;
  const R=col.cfs/base;
  const r24=rain?rain.r24:0, r48=rain?rain.r48:0;
  const spike=col.peakV>=2*Math.max(col.minV,1);                     // window saw a >=2x surge
  const spikeFresh=spike&&(Date.now()-col.peakT)<24*3600e3;
  let label,note='';
  if(r48>=1.5||(col.trend==='rising'&&r24>=0.5)||R>=3||spikeFresh) label='MUDDY';
  else if(r48>=0.4||R>=1.6||spike){label='STAINED';if(col.trend==='falling'&&r24<0.1)note='clearing';}
  else label='CLEAR';
  return {label,est:true,note};
}
async function rivRain(lats,lons){ // watershed precip at the given points: {r24,r48} max across points; null = unavailable
  // Duck default (Shelbyville · Normandy · Lewisburg/Fountain Ck · Columbia local). 24-48h windows because a
  // rain slug takes ~12-24h to travel Shelbyville -> Columbia (proven 2026-07-05: 5.3" at 11am, mud next morning)
  try{
    const u=`https://api.open-meteo.com/v1/forecast?latitude=${lats||'35.48,35.45,35.45,35.62'}&longitude=${lons||'-86.50,-86.25,-86.79,-87.03'}&hourly=precipitation&past_days=2&forecast_days=1&precipitation_unit=inch&timezone=auto`;
    const r=await fetch(u); if(!r.ok) return null;
    const j=await r.json(); const locs=Array.isArray(j)?j:[j];
    let r24=0,r48=0;
    locs.forEach(L=>{
      const t=(L.hourly||{}).time||[], p=(L.hourly||{}).precipitation||[], now=Date.now();
      let s24=0,s48=0;
      for(let i=0;i<t.length;i++){
        const age=now-new Date(t[i]).getTime();
        if(age<0) continue;
        if(age<=48*3600e3){s48+=(+p[i]||0); if(age<=24*3600e3)s24+=(+p[i]||0);}
      }
      r24=Math.max(r24,s24); r48=Math.max(r48,s48);
    });
    return {r24,r48};
  }catch(e){return null;}
}
// ── Bite Score engine (light + pressure + wind + water → one 0-100 R/Y/G) ────
// Anti-stale doctrine (2026-07-06): the score is only as fresh as its OLDEST live
// input. Light/golden-hours are computed on-device (never fail, never stale); water
// = USGS; pressure/wind/cloud = Open-Meteo. Every source is timestamped; the strip
// shows the age of the weakest link; past 3h the score GRAYS + warns rather than
// showing a confident number off dead data. Weather fetch failure => last-good cache
// (with its true age) or a paused score — never a fake-fresh read.

const HOME=[35.615,-87.035]; // Columbia/Culleoka home-waters centroid (sun + weather)
const STALE_MIN=180;         // 3h — matches the water strip's stale threshold
function sunTimes(lat,lon,date,tzOffMin){ // NOAA sunrise eqn → local minutes-after-midnight
  const rad=Math.PI/180, deg=180/Math.PI;
  const N=Math.floor((Date.UTC(date.getFullYear(),date.getMonth(),date.getDate())-Date.UTC(date.getFullYear(),0,0))/864e5);
  function ev(isRise,zen){
    const lngH=lon/15, t=N+((isRise?6:18)-lngH)/24;
    const M=0.9856*t-3.289;
    let L=M+1.916*Math.sin(M*rad)+0.020*Math.sin(2*M*rad)+282.634; L=(L%360+360)%360;
    let RA=deg*Math.atan(0.91764*Math.tan(L*rad)); RA=(RA%360+360)%360;
    RA+=(Math.floor(L/90)*90-Math.floor(RA/90)*90); RA/=15;
    const sinDec=0.39782*Math.sin(L*rad), cosDec=Math.cos(Math.asin(sinDec));
    const cosH=(Math.cos(zen*rad)-sinDec*Math.sin(lat*rad))/(cosDec*Math.cos(lat*rad));
    if(cosH>1||cosH<-1) return null;
    let H=isRise?360-deg*Math.acos(cosH):deg*Math.acos(cosH); H/=15;
    const T=H+RA-0.06571*t-6.622;
    let UT=(T-lngH)%24; UT=(UT+24)%24;
    return Math.round(((UT*60+tzOffMin)%1440+1440)%1440);
  }
  return {dawn:ev(true,96),sunrise:ev(true,90.833),sunset:ev(false,90.833),dusk:ev(false,96)};
}
function goldenWins(sun){ return [[sun.dawn,sun.sunrise+120],[sun.sunset-90,sun.dusk]]; } // morning / evening
function lightScore(now,sun,cloud){
  const [mW,eW]=goldenWins(sun);
  const inW=(m,w)=>m>=w[0]&&m<=w[1];
  if(inW(now,mW)||inW(now,eW)) return 1.0;
  const near=Math.min(Math.abs(now-mW[0]),Math.abs(now-mW[1]),Math.abs(now-eW[0]),Math.abs(now-eW[1]));
  if(near<=45) return 0.75;
  const day=now>sun.sunrise&&now<sun.sunset;
  if(day){ if(cloud!=null&&cloud>=70) return 0.6; if(cloud!=null&&cloud>=40) return 0.4; return 0.2; }
  return 0.5; // full dark — fishable but not prime
}
function pressureScore(trend,inHg){
  let s=trend==='falling'?1.0:trend==='steady'?0.8:0.45;
  if(inHg!=null&&inHg>30.20) s-=0.2; // very high + stable = tough
  return Math.max(0,Math.min(1,s));
}
function dirName(d){ if(d==null) return '—'; return ['N','NE','E','SE','S','SW','W','NW'][Math.round((((d%360)+360)%360)/45)%8]; }
function windScore(dir,mph){
  if(mph!=null&&mph<3) return 0.6; // calm = neutral
  const nm=dirName(dir);
  let s=(nm==='W'||nm==='SW'||nm==='S')?1.0:(nm==='E'||nm==='NE'||nm==='N')?0.35:0.65;
  if(mph!=null&&mph>22) s*=0.7; // blown out
  return s;
}
const BW={light:35,pressure:25,wind:20,water:20};
function tempFactor(wtF){ // water-temp band modifier (2026-07-20). Thermal response is textbook bass
  // physiology (unlike moon — see below), so it FEEDS the score — but today's input is usually the
  // 5-day-air ESTIMATE, so it nudges (floor 0.7) and never vetoes. Meter read wins when USGS streams one.
  if(wtF==null) return {m:1,band:null};
  if(wtF>=58&&wtF<=78) return {m:1,band:'prime'};   // active feeding band
  if(wtF>78&&wtF<=84)  return {m:0.9,band:'warm'};  // bite compresses toward low light
  if(wtF>84)           return {m:0.78,band:'hot'};  // midday shutdown — dawn/dusk still real
  if(wtF>=50)          return {m:0.9,band:'cool'};  // slower metabolism
  if(wtF>=42)          return {m:0.8,band:'cold'};  // deep & slow
  return {m:0.7,band:'frigid'};                     // lethargic — finesse only
}
function biteScore(f){
  let s=BW.light*f.light+BW.pressure*f.pressure+BW.wind*f.wind+BW.water*f.water; // raw 0-100
  // Bad-water bands (fix 2026-07-09): COMPRESS into a low band instead of a flat clamp, so the
  // score still tracks light/pressure/wind on high/muddy water (dawn still beats midday) instead
  // of freezing on the ceiling. Muddy never reads PRIME; blown-out (SKIP) sits even lower.
  if(f.water===0) s=s*0.28;           // blown-out flow (SKIP) → 0-28 band (was Math.min(s,28))
  else if(f.muddy) s=s*0.39;          // muddy water = low odds → 0-39 SLOW band (was Math.min(s,39))
  if(f.tempM!=null) s=s*f.tempM;      // water-temp modifier (2026-07-20): gentle nudge, floor 0.7 — an est.-driven input never vetoes
  if(f.light<=0.25) s=Math.min(s,55); // wrong-time soft gate: bright midday never reads PRIME (time of day = biggest lever)
  return Math.round(s);
}
function biteVerdict(s){ return s>=70?{k:'g',w:'PRIME'}:s>=40?{k:'c',w:'FAIR'}:{k:'s',w:'SLOW'}; }
function nextGolden(now,sun){
  const wins=goldenWins(sun);
  for(const w of wins){ if(now<=w[1]) return now>=w[0]?{state:'in',win:w}:{state:'before',win:w}; }
  return {state:'after',win:wins[0]}; // after dusk → tomorrow's morning window
}

async function fetchWx(ll){ // Open-Meteo at the given point (default HOME): pressure(+3h trend), wind, cloud. null = unreachable
  try{
    const p=ll||HOME;
    const u=`https://api.open-meteo.com/v1/forecast?latitude=${p[0]}&longitude=${p[1]}&current=surface_pressure,wind_speed_10m,wind_direction_10m,cloud_cover,temperature_2m,apparent_temperature&hourly=surface_pressure,temperature_2m&past_days=5&forecast_hours=1&wind_speed_unit=mph&temperature_unit=fahrenheit&timezone=auto`;
    const r=await fetch(u); if(!r.ok) return null;
    const j=await r.json();
    const cur=j.current||{}, hp=(j.hourly||{}).surface_pressure||[], ht=(j.hourly||{}).time||[];
    const pNow=cur.surface_pressure, now=Date.now();
    let p3=null;
    for(let i=0;i<ht.length;i++){ const dt=now-new Date(ht[i]).getTime(); if(dt>=3*3600e3&&dt<4.5*3600e3&&hp[i]!=null) p3=hp[i]; }
    if(p3==null){ for(let i=0;i<hp.length;i++){ if(hp[i]!=null){ p3=hp[i]; break; } } }
    const dP=(pNow!=null&&p3!=null)?pNow-p3:0;
    const trend=dP>1.0?'rising':dP<-1.0?'falling':'steady';
    // water-temp est. base: mean air temp over the past ~5 days (rivers track the multi-day air average)
    const hT=(j.hourly||{}).temperature_2m||[]; let tSum=0,tN=0;
    for(let i=0;i<ht.length;i++){ if(now-new Date(ht[i]).getTime()>=0&&hT[i]!=null){ tSum+=hT[i]; tN++; } }
    const o={inHg:pNow!=null?pNow/33.8639:null,trend,windDir:cur.wind_direction_10m,windMph:cur.wind_speed_10m,cloud:cur.cloud_cover,
             tF:cur.temperature_2m!=null?cur.temperature_2m:null,feels:cur.apparent_temperature!=null?cur.apparent_temperature:null,
             wt5:tN?tSum/tN:null,t:now};
    try{ localStorage.setItem('casterBite_v1',JSON.stringify(o)); }catch(e){}
    return o;
  }catch(e){ return null; }
}

function lightLabel(now,sun,cloud){
  const [mW,eW]=goldenWins(sun), inW=(m,w)=>m>=w[0]&&m<=w[1];
  if(inW(now,mW)||inW(now,eW)) return 'Golden hour';
  const near=Math.min(Math.abs(now-mW[0]),Math.abs(now-mW[1]),Math.abs(now-eW[0]),Math.abs(now-eW[1]));
  if(near<=45) return 'Near golden';
  const day=now>sun.sunrise&&now<sun.sunset;
  if(day) return (cloud!=null&&cloud>=70)?'Overcast':(cloud!=null&&cloud>=40)?'Partly cloudy':'Midday sun';
  return 'After dark';
}

function waterBite(st){ // per-water Bite Score water factor — clarity first (the truest read), flow class fallback
  if(!st||!st.col) return null;
  const wqLabel=st.wq?st.wq.label:null; let waterF;
  if(st.klass==='s') waterF=0;                  // blown-out flow (SKIP) = gate to red
  else if(wqLabel==='MUDDY') waterF=0.15;       // muddy = low odds (also triggers the SLOW gate)
  else if(wqLabel==='STAINED') waterF=0.5;      // stain can still fish — moderate drag, not a veto
  else if(wqLabel==='CLEAR') waterF=1.0;
  else waterF=(st.klass==='g'?1:st.klass==='c'?0.4:0.65); // no clarity → flow class; no class → neutral
  return {klass:st.klass||null,cls:st.cls||'READ',cfs:st.col.cfs,ageMin:st.ageMin,waterF,muddy:(wqLabel==='MUDDY'),wq:wqLabel};
}

// NEW (packaging only) — Duck @ Columbia flow class + upstream early warning. Logic is the LOCKED
// block from updateRiver(), unchanged; it now lives here so the map and the API share it.
function duckClass(col,shel,manch,hard,rain,wq){
  let cls,klass,warn='';
  if(col.cfs>1000||(col.trend==='rising'&&col.cfs>600)){cls='SKIP';klass='s';}
  else if(col.cfs>600||col.trend==='rising'){cls='CAUTION';klass='c';}
  else {cls='GO';klass='g';}
  const upRising=(shel&&shel.trend==='rising')||(manch&&manch.trend==='rising')||(hard&&hard.trend==='rising');
  const r24=rain?rain.r24:0;
  const heavyRain=r24>=1.0, someRain=r24>=0.3;
  if(cls==='GO'&&(upRising||heavyRain||(wq&&wq.label==='MUDDY'))){ cls='CAUTION';klass='c';
    warn=upRising?'upstream rising — rise/mud headed downriver':(heavyRain?`upstream rain ${r24.toFixed(1)}" /24h — expect a rise`:'muddy water — doctrine says low odds'); }
  else if(upRising) warn='upstream rising';
  else if(someRain) warn=`upstream rain ${r24.toFixed(1)}" /24h — expect stain`;
  if(!shel&&!manch) warn=(warn?warn+' · ':'')+'upstream gauges dark — early warning degraded, trust rain + eyes';
  const ageMin=Math.max(0,Math.round((Date.now()-col.t)/60000));
  if(ageMin>STALE_MIN) warn=(warn?warn+' · ':'')+'Columbia gauge data 3h+ old — verify before trusting';
  return {cls,klass,warn,ageMin};
}

// NEW (packaging only) — computeBite() with inputs passed in. Same math, same order.
// wx = fetchWx() result · water = waterBite() result · wtF = water temp °F (meter, else wx.wt5) · ll = [lat,lon]
function biteFrom(wx,water,wtF,ll,now){
  now=now||new Date(); const nowMin=now.getHours()*60+now.getMinutes();
  ll=ll||HOME;
  const sun=sunTimes(ll[0],ll[1],now,-now.getTimezoneOffset());
  const wxAge=wx?Math.round((Date.now()-wx.t)/60000):null, wxStale=wx?wxAge>STALE_MIN:true;
  if(!wx||wxStale) return {paused:true,wx,wxAge,water,sun,nowMin};
  const waterF=water?water.waterF:0.65;
  const tf=tempFactor(wtF!=null?wtF:null);
  const f={light:lightScore(nowMin,sun,wx.cloud),pressure:pressureScore(wx.trend,wx.inHg),wind:windScore(wx.windDir,wx.windMph),water:waterF,muddy:!!(water&&water.muddy),tempM:tf.m,band:tf.band};
  const s=biteScore(f), v=biteVerdict(s), peak=biteScore(Object.assign({},f,{light:1.0})), ng=nextGolden(nowMin,sun);
  return {paused:false,s,v,f,peak,ng,sun,nowMin,wx,wxAge,water,light:lightLabel(nowMin,sun,wx.cloud)};
}

// Caster palette — the verdict colors the ring and pill use (k: g/c/s)
const COLORS={fern:'#3e6b40',brass:'#a8853e',brassL:'#c8a55a',blaze:'#a34e24',field:'#efe9d8',bark:'#191b13',ink:'#20231a'};
const VERDICT_COLOR={g:'fern',c:'brass',s:'blaze'};

const api={HOME,STALE_MIN,BW,COLORS,VERDICT_COLOR,rivRead,rivClarity,rivRain,sunTimes,goldenWins,lightScore,lightLabel,
  pressureScore,dirName,windScore,tempFactor,biteScore,biteVerdict,nextGolden,fetchWx,waterBite,duckClass,biteFrom};
if(typeof module!=='undefined'&&module.exports) module.exports=api; else root.CasterBite=api;
})(typeof window!=='undefined'?window:globalThis);
