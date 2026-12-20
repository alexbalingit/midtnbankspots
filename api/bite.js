// GET /api/bite — Caster's Bite Score for the Duck River at Columbia, computed by lib/bite-engine.js
// (the same engine MAP.html runs). The iPhone widget reads this; it does no math of its own.
// Runs in Chicago time so sunrise windows, "now" and the seasonal month match the map in Middle TN.
process.env.TZ = 'America/Chicago';
const E = require('../lib/bite-engine.js');

const USGS = 'https://waterservices.usgs.gov/nwis/iv/?sites=03599500,03599350,03598000,03596000&parameterCd=00060,63680,00010&period=P3D&format=json';
const FRESH = 6 * 3600e3;

module.exports = async (req, res) => {
  try {
    // ── water: same parse as updateRiver() ──
    const r = await fetch(USGS, { cache: 'no-store' });
    if (!r.ok) throw new Error('USGS ' + r.status);
    const j = await r.json(), S = {}, WT = {}, hist = []; let fnu = null;
    (j.value.timeSeries || []).forEach(ts => {
      const site = ts.sourceInfo.siteCode[0].value, param = ts.variable.variableCode[0].value, vals = (ts.values[0] || {}).value || [];
      if (!vals.length) return;
      const last = vals[vals.length - 1], lastT = new Date(last.dateTime).getTime();
      if (param === '00060') {
        S[site] = E.rivRead(vals);
        if (site === '03599500') { const day = vals.filter(v => new Date(v.dateTime).getTime() >= lastT - 24 * 3600e3);
          day.forEach((v, i) => { if ((day.length - 1 - i) % 4 === 0) hist.push(+v.value); }); }
      } else if (param === '00010' && Date.now() - lastT < FRESH) WT[site] = (+last.value) * 9 / 5 + 32;
      else if (param === '63680' && site === '03598000' && Date.now() - lastT < FRESH) fnu = +last.value;
    });
    const col = S['03599500'];
    if (!col) throw new Error('Columbia gauge 03599500 has no flow');
    const [rain, wx] = await Promise.all([E.rivRain(), E.fetchWx()]);
    const wq = E.rivClarity(col, fnu, rain);
    const dc = E.duckClass(col, S['03598000'], S['03596000'], S['03599350'], rain, wq);
    const water = E.waterBite({ col, wq, klass: dc.klass, cls: dc.cls, ageMin: dc.ageMin });

    // ── water temp: meter first, else the 5-day air model (same as waterTempInfo() for the Duck) ──
    const meter = WT['03599500'];
    const wtF = meter != null ? meter : (wx && wx.wt5 != null ? wx.wt5 : null);
    const b = E.biteFrom(wx, water, wtF, E.HOME, new Date());
    // the same engine, run ahead every 30 min for 8 h on today's inputs — the widget shows the step it is in,
    // so the score moves with the light exactly as the map does. Weather ages, so it pauses past 3h, as the map does.
    const realNow = Date.now, t0 = Math.floor(Date.now() / 1800e3) * 1800e3, ahead = [];
    for (let k = 1; k <= 16; k++) {
      const at = t0 + k * 1800e3; Date.now = () => at;
      try { const a = E.biteFrom(wx, water, wtF, E.HOME, new Date(at));
        ahead.push({ at, score: a.paused ? null : a.s, verdict: a.paused ? 'PAUSED' : a.v.w, color: a.paused ? 'moss' : E.VERDICT_COLOR[a.v.k],
          peak: a.paused ? null : a.peak, light: a.light || null, window: a.ng ? { state: a.ng.state, start: a.ng.win[0], end: a.ng.win[1] } : null,
          factors: a.paused ? null : { light: a.f.light } }); }
      finally { Date.now = realNow; }
    }

    const out = {
      v: 1, water: 'duck', at: Date.now(),
      score: b.paused ? null : b.s,
      verdict: b.paused ? 'PAUSED' : b.v.w,
      color: b.paused ? 'moss' : E.VERDICT_COLOR[b.v.k],
      colors: E.COLORS,
      peak: b.paused ? null : b.peak,
      light: b.light || null,
      window: { state: b.ng ? b.ng.state : null, start: b.ng ? b.ng.win[0] : null, end: b.ng ? b.ng.win[1] : null },
      factors: b.paused ? null : { light: b.f.light, pressure: b.f.pressure, wind: b.f.wind, water: b.f.water, tempM: b.f.tempM, band: b.f.band, muddy: b.f.muddy },
      weights: E.BW,
      river: { cfs: col.cfs, trend: col.trend, t: col.t, cls: dc.cls, klass: dc.klass, warn: dc.warn, ageMin: dc.ageMin,
               clarity: wq.label, clarityEst: wq.est, hist },
      weather: wx ? { tF: wx.tF, windMph: wx.windMph, windDir: wx.windDir, windName: E.dirName(wx.windDir), inHg: wx.inHg, trend: wx.trend, cloud: wx.cloud, t: wx.t, ageMin: b.wxAge } : null,
      waterTemp: wtF == null ? null : { f: wtF, est: meter == null },
      rain: rain || null,
      ahead,
    };
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.status(200).send(JSON.stringify(out));
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: String(e.message || e) });
  }
};
