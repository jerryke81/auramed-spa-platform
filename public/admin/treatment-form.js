/**
 * The "Treatment Form" button, used on a booking in the specialist portal and in the staff and
 * admin booking view. It lists the 11 forms, the specialist picks one, fills it in and saves.
 *
 * HOLDS CLINICAL DATA. Everything is built with textContent, nothing is logged or stored here,
 * and the values only ever travel between this page and the server.
 *
 *   TreatmentForm.mount(container, bookingId)   draws the button and wires it up
 */
const TreatmentForm = (function () {
  const CSS =
    ".tf-btn{margin-top:.5rem}" +
    ".tf-ov{position:fixed;inset:0;background:rgba(0,0,0,.45);display:none;align-items:flex-start;justify-content:center;z-index:120;overflow-y:auto;padding:24px 12px}" +
    ".tf-ov.open{display:flex}" +
    ".tf-box{background:#fff;border-radius:10px;max-width:760px;width:100%;padding:22px;margin:auto}" +
    ".tf-box h3{margin:0 0 .25rem;font-size:1.05rem}" +
    ".tf-sub{color:#6b7a72;font-size:.85rem;margin-bottom:1rem}" +
    ".tf-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:.5rem}" +
    ".tf-pick{text-align:left;padding:.7rem .9rem;border:1px solid #e3e0d6;border-radius:8px;background:#fff;cursor:pointer;font:inherit;font-size:.9rem;color:#1c2b24}" +
    ".tf-pick:hover{border-color:#d4af37;background:#f6f3ea}" +
    ".tf-pick .tf-saved{display:block;font-size:.76rem;color:#3c7a4f;margin-top:.15rem}" +
    ".tf-pick[disabled]{opacity:.55;cursor:default}" +
    ".tf-grp{margin:1.1rem 0 .3rem;font-weight:600;font-size:.9rem;color:#1c2b24;border-bottom:1px solid #e3e0d6;padding-bottom:.3rem}" +
    ".tf-hint{font-size:.78rem;color:#6b7a72;margin:.3rem 0 .5rem}" +
    ".tf-f{margin:.55rem 0}" +
    ".tf-f label{display:block;font-size:.82rem;color:#6b7a72;margin-bottom:.2rem}" +
    ".tf-f input[type=text],.tf-f textarea{width:100%;box-sizing:border-box;padding:.5rem .6rem;border:1px solid #d9d6ca;border-radius:6px;font:inherit;font-size:.9rem}" +
    ".tf-f textarea{min-height:68px;resize:vertical}" +
    ".tf-checks{display:flex;flex-wrap:wrap;gap:.9rem}" +
    ".tf-check{display:flex;align-items:center;gap:.35rem;font-size:.88rem}" +
    ".tf-act{display:flex;gap:.6rem;justify-content:flex-end;margin-top:1.2rem;flex-wrap:wrap}" +
    ".tf-msg{font-size:.86rem;margin-top:.6rem;min-height:1.1em}";

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  function css() {
    if (document.getElementById("tf-css")) return;
    const s = el("style", null, CSS); s.id = "tf-css"; document.head.appendChild(s);
  }

  function overlay() {
    let ov = document.getElementById("tfOverlay");
    if (ov) return ov;
    ov = el("div", "tf-ov"); ov.id = "tfOverlay";
    ov.appendChild(el("div", "tf-box"));
    document.body.appendChild(ov);
    ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    return ov;
  }
  const box = () => overlay().querySelector(".tf-box");
  const open = () => overlay().classList.add("open");
  const close = () => overlay().classList.remove("open");

  // ---- the picker ----

  async function pick(bookingId) {
    css();
    const b = box(); b.textContent = "";
    b.appendChild(el("h3", null, "Treatment Form"));
    b.appendChild(el("p", "tf-sub", "Choose the form for this session. One of each can be saved per booking."));
    const list = el("div", "tf-list"); b.appendChild(list);
    const msg = el("div", "tf-msg"); b.appendChild(msg);
    const act = el("div", "tf-act");
    const cancel = el("button", "btn btn-outline", "Close"); cancel.type = "button";
    cancel.addEventListener("click", close); act.appendChild(cancel); b.appendChild(act);
    open();

    let choices, saved;
    try {
      const defs = await AdminAuth.authFetch("/api/treatment-forms/definitions");
      choices = defs.forms || [];
      saved = await AdminAuth.authFetch("/api/treatment-forms/booking/" + encodeURIComponent(bookingId));
    } catch (e) { msg.style.color = "var(--danger)"; msg.textContent = e.message; return; }

    const savedBy = {};
    (saved.saved || []).forEach((s) => { savedBy[s.formType] = s; });

    choices.forEach((d) => {
      const btn = el("button", "tf-pick"); btn.type = "button";
      btn.appendChild(document.createTextNode(d.name));
      const already = savedBy[d.key];
      if (already) {
        btn.appendChild(el("span", "tf-saved", already.canEdit ? "Saved. Open to edit." : "Saved by this specialist."));
        if (!already.canEdit) btn.disabled = true;
      }
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        fill(bookingId, d.key, already ? already.id : null);
      });
      list.appendChild(btn);
    });
    if (!choices.length) msg.textContent = "No forms are available.";
  }

  // ---- filling one in ----

  async function fill(bookingId, formKey, existingId) {
    const b = box(); b.textContent = "";
    b.appendChild(el("h3", null, "Loading..."));
    let def = null, existing = null;
    try {
      def = await AdminAuth.authFetch("/api/treatment-forms/definitions/" + encodeURIComponent(formKey));
      if (existingId) existing = await AdminAuth.authFetch("/api/treatment-forms/" + encodeURIComponent(existingId));
    } catch (e) { b.textContent = ""; b.appendChild(el("p", "tf-msg", e.message)); return; }

    // The saved values, when editing.
    const values = {};
    if (existing && existing.form) {
      existing.form.groups.forEach((g) => g.fields.forEach((f) => { values[f.id] = f.value; }));
    }

    b.textContent = "";
    b.appendChild(el("h3", null, def.name));
    b.appendChild(el("p", "tf-sub", def.heading));

    const inputs = {};
    def.groups.forEach((g) => {
      b.appendChild(el("div", "tf-grp", g.group));
      if (g.hint) b.appendChild(el("p", "tf-hint", g.hint));
      const checks = g.fields.filter((f) => f.type === "CHECKBOX");
      const rest = g.fields.filter((f) => f.type !== "CHECKBOX");
      if (checks.length) {
        const row = el("div", "tf-checks");
        checks.forEach((f) => {
          const w = el("label", "tf-check");
          const i = document.createElement("input"); i.type = "checkbox";
          i.checked = values[f.id] === true;
          inputs[f.id] = i;
          w.appendChild(i); w.appendChild(document.createTextNode(f.label));
          row.appendChild(w);
        });
        b.appendChild(row);
      }
      rest.forEach((f) => {
        const w = el("div", "tf-f");
        const lab = el("label", null, f.label); lab.htmlFor = "tf_" + f.id; w.appendChild(lab);
        const i = f.type === "TEXTAREA" ? document.createElement("textarea") : document.createElement("input");
        if (f.type !== "TEXTAREA") i.type = "text";
        i.id = "tf_" + f.id;
        i.maxLength = f.type === "TEXTAREA" ? 4000 : 200;
        if (values[f.id]) i.value = values[f.id];
        inputs[f.id] = i;
        w.appendChild(i); b.appendChild(w);
      });
    });

    const msg = el("div", "tf-msg"); b.appendChild(msg);
    const act = el("div", "tf-act");
    const back = el("button", "btn btn-outline", "Back to the list"); back.type = "button";
    back.addEventListener("click", () => pick(bookingId));
    const save = el("button", "btn", existingId ? "Save changes" : "Save");
    save.type = "button";
    act.appendChild(back); act.appendChild(save); b.appendChild(act);

    save.addEventListener("click", async () => {
      save.disabled = true; msg.style.color = ""; msg.textContent = "Saving...";
      const data = {};
      Object.keys(inputs).forEach((id) => {
        const i = inputs[id];
        data[id] = i.type === "checkbox" ? i.checked : i.value;
      });
      try {
        if (existingId) {
          await AdminAuth.authFetch("/api/treatment-forms/" + encodeURIComponent(existingId), { method: "PUT", body: JSON.stringify({ data }) });
        } else {
          await AdminAuth.authFetch("/api/treatment-forms", { method: "POST", body: JSON.stringify({ bookingId, formType: formKey, data }) });
        }
        msg.style.color = "var(--success, #3c7a4f)";
        msg.textContent = "Saved.";
        setTimeout(close, 700);
      } catch (e) {
        msg.style.color = "var(--danger)"; msg.textContent = e.message; save.disabled = false;
      }
    });
  }

  // ---- the button ----

  function mount(container, bookingId) {
    if (!container || !bookingId) return;
    css();
    container.textContent = "";
    const btn = el("button", "btn btn-outline tf-btn", "Treatment Form");
    btn.type = "button";
    btn.addEventListener("click", () => pick(bookingId));
    container.appendChild(btn);
  }

  return { mount, pick };
})();
