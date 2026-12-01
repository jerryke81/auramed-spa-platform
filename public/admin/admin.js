/**
 * Shared across every /admin page. Handles the JWT from POST /api/admin/login,
 * guards pages that require auth, wraps fetch() to attach the token and
 * handle expiry/401s consistently, and now handles image uploads.
 */
const AdminAuth = (function () {
  const TOKEN_KEY = "adminToken";
  const ROLE_KEY = "adminRole";

  function getToken() {
    return localStorage.getItem(TOKEN_KEY);
  }
  function getRole() {
    return localStorage.getItem(ROLE_KEY);
  }
  const MUST_KEY = "adminMustChange";
  function setSession(token, role, mustChangePassword) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(ROLE_KEY, role);
    if (mustChangePassword) localStorage.setItem(MUST_KEY, "1"); else localStorage.removeItem(MUST_KEY);
  }
  function clearSession() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(ROLE_KEY);
    localStorage.removeItem(MUST_KEY);
  }
  function clearMustChange() { localStorage.removeItem(MUST_KEY); }
  // Where each role lands after login (a specialist has no dashboard).
  function homeFor(role) {
    if (role === "SPECIALIST") return "/admin/my-schedule.html";
    return "/admin/dashboard.html";
  }
  function logout() {
    clearSession();
    window.location.href = "/admin/login.html";
  }

  function requireAuth(roles) {
    const token = getToken();
    const role = getRole();
    if (!token) {
      window.location.href = "/admin/login.html";
      return false;
    }
    // A specialist still on the initial password may only change it (the server enforces this too).
    if (localStorage.getItem(MUST_KEY) === "1" && !/change-password\.html$/.test(window.location.pathname)) {
      window.location.href = "/admin/change-password.html";
      return false;
    }
    if (roles && !roles.includes(role)) {
      alert("Your role (" + role + ") doesn't have access to this page.");
      window.location.href = homeFor(role);
      return false;
    }
    return true;
  }

  async function authFetch(path, options = {}) {
    const headers = Object.assign({}, options.headers, {
      Authorization: "Bearer " + getToken(),
    });
    if (options.body && !(options.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(path, { ...options, headers });
    if (res.status === 401) {
      clearSession();
      window.location.href = "/admin/login.html";
      throw new Error("Session expired");
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (res.status === 403 && data && data.code === "PASSWORD_CHANGE_REQUIRED") {
      localStorage.setItem(MUST_KEY, "1");
      window.location.href = "/admin/change-password.html";
      throw new Error(data.error);
    }
    if (!res.ok) {
      throw new Error((data && data.error) || "Request failed (" + res.status + ")");
    }
    return data;
  }

  // Uploads a single image file and returns its public URL (e.g. "/uploads/xyz.jpg").
  // Pass the File object from an <input type="file"> element.
  async function uploadImage(file) {
    if (!file) throw new Error("No file selected");
    const formData = new FormData();
    formData.append("image", file);
    const result = await authFetch("/api/uploads", { method: "POST", body: formData });
    return result.url;
  }

  // ---- Clinic time (America/Chicago) -------------------------------------
  // The one place admin pages format dates and times. Every booking time is
  // shown in Central Time with a "CT" label, whatever the viewer's own clock says.
  // Format: dd/mm/yyyy and 24-hour HH:mm.
  const CLINIC_TZ = "America/Chicago";
  const clinicFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: CLINIC_TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  function clinicParts(value) {
    const d = new Date(value);
    if (!value || Number.isNaN(d.getTime())) return null;
    const o = {};
    clinicFmt.formatToParts(d).forEach((p) => { o[p.type] = p.value; });
    return o;
  }
  function formatDate(value) {            // 27/11/2026
    const p = clinicParts(value);
    return p ? p.day + "/" + p.month + "/" + p.year : "—";
  }
  function formatTime(value) {            // 14:00 CT
    const p = clinicParts(value);
    return p ? p.hour + ":" + p.minute + " CT" : "—";
  }
  function formatDateTime(value) {        // 27/11/2026, 14:00 CT
    const p = clinicParts(value);
    return p ? p.day + "/" + p.month + "/" + p.year + ", " + p.hour + ":" + p.minute + " CT" : "—";
  }
  function clinicToday() {                // YYYY-MM-DD for today in clinic time
    const p = clinicParts(Date.now());
    return p.year + "-" + p.month + "-" + p.day;
  }

  // Reference-design sidebar. Sections, icons and role filtering live here so
  // every admin page gets the same shell. Add a page by adding one entry.
  const ICONS = {
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    clock: '<path d="M12 8v4l3 3"/><circle cx="12" cy="12" r="10"/>',
    chat: '<path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/>',
    user: '<path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    users: '<path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75"/>',
    heart: '<path d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 000-7.78z"/>',
    layers: '<path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/>',
    bag: '<path d="M6 2L3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4zM3 6h18"/><path d="M16 10a4 4 0 01-8 0"/>',
    card: '<rect x="1" y="4" width="22" height="16" rx="2"/><path d="M1 10h22"/>',
    star: '<path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.59 13.51l6.83 3.98M15.41 6.51l-6.82 3.98"/>',
    award: '<path d="M12 15a7 7 0 100-14 7 7 0 000 14zM8.21 13.89L7 23l5-3 5 3-1.21-9.12"/>',
    mail: '<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><path d="M22 6l-10 7L2 6"/>',
    menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  };
  const svg = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">${ICONS[name]}</svg>`;
  const BOTH = ["SUPER_ADMIN", "STAFF"];
  const SUPER = ["SUPER_ADMIN"];
  const SPEC = ["SPECIALIST"];
  const ALL3 = ["SUPER_ADMIN", "STAFF", "SPECIALIST"];
  const NAV = [
    { section: "Overview", items: [
      { href: "dashboard.html", label: "Dashboard", icon: "grid", roles: BOTH },
      { href: "schedule.html", label: "Schedule", icon: "calendar", roles: BOTH, badge: "schedule" },
    ] },
    { section: "My Work", items: [
      { href: "my-schedule.html", label: "My Schedule", icon: "calendar", roles: SPEC },
      { href: "my-clients.html", label: "My Clients", icon: "user", roles: SPEC },
    ] },
    { section: "Bookings", items: [
      { href: "bookings.html", label: "Booking Queue", icon: "clock", roles: BOTH, badge: "queue" },
      { href: "sessions.html", label: "Sessions", icon: "layers", roles: ALL3 },
      { href: "treatment-forms.html", label: "Treatment Forms", icon: "layers", roles: ALL3 },
      { href: "enquiries.html", label: "Enquiries", icon: "chat", roles: BOTH },
    ] },
    { section: "Manage", items: [
      { href: "clients.html", label: "Clients", icon: "user", roles: ALL3 },
      { href: "members.html", label: "Members", icon: "award", roles: BOTH },
      { href: "staff.html", label: "Staff", icon: "users", roles: SUPER },
      { href: "specialists.html", label: "Specialists", icon: "heart", roles: SUPER },
      { href: "treatments.html", label: "Treatments", icon: "layers", roles: SUPER },
      { href: "products.html", label: "Products", icon: "bag", roles: SUPER },
      { href: "form-access-log.html", label: "Form Access Log", icon: "mail", roles: SUPER },
    ] },
    { section: "Shop", items: [
      { href: "orders.html", label: "Orders", icon: "bag", roles: BOTH },
      { href: "gift-cards.html", label: "Gift Cards", icon: "award", roles: BOTH },
      { href: "shipping-regions.html", label: "Shipping Regions", icon: "share", roles: BOTH },
    ] },
    { section: "Finance", items: [
      { href: "payments.html", label: "Payments", icon: "card", roles: SUPER },
      { href: "cancellations.html", label: "Cancellations", icon: "clock", roles: SUPER },
      { href: "coupons.html", label: "Coupons", icon: "award", roles: SUPER },
      { href: "membership-fees.html", label: "Membership Fees", icon: "card", roles: SUPER },
    ] },
    { section: "Growth", items: [
      { href: "reviews.html", label: "Reviews", icon: "star", roles: BOTH },
      { href: "referrals.html", label: "Referrals", icon: "share", roles: BOTH },
      { href: "loyalty.html", label: "Loyalty Points", icon: "award", roles: BOTH },
      { href: "blog.html", label: "Blog", icon: "chat", roles: BOTH },
      { href: "email-log.html", label: "Email Log", icon: "mail", roles: BOTH },
      { href: "email-campaign.html", label: "Email Campaign", icon: "mail", roles: SUPER },
    ] },
  ];

  const BADGE_KEY = "adminBadges";

  // Fills the Schedule / Booking Queue count pills. Dashboard passes its own
  // data in; other pages reuse a 60-second cached copy of GET /api/dashboard.
  function applyBadges(badges) {
    if (!badges) return;
    document.querySelectorAll("#adminSidebar [data-badge]").forEach((el) => {
      const n = badges[el.getAttribute("data-badge")];
      if (typeof n === "number" && n > 0) { el.textContent = n; el.hidden = false; }
      else el.hidden = true;
    });
  }
  function setBadges(badges) {
    try { sessionStorage.setItem(BADGE_KEY, JSON.stringify({ at: Date.now(), badges })); } catch (e) {}
    applyBadges(badges);
  }
  async function loadBadges() {
    try {
      const cached = JSON.parse(sessionStorage.getItem(BADGE_KEY) || "null");
      if (cached) {
        applyBadges(cached.badges);
        if (Date.now() - cached.at < 60000) return;
      }
    } catch (e) {}
    try {
      const data = await authFetch("/api/dashboard");
      setBadges(data.badges);
    } catch (e) { /* badges are decoration; never break a page over them */ }
  }

  // The favicon, added from here so every admin page gets it without carrying the tag itself.
  // The public and account pages do the same from /js/site-chrome.js.
  (function favicon() {
    try {
      if (document.querySelector('link[rel="icon"]')) return;
      const link = document.createElement("link");
      link.rel = "icon";
      link.type = "image/png";
      link.href = "/images/auramed-favicon.png";
      (document.head || document.documentElement).appendChild(link);
    } catch (e) { /* a missing favicon must never break a page */ }
  })();

  function renderSidebar(activePage, options) {
    const role = getRole();
    const container = document.getElementById("adminSidebar");
    if (!container) return;

    const sections = NAV
      .map((s) => ({ section: s.section, items: s.items.filter((i) => i.roles.includes(role)) }))
      .filter((s) => s.items.length);

    const navHtml = sections.map((s) => `
      <div class="nav-section">
        <div class="nav-section-label">${s.section}</div>
        ${s.items.map((i) => `
          <a class="nav-item${i.href === activePage ? " active" : ""}" href="${i.href}">
            ${svg(i.icon)}${i.label}${i.badge ? `<span class="nav-badge" data-badge="${i.badge}" hidden></span>` : ""}
          </a>`).join("")}
      </div>`).join("");

    container.className = "sidebar";
    container.innerHTML = `
      <div class="sidebar-brand"><img src="/images/footer-logo-inverted.png" alt="AuraMed Spa and Wellness"></div>
      <div class="sidebar-nav">${navHtml}</div>
      <div class="sidebar-footer">
        Signed in as<strong>${String(role || "").replace(/_/g, " ")}</strong>
        <a href="/admin/change-password.html" style="display:block;margin:6px 0;font-size:12px;color:inherit;opacity:.8;">Change password</a>
        <button type="button" class="logout" id="logoutBtn">Log out</button>
      </div>`;
    document.getElementById("logoutBtn").addEventListener("click", logout);

    // Small-screen menu button + backdrop (hidden by CSS above 800px).
    if (!document.getElementById("menuBtn")) {
      const btn = document.createElement("button");
      btn.id = "menuBtn"; btn.type = "button"; btn.className = "menu-btn"; btn.setAttribute("aria-label", "Open menu");
      btn.innerHTML = svg("menu");
      const back = document.createElement("div");
      back.className = "sidebar-backdrop"; back.id = "sidebarBackdrop";
      const toggle = (open) => { container.classList.toggle("open", open); back.classList.toggle("open", open); };
      btn.addEventListener("click", () => toggle(!container.classList.contains("open")));
      back.addEventListener("click", () => toggle(false));
      container.querySelectorAll("a.nav-item").forEach((a) => a.addEventListener("click", () => toggle(false)));
      document.body.append(btn, back);
    }

    if (!(options && options.skipBadges) && role !== "SPECIALIST") loadBadges();
  }

  return { getToken, getRole, setSession, clearSession, clearMustChange, homeFor, logout, requireAuth, authFetch, uploadImage, renderSidebar, setBadges, formatDate, formatTime, formatDateTime, clinicToday };
})();
