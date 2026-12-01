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
  // An account the clinic created (the client import) must choose its own password before
  // anything else. Every portal page calls requireAuth, so this one check covers all of them;
  // the password page itself is excluded or it would send itself round in a circle.
  function enforcePasswordChange(me) {
    if (!me || me.mustChangePassword !== true) return false;
    if (/\/account\/password\.html$/.test(window.location.pathname)) return false;
    window.location.href = "/account/password.html?first=1";
    return true;
  }

  function requireAuth() {
    if (!getToken()) { goToLogin(); return false; }
    // Every portal page calls this, so asking once here covers all of them. It is deliberately
    // not awaited: the page carries on drawing and is replaced if the client has to set a
    // password. Only /account pages are guarded, so a logged-in client can still browse the
    // shop; the password page is skipped or it would redirect to itself.
    if (/^\/account\//.test(window.location.pathname) && !/password\.html$/.test(window.location.pathname)) {
      fetch("/api/account/me", { headers: { Authorization: "Bearer " + getToken() } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (me) { enforcePasswordChange(me); })
        .catch(function () { /* a network problem must not lock anyone out */ });
    }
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

  // The site header (site-chrome.js) shows who is signed in. Pages tell it when the name is learned or changed.
  function showName(name) {
    setName(name);
    try { window.dispatchEvent(new Event("client-name-changed")); } catch (e) {}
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
    getToken, setSession, clearSession, isLoggedIn, logout, requireAuth, authFetch, enforcePasswordChange,
    safeRedirect, currentRedirectParam, loginUrl, registerUrl, goToLogin,
    showName, setName, getName, esc, formatDateTime, formatDate,
  };
})();
