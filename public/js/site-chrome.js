/**
 * The one site header and footer, used by every public page and every client page.
 * Put <div id="siteHeader"></div> where the header goes (with this script right after it) and
 * <div id="siteFooter"></div> where the footer goes, and load /css/site-frame.css.
 * Optional: data-active="shop" on #siteHeader to mark the current menu item (otherwise it is worked out from the address).
 *
 * It also shows who is signed in: "Signed in as <first name>", My Account, Cart and Log out, or Log in / Create account.
 * Self-contained: it shares only the localStorage keys with /account/account.js.
 * Other scripts can tell it things changed:  window.dispatchEvent(new CustomEvent("cart-changed", { detail: { count: 3 } }))
 * and  window.dispatchEvent(new Event("client-name-changed")).
 */
(function () {
  var TOKEN = "memberToken", NAME = "memberName";
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function del(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  // The favicon is added from here, so every page that loads this script gets it without
  // each one having to carry the tag. The admin pages do the same from /admin/admin.js.
  function favicon() {
    try {
      if (document.querySelector('link[rel="icon"]')) return;
      var link = document.createElement("link");
      link.rel = "icon";
      link.type = "image/png";
      link.href = "/images/auramed-favicon.png";
      (document.head || document.documentElement).appendChild(link);
    } catch (e) { /* a missing favicon must never break a page */ }
  }
  favicon();

  var BREAKPOINT = 1060; // keep in step with site-frame.css
  var cartCount = null;  // unknown until the cart has been fetched
  var header = null;

  function activeKey() {
    var el = document.getElementById("siteHeader");
    if (el && el.dataset.active) return el.dataset.active;
    var p = location.pathname.toLowerCase();
    if (/^\/(shop|product-detail|cart)\.html/.test(p)) return "shop";
    if (/^\/(blog|blog-post|before-and-after|results|gift-cards|faq|terms)\.html/.test(p)) return "matrix";
    if (/^\/(treatments|treatment-detail|procedure-1)\.html/.test(p)) return "treatments";
    if (/^\/(team|specialist-detail|suzanne)\.html/.test(p)) return "team";
    if (/^\/who-we-are\.html/.test(p)) return "who";
    if (/^\/contact\.html/.test(p)) return "contact";
    return "";
  }
  function cls(on) { return on ? ' class="on"' : ""; }

  function here() { return location.pathname + location.search; }
  function loggedIn() { return !!get(TOKEN); }

  // The sign-in links, built once for the small bar above the menu and once for inside the phone menu.
  function authHtml(inMenu) {
    var item = function (inner) { return inMenu ? "<li class=\"menu-only menu-auth\" data-auth>" + inner + "</li>" : inner; };
    var out = "";
    if (loggedIn()) {
      var name = get(NAME);
      out += inMenu ? '<li class="menu-only menu-auth" data-auth><span class="who">Signed in' + (name ? " as " + esc(name) : "") + "</span></li>"
                    : '<span class="who">Signed in' + (name ? " as " + esc(name) : "") + "</span>";
      out += item('<a href="/account/dashboard.html">My Account</a>');
      out += item('<a href="/cart.html" data-cart>Cart' + (cartCount === null ? "" : " (" + cartCount + ")") + "</a>");
      out += item('<button type="button" class="linklike" data-logout>Log out</button>');
    } else {
      var q = "?redirect=" + encodeURIComponent(here());
      var bare = /^\/account\//.test(location.pathname); // no "come back here" from the login pages themselves
      out += item('<a href="/account/login.html' + (bare ? "" : q) + '">Log in</a>');
      out += item('<a href="/account/register.html' + (bare ? "" : q) + '">Create account</a>');
    }
    return out;
  }

  function headerHtml() {
    var a = activeKey();
    return '<header class="site-header" id="siteHdr">' +
      '<div class="hdr-util" id="hdrUtil">' + authHtml(false) + "</div>" +
      '<div class="hdr-main">' +
        '<a href="/index.html" class="logo"><img src="/images/logo.png" alt="AuraMed Spa and Wellness"></a>' +
        '<button type="button" class="nav-toggle" id="navToggle" aria-expanded="false" aria-controls="siteMenu" aria-label="Open menu"><span></span><span></span><span></span></button>' +
        '<nav id="siteMenu" aria-label="Main"><ul>' +
          '<li><a href="/who-we-are.html"' + cls(a === "who") + ">Who We Are</a></li>" +
          '<li><a href="/treatments.html"' + cls(a === "treatments") + ">Treatments</a></li>" +
          '<li><a href="/shop.html"' + cls(a === "shop") + ">Shop</a></li>" +
          '<li class="dropdown"><a href="#" class="dd-parent"' + cls(a === "matrix") + ' aria-haspopup="true">Matrix &#9662;</a>' +
            '<div class="dropdown-menu"><a href="/blog.html">Blog</a><a href="/faq.html">FAQ</a><a href="/terms.html">Terms</a><a href="/before-and-after.html">Before and After</a><a href="/gift-cards.html">Gift Cards</a></div></li>' +
          '<li><a href="/team.html"' + cls(a === "team") + ">Our Team</a></li>" +
          '<li><a href="/contact.html"' + cls(a === "contact") + ">Get In Touch</a></li>" +
          authHtml(true) +
          '<li class="menu-only menu-cta"><a href="/appointment.html" class="cta-btn">Book Appointment</a></li>' +
        "</ul></nav>" +
        '<a href="/appointment.html" class="cta-btn">Book Appointment</a>' +
      "</div></header>";
  }

  var footerHtml =
    '<footer class="site-footer">' +
      '<div class="footer-grid">' +
        '<div class="footer-brand"><img src="/images/footer-logo-inverted.png" alt="AuraMed Spa and Wellness"><p>Setting a premium standard in clinical medspa environments through plant-powered biological treatments and meticulous precision.</p></div>' +
        '<div class="footer-column"><h4>Navigation</h4><ul>' +
          '<li><a href="/who-we-are.html">Who We Are</a></li><li><a href="/treatments.html">Treatments</a></li>' +
          '<li><a href="/shop.html">Shop Products</a></li><li><a href="/appointment.html">Online Booking</a></li>' +
        '</ul></div>' +
        '<div class="footer-column"><h4>Matrix</h4><ul>' +
          '<li><a href="/blog.html">Blog</a></li><li><a href="/faq.html">FAQ</a></li>' +
          '<li><a href="/before-and-after.html">Before and After</a></li><li><a href="/gift-cards.html">Gift Cards</a></li><li><a href="/terms.html">Terms of Care</a></li>' +
        '</ul></div>' +
        '<div class="footer-newsletter"><h4>Stay Informed</h4><p>Subscribe to receive aesthetic research updates and priority scheduling access.</p>' +
          '<div class="newsletter-form"><input type="email" placeholder="Your Email Address" aria-label="Your email address"><button type="button">Join</button></div></div>' +
      '</div>' +
      '<div class="footer-bottom"><p>&copy; 2026 AuraMed Spa &amp; Wellness. Architecture by Clean Luxury Design.</p><p>Privacy Policy &nbsp;&middot;&nbsp; Terms of Service</p></div>' +
    '</footer>';

  // Replace a placeholder now if it is already in the page, otherwise as soon as it is.
  function place(id, html, done) {
    function go() { var el = document.getElementById(id); if (el) { el.outerHTML = html; if (done) done(); } }
    if (document.getElementById(id)) go(); else document.addEventListener("DOMContentLoaded", go);
  }

  // ---- phone menu ----
  function setOpen(open, returnFocus) {
    if (!header) return;
    header.classList.toggle("open", open);
    var t = document.getElementById("navToggle");
    t.setAttribute("aria-expanded", open ? "true" : "false");
    t.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    if (!open && returnFocus) t.focus();
  }
  function wireMenu() {
    header = document.getElementById("siteHdr");
    if (!header) return;
    document.getElementById("navToggle").addEventListener("click", function () { setOpen(!header.classList.contains("open")); });
    header.addEventListener("click", function (e) {
      if (e.target.closest("a.dd-parent")) { e.preventDefault(); return; } // "Matrix" only opens its list
      if (e.target.closest("[data-logout]")) { del(TOKEN); del(NAME); location.href = "/account/login.html"; return; }
      if (e.target.closest("nav a")) setOpen(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && header.classList.contains("open")) { setOpen(false, true); }
    });
    document.addEventListener("click", function (e) {
      if (header.classList.contains("open") && !header.contains(e.target)) setOpen(false);
    });
    window.addEventListener("resize", function () { if (window.innerWidth > BREAKPOINT) setOpen(false); });
  }

  function redrawAuth() {
    var u = document.getElementById("hdrUtil"); if (u) u.innerHTML = authHtml(false);
    var menu = document.querySelector("#siteMenu .menu-cta");
    if (menu) {
      Array.prototype.forEach.call(document.querySelectorAll("#siteMenu [data-auth]"), function (n) { n.remove(); });
      menu.insertAdjacentHTML("beforebegin", authHtml(true));
    }
  }

  function watchSession() {
    window.addEventListener("client-name-changed", redrawAuth);
    window.addEventListener("cart-changed", function (e) { if (e.detail && typeof e.detail.count === "number") { cartCount = e.detail.count; redrawAuth(); } });
    if (!loggedIn()) return;
    var auth = { headers: { Authorization: "Bearer " + get(TOKEN) } };
    // Confirm the session is still valid and learn the first name (also drops a stale token).
    fetch("/api/account/me", auth).then(function (r) {
      if (r.status === 401 || r.status === 403) { del(TOKEN); del(NAME); redrawAuth(); return null; }
      return r.ok ? r.json() : null;
    }).then(function (me) { if (me && me.firstName) { set(NAME, me.firstName); redrawAuth(); } }).catch(function () {});
    fetch("/api/products/cart", auth).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (c) { if (c && typeof c.count === "number") { cartCount = c.count; redrawAuth(); } }).catch(function () {});
  }

  place("siteHeader", headerHtml(), function () { wireMenu(); });
  place("siteFooter", footerHtml);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watchSession); else watchSession();
})();
