// Dijalankan GitHub Actions. Sinyal dari candle timeframe, SL/TP/trailing dicek per candle 1 menit.
const fs = require("fs");
const E = require("./engine.js");
const KEY = process.env.TD_API_KEY;
const SEC = { "5m": 300, "15m": 900, "1h": 3600, "4h": 14400 };
const IV = { "1m": "1min", "5m": "5min", "15m": "15min", "1h": "1h", "4h": "4h" };
const META = {
  "XAU/USD": { point: .01, contract: 100 }, "EUR/USD": { point: .00001, contract: 1e5 },
  "GBP/USD": { point: .00001, contract: 1e5 }, "AUD/USD": { point: .00001, contract: 1e5 },
  "USD/CAD": { point: .00001, contract: 1e5, inv: true }, "USD/JPY": { point: .001, contract: 1e5, inv: true },
};

// Jam pasar (waktu New York, otomatis mengikuti DST). Data di luar jam ini dibuang.
const NY = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23" });
function pasarBuka(t, sym) {
  const p = Object.fromEntries(NY.formatToParts(t).map(x => [x.type, x.value]));
  const h = +p.hour, tgl = `${p.month}/${p.day}`, emas = sym === "XAU/USD";
  if (tgl === "12/25" || tgl === "1/1") return false;                  // libur penuh
  if ((tgl === "12/24" || tgl === "12/31") && h >= 14) return false;   // tutup lebih awal (perkiraan)
  if (p.weekday === "Sat") return false;
  if (p.weekday === "Fri" && h >= 17) return false;
  if (p.weekday === "Sun" && h < (emas ? 18 : 17)) return false;
  if (emas && h === 17) return false;                                  // jeda harian emas
  return true;
}

async function candles(sym, tf, n) {
  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(sym)}&interval=${IV[tf]}&outputsize=${n}&timezone=UTC&apikey=${KEY}`;
  const j = await (await fetch(url)).json();
  if (j.status === "error" || !j.values) throw Error("Twelve Data: " + (j.message || "gagal"));
  return j.values.map(v => ({ t: Date.parse(v.datetime.replace(" ", "T") + "Z"), o: +v.open, h: +v.high, l: +v.low, c: +v.close })).reverse();
}

async function main() {
  if (!KEY) throw Error("Secret TD_API_KEY belum diisi");
  const cfg = JSON.parse(fs.readFileSync("config.json"));
  const c = { ...cfg, meta: META[cfg.sym], sec: SEC[cfg.tf] };
  if (!c.meta || !c.sec) throw Error("sym atau tf di config.json tidak dikenal");
  let st = null;
  if (fs.existsSync("state.json")) st = JSON.parse(fs.readFileSync("state.json"));
  if (st && st.market !== cfg.sym + cfg.tf) {
    if (st.acc.pos) throw Error("Pasar/timeframe diganti saat posisi masih terbuka. Kembalikan config atau hapus state.json");
    st.lastMin = 0; st.lastSignalBar = 0;
  }
  if (!st) st = { acc: E.newAcc(c), lastMin: 0, lastSignalBar: 0, log: [] };
  const acc = st.acc, now = Date.now();
  const note = text => { st.log.unshift({ t: now, text }); st.log = st.log.slice(0, 50); };

  const k = (await candles(cfg.sym, cfg.tf, 2000)).filter(x => pasarBuka(x.t, cfg.sym));
  const m = (await candles(cfg.sym, "1m", 5000)).filter(x => pasarBuka(x.t, cfg.sym));
  if (k.length < c.slow + 2 || !m.length) throw Error("Data jam pasar belum cukup");

  // 1) Keluar posisi: telusuri candle 1 menit yang sudah tertutup sejak run terakhir
  const closedMin = m.filter(x => x.t + 60000 <= now);
  if (st.lastMin) {
    if (acc.pos && closedMin.length && closedMin[0].t > st.lastMin + 4 * 86400000) note("Peringatan: ada data 1 menit yang terlewat");
    const before = acc.trades.length;
    for (const x of closedMin) if (x.t > st.lastMin && acc.pos && x.t > acc.pos.time) E.exits(acc, x.l, x.h, x.o, x.t, c);
    if (acc.trades.length > before) { const t = acc.trades[acc.trades.length - 1]; note(`Posisi ditutup (${t.reason}): ${t.net.toFixed(2)} USD`); }
  }
  if (closedMin.length) st.lastMin = closedMin[closedMin.length - 1].t;

  // 2) Sinyal baru dari candle timeframe terakhir yang sudah tertutup
  const ind = E.indicators(k, c);
  let i = k.length - 1;
  while (i >= 0 && k[i].t + c.sec * 1000 > now) i--;
  const price = m[m.length - 1].c;
  const fresh = pasarBuka(now, cfg.sym) && i >= 0 && now - (k[i].t + c.sec * 1000) < c.sec * 1000 && now - m[m.length - 1].t < 5 * 60000;
  if (i >= 0 && k[i].t > st.lastSignalBar) {
    if (fresh && E.canEnter(acc, now, c)) {
      const s = E.signal(ind, i, price, c);
      if (s) {
        const err = E.open(acc, s, price, k, i, now, c, true);
        if (err) { acc.skipped++; note(err); } else note(`Buka ${s > 0 ? "BUY" : "SELL"} ${acc.pos.lots} lot di ${acc.pos.entry.toFixed(2)}`);
      }
    }
    st.lastSignalBar = k[i].t;
  }

  st.market = cfg.sym + cfg.tf;
  st.updated = now; st.price = price; st.marketOpen = fresh; st.config = cfg;
  st.floating = acc.pos ? E.pnl(acc.pos, price + (acc.pos.side > 0 ? 0 : c.spread * c.meta.point), c) - acc.pos.lots * c.comm : 0;
  st.chart = k.slice(-200).map((x, n) => { const j = k.length - Math.min(200, k.length) + n; return { ...x, f: ind.f[j], s: ind.s[j] }; });
  fs.writeFileSync("state.json", JSON.stringify(st));
  console.log(`harga ${price} | saldo ${acc.balance.toFixed(2)} | posisi ${acc.pos ? (acc.pos.side > 0 ? "BUY" : "SELL") : "-"} | transaksi ${acc.trades.length}`);
}
// pesan error tidak boleh memuat API key
main().catch(e => { console.error(String(e.message).split(KEY || "\u0000").join("***")); process.exit(1); });
