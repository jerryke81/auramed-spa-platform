/**
 * Client session helper (kept under the old name MemberAuth so existing pages
 * keep working). Everyone who registers is a client. Used on /account/* pages,
 * and on the booking and shop pages, which need a login.
 * Separate from AdminAuth: different token, different login page.
 */
const MemberAuth = (function () {
  const TOKEN_KEY = "memberToken";
  const NAME_KEY = "memberName";

  function getToken() { try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; } }
  function setSession(token) { try { localStorage.setItem(TOKEN_KEY, token); } catch (e) {} }
  function clearSession() {
    try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(NAME_KEY); } catch (e) {}
  }
  function isLoggedIn() { return !!getToken(); }
  function setName(name) { try { localStorage.setItem(NAME_KEY, name); } catch (e) {} }
  function getName() { try { return localStorage.getItem(NAME_KEY) || ""; } catch (e) { return ""; } }

  // Only same-site paths are allowed as a post-login destination ("/appointment.html?treatmentId=1").
  // Anything else (other sites, "//evil.com", "/\evil.com") is ignored.
  function safeRedirect(value) {
    if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return null;
    return value;
  }
  function currentRedirectParam() {
    return safeRedirect(new URLSearchParams(window.location.search).get("redirect"));
  }
  // Where to send someone who needs to log in first: back here, with the query string
  // (so a chosen treatment stays selected).
  function loginUrl(back) {
    const target = safeRedirect(back === undefined ? (window.location.pathname + window.location.search) : back);
    return "/account/login.html" + (target ? "?redirect=" + encodeURIComponent(target) : "");
  }
  function registerUrl(back) {
    const target = safeRedirect(back === undefined ? (window.location.pathname + window.location.search) : back);
    return "/account/register.html" + (target ? "?redirect=" + encodeURIComponent(target) : "");
  }
  function goToLogin(back) { window.location.href = loginUrl(back); }

  function logout() {
    clearSession();
    window.location.href = "/account/login.html";
  }

  // Send to login (and back again afterwards) if not signed in. Call at the top of
  // every page that needs an account: /account/*, booking, shop cart.
  function requireAuth() {
    if (!getToken()) { goToLogin(); return false; }
    return true;
  }

  async function authFetch(path, options = {}) {
    const headers = Object.assign({}, options.headers, { Authorization: "Bearer " + getToken() });
    if (options.body && !(options.body instanceof FormData)) headers["Content-Type"] = "application/json";
    const res = await fetch(path, { ...options, headers, credentials: "include" });
    if (res.status === 401 || res.status === 403) {
      clearSession();
      const err = new Error("Your session has ended. Please log in again.");
      err.sessionEnded = true;
      throw err;
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && data.error) || "Something went wrong. Please try again.");
    return data;
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // Top bar for every /account page: who is signed in, where to go, and Log out.
  function renderNav(active) {
    const host = document.getElementById("accountNav");
    if (!host) return;
    const links = [
      ["dashboard", "/account/dashboard.html", "My account"],
      ["profile", "/account/profile.html", "Profile"],
      ["membership", "/account/membership.html", "Membership"],
      ["book", "/appointment.html", "Book"],
      ["shop", "/shop.html", "Shop"],
    ];
    host.innerHTML =
      '<div class="acct-nav">' +
        '<a class="acct-brand" href="/">AuraMed</a>' +
        '<nav class="acct-links">' +
          links.map((l) => '<a href="' + l[1] + '"' + (l[0] === active ? ' class="on"' : "") + ">" + l[2] + "</a>").join("") +
        "</nav>" +
        '<div class="acct-who"><span id="acctWho">' + esc(getName() ? "Signed in as " + getName() : "Signed in") + "</span>" +
        '<button type="button" class="logout" id="acctLogout">Log out</button></div>' +
      "</div>";
    document.getElementById("acctLogout").addEventListener("click", logout);
  }
  function showName(name) {
    setName(name);
    const el = document.getElementById("acctWho");
    if (el) el.textContent = "Signed in as " + name;
  }

  // Booking times are always shown in the clinic's Central Time, with a CT label.
  const clinicFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  function formatDateTime(value) {
    const d = new Date(value);
    if (!value || Number.isNaN(d.getTime())) return "-";
    const o = {};
    clinicFmt.formatToParts(d).forEach((p) => { o[p.type] = p.value; });
    return o.day + "/" + o.month + "/" + o.year + ", " + o.hour + ":" + o.minute + " CT";
  }
  function formatDate(value) {
    const d = new Date(value);
    if (!value || Number.isNaN(d.getTime())) return "-";
    return new Intl.DateTimeFormat("en-GB", { timeZone: "America/Chicago", day: "2-digit", month: "short", year: "numeric" }).format(d);
  }

  return {
    getToken, setSession, clearSession, isLoggedIn, logout, requireAuth, authFetch,
    safeRedirect, currentRedirectParam, loginUrl, registerUrl, goToLogin,
    renderNav, showName, setName, getName, esc, formatDateTime, formatDate,
  };
})();
