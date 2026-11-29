/* The Notices card on the admin dashboard: newest first, unread ones highlighted, each can be marked read.
   Notices never carry money amounts (Staff read the same list). Loaded by dashboard.html; failures stay inside the card. */
(function () {
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function when(iso) {
    const p = {};
    for (const x of new Intl.DateTimeFormat("en-GB", { timeZone: "America/Chicago", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso))) p[x.type] = x.value;
    return `${p.day}/${p.month}/${p.year}, ${p.hour}:${p.minute} CT`;
  }

  function render(d) {
    const rows = d.items.map((n) => `<div class="notice-row${n.read ? "" : " unread"}" style="display:flex;gap:12px;align-items:flex-start;justify-content:space-between;padding:12px 20px;border-bottom:1px solid var(--border);${n.read ? "" : "background:var(--accent-bg);"}">
        <div style="min-width:0">
          <div style="font-weight:${n.read ? 500 : 700};font-size:13.5px">${esc(n.title)}</div>
          <div style="font-size:13px;color:var(--text-mid);overflow-wrap:anywhere">${esc(n.body)}</div>
          <div style="font-size:11.5px;color:var(--text-light);margin-top:2px">${esc(when(n.createdAt))}${n.link ? ` &middot; <a href="${esc(n.link)}" style="color:var(--accent)">Open</a>` : ""}</div>
        </div>
        ${n.read ? '<span style="font-size:11.5px;color:var(--text-light);white-space:nowrap">Read</span>' : `<button type="button" class="btn btn-outline" data-read="${esc(n.id)}" style="white-space:nowrap">Mark read</button>`}
      </div>`).join("");
    return `<div class="card" style="margin-bottom:20px">
      <div class="card-header"><h3>Notices${d.unread ? ` <span class="badge pending" style="margin-left:6px">${d.unread} new</span>` : ""}</h3></div>
      ${d.items.length ? `<div style="max-height:320px;overflow:auto">${rows}</div>` : '<div class="empty"><strong>No notices</strong><span>Membership purchases and cancellation requests will appear here.</span></div>'}
    </div>`;
  }

  async function load(authFetch, el) {
    async function draw() {
      try {
        el.innerHTML = render(await authFetch("/api/notices"));
      } catch (e) {
        el.innerHTML = `<div class="err-note">We could not load the notices just now. ${esc(e.message)}</div>`;
      }
    }
    el.addEventListener("click", async (ev) => {
      const b = ev.target.closest("[data-read]");
      if (!b) return;
      b.disabled = true;
      try { await authFetch(`/api/notices/${encodeURIComponent(b.dataset.read)}/read`, { method: "POST" }); } catch (e) { /* the list below shows the truth */ }
      draw();
    });
    await draw();
  }

  window.NoticesWidget = { load, render };
})();
