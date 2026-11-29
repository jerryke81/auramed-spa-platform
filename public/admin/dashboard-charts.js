/* Dashboard insight charts: bar, line, pie and two histograms, drawn as plain SVG from GET /api/dashboard/charts.
   No library, no external requests. Every value is a count; labels are escaped before they reach the page.
   Each chart has an empty state, a text description for screen readers, and a <title> on every mark. */
(function () {
  const NS = "http://www.w3.org/2000/svg";
  const ACCENT = "#b8976a", INK = "#555", GRID = "#e8e5e0", LIGHT = "#888";
  const STATUS = {
    PENDING: ["Pending", "#d97706"], CONFIRMED: ["Confirmed", "#3b82f6"], COMPLETED: ["Completed", "#2a9d5c"],
    DECLINED: ["Declined", "#d44"], CANCELLED: ["Cancelled", "#9ca3af"],
  };

  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (n) => Math.round(n * 10) / 10;
  const short = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + "..." : String(s));
  const ddmm = (iso) => { const p = String(iso).split("-"); return p[2] + "/" + p[1]; };
  const ddmmyyyy = (iso) => { const p = String(iso).split("-"); return p[2] + "/" + p[1] + "/" + p[0]; };

  // Axis top and step so there are at most 4 whole-number gridlines.
  function scale(max) {
    const top = Math.max(4, Math.ceil(max / 4) * 4);
    return { top, step: top / 4 };
  }

  function wrap(desc, w, h, inner) {
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${esc(desc)}" style="display:block;max-width:100%;height:auto">${inner}</svg>`;
  }

  function emptyState(title, hint) {
    return `<div class="empty"><strong>${esc(title)}</strong><span>${esc(hint)}</span></div>`;
  }

  function yAxis(w, padL, padR, padT, plotH, sc) {
    let out = "";
    for (let i = 0; i <= 4; i++) {
      const v = sc.step * i, y = padT + plotH - (v / sc.top) * plotH;
      out += `<line x1="${padL}" x2="${w - padR}" y1="${num(y)}" y2="${num(y)}" stroke="${GRID}" stroke-width="1"/>`
        + `<text x="${padL - 6}" y="${num(y + 3)}" font-size="10" fill="${LIGHT}" text-anchor="end">${v}</text>`;
    }
    return out;
  }

  // Bar chart: horizontal bars, one per label.
  function barChart(rows) {
    const w = 460, rowH = 30, padL = 150, padR = 40, padT = 6;
    const h = padT * 2 + rows.length * rowH;
    const max = Math.max(...rows.map((r) => r.count));
    const plotW = w - padL - padR;
    const bars = rows.map((r, i) => {
      const y = padT + i * rowH, len = Math.max(2, (r.count / max) * plotW);
      return `<g><title>${esc(r.label)}: ${r.count}</title>
        <text x="${padL - 8}" y="${y + 19}" font-size="12" fill="${INK}" text-anchor="end">${esc(short(r.label, 22))}</text>
        <rect x="${padL}" y="${y + 6}" width="${num(len)}" height="18" rx="3" fill="${ACCENT}"/>
        <text x="${num(padL + len + 6)}" y="${y + 19}" font-size="12" fill="${INK}" font-weight="600">${r.count}</text></g>`;
    }).join("");
    const desc = "Bar chart of bookings per specialist: " + rows.map((r) => `${r.label} ${r.count}`).join(", ");
    return wrap(desc, w, h, bars);
  }

  // Line chart: one point per week.
  function lineChart(points) {
    const w = 460, h = 230, padL = 34, padR = 14, padT = 14, padB = 34;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const sc = scale(Math.max(...points.map((p) => p.count)));
    const x = (i) => padL + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
    const y = (v) => padT + plotH - (v / sc.top) * plotH;
    const line = points.map((p, i) => `${num(x(i))},${num(y(p.count))}`).join(" ");
    const dots = points.map((p, i) => `<circle cx="${num(x(i))}" cy="${num(y(p.count))}" r="3.5" fill="#fff" stroke="${ACCENT}" stroke-width="2"><title>Week of ${esc(ddmmyyyy(p.weekStart))}: ${p.count}</title></circle>`).join("");
    const labels = points.map((p, i) => (i % 2 === (points.length - 1) % 2
      ? `<text x="${num(x(i))}" y="${h - 12}" font-size="10" fill="${LIGHT}" text-anchor="middle">${esc(ddmm(p.weekStart))}</text>` : "")).join("");
    const desc = "Line chart of bookings per week over the last " + points.length + " weeks: " + points.map((p) => `week of ${ddmmyyyy(p.weekStart)} ${p.count}`).join(", ");
    return wrap(desc, w, h, yAxis(w, padL, padR, padT, plotH, sc)
      + `<polyline points="${line}" fill="none" stroke="${ACCENT}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>` + dots + labels);
  }

  // Pie chart with a legend that carries the numbers (colour is never the only cue).
  function pieChart(rows, total) {
    const size = 180, c = size / 2, r = 80;
    let slices;
    if (rows.length === 1) {
      const [label, color] = STATUS[rows[0].status] || [rows[0].status, "#9ca3af"];
      slices = `<circle cx="${c}" cy="${c}" r="${r}" fill="${color}"><title>${esc(label)}: ${rows[0].count}</title></circle>`;
    } else {
      let a0 = -Math.PI / 2;
      slices = rows.map((row) => {
        const [label, color] = STATUS[row.status] || [row.status, "#9ca3af"];
        const a1 = a0 + (row.count / total) * 2 * Math.PI;
        const large = a1 - a0 > Math.PI ? 1 : 0;
        const d = `M${c} ${c} L${num(c + r * Math.cos(a0))} ${num(c + r * Math.sin(a0))} A${r} ${r} 0 ${large} 1 ${num(c + r * Math.cos(a1))} ${num(c + r * Math.sin(a1))} Z`;
        a0 = a1;
        return `<path d="${d}" fill="${color}" stroke="#fff" stroke-width="2"><title>${esc(label)}: ${row.count}</title></path>`;
      }).join("");
    }
    const desc = "Pie chart of booking status: " + rows.map((r) => `${(STATUS[r.status] || [r.status])[0]} ${r.count}`).join(", ");
    const legend = rows.map((row) => {
      const [label, color] = STATUS[row.status] || [row.status, "#9ca3af"];
      return `<li style="display:flex;align-items:center;gap:8px;font-size:13px;color:${INK}"><span aria-hidden="true" style="width:10px;height:10px;border-radius:2px;background:${color};flex:none"></span>`
        + `<span style="flex:1">${esc(label)}</span><strong>${row.count}</strong><span style="color:${LIGHT};width:42px;text-align:right">${Math.round((row.count / total) * 100)}%</span></li>`;
    }).join("");
    return `<div style="display:flex;flex-wrap:wrap;gap:20px;align-items:center;justify-content:center">
      <div style="width:180px;max-width:100%">${wrap(desc, size, size, slices)}</div>
      <ul style="list-style:none;margin:0;padding:0;display:grid;gap:8px;min-width:200px;flex:1">${legend}</ul></div>`;
  }

  // Histogram: touching vertical bars over ordered bins.
  function histogram(bins, axisLabel) {
    const w = 460, h = 230, padL = 34, padR = 10, padT = 18, padB = 44;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const sc = scale(Math.max(...bins.map((b) => b.count)));
    const bw = plotW / bins.length;
    const every = bins.length > 12 ? 2 : 1; // thin the labels when there are many bins so they never overlap
    const bars = bins.map((b, i) => {
      const bh = (b.count / sc.top) * plotH, x0 = padL + i * bw;
      return `<g><title>${esc(b.label)}: ${b.count}</title>
        <rect x="${num(x0 + 0.5)}" y="${num(padT + plotH - bh)}" width="${num(bw - 1)}" height="${num(bh)}" fill="${ACCENT}"/>
        ${b.count ? `<text x="${num(x0 + bw / 2)}" y="${num(padT + plotH - bh - 4)}" font-size="10" fill="${INK}" text-anchor="middle">${b.count}</text>` : ""}
        ${i % every === 0 ? `<text x="${num(x0 + bw / 2)}" y="${padT + plotH + 14}" font-size="10" fill="${LIGHT}" text-anchor="middle">${esc(b.label)}</text>` : ""}</g>`;
    }).join("");
    const desc = `Histogram, ${axisLabel}: ` + bins.map((b) => `${b.label} ${b.count}`).join(", ");
    return wrap(desc, w, h, yAxis(w, padL, padR, padT, plotH, sc) + bars
      + `<text x="${num(padL + plotW / 2)}" y="${h - 4}" font-size="10" fill="${LIGHT}" text-anchor="middle">${esc(axisLabel)}</text>`);
  }

  function card(title, sub, body) {
    return `<div class="card"><div class="card-header"><h3>${esc(title)}</h3><span class="link" style="cursor:default">${esc(sub)}</span></div><div class="card-body">${body}</div></div>`;
  }

  function render(d) {
    const none = "No bookings in this period yet";
    const hint = "This chart fills in as bookings come in.";
    const cards = [
      card(d.bar.title, "Not declined or cancelled", d.bar.total ? barChart(d.bar.rows) : emptyState(none, hint)),
      card(d.line.title, "Last " + d.weeks + " weeks", d.line.total ? lineChart(d.line.points) : emptyState(none, hint)),
      card(d.pie.title, "All requests", d.pie.total ? pieChart(d.pie.rows, d.pie.total) : emptyState(none, hint)),
      card(d.hourHistogram.title, "Clinic time (CT)", d.hourHistogram.total ? histogram(d.hourHistogram.bins, "Start time (CT)") : emptyState(none, hint)),
      card(d.leadHistogram.title, "Request to appointment", d.leadHistogram.total ? histogram(d.leadHistogram.bins, "Days between request and appointment") : emptyState(none, hint)),
    ];
    return `<div style="margin:24px 0 12px"><h3 style="font-size:16px;font-weight:600">Insights</h3>
      <p style="font-size:12.5px;color:var(--text-mid)">Appointments from ${esc(ddmmyyyy(d.from))} to ${esc(ddmmyyyy(d.to))} (Central Time), the last ${d.weeks} weeks.</p></div>
      <div class="insight-grid">${cards.join("")}</div>`;
  }

  async function load(authFetch, el) {
    try {
      el.innerHTML = render(await authFetch("/api/dashboard/charts"));
    } catch (e) {
      el.innerHTML = `<div class="err-note">We could not load the charts just now. ${esc(e.message)}</div>`;
    }
  }

  window.DashboardCharts = { load, render };
})();
