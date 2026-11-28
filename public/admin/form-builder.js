/**
 * Pre-Treatment Form builder (Super Admin, on the Treatments page).
 * Add, edit, reorder and remove questions. Types: "Direct answer" (short text, optional longer box)
 * and "Multiple choice" (several choices, optional "allow more than one"). Each question can be
 * Required. A treatment with no questions has no form. Forms can be copied from another treatment.
 * Editing a form never changes answers clients have already given (the server keeps a snapshot).
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let state = null; // { treatmentId, name, intro, questions: [{prompt,type,longText,choices[],allowMultiple,required}] }

  const blank = () => ({ prompt: "", type: "TEXT", longText: false, choices: ["", ""], allowMultiple: false, required: false });

  function render() {
    $("fbIntro").value = state.intro;
    $("fbList").innerHTML = state.questions.map((q, i) => `
      <div class="fb-q" data-i="${i}">
        <div class="fb-head">
          <strong>Question ${i + 1}</strong>
          <span>
            <button type="button" class="btn btn-outline btn-small" data-act="up" ${i === 0 ? "disabled" : ""}>Move up</button>
            <button type="button" class="btn btn-outline btn-small" data-act="down" ${i === state.questions.length - 1 ? "disabled" : ""}>Move down</button>
            <button type="button" class="btn btn-danger btn-small" data-act="remove">Remove</button>
          </span>
        </div>
        <div class="form-group"><label>Question</label><input type="text" data-f="prompt" maxlength="400" value="${esc(q.prompt)}" placeholder="e.g. Are you currently pregnant or breastfeeding?"></div>
        <div class="form-row">
          <div class="form-group"><label>Answer type</label>
            <select data-f="type"><option value="TEXT" ${q.type === "TEXT" ? "selected" : ""}>Direct answer</option><option value="CHOICE" ${q.type === "CHOICE" ? "selected" : ""}>Multiple choice</option></select></div>
          <div class="form-group"><label>&nbsp;</label>
            <label class="fb-check"><input type="checkbox" data-f="required" ${q.required ? "checked" : ""}> Required</label></div>
        </div>
        ${q.type === "TEXT"
          ? `<label class="fb-check"><input type="checkbox" data-f="longText" ${q.longText ? "checked" : ""}> Longer answer box</label>`
          : `<div class="form-group"><label>Choices (the client picks from these)</label>
              ${q.choices.map((c, j) => `<div class="fb-choice"><input type="text" data-choice="${j}" maxlength="120" value="${esc(c)}" placeholder="Choice ${j + 1}"><button type="button" class="btn btn-outline btn-small" data-act="rmchoice" data-j="${j}">Remove</button></div>`).join("")}
              <button type="button" class="btn btn-outline btn-small" data-act="addchoice">+ Add choice</button>
              <label class="fb-check" style="margin-top:.6rem;"><input type="checkbox" data-f="allowMultiple" ${q.allowMultiple ? "checked" : ""}> Allow more than one</label></div>`}
      </div>`).join("") || `<p style="color:var(--text-muted); font-size:.88rem;">No questions yet. A treatment with no questions has no form, and clients skip that step when booking.</p>`;
  }

  function setMsg(text, ok) {
    const el = $("fbMsg"); el.textContent = text || ""; el.style.display = text ? "block" : "none";
    el.style.color = ok ? "var(--success)" : "var(--danger)";
  }

  async function open(id) {
    const t = (window._treatments || []).find((x) => x.id === id);
    setMsg("");
    try {
      const f = await AdminAuth.authFetch("/api/pretreatment/treatments/" + encodeURIComponent(id) + "/form");
      state = { treatmentId: id, name: t ? t.name : "", intro: f.intro || "", questions: f.questions.map((q) => ({ prompt: q.prompt, type: q.type, longText: q.longText, choices: q.choices.length ? q.choices : ["", ""], allowMultiple: q.allowMultiple, required: q.required })) };
    } catch (e) { alert(e.message); return; }
    $("fbTitle").textContent = "Pre-Treatment Form: " + state.name;
    const sel = $("fbCopy");
    sel.innerHTML = `<option value="">Copy the form from another treatment...</option>` + (window._treatments || []).filter((x) => x.id !== id).map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join("");
    render();
    $("fbOverlay").classList.add("open");
  }

  function close() { $("fbOverlay").classList.remove("open"); state = null; }

  // Keep the in-memory state in step with what is typed (no re-render, so the cursor stays put).
  function onInput(e) {
    const qEl = e.target.closest(".fb-q"); if (!qEl) return;
    const q = state.questions[Number(qEl.dataset.i)];
    const f = e.target.dataset.f;
    if (e.target.dataset.choice !== undefined) q.choices[Number(e.target.dataset.choice)] = e.target.value;
    else if (f === "prompt") q.prompt = e.target.value;
    else if (f === "required" || f === "longText" || f === "allowMultiple") q[f] = e.target.checked;
    else if (f === "type") { q.type = e.target.value; render(); }
  }

  function onClick(e) {
    const btn = e.target.closest("[data-act]"); if (!btn) return;
    const qEl = btn.closest(".fb-q"); const i = qEl ? Number(qEl.dataset.i) : -1;
    const act = btn.dataset.act; const list = state.questions;
    if (act === "up" && i > 0) [list[i - 1], list[i]] = [list[i], list[i - 1]];
    else if (act === "down" && i < list.length - 1) [list[i + 1], list[i]] = [list[i], list[i + 1]];
    else if (act === "remove") { if (!confirm("Remove this question? Answers clients already gave are kept.")) return; list.splice(i, 1); }
    else if (act === "addchoice") list[i].choices.push("");
    else if (act === "rmchoice") list[i].choices.splice(Number(btn.dataset.j), 1);
    render();
  }

  async function save() {
    state.intro = $("fbIntro").value;
    setMsg("");
    try {
      await AdminAuth.authFetch("/api/pretreatment/treatments/" + encodeURIComponent(state.treatmentId) + "/form", {
        method: "PUT", body: JSON.stringify({ intro: state.intro, questions: state.questions }),
      });
      setMsg("Saved. Answers clients already gave are not changed.", true);
    } catch (e) { setMsg(e.message, false); }
  }

  async function copy() {
    const src = $("fbCopy").value; if (!src) return;
    if (!confirm("Replace this form with a copy of the other treatment's form? Your current questions here will be overwritten.")) return;
    try {
      await AdminAuth.authFetch("/api/pretreatment/treatments/" + encodeURIComponent(state.treatmentId) + "/copy-from/" + encodeURIComponent(src), { method: "POST" });
      await open(state.treatmentId);
      setMsg("Copied. You can now edit it for this treatment.", true);
    } catch (e) { setMsg(e.message, false); }
  }

  async function loadPrivacy() {
    try {
      const s = await AdminAuth.authFetch("/api/pretreatment/settings");
      $("privacyNote").value = s.privacyNote; $("privacyNote").dataset.default = s.defaultPrivacyNote;
      $("consentLine").textContent = s.consentText;
    } catch (e) { /* the card just stays empty */ }
  }
  async function savePrivacy(reset) {
    const note = reset ? "" : $("privacyNote").value;
    try {
      const r = await AdminAuth.authFetch("/api/pretreatment/settings", { method: "PUT", body: JSON.stringify({ privacyNote: note }) });
      $("privacyNote").value = r.privacyNote; $("privacyMsg").textContent = "Saved."; $("privacyMsg").style.color = "var(--success)";
    } catch (e) { $("privacyMsg").textContent = e.message; $("privacyMsg").style.color = "var(--danger)"; }
  }

  window.openFormBuilder = open;
  document.addEventListener("DOMContentLoaded", () => {
    $("fbList").addEventListener("input", onInput);
    $("fbList").addEventListener("change", onInput);
    $("fbList").addEventListener("click", onClick);
    $("fbAdd").addEventListener("click", () => { state.questions.push(blank()); render(); });
    $("fbSave").addEventListener("click", save);
    $("fbClose").addEventListener("click", close);
    $("fbCopyBtn").addEventListener("click", copy);
    $("privacySave").addEventListener("click", () => savePrivacy(false));
    $("privacyReset").addEventListener("click", () => savePrivacy(true));
    loadPrivacy();
  });
})();
