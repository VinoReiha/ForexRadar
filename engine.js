// Logika diadaptasi dari 2MAAOS.mq5, (c) 2023-2024 Geraked, lisensi MIT (github.com/geraked/metatrader5). Tanpa grid.
/* ===== indikator ===== */
function sma(a,n){const o=Array(a.length).fill(null);let s=0;for(let i=0;i<a.length;i++){s+=a[i];if(i>=n)s-=a[i-n];if(i>=n-1)o[i]=s/n}return o}
function andean(k,len,sl){const a=2/(len+1),b=2/(sl+1),bull=[],bear=[],sig=[];let u1,u2,d1,d2;
 k.forEach((x,i)=>{const c=x.c,o=x.o;if(!i){u1=d1=c;u2=d2=c*c}else{u1=Math.max(c,o,u1-(u1-c)*a);u2=Math.max(c*c,o*o,u2-(u2-c*c)*a);d1=Math.min(c,o,d1+(c-d1)*a);d2=Math.min(c*c,o*o,d2+(c*c-d2)*a)}
  bull[i]=Math.sqrt(Math.max(0,d2-d1*d1));bear[i]=Math.sqrt(Math.max(0,u2-u1*u1));const m=Math.max(bull[i],bear[i]);sig[i]=i?m*b+sig[i-1]*(1-b):m});
 return{bull,bear,sig}}
function indicators(k,c){const cl=k.map(x=>x.c);return{f:sma(cl,c.fast),s:sma(cl,c.slow),...andean(k,c.aos,c.sig)}}
/* sinyal pada candle tertutup ke-i; price = harga saat entry (bid) */
function signal(ind,i,price,c){if(i<1||ind.s[i]==null||ind.f[i]==null)return 0;
 const {bull,bear,sig,f,s}=ind,diff=Math.abs(f[i]-s[i]),ask=price+c.spread*c.meta.point;
 if(bull[i-1]<=sig[i-1]&&bull[i]>sig[i]&&bull[i]>bear[i]&&f[i]>s[i]&&ask>f[i]-.5*diff)return 1;
 if(bear[i-1]<=sig[i-1]&&bear[i]>sig[i]&&bull[i]<bear[i]&&f[i]<s[i]&&price<f[i]+.5*diff)return -1;
 return 0}

/* ===== akun. Harga candle = bid; ask = bid + spread ===== */
const newAcc=c=>({balance:c.capital,start:c.capital,peak:c.capital,maxDD:0,pos:null,trades:[],lastEntry:0,lastBar:0,halted:false,skipped:0});
const pnl=(p,exit,c)=>(exit-p.entry)*p.side*p.lots*c.meta.contract/(c.meta.inv?exit:1);
function open(acc,side,bid,k,i,time,c,live){
 const pt=c.meta.point,sp=c.spread*pt,entry=side>0?bid+sp:bid;let sl;
 if(c.slMode==="swing"){const w=k.slice(Math.max(0,i-c.look+1),i+1);sl=side>0?Math.min(...w.map(x=>x.l))-c.dev*pt:Math.max(...w.map(x=>x.h))+c.dev*pt}else sl=entry-side*c.slPts*pt;
 const dist=(entry-sl)*side;if(!(dist>sp))return "SL terlalu dekat, sinyal dilewati";
 const conv=c.meta.inv?entry:1,perLot=dist*c.meta.contract/conv;
 let lots=c.sizing==="lot"?c.lot:acc.balance*c.risk/100/(perLot+c.comm);
 lots=Math.floor(lots*100+1e-9)/100;
 if(lots<.01)return "Lot di bawah 0.01 (modal/risiko terlalu kecil untuk jarak SL ini), sinyal dilewati";
 const margin=lots*c.meta.contract*(c.meta.inv?1:entry)/c.lev;
 if(margin>acc.balance)return "Margin tidak cukup, sinyal dilewati";
 const tp=c.tpMode==="off"?null:entry+side*(c.tpMode==="rr"?dist*c.rr:c.tpPts*pt);
 acc.pos={side,entry,sl,tp,lots,margin,dist,time,live};acc.lastEntry=time;return null}
function closePos(acc,exit,time,reason,c){const p=acc.pos;if(!p)return;const net=pnl(p,exit,c)-p.lots*c.comm;acc.balance+=net;
 acc.trades.push({side:p.side,lots:p.lots,entry:p.entry,exit,open:p.time,close:time,net,reason,balance:acc.balance});acc.pos=null;mark(acc,acc.balance,c)}
function mark(acc,eq,c){acc.peak=Math.max(acc.peak,eq);const dd=(acc.peak-eq)/acc.peak*100;acc.maxDD=Math.max(acc.maxDD,dd);if(c.ddMax>0&&dd>=c.ddMax)acc.halted=true}
function trailStop(p,best,c){if(!c.trail)return;const sl=best-p.side*p.dist*c.trail/100;if((sl-p.entry)*p.side>=0&&(sl-p.sl)*p.side>0)p.sl=sl}
/* cek stop-out, SL, TP pada rentang bid [lo,hi]; open = harga pembuka untuk gap */
function exits(acc,lo,hi,openBid,time,c){const p=acc.pos;if(!p)return;const sp=c.spread*c.meta.point,add=p.side>0?0:sp;
 const bad=(p.side>0?lo:hi)+add,good=(p.side>0?hi:lo)+add,o=openBid+add;
 /* stop-out di margin level 50% */
 const so=p.entry-p.side*(acc.balance-.5*p.margin)*(c.meta.inv?p.entry:1)/(p.lots*c.meta.contract);
 const soHit=(bad-so)*p.side<=0,slHit=(bad-p.sl)*p.side<=0;
 if(slHit||soHit){const useSo=soHit&&(!slHit||(so-p.sl)*p.side>0),lv=useSo?so:p.sl,px=(o-lv)*p.side<0?o:lv;closePos(acc,px,time,useSo?"Stop-out":(p.sl-p.entry)*p.side>=0?"Trailing":"SL",c);return}
 if(p.tp!=null&&(good-p.tp)*p.side>=0){closePos(acc,p.tp,time,"TP",c);return}
 mark(acc,acc.balance+pnl(p,bad,c),c);
 trailStop(p,good,c)}
function canEnter(acc,time,c){return!acc.pos&&!acc.halted&&time-acc.lastEntry>=c.gap*c.sec*1000}

/* replay candle tertutup: sinyal di candle i, entry di open candle i+1 */
function replay(acc,k,ind,from,c,lastClosed){
 for(let i=Math.max(1,from);i<=lastClosed;i++){const x=k[i];
  if(canEnter(acc,x.t,c)){const s=signal(ind,i-1,x.o,c);if(s&&open(acc,s,x.o,k,i-1,x.t,c,false))acc.skipped++}
  /* posisi yang dibuka live: lewati candle tempat entry terjadi (hanya dicek per harga) */
  if(acc.pos&&!(acc.pos.live&&x.t<=acc.pos.time))exits(acc,x.l,x.h,x.o,x.t,c);
  acc.lastBar=x.t}}

module.exports={sma,andean,indicators,signal,newAcc,pnl,open,closePos,exits,canEnter};
