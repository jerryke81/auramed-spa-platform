/**
 * Shows who is signed in, with a working Log out, on the public site pages.
 * Self-contained (shares only the localStorage keys with /account/account.js).
 * Logged-out visitors see a small "Log in" link instead.
 */
(function () {
  var TOKEN = "memberToken", NAME = "memberName";
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function del(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  var css = "#clientPill{position:fixed;right:14px;bottom:14px;z-index:9999;display:flex;align-items:center;gap:10px;" +
    "background:#1c2b24;color:#fff;font:13px/1.3 Inter,Arial,sans-serif;padding:8px 14px;border-radius:999px;box-shadow:0 4px 14px rgba(0,0,0,.25);max-width:calc(100vw - 28px)}" +
    "#clientPill a,#clientPill button{color:#d4af37;background:none;border:0;padding:0;font:inherit;cursor:pointer;text-decoration:none;white-space:nowrap}" +
    "#clientPill a:hover,#clientPill button:hover{text-decoration:underline}" +
    "#clientPill .who{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}";

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  var cartCount = null; // unknown until the cart has been fetched

  function draw() {
    var old = document.getElementById("clientPill");
    if (old) old.remove();
    var pill = document.createElement("div");
    pill.id = "clientPill";
    if (get(TOKEN)) {
      var name = get(NAME);
      pill.innerHTML = '<span class="who">Signed in' + (name ? " as " + esc(name) : "") + '</span>' +
        '<a href="/cart.html" id="clientPillCart">Cart' + (cartCount === null ? "" : " (" + cartCount + ")") + '</a>' +
        '<a href="/account/dashboard.html">My account</a><button type="button" id="clientPillOut">Log out</button>';
    } else {
      pill.innerHTML = '<a href="/account/login.html?redirect=' + encodeURIComponent(location.pathname + location.search) + '">Log in</a>' +
        '<a href="/account/register.html?redirect=' + encodeURIComponent(location.pathname + location.search) + '">Create account</a>';
    }
    document.body.appendChild(pill);
    var out = document.getElementById("clientPillOut");
    if (out) out.addEventListener("click", function () { del(TOKEN); del(NAME); window.location.href = "/account/login.html"; });
  }

  function init() {
    var st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
    draw();
    // Confirm the session is still valid and learn the name (also drops a stale token).
    if (get(TOKEN)) {
      fetch("/api/account/me", { headers: { Authorization: "Bearer " + get(TOKEN) } }).then(function (r) {
        if (r.status === 401 || r.status === 403) { del(TOKEN); del(NAME); draw(); return null; }
        return r.ok ? r.json() : null;
      }).then(function (me) { if (me && me.firstName) { set(NAME, me.firstName); draw(); } }).catch(function () {});
      fetch("/api/products/cart", { headers: { Authorization: "Bearer " + get(TOKEN) } }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (c) { if (c && typeof c.count === "number") { cartCount = c.count; draw(); } }).catch(function () {});
      // Pages tell us when the cart changes (added, quantity changed, removed).
      window.addEventListener("cart-changed", function (e) { if (e.detail && typeof e.detail.count === "number") { cartCount = e.detail.count; draw(); } });
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
