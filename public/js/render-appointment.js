/**
 * Appointment request form — request-and-confirm model (see CLAUDE.md §Booking).
 * Needs a logged-in client (no guest booking): see loadClient() below.
 * The client picks a treatment + preferred date/time only. No specialist
 * picker here by design — staff assign the specialist after the request
 * comes in (this page used to let clients pick a clinician directly, which
 * contradicted the confirmed flow — removed).
 *
 * Submits to POST /api/bookings as the logged-in client. Name, email and phone
 * come from their account on the server.
 */
(function () {
  let treatments = [];
  let selectedTreatment = null;
  let currentForm = null;       // the questionnaire of the selected treatment, or null when it has none
  const answerCache = {};       // answers typed so far, per treatment, so switching back keeps them
  let formRequest = 0;

  function renderTreatmentCards() {
    const grid = document.getElementById("treatmentGrid");
    const emptyMsg = document.getElementById("treatmentEmptyMsg");

    if (!treatments.length) {
      emptyMsg.style.display = "block";
      document.getElementById("submitBtn").disabled = true;
      return;
    }

    // Respect a treatment chosen before arriving here (e.g. clicking
    // "Book Appointment" on a specific treatment card or detail page).
    // Falls back to the first treatment if the id isn't found or wasn't given.
    const preselectedId = new URLSearchParams(window.location.search).get("treatmentId");
    const preselectedIndex = preselectedId ? treatments.findIndex(t => t.id === preselectedId) : -1;
    const initialIndex = preselectedIndex >= 0 ? preselectedIndex : 0;

    grid.innerHTML = treatments.map((t, i) => `
      <div class="selection-card${i === initialIndex ? " active" : ""}" data-treatment-id="${t.id}" style="cursor:pointer;">
        <input type="radio" name="treatment_choice" id="t_${t.id}" ${i === initialIndex ? "checked" : ""} style="pointer-events:none;">
        <div class="card-content">
          <span class="title">${t.name}</span>
          <span class="meta">$${t.costUsd} • ${t.durationValue} ${t.durationUnit.toLowerCase()}</span>
        </div>
      </div>
    `).join("");

    // Click anywhere on the card selects it — the missing piece that made
    // the original static cards unclickable (no <label>, no handler at all).
    grid.querySelectorAll(".selection-card").forEach((card) => {
      card.addEventListener("click", () => {
        grid.querySelectorAll(".selection-card").forEach((c) => c.classList.remove("active"));
        card.classList.add("active");
        card.querySelector('input[type="radio"]').checked = true;
        selectedTreatment = treatments.find((t) => t.id === card.dataset.treatmentId);
        updateSummary();
        showQuestionnaire();
      });
    });

    selectedTreatment = treatments[initialIndex];
    updateSummary();
    showQuestionnaire();

    // If the treatment came pre-selected, scroll it into view so the client
    // actually sees which one is highlighted, rather than trusting they'll
    // notice a selected card somewhere in a long list.
    if (preselectedIndex >= 0) {
      grid.children[preselectedIndex].scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  // Shows the selected treatment's Pre-Treatment Questionnaire, or hides the section if it has none.
  // Answers are health data: they are only sent with the booking request, never stored in the browser.
  async function showQuestionnaire() {
    const section = document.getElementById("questionnaireSection");
    const box = document.getElementById("questionnaireBox");
    const wanted = selectedTreatment && selectedTreatment.id;
    const myRequest = ++formRequest;
    if (currentForm && wanted) answerCache[currentForm.treatmentId] = QuestionnaireUI.collect(box, currentForm);
    currentForm = null; section.style.display = "none"; box.textContent = "";
    if (!wanted) return;
    try {
      const f = await MemberAuth.authFetch("/api/account/forms/" + encodeURIComponent(wanted));
      if (myRequest !== formRequest) return; // the client already picked another treatment
      if (!f.questions || !f.questions.length) return;
      currentForm = { treatmentId: wanted, intro: f.intro, questions: f.questions };
      QuestionnaireUI.render(box, currentForm, answerCache[wanted] || {}, { privacyNote: f.privacyNote, consentText: f.consentText });
      section.style.display = "block";
    } catch (err) {
      if (err.sessionEnded) MemberAuth.goToLogin();
    }
  }

  function updateSummary() {
    if (window.BookingPayments) BookingPayments.refresh(selectedTreatment ? selectedTreatment.id : null);
    document.getElementById("summaryTreatment").textContent = selectedTreatment
      ? selectedTreatment.name : "Not yet selected";
    document.getElementById("summaryPrice").textContent = selectedTreatment
      ? `$${selectedTreatment.costUsd}` : "—";

    const date = document.getElementById("booking_date").value;
    const time = document.getElementById("booking_time").value;
    document.getElementById("summaryDatetime").textContent =
      date && time ? `${date} at ${time} (Central Time)` : "Not yet selected";
  }

  async function loadTreatments() {
    try {
      const res = await fetch("/api/treatments");
      treatments = await res.json();
      renderTreatmentCards();
    } catch (err) {
      console.error("Failed to load treatments:", err);
      document.getElementById("treatmentEmptyMsg").textContent =
        "Couldn't load treatments right now — please refresh or contact us directly.";
      document.getElementById("treatmentEmptyMsg").style.display = "block";
    }
  }

  let loggedInMember = null;

  // Booking needs a logged-in client. Anyone else is sent to log in or register
  // and brought straight back here, with the same query string, so the treatment
  // they chose (?treatmentId=...) is still pre-selected.
  async function loadClient() {
    try {
      loggedInMember = await MemberAuth.authFetch("/api/account/me");
    } catch (err) {
      MemberAuth.goToLogin();
      return false;
    }
    MemberAuth.showName(loggedInMember.firstName);
    const m = loggedInMember.membership;
    document.getElementById("memberBanner").innerHTML = `
      <div style="background:#eef5ee; border:1px solid #3c7a4f; border-radius:8px; padding:0.85rem 1rem; margin-bottom:1.5rem; font-size:0.85rem;">
        Booking as <strong>${MemberAuth.esc(loggedInMember.firstName)} ${MemberAuth.esc(loggedInMember.lastName)}</strong>${m.isMember ? ` (${MemberAuth.esc(m.tier)} member)` : ""}.
        You have ${loggedInMember.loyaltyPoints} loyalty points.
        <a href="/account/profile.html" style="color:#1c2b24;">Edit your details</a>
      </div>`;
    // Prefilled from the account. The server uses the account details, so these are read-only here.
    const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.readOnly = true; };
    set("first_name", loggedInMember.firstName);
    set("last_name", loggedInMember.lastName);
    set("email_address", loggedInMember.email);
    set("phone_number", loggedInMember.mobile);
    // Only clients with no referral on file, before their first appointment, are asked who referred them.
    if (loggedInMember.referral && loggedInMember.referral.canAdd) document.getElementById("referralBox").style.display = "block";
    return true;
  }

  document.addEventListener("DOMContentLoaded", async function () {
    if (!MemberAuth.requireAuth()) return;
    loadTreatments();
    if (!(await loadClient())) return;

    // Earliest selectable day is today in clinic time (Central), not the visitor's today.
    try {
      document.getElementById("booking_date").min =
        new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    } catch (e) { /* the server still rejects past times */ }

    document.getElementById("booking_date").addEventListener("change", updateSummary);
    document.getElementById("booking_time").addEventListener("change", updateSummary);

    document.getElementById("appointmentForm").addEventListener("submit", async function (e) {
      e.preventDefault();

      const errorBanner = document.getElementById("formError");
      const successBanner = document.getElementById("formSuccess");
      errorBanner.style.display = "none";
      successBanner.style.display = "none";

      const date = document.getElementById("booking_date").value;
      const time = document.getElementById("booking_time").value;

      if (!selectedTreatment) {
        errorBanner.textContent = "Please choose a treatment.";
        errorBanner.style.display = "block";
        return;
      }
      if (!date || !time) {
        errorBanner.textContent = "Please choose a preferred date and time.";
        errorBanner.style.display = "block";
        return;
      }

      // Required questions and the consent tick must be done before anything is sent (the server checks again).
      let questionnaire;
      if (currentForm) {
        const box = document.getElementById("questionnaireBox");
        const answers = QuestionnaireUI.collect(box, currentForm);
        if (!QuestionnaireUI.validate(box, currentForm, answers, true)) {
          errorBanner.textContent = "Please answer the required questions in the Pre-Treatment Questionnaire and tick the confirmation box.";
          errorBanner.style.display = "block";
          return;
        }
        questionnaire = { answers, consent: QuestionnaireUI.consented(box) };
      }

      // "Were you referred by someone?": both the name and the phone number, or neither.
      const refName = document.getElementById("referred_name").value.trim();
      const refPhone = document.getElementById("referred_phone").value.trim();
      const refShown = document.getElementById("referralBox").style.display !== "none";
      if (refShown && (refName || refPhone) && !(refName && refPhone)) {
        errorBanner.textContent = "Please give both the name and the phone number of the person who referred you, or leave both empty.";
        errorBanner.style.display = "block";
        return;
      }

      const submitBtn = document.getElementById("submitBtn");
      submitBtn.disabled = true;
      submitBtn.textContent = "Sending Request...";

      // With payments on, the request is made by paying the deposit: the server works out the amount and sends us to PayPal.
      const paying = !!(window.BookingPayments && BookingPayments.enabled);

      try {
        const result = await MemberAuth.authFetch(paying ? "/api/payments/deposit/start" : "/api/bookings", {
          method: "POST",
          body: JSON.stringify({
            treatmentId: selectedTreatment.id,
            // Raw clinic-local values: the server reads them as Central Time (America/Chicago).
            requestedDate: date,
            requestedTime: time,
            notificationChannel: document.getElementById("notification_channel").value,
            notes: document.getElementById("clinical_notes").value,
            referredBy: refShown && refName && refPhone ? { name: refName, phone: refPhone } : undefined,
            questionnaire,
            couponCode: paying ? BookingPayments.coupon() : undefined,
          }),
        });

        if (paying && result.approvalUrl) {
          submitBtn.textContent = "Taking you to checkout...";
          window.location.href = result.approvalUrl;
          return;
        }

        successBanner.innerHTML = `
          Your appointment request has been received. Our team will review it and
          confirm your slot via the channel you selected.
        `;
        successBanner.style.display = "block";
        ["booking_date", "booking_time", "clinical_notes", "referred_name", "referred_phone"].forEach((id) => { document.getElementById(id).value = ""; });
        // Clear the questionnaire from the page once it has been sent.
        Object.keys(answerCache).forEach((k) => delete answerCache[k]);
        document.getElementById("questionnaireBox").textContent = "";
        document.getElementById("questionnaireSection").style.display = "none";
        currentForm = null;
        if (refName && refPhone) document.getElementById("referralBox").style.display = "none"; // on file now
        submitBtn.textContent = "Request Sent";
      } catch (err) {
        if (err.sessionEnded) return MemberAuth.goToLogin();
        errorBanner.textContent = err.message || "Something went wrong — please try again.";
        errorBanner.style.display = "block";
        submitBtn.disabled = false;
        // With deposits on, the button carries the paying label the deposit panel set.
        submitBtn.textContent = paying ? "Pay now and request appointment" : "Request Appointment";
      }
    });
  });
})();
