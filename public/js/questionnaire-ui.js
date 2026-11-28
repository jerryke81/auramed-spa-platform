/**
 * Client-side pre-treatment questionnaire: renders the questions, reads the answers and checks
 * required questions before anything is sent (the server checks again). Used on the booking
 * page and on /account/questionnaire.html. Answers are health data: this script never logs them
 * and builds the page with textContent only, so nothing a client types can inject markup.
 */
const QuestionnaireUI = (function () {
  const CSS = ".qn{margin:1.25rem 0}.qn h3{font-family:'Playfair Display',serif;font-weight:400;font-size:1.1rem;margin:0 0 .5rem}" +
    ".qn .qn-intro{color:#666;font-size:.9rem;margin-bottom:1rem;white-space:pre-wrap}" +
    ".qn fieldset{border:0;padding:0;margin:0 0 1.1rem}.qn legend{font-size:.92rem;color:#1c2b24;margin-bottom:.4rem;font-weight:500}" +
    ".qn .req{color:#a83c3c}.qn input[type=text],.qn textarea{width:100%;padding:.7rem;border:1px solid rgba(28,43,36,.18);border-radius:6px;font:inherit;font-size:.9rem}" +
    ".qn textarea{min-height:90px;resize:vertical}.qn label.opt{display:flex;gap:.5rem;align-items:flex-start;font-size:.9rem;margin:.3rem 0;cursor:pointer}" +
    ".qn .qn-err{color:#a83c3c;font-size:.8rem;margin-top:.3rem;display:none}.qn fieldset.bad .qn-err{display:block}.qn fieldset.bad{outline:1px solid #a83c3c;outline-offset:6px;border-radius:4px}" +
    ".qn .qn-privacy{background:#faf5e6;border:1px solid #d4af37;border-radius:8px;padding:.7rem .9rem;font-size:.85rem;margin:1rem 0 .6rem}" +
    ".qn .qn-consent{display:flex;gap:.5rem;align-items:flex-start;font-size:.9rem;cursor:pointer}";

  function el(tag, props, children) {
    const e = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => { if (k === "text") e.textContent = v; else if (k in e) e[k] = v; else e.setAttribute(k, v); });
    (children || []).forEach((c) => e.appendChild(c));
    return e;
  }

  // form: { intro, questions }, answers: { [id]: string | string[] }, opts: { title, privacyNote, consentText, disabled }
  function render(container, form, answers, opts) {
    opts = opts || {}; answers = answers || {};
    if (!document.getElementById("qn-css")) { const s = el("style", { id: "qn-css", text: CSS }); document.head.appendChild(s); }
    container.textContent = "";
    const root = el("div", { className: "qn" });
    if (opts.title) root.appendChild(el("h3", { text: opts.title }));
    if (form.intro) root.appendChild(el("div", { className: "qn-intro", text: form.intro }));
    form.questions.forEach((q, i) => {
      const fs = el("fieldset", { "data-qid": q.id });
      const lg = el("legend", { text: q.prompt });
      if (q.required) lg.appendChild(el("span", { className: "req", text: " *" }));
      fs.appendChild(lg);
      const v = answers[q.id];
      if (q.type === "TEXT") {
        const f = q.longText ? el("textarea", { maxLength: 4000 }) : el("input", { type: "text", maxLength: 500 });
        f.value = typeof v === "string" ? v : "";
        f.disabled = !!opts.disabled; f.setAttribute("data-input", "1");
        fs.appendChild(f);
      } else {
        const picked = Array.isArray(v) ? v : v ? [v] : [];
        q.choices.forEach((c, j) => {
          const input = el("input", { type: q.allowMultiple ? "checkbox" : "radio", name: "qn_" + i, value: c });
          input.checked = picked.includes(c); input.disabled = !!opts.disabled;
          fs.appendChild(el("label", { className: "opt" }, [input, el("span", { text: c })]));
        });
        if (q.allowMultiple) fs.appendChild(el("div", { className: "muted", style: "font-size:.78rem;color:#666;", text: "You can choose more than one." }));
      }
      fs.appendChild(el("div", { className: "qn-err", text: "Please answer this question." }));
      root.appendChild(fs);
    });
    if (opts.privacyNote) root.appendChild(el("div", { className: "qn-privacy", text: opts.privacyNote }));
    if (opts.consentText) {
      const cb = el("input", { type: "checkbox", id: "qnConsent" }); cb.disabled = !!opts.disabled;
      root.appendChild(el("label", { className: "qn-consent" }, [cb, el("span", { text: opts.consentText + " *" })]));
      root.appendChild(el("div", { className: "qn-err", id: "qnConsentErr", text: "Please tick this box to continue.", style: "color:#a83c3c;font-size:.8rem;margin-top:.3rem;display:none;" }));
    }
    container.appendChild(root);
  }

  // Reads the answers out of the rendered form.
  function collect(container, form) {
    const out = {};
    form.questions.forEach((q) => {
      const fs = container.querySelector('fieldset[data-qid="' + q.id + '"]');
      if (!fs) return;
      if (q.type === "TEXT") out[q.id] = fs.querySelector("[data-input]").value;
      else {
        const picked = [...fs.querySelectorAll("input:checked")].map((i) => i.value);
        out[q.id] = q.allowMultiple ? picked : picked[0] || "";
      }
    });
    return out;
  }
  const consented = (container) => { const c = container.querySelector("#qnConsent"); return !!(c && c.checked); };

  // Marks unanswered required questions (and a missing consent). Returns true when everything needed is there.
  function validate(container, form, answers, needConsent) {
    let ok = true; let first = null;
    form.questions.forEach((q) => {
      const fs = container.querySelector('fieldset[data-qid="' + q.id + '"]');
      const v = answers[q.id];
      const empty = q.type === "TEXT" ? !String(v || "").trim() : !(Array.isArray(v) ? v.length : v);
      const bad = q.required && empty;
      if (fs) fs.classList.toggle("bad", bad);
      if (bad) { ok = false; first = first || fs; }
    });
    if (needConsent) {
      const err = container.querySelector("#qnConsentErr");
      const has = consented(container);
      if (err) err.style.display = has ? "none" : "block";
      if (!has) { ok = false; first = first || container.querySelector("#qnConsent"); }
    }
    if (!ok && first && first.scrollIntoView) first.scrollIntoView({ behavior: "smooth", block: "center" });
    return ok;
  }

  return { render, collect, validate, consented };
})();
