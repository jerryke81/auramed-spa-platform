/**
 * Shows a booking's pre-treatment questionnaire to an authorised reader (Super Admin, or the
 * specialist assigned to the booking). Staff never get answers: they only see a status.
 * Built with textContent only. Answers are health data: nothing here logs or stores them.
 * Opening them is recorded in the access log by the server.
 */
const QuestionnaireView = (function () {
  const CSS = ".qv h4{margin:0 0 .5rem;font-size:.95rem}.qv .qv-q{padding:.55rem 0;border-bottom:1px solid rgba(28,43,36,.12)}" +
    ".qv .qv-p{font-size:.82rem;color:#666}.qv .qv-a{font-size:.92rem;white-space:pre-wrap;margin-top:.15rem}.qv .qv-none{color:#999;font-style:italic}" +
    ".qv .qv-meta{font-size:.8rem;color:#666;margin:.6rem 0}.qv .qv-consent{font-size:.85rem;margin-top:.8rem}";
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // Which API a role uses to read the answers of one booking (null = no access).
  function apiFor(role, bookingId, print) {
    const q = print ? "?for=print" : "";
    if (role === "SUPER_ADMIN") return "/api/pretreatment/bookings/" + encodeURIComponent(bookingId) + q;
    if (role === "SPECIALIST") return "/api/specialist-portal/bookings/" + encodeURIComponent(bookingId) + "/questionnaire" + q;
    return null;
  }
  const show = (v) => (Array.isArray(v) ? v.join(", ") : v);

  function renderAnswers(container, r, opts) {
    opts = opts || {};
    if (!document.getElementById("qv-css")) { const s = el("style", null, CSS); s.id = "qv-css"; document.head.appendChild(s); }
    container.textContent = "";
    const root = el("div", "qv");
    if (r.status === "NONE") { root.appendChild(el("p", "qv-none", "This treatment has no questionnaire.")); container.appendChild(root); return; }
    if (r.status === "PENDING") { root.appendChild(el("p", "qv-none", "Pending. The client has not answered yet.")); container.appendChild(root); return; }
    const q = r.questionnaire;
    const when = opts.formatDateTime || ((v) => new Date(v).toLocaleString());
    if (q.form.intro) root.appendChild(el("p", "qv-meta", q.form.intro));
    q.form.questions.forEach((qq, i) => {
      const a = q.answers[qq.id];
      const has = Array.isArray(a) ? a.length : a;
      const row = el("div", "qv-q");
      row.appendChild(el("div", "qv-p", (i + 1) + ". " + qq.prompt + (qq.required ? " (required)" : "")));
      row.appendChild(has ? el("div", "qv-a", show(a)) : el("div", "qv-a qv-none", "No answer"));
      root.appendChild(row);
    });
    root.appendChild(el("div", "qv-meta", "Submitted " + when(q.submittedAt) + (q.updatedAt ? ". Updated " + when(q.updatedAt) + "." : ".")));
    root.appendChild(el("div", "qv-consent", "✓ " + q.consentText + " (confirmed " + when(q.consentAt) + ")"));
    container.appendChild(root);
  }

  // Loads and shows the answers, plus a Print button, for the signed-in role.
  async function load(container, bookingId, formStatus) {
    const role = AdminAuth.getRole();
    const url = apiFor(role, bookingId, false);
    container.textContent = "";
    if (!url || formStatus !== "COMPLETED") { // Staff: status only. Nothing to open when there are no answers (so nothing is logged).
      container.appendChild(el("p", formStatus === "COMPLETED" ? null : "qv-none", formStatus === "COMPLETED" ? "Completed" : formStatus === "PENDING" ? "Pending. The client has not answered yet." : "This treatment has no questionnaire."));
      if (!url) container.appendChild(el("p", "qv-meta", "Only the Super Admin and the assigned specialist can read the answers."));
      return;
    }
    try {
      const r = await AdminAuth.authFetch(url);
      const box = el("div"); container.appendChild(box);
      renderAnswers(box, r, { formatDateTime: AdminAuth.formatDateTime });
      if (r.status === "COMPLETED") {
        const b = el("button", "btn btn-outline btn-small", "Print"); b.type = "button"; b.style.marginTop = "0.75rem";
        b.addEventListener("click", () => window.open("/admin/print-questionnaire.html?id=" + encodeURIComponent(bookingId), "_blank", "noopener"));
        container.appendChild(b);
      }
    } catch (e) { container.appendChild(el("p", "qv-none", e.message)); }
  }

  return { apiFor, renderAnswers, load };
})();
