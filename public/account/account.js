/**
 * Member-facing session helper — separate from AdminAuth (different token,
 * different login page, different role). Used on /account/* pages AND on
 * appointment.html to detect a logged-in member and book under their
 * account instead of as a guest.
 */
const MemberAuth = (function () {
  const TOKEN_KEY = "memberToken";

  function getToken() {
    return localStorage.getItem(TOKEN_KEY);
  }
  function setSession(token) {
    localStorage.setItem(TOKEN_KEY, token);
  }
  function clearSession() {
    localStorage.removeItem(TOKEN_KEY);
  }
  function isLoggedIn() {
    return !!getToken();
  }
  function logout() {
    clearSession();
    window.location.href = "/account/login.html";
  }

  // Redirect to login if not authenticated. Call at the top of protected
  // pages (dashboard.html). Do NOT call this on appointment.html — guests
  // are allowed there, being logged in is optional.
  function requireAuth() {
    if (!getToken()) {
      window.location.href = "/account/login.html";
      return false;
    }
    return true;
  }

  async function authFetch(path, options = {}) {
    const headers = Object.assign({}, options.headers, { Authorization: "Bearer " + getToken() });
    if (options.body && !(options.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(path, { ...options, headers });
    if (res.status === 401) {
      clearSession();
      throw new Error("Session expired — please log in again");
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && data.error) || "Request failed");
    return data;
  }

  // Booking times are always shown in the clinic's Central Time, with a CT label.
  const clinicFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  function formatDateTime(value) {
    const d = new Date(value);
    if (!value || Number.isNaN(d.getTime())) return "—";
    const o = {};
    clinicFmt.formatToParts(d).forEach((p) => { o[p.type] = p.value; });
    return o.day + "/" + o.month + "/" + o.year + ", " + o.hour + ":" + o.minute + " CT";
  }

  return { getToken, setSession, clearSession, isLoggedIn, logout, requireAuth, authFetch, formatDateTime };
})();
