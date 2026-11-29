/* The deposit panel on the booking page. Only appears when the server says payments are on (GET /api/payments/config);
   with payments off this file does nothing and the page works exactly as before.
   Every figure shown comes from the server's quote (POST /api/payments/quote). The browser never decides an amount. */
(function () {
  const state = { enabled: false, coupon: "", seq: 0, treatmentId: null };
  const $ = (id) => document.getElementById(id);
  const esc = (v) => (window.MemberAuth && MemberAuth.esc ? MemberAuth.esc(v) : String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));
  const usd = (s) => "$" + s;

  function line(label, value, strong) {
    return `<li style="display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.12);${strong ? "font-weight:700;" : ""}"><span>${label}</span><span>${value}</span></li>`;
  }

  function build() {
    const strip = document.querySelector(".summary-total-strip");
    if (!strip || $("payPanel")) return;
    const panel = document.createElement("div");
    panel.id = "payPanel";
    panel.style.cssText = "box-sizing:border-box;min-width:0;max-width:100%;margin:1rem 0;padding:1rem;border:1px solid rgba(255,255,255,0.22);border-radius:8px;font-size:0.85rem;line-height:1.5;color:rgba(255,255,255,0.9);";
    panel.innerHTML = `
      <div style="font-weight:600;margin-bottom:0.6rem;">Deposit to request your appointment</div>
      <label for="couponCode" style="display:block;font-size:0.78rem;opacity:0.8;margin-bottom:4px;">Coupon code (optional)</label>
      <div style="display:flex;gap:8px;">
        <input id="couponCode" autocomplete="off" maxlength="40" style="flex:1 1 0%;width:0;min-width:0;box-sizing:border-box;padding:0.5rem 0.6rem;border-radius:6px;border:1px solid rgba(255,255,255,0.3);background:rgba(255,255,255,0.08);color:#fff;text-transform:uppercase;">
        <button type="button" id="couponApply" style="padding:0.5rem 0.9rem;border-radius:6px;border:1px solid rgba(255,255,255,0.4);background:transparent;color:#fff;cursor:pointer;">Apply</button>
      </div>
      <div id="couponMsg" role="status" aria-live="polite" style="min-height:1.2em;margin:6px 0;font-size:0.8rem;"></div>
      <ul id="payLines" style="list-style:none;margin:0 0 0.6rem;padding:0;"></ul>
      <p style="margin:0;font-size:0.78rem;opacity:0.8;">We take your deposit securely through PayPal. You can pay with PayPal, a debit card or a credit card. Your request reaches our team only once the deposit is paid. The balance is paid at the clinic.</p>`;
    strip.insertAdjacentElement("afterend", panel);
    $("submitBtn").textContent = "Pay Deposit and Request Appointment";
    $("couponApply").addEventListener("click", applyCoupon);
    $("couponCode").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); applyCoupon(); } });
  }

  async function applyCoupon() {
    state.coupon = $("couponCode").value.trim();
    await refresh(state.treatmentId, true);
  }

  // Asks the server for the amounts for this treatment (and the applied coupon) and shows them.
  async function refresh(treatmentId, fromApply) {
    state.treatmentId = treatmentId || null;
    if (!state.enabled || !treatmentId) return;
    const mine = ++state.seq;
    const msg = $("couponMsg");
    try {
      const q = await MemberAuth.authFetch("/api/payments/quote", { method: "POST", body: JSON.stringify({ treatmentId, couponCode: state.coupon }) });
      if (mine !== state.seq) return;
      $("payLines").innerHTML =
        line("Treatment cost", usd(esc(q.priceUsd))) +
        (q.coupon ? line(`Coupon ${esc(q.coupon.code)} (${q.coupon.percent}% off)`, "-" + usd(esc(q.discountUsd))) : "") +
        line(`Deposit due now (${q.depositPercent}%)`, usd(esc(q.depositUsd)), true) +
        line("Balance paid at the clinic", usd(esc(q.balanceUsd)));
      msg.style.color = "#a8e0b8";
      msg.textContent = q.coupon ? "Coupon applied." : "";
    } catch (err) {
      if (mine !== state.seq) return;
      if (err.sessionEnded) return MemberAuth.goToLogin();
      // A code that cannot be used is dropped, so it is not sent with the request.
      if (state.coupon) { state.coupon = ""; await refresh(treatmentId); }
      msg.style.color = "#ffb4b4";
      msg.textContent = fromApply || err.message ? err.message : "";
    }
  }

  function showReturnMessage() {
    const kind = new URLSearchParams(location.search).get("deposit");
    const text = {
      cancelled: "Your deposit was not paid, so no request was sent. You can try again whenever you are ready.",
      failed: "We could not confirm your deposit, so no request was sent. If money left your account, please call us and we will put it right.",
      refunded: "We were not able to create your request, so we have refunded your deposit in full. Please try again, or call us and we will help.",
    }[kind];
    const banner = $("formError");
    if (text && banner) { banner.textContent = text; banner.style.display = "block"; }
  }

  async function init() {
    try {
      const c = await (await fetch("/api/payments/config")).json();
      state.enabled = !!c.enabled;
    } catch (e) { state.enabled = false; }
    window.BookingPayments.enabled = state.enabled;
    if (!state.enabled) return;
    build();
    showReturnMessage();
    if (state.treatmentId) refresh(state.treatmentId);
  }

  window.BookingPayments = { enabled: false, coupon: () => state.coupon, refresh };
  document.addEventListener("DOMContentLoaded", init);
})();
