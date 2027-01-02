const statusFlow = ["Submitted", "Under Review", "In Progress", "Resolved"];
const routeConfig = {
  home: { requiresAuth: false, label: "Home" },
  report: { requiresAuth: false, label: "Report an Issue" },
  complaints: { requiresAuth: false, label: "All Complaints" },
  track: { requiresAuth: false, label: "Track Complaint" },
  login: { requiresAuth: false, label: "Sign in" },
  "reset-password": {
    requiresAuth: true,
    label: "Reset password",
  },
  account: { requiresAuth: true, label: "My Account" },
};
const allowedRoutes = new Set(Object.keys(routeConfig));

const supabaseUrl = window.SUPABASE_URL;
const supabaseAnonKey = window.SUPABASE_ANON_KEY;
const supabaseClient =
  window.supabase && supabaseUrl && supabaseAnonKey
    ? window.supabase.createClient(supabaseUrl, supabaseAnonKey, {
        auth: {
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: true,
        },
      })
    : null;

const authState = {
  initialized: false,
  user: null,
  inRecovery: false,
};

let currentPage = "home";
let pendingRedirectRoute = null;
let accountComplaints = [];
let authRefreshPromise = null;
let isHandlingAuthNav = false;
let isSubmittingAuth = false;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

function getSafeRedirectUrl() {
  if (!window.location.origin || window.location.origin === "null") {
    return undefined;
  }
  return `${window.location.origin}${window.location.pathname}`;
}

function isAuthCallbackUrl() {
  const hash = window.location.hash || "";
  const search = window.location.search || "";
  return (
    /(?:^|[#&])(access_token|refresh_token|error|error_code|error_description)=/.test(
      hash,
    ) ||
    /(?:^|[#&])type=recovery(?:&|$)/.test(hash) ||
    /[?&](code|error|error_description)=/.test(search)
  );
}

function parseRouteFromHash() {
  if (isAuthCallbackUrl()) {
    return null;
  }
  const raw = (window.location.hash || "").replace(/^#/, "").trim();
  const route = raw.split("?")[0];
  return allowedRoutes.has(route) ? route : "home";
}

function setUrlHash(pageId, replace) {
  if (!allowedRoutes.has(pageId)) return;
  const targetHash = `#${pageId}`;
  if (window.location.hash === targetHash) return;
  if (replace && window.history && window.history.replaceState) {
    window.history.replaceState(null, "", targetHash);
  } else {
    window.location.hash = targetHash;
  }
}

function toast(message) {
  const toastElement = document.getElementById("toast");
  toastElement.textContent = message;
  toastElement.style.display = "block";
  clearTimeout(toastElement._hideTimer);
  toastElement._hideTimer = setTimeout(() => {
    toastElement.style.display = "none";
  }, 3000);
}

function setStatusText(elementId, message, isError) {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.textContent = message;
  el.style.color = isError ? "var(--red)" : "";
}

function setAuthMessage(message, isError) {
  setStatusText("authMessage", message, isError);
}

function setRedirectNotice(message) {
  const notice = document.getElementById("authRedirectNotice");
  if (!notice) return;
  if (message) {
    notice.textContent = message;
    notice.hidden = false;
  } else {
    notice.textContent = "";
    notice.hidden = true;
  }
}

function getStatusClass(status) {
  switch (status) {
    case "Resolved":
      return "resolved";
    case "In Progress":
      return "progress";
    case "Under Review":
      return "review";
    default:
      return "";
  }
}

function clearProtectedData() {
  accountComplaints = [];
  const accountRows = document.getElementById("accountRows");
  if (accountRows) accountRows.innerHTML = "";
  const accountContent = document.getElementById("accountContent");
  if (accountContent) accountContent.hidden = true;
}

function updateAuthNav() {
  const isSignedIn = Boolean(authState.user);
  document.getElementById("navAccount").hidden = !isSignedIn;
  document.getElementById("navSignOut").hidden = !isSignedIn;
  document.getElementById("accountSignOut").hidden = !isSignedIn;
}

function activateAuthTab(tabName, options = {}) {
  const validTabs = new Set(["signin", "signup", "forgot"]);
  const nextTab = validTabs.has(tabName) ? tabName : "signin";

  document.querySelectorAll(".auth-tab").forEach((tab) => {
    const isActive = tab.dataset.authTab === nextTab;
    tab.classList.toggle("active", isActive);
    tab.setAttribute("aria-selected", String(isActive));
  });

  document.getElementById("signInForm").hidden = nextTab !== "signin";
  document.getElementById("signUpForm").hidden = nextTab !== "signup";
  document.getElementById("forgotPasswordForm").hidden = nextTab !== "forgot";

  if (!options.preserveMessage) {
    setAuthMessage("");
  }
}

function renderActiveSection(pageId) {
  currentPage = pageId;
  document.querySelectorAll(".page").forEach((page) => {
    page.classList.toggle("active", page.id === pageId);
  });

  document.querySelectorAll("nav button[data-page]").forEach((button) => {
    button.classList.toggle("active", button.dataset.page === pageId);
  });
}

async function verifyAuthState() {
  if (!supabaseClient) {
    authState.initialized = true;
    authState.user = null;
    updateAuthNav();
    return authState;
  }

  if (authRefreshPromise) {
    return authRefreshPromise;
  }

  authRefreshPromise = (async () => {
    try {
      // Verify the user directly with Supabase Auth (do not trust getSession() alone).
      const { data: userData, error: userError } =
        await supabaseClient.auth.getUser();
      if (userError || !userData?.user) {
        authState.user = null;
        clearProtectedData();
        return authState;
      }

      authState.user = userData.user;
      return authState;
    } catch (error) {
      console.error("Auth verification failed:", error);
      authState.user = null;
      clearProtectedData();
      return authState;
    } finally {
      authState.initialized = true;
      authRefreshPromise = null;
      updateAuthNav();
    }
  })();

  return authRefreshPromise;
}

async function showPage(requestedPageId, options = {}) {
  const pageId = allowedRoutes.has(requestedPageId) ? requestedPageId : "home";
  const config = routeConfig[pageId];

  // Wait for initial server-side session verification before evaluating protected routes.
  if (config.requiresAuth && !authState.initialized) {
    renderActiveSection(pageId);
    if (pageId === "account") {
      document.getElementById("accountGuard").hidden = false;
      document.getElementById("accountGuard").textContent =
        "Verifying your session...";
      document.getElementById("accountContent").hidden = true;
    }
    await verifyAuthState();
  }

  // Protected route guard: redirect unauthenticated visitors to #login.
  if (config.requiresAuth && !authState.user) {
    if (!supabaseClient) {
      renderActiveSection("login");
      setUrlHash("login", true);
      setRedirectNotice(
        "Supabase is not configured. Add the project URL and publishable key to supabase-config.js.",
      );
      setAuthMessage(
        "Supabase is not configured. Authentication is currently unavailable.",
        true,
      );
      return;
    }

    if (pageId === "reset-password") {
      pendingRedirectRoute = null;
      renderActiveSection("login");
      activateAuthTab("forgot", { preserveMessage: true });
      setUrlHash("login", true);
      setRedirectNotice(
        "Your password reset link is missing or expired. Request a new link below.",
      );
      return;
    }

    pendingRedirectRoute = pageId;
    renderActiveSection("login");
    activateAuthTab("signin", { preserveMessage: true });
    setUrlHash("login", true);
    setRedirectNotice("Please sign in to access My Account.");
    if (!options.silent) {
      setAuthMessage("Sign in required to view that page.");
    }
    return;
  }

  // Redirect authenticated users away from #login (unless explicitly forced).
  if (pageId === "login" && authState.user && !options.allowSignedInLogin) {
    const target =
      pendingRedirectRoute && allowedRoutes.has(pendingRedirectRoute)
        ? pendingRedirectRoute
        : "account";
    pendingRedirectRoute = null;
    await showPage(target, { replaceHash: true });
    return;
  }

  renderActiveSection(pageId);
  if (!options.skipHashUpdate) {
    setUrlHash(pageId, Boolean(options.replaceHash));
  }

  if (pageId === "login") {
    if (!pendingRedirectRoute) {
      setRedirectNotice("");
    }
  } else {
    setRedirectNotice("");
  }

  if (pageId === "account") {
    await renderAccount();
  } else if (pageId === "complaints") {
    await renderPublicComplaints();
  } else if (pageId === "reset-password") {
    setStatusText("resetPasswordMessage", "");
  }

  if (!options.skipScroll) {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

async function updateStats() {
  if (!supabaseClient) {
    document.getElementById("totalCount").textContent = "—";
    document.getElementById("pendingCount").textContent = "—";
    document.getElementById("progressCount").textContent = "—";
    document.getElementById("resolvedCount").textContent = "—";
    return;
  }

  const { data, error } = await supabaseClient.rpc("get_complaint_stats");
  if (error) {
    console.error("Could not load complaint stats:", error.message);
    document.getElementById("totalCount").textContent = "—";
    document.getElementById("pendingCount").textContent = "—";
    document.getElementById("progressCount").textContent = "—";
    document.getElementById("resolvedCount").textContent = "—";
    toast("Could not load complaint totals from Supabase.");
    return;
  }

  const stats = Array.isArray(data) ? data[0] : data;
  if (!stats) {
    console.error("Supabase returned no complaint statistics.");
    document.getElementById("totalCount").textContent = "—";
    document.getElementById("pendingCount").textContent = "—";
    document.getElementById("progressCount").textContent = "—";
    document.getElementById("resolvedCount").textContent = "—";
    toast("Supabase returned no complaint totals.");
    return;
  }

  document.getElementById("totalCount").textContent = String(stats.total);
  document.getElementById("pendingCount").textContent = String(
    stats.under_review,
  );
  document.getElementById("progressCount").textContent = String(
    stats.in_progress,
  );
  document.getElementById("resolvedCount").textContent = String(stats.resolved);
}

function generateRandomHexId() {
  if (!window.crypto || typeof window.crypto.getRandomValues !== "function") {
    throw new Error("Secure random IDs are unavailable in this browser.");
  }
  const bytes = new Uint8Array(16);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function generateTrackingId() {
  return `JS-${new Date().getFullYear()}-${generateRandomHexId().toUpperCase()}`;
}

function renderSubmissionSuccess(complaint) {
  const resultBox = document.getElementById("submitResult");
  const trackingId = escapeHtml(complaint.tracking_id);
  resultBox.innerHTML = `
    <div class="ticket">
      <b>Complaint submitted successfully</b>
      <p class="muted">Your tracking ID is:</p>
      <h2 style="color: var(--blue); margin: 10px 0;">${trackingId}</h2>
      <div class="actions">
        <button class="btn secondary" type="button" onclick="copyId('${trackingId}')">Copy complaint ID</button>
        <button class="btn" type="button" onclick="document.getElementById('trackId').value='${trackingId}'; showPage('track'); trackComplaint();">Track now</button>
      </div>
    </div>
  `;
}

function copyId(id) {
  if (navigator.clipboard) {
    navigator.clipboard
      .writeText(id)
      .then(() => toast("Complaint ID copied to clipboard."))
      .catch(() => toast("Could not copy the complaint ID."));
    return;
  }
  toast("Clipboard access is unavailable in this browser.");
}

function getWorkProgressPercent(status) {
  switch (status) {
    case "Resolved":
      return 100;
    case "In Progress":
      return 70;
    case "Under Review":
      return 35;
    case "Submitted":
    default:
      return 15;
  }
}

async function renderPublicComplaints() {
  const list = document.getElementById("publicComplaintsList");
  const empty = document.getElementById("publicComplaintsEmpty");
  if (!list || !empty) return;

  if (!supabaseClient) {
    list.innerHTML = "";
    empty.style.display = "block";
    empty.textContent =
      "Supabase is not configured. Add the project URL and publishable key to supabase-config.js.";
    return;
  }

  setStatusText("publicComplaintsMessage", "Loading reported complaints...");
  empty.style.display = "none";

  const { data, error } = await supabaseClient.rpc("get_public_complaints");
  if (error) {
    list.innerHTML = "";
    empty.style.display = "block";
    empty.textContent = `Could not load complaints: ${error.message}`;
    setStatusText(
      "publicComplaintsMessage",
      "Could not load reported complaints.",
      true,
    );
    return;
  }

  const complaints = Array.isArray(data) ? data : [];
  if (!complaints.length) {
    list.innerHTML = "";
    empty.style.display = "block";
    empty.textContent = "No complaints have been reported yet.";
    setStatusText("publicComplaintsMessage", "0 complaints reported.");
    return;
  }

  const signedPhotoUrls = new Map();
  const updatePhotoPaths = [
    ...new Set(
      complaints.flatMap((complaint) =>
        (Array.isArray(complaint.updates) ? complaint.updates : [])
          .map((u) => u.photo_path)
          .filter(Boolean),
      ),
    ),
  ];
  if (updatePhotoPaths.length) {
    const { data: signedData, error: signedError } =
      await supabaseClient.storage
        .from("complaint-photos")
        .createSignedUrls(updatePhotoPaths, 3600);
    if (!signedError && Array.isArray(signedData)) {
      signedData.forEach((item) => {
        if (item.path && item.signedUrl && !item.error) {
          signedPhotoUrls.set(item.path, item.signedUrl);
        }
      });
    }
  }

  setStatusText(
    "publicComplaintsMessage",
    `${complaints.length} complaint${complaints.length === 1 ? "" : "s"} reported • showing government work progress.`,
  );

  list.innerHTML = complaints
    .map((complaint) => {
      const currentIndex = Math.max(statusFlow.indexOf(complaint.status), 0);
      const percent =
        typeof complaint.progress_percent === "number"
          ? complaint.progress_percent
          : getWorkProgressPercent(complaint.status);
      const stepsMarkup = statusFlow
        .map(
          (step, index) =>
            `<div class="step ${index <= currentIndex ? "done" : ""}" title="${escapeHtml(step)}"></div>`,
        )
        .join("");

      const updates = Array.isArray(complaint.updates) ? complaint.updates : [];
      const lastUpdatedText = complaint.updated_at
        ? new Date(complaint.updated_at).toLocaleString()
        : new Date(complaint.created_at).toLocaleString();
      const updatesMarkup = updates.length
        ? `
          <div style="margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border, #e5e7eb);">
            <div style="font-size: 13px; margin-bottom: 6px;"><b>Government update history</b></div>
            <ul style="margin: 0; padding-left: 18px; font-size: 13px; color: var(--muted, #4b5563);">
              ${updates
                .map((u) => {
                  const pctText =
                    typeof u.progress_percent === "number"
                      ? ` (${u.progress_percent}%)`
                      : "";
                  const signedUrl = u.photo_path
                    ? signedPhotoUrls.get(u.photo_path)
                    : null;
                  const photoMarkup = signedUrl
                    ? `<div style="margin-top: 6px;"><a class="photo-link" href="${escapeHtml(signedUrl)}"><img class="complaint-thumb" src="${escapeHtml(signedUrl)}" alt="Government work update photo" loading="lazy" style="max-width: 180px; border-radius: 6px; display: block; margin-bottom: 4px;" />View update photo</a></div>`
                    : u.photo_path
                      ? ` — <em>photo attached</em>`
                      : "";
                  return `
                <li style="margin-bottom: 8px;">
                  <b>${escapeHtml(u.status)}${pctText}</b> — ${escapeHtml(new Date(u.updated_at).toLocaleString())}${u.note ? ` (${escapeHtml(u.note)})` : ""}${photoMarkup}
                </li>`;
                })
                .join("")}
            </ul>
          </div>`
        : "";

      return `
        <div class="ticket" style="margin-bottom: 16px;">
          <div class="tickethead">
            <div>
              <b>${escapeHtml(complaint.tracking_id)}</b>
              <div class="muted">${escapeHtml(complaint.category)} • ${escapeHtml(complaint.area)}</div>
            </div>
            <span class="pill ${getStatusClass(complaint.status)}">${escapeHtml(complaint.status)} (${percent}%)</span>
          </div>
          <p class="muted">${escapeHtml(complaint.description)}</p>
          <div style="margin: 10px 0 6px; display: flex; justify-content: space-between; font-size: 13px;">
            <span><b>Government work progress</b></span>
            <span><b>${percent}%</b> complete</span>
          </div>
          <div style="width: 100%; height: 10px; background: #e2e8f0; border-radius: 999px; overflow: hidden; margin-bottom: 10px;">
            <div style="width: ${Math.max(0, Math.min(100, percent))}%; height: 100%; background: #16a34a; border-radius: 999px; transition: width 0.3s ease;"></div>
          </div>
          <div class="tickethead">
            <span class="mini">Submitted: ${escapeHtml(new Date(complaint.created_at).toLocaleString())}</span>
            <span class="mini">Last updated: ${escapeHtml(lastUpdatedText)}</span>
            <span class="mini">${escapeHtml(complaint.severity)} priority</span>
          </div>
          <p class="muted" style="margin-bottom: 0;">Location: ${escapeHtml(complaint.address)}</p>
          ${updatesMarkup}
        </div>
      `;
    })
    .join("");
}

function renderTrackingResult(complaint) {
  const currentIndex = Math.max(statusFlow.indexOf(complaint.status), 0);
  const progressStepMarkup = statusFlow
    .map(
      (status, index) =>
        `<div class="step ${index <= currentIndex ? "done" : ""}"></div>`,
    )
    .join("");

  document.getElementById("trackResult").innerHTML = `
    <div class="ticket">
      <div class="tickethead">
        <div>
          <b>${escapeHtml(complaint.tracking_id)}</b>
          <div class="muted">${escapeHtml(complaint.category)} • ${escapeHtml(complaint.area)}</div>
        </div>
        <span class="pill ${getStatusClass(complaint.status)}">${escapeHtml(complaint.status)}</span>
      </div>
      <p class="muted">${escapeHtml(complaint.description)}</p>
      <div class="timeline">${progressStepMarkup}</div>
      <div class="tickethead">
        <span class="mini">Submitted: ${escapeHtml(new Date(complaint.created_at).toLocaleString())}</span>
        <span class="mini">${escapeHtml(complaint.severity)} priority</span>
      </div>
      <p class="muted" style="margin-bottom: 0;">
        Location: ${escapeHtml(complaint.address)}${complaint.location ? ` • <a href="${escapeHtml(complaint.location.startsWith("https://www.google.com/maps") ? complaint.location : "https://www.google.com/maps?q=" + encodeURIComponent(complaint.location))}" target="_blank" rel="noopener noreferrer">Open in Google Maps</a> • <a href="${escapeHtml("https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent((complaint.location.match(/[?&]q=([^&]+)/) || [null, complaint.location.startsWith("https://www.google.com/maps") ? complaint.address : complaint.location])[1]))}" target="_blank" rel="noopener noreferrer">Get Directions</a>` : ""}
      </p>
    </div>
  `;
}

async function trackComplaint() {
  const trackingId = document
    .getElementById("trackId")
    .value.trim()
    .toUpperCase();
  const resultBox = document.getElementById("trackResult");

  if (!supabaseClient) {
    resultBox.innerHTML =
      '<div class="empty">Supabase is not configured. Add the project URL and publishable key to supabase-config.js.</div>';
    return;
  }
  if (!trackingId) {
    resultBox.innerHTML =
      '<div class="empty">Enter a complaint tracking ID.</div>';
    return;
  }

  resultBox.textContent = "Looking up your complaint...";
  const { data, error } = await supabaseClient.rpc(
    "get_complaint_by_tracking_id",
    { p_tracking_id: trackingId },
  );

  if (error) {
    console.error("Could not track complaint:", error.message);
    resultBox.innerHTML =
      '<div class="empty">Could not reach Supabase. Please try again.</div>';
    return;
  }

  const complaint = Array.isArray(data) ? data[0] : data;
  if (!complaint) {
    resultBox.innerHTML =
      '<div class="empty">No complaint was found with that tracking ID.</div>';
    return;
  }
  renderTrackingResult(complaint);
}

function renderAccountRows() {
  const tableBody = document.getElementById("accountRows");
  const emptyState = document.getElementById("accountEmpty");
  tableBody.innerHTML = "";
  emptyState.style.display = accountComplaints.length ? "none" : "block";

  accountComplaints.forEach((complaint) => {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td><b>${escapeHtml(complaint.tracking_id)}</b></td>
      <td>${escapeHtml(complaint.category)}</td>
      <td>${escapeHtml(complaint.area)}</td>
      <td>${escapeHtml(complaint.severity)}</td>
      <td><span class="pill ${getStatusClass(complaint.status)}">${escapeHtml(complaint.status)}</span></td>
      <td>${escapeHtml(new Date(complaint.created_at).toLocaleDateString())}</td>
    `;
    tableBody.appendChild(row);
  });
}

async function renderAccount() {
  const guard = document.getElementById("accountGuard");
  const content = document.getElementById("accountContent");

  if (!supabaseClient || !authState.user) {
    content.hidden = true;
    guard.hidden = false;
    guard.textContent = "Please sign in to view your account.";
    return;
  }

  guard.hidden = true;
  content.hidden = false;

  const user = authState.user;
  document.getElementById("accountEmail").textContent = user.email || "—";
  document.getElementById("accountUserId").textContent = user.id || "—";
  document.getElementById("accountVerified").textContent =
    user.email_confirmed_at ? "Verified" : "Pending";

  const roleBadge = document.getElementById("accountRoleBadge");
  roleBadge.textContent = "Citizen";
  roleBadge.className = "pill review";

  setStatusText("accountComplaintsMessage", "Loading your complaints...");
  const { data, error } = await supabaseClient
    .from("complaints")
    .select("id, tracking_id, category, area, severity, status, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });

  if (error) {
    accountComplaints = [];
    renderAccountRows();
    if (error.code === "42703") {
      setStatusText(
        "accountComplaintsMessage",
        "Run supabase-auth-migration.sql in Supabase SQL Editor to link submitted complaints to your account.",
        false,
      );
      return;
    }
    if (error.code === "42501") {
      setStatusText(
        "accountComplaintsMessage",
        "Account complaint history requires the RLS policy from supabase-auth-migration.sql.",
        false,
      );
      return;
    }
    setStatusText(
      "accountComplaintsMessage",
      `Could not load your complaints: ${error.message}`,
      true,
    );
    return;
  }

  accountComplaints = data || [];
  renderAccountRows();
  setStatusText(
    "accountComplaintsMessage",
    `${accountComplaints.length} complaint${accountComplaints.length === 1 ? "" : "s"} linked to your account.`,
    false,
  );
}

async function uploadComplaintPhoto(file) {
  const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
  if (!allowedTypes.has(file.type)) {
    throw new Error("Photo must be a JPEG, PNG, or WebP image.");
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error("Photo must be 5 MB or smaller.");
  }

  const extension = file.type.split("/")[1].replace("jpeg", "jpg");
  const path = `complaints/${generateRandomHexId()}.${extension}`;
  const { error } = await supabaseClient.storage
    .from("complaint-photos")
    .upload(path, file, { contentType: file.type, upsert: false });

  if (error) {
    throw new Error(`Photo upload failed: ${error.message}`);
  }
  return path;
}

async function handleSignOut() {
  if (!supabaseClient) return;
  const { error } = await supabaseClient.auth.signOut();
  if (error) {
    toast(`Sign-out failed: ${error.message}`);
    return;
  }
  pendingRedirectRoute = null;
  authState.user = null;
  authState.inRecovery = false;
  clearProtectedData();
  updateAuthNav();
  toast("Signed out.");
  await showPage("home", { replaceHash: true });
}

// Navigation buttons
document.querySelectorAll("nav button[data-page]").forEach((button) => {
  button.addEventListener("click", () => showPage(button.dataset.page));
});

const mobileMenuButton = document.getElementById("mobileMenuButton");
const mobileNavClose = document.getElementById("mobileNavClose");
const mainNavigation = document.getElementById("mainNavigation");
const navBackdrop = document.getElementById("navBackdrop");

function setMobileNavigation(open) {
  if (!mainNavigation || !navBackdrop || !mobileMenuButton) return;
  mainNavigation.classList.toggle("open", open);
  navBackdrop.classList.toggle("open", open);
  document.body.classList.toggle("nav-open", open);
  mobileMenuButton.setAttribute("aria-expanded", String(open));
  mobileMenuButton.setAttribute("aria-label", open ? "Close navigation menu" : "Open navigation menu");
}

mobileMenuButton?.addEventListener("click", () => {
  setMobileNavigation(!mainNavigation.classList.contains("open"));
});
mobileNavClose?.addEventListener("click", () => setMobileNavigation(false));
navBackdrop?.addEventListener("click", () => setMobileNavigation(false));

document.querySelectorAll("#mainNavigation button[data-page], #navVoiceBtn").forEach((button) => {
  button.addEventListener("click", () => setMobileNavigation(false));
});

document.getElementById("navSignOut")?.addEventListener("click", () => setMobileNavigation(false));

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") setMobileNavigation(false);
});

window.addEventListener("resize", () => {
  if (window.innerWidth > 900) setMobileNavigation(false);
});

const photoViewer = document.getElementById("photoViewer");
const photoViewerImage = document.getElementById("photoViewerImage");
document.getElementById("publicComplaintsList").addEventListener("click", (event) => {
  const photoLink = event.target.closest(".photo-link");
  if (!photoLink) return;
  event.preventDefault();
  photoViewerImage.src = photoLink.href;
  photoViewer.showModal();
});
document
  .getElementById("photoViewerClose")
  .addEventListener("click", () => photoViewer.close());
photoViewer.addEventListener("click", (event) => {
  if (event.target === photoViewer) photoViewer.close();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && photoViewer.open) {
    event.preventDefault();
    photoViewer.close();
  }
});
photoViewer.addEventListener("close", () => {
  photoViewerImage.removeAttribute("src");
});

// Auth tabs
document.querySelectorAll(".auth-tab").forEach((tab) => {
  tab.addEventListener("click", () => activateAuthTab(tab.dataset.authTab));
});

// Convert uploaded evidence photo to raw Base64 (without data:*;base64, prefix)
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const base64 = result.includes(",") ? result.split(",")[1] : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error("Could not read the uploaded photo."));
    reader.readAsDataURL(file);
  });
}

// Complaint submission (public, automatically linked to signed-in user after migration)
document
  .getElementById("complaintForm")
  .addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!supabaseClient) {
      toast("Supabase is not configured. See the Supabase setup instructions.");
      return;
    }

    const form = event.currentTarget;
    const submitButton = form.querySelector('button[type="submit"]');
    const gpsStatus = document.getElementById("gpsStatus");
    const phoneInput = document.getElementById("phone");
    const phoneValue = phoneInput ? phoneInput.value.trim() : "";
    if (!phoneInput || phoneInput.dataset.verifiedPhone !== phoneValue) {
      const verifyStatus = document.getElementById("phoneVerifyStatus");
      if (verifyStatus) {
        verifyStatus.textContent =
          "Please verify your mobile number with OTP before submitting.";
        verifyStatus.style.color = "var(--red)";
      }
      toast("Please verify your mobile number before submitting.");
      return;
    }

    const photo = document.getElementById("photo").files[0];

    if (!photo) {
      toast("Please upload a photo before submitting.");
      return;
    }

    if (!gpsStatus.dataset.coords) {
      gpsStatus.textContent =
        "Location access is required. Please allow location permission (or click 'Use my current location') before submitting.";
      gpsStatus.style.color = "var(--red)";
      toast("Location access is required to submit a complaint.");
      return;
    }

    gpsStatus.style.color = "";
    submitButton.disabled = true;
    submitButton.textContent = "Validating with AI...";
    let complaintSaved = false;

    try {
      const categoryValue = document.getElementById("category").value;
      const areaValue = document.getElementById("area").value.trim();
      const addressValue = document.getElementById("address").value.trim();
      const descriptionValue = document.getElementById("description").value.trim();
      const locationValue = gpsStatus.dataset.coords || "";
      const [latStr, lngStr] = locationValue.split(",").map((v) => v.trim());
      const latitude = Number(latStr);
      const longitude = Number(lngStr);

      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        throw new Error("Invalid GPS coordinates. Please recapture your location.");
      }

      // AI Validation & Duplicate Detection via Supabase Edge Function (Gemini 2.0 Flash)
      const imageBase64 = await fileToBase64(photo);
      const { data: validation, error: validationError } =
        await supabaseClient.functions.invoke("validate-complaint", {
          body: {
            title: `${categoryValue} - ${areaValue}`,
            description: descriptionValue,
            category: categoryValue,
            latitude,
            longitude,
            imageBase64,
            imageMimeType: photo.type || "image/jpeg",
          },
        });

      if (validationError) {
        throw new Error(`AI validation failed: ${validationError.message}`);
      }

      if (validation && validation.status === "rejected") {
        document.getElementById("submitResult").innerHTML = `
          <div class="ticket" style="border-left: 4px solid var(--red, #dc2626);">
            <b>Complaint rejected by AI verification</b>
            <p class="muted" style="margin: 8px 0 0;">${escapeHtml(validation.message || "Please provide a genuine civic issue and a matching photo.")}</p>
          </div>
        `;
        toast("Complaint rejected by AI validation.");
        return;
      }

      if (validation && validation.status === "merged") {
        const mergedId = escapeHtml(validation.duplicate_id || "");
        const countText = validation.report_count
          ? ` Total reports: <b>${escapeHtml(String(validation.report_count))}</b>.`
          : "";
        document.getElementById("submitResult").innerHTML = `
          <div class="ticket" style="border-left: 4px solid var(--orange, #f29a38);">
            <b>Duplicate detected — Report merged to boost priority</b>
            <p class="muted" style="margin: 8px 0;">${escapeHtml(validation.message || "A similar issue is already reported nearby.")}${countText}</p>
            ${
              mergedId
                ? `<p class="muted" style="margin: 0 0 10px;">Existing Tracking ID: <b>${mergedId}</b></p>
                   <div class="actions">
                     <button class="btn secondary" type="button" onclick="copyId('${mergedId}')">Copy complaint ID</button>
                     <button class="btn" type="button" onclick="document.getElementById('trackId').value='${mergedId}'; showPage('track'); trackComplaint();">Track existing issue</button>
                   </div>`
                : ""
            }
          </div>
        `;
        toast("Duplicate merged — priority boosted!");
        return;
      }

      submitButton.textContent = "Submitting...";

      const photoPath = photo ? await uploadComplaintPhoto(photo) : null;
      const complaint = {
        tracking_id: generateTrackingId(),
        name: document.getElementById("name").value.trim(),
        phone: document.getElementById("phone").value.trim(),
        category: categoryValue,
        area: areaValue,
        address: addressValue,
        description: descriptionValue,
        severity: document.getElementById("severity").value,
        location: locationValue,
        photo_path: photoPath,
      };

      const { data, error } = await supabaseClient.rpc(
        "submit_public_complaint",
        {
          p_tracking_id: complaint.tracking_id,
          p_name: complaint.name,
          p_phone: complaint.phone,
          p_category: complaint.category,
          p_area: complaint.area,
          p_address: complaint.address,
          p_description: complaint.description,
          p_severity: complaint.severity,
          p_location: complaint.location,
          p_photo_path: complaint.photo_path,
        },
      );
      if (error) {
        throw new Error(`Complaint submission failed: ${error.message}`);
      }

      complaintSaved = true;
      renderSubmissionSuccess({ tracking_id: data });
      form.reset();
      gpsStatus.textContent =
        "Location permission is requested only if you press this button.";
      delete gpsStatus.dataset.coords;
      await updateStats();
      toast("Complaint saved to Supabase.");
    } catch (error) {
      console.error(error);
      toast(
        complaintSaved
          ? "Complaint was submitted, but the dashboard could not refresh."
          : error.message || "Could not submit the complaint.",
      );
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = "Submit complaint";
    }
  });

// Tracking
document.getElementById("trackBtn").addEventListener("click", trackComplaint);
document.getElementById("trackId").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    trackComplaint();
  }
});

// Geolocation helper (high-accuracy GPS lock like delivery apps)
let activeGpsWatchId = null;

function captureCurrentLocation(triggerLabel) {
  const gpsStatus = document.getElementById("gpsStatus");

  if (!navigator.geolocation) {
    gpsStatus.textContent = "Geolocation is not supported by this browser.";
    return;
  }

  if (activeGpsWatchId !== null) {
    navigator.geolocation.clearWatch(activeGpsWatchId);
    activeGpsWatchId = null;
  }

  gpsStatus.style.color = "";
  gpsStatus.textContent = triggerLabel || "Locking high-accuracy GPS...";

  let bestPosition = null;
  let finalized = false;
  let timerId = null;

  const finalizeLocation = async (position) => {
    if (finalized || !position) return;
    finalized = true;
    if (timerId) clearTimeout(timerId);
    if (activeGpsWatchId !== null) {
      navigator.geolocation.clearWatch(activeGpsWatchId);
      activeGpsWatchId = null;
    }

    const lat = position.coords.latitude.toFixed(6);
    const lng = position.coords.longitude.toFixed(6);
    const accuracyMeters = Math.round(position.coords.accuracy || 0);
    const accuracyLabel = accuracyMeters ? ` (±${accuracyMeters} m)` : "";
    const mapsUrl = `https://www.google.com/maps?q=${lat},${lng}`;
    gpsStatus.dataset.coords = mapsUrl;
    gpsStatus.innerHTML = `Location locked${accuracyLabel}: <a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer">Open in Google Maps</a> (fetching full address...)`;

    try {
      const response = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`,
        { headers: { Accept: "application/json" } },
      );
      if (!response.ok) throw new Error("Geocoding failed");
      const data = await response.json();
      const fullAddress = data && data.display_name ? data.display_name : "";
      if (fullAddress) {
        const addressInput = document.getElementById("address");
        if (addressInput && !addressInput.value.trim()) {
          addressInput.value = fullAddress;
        }
        gpsStatus.innerHTML = `Location captured${accuracyLabel}: ${escapeHtml(fullAddress)} • <a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer">Open in Google Maps</a>`;
        return;
      }
    } catch (err) {
      console.warn("Reverse geocoding failed:", err);
    }

    gpsStatus.innerHTML = `Location captured automatically${accuracyLabel}: <a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer">Open in Google Maps</a>`;
  };

  timerId = setTimeout(() => {
    if (bestPosition) {
      finalizeLocation(bestPosition);
    }
  }, 8000);

  activeGpsWatchId = navigator.geolocation.watchPosition(
    (position) => {
      const acc = position.coords.accuracy || Infinity;
      if (!bestPosition || acc < (bestPosition.coords.accuracy || Infinity)) {
        bestPosition = position;
      }
      if (acc <= 25) {
        finalizeLocation(bestPosition);
      } else {
        gpsStatus.textContent = `Refining GPS location (±${Math.round(acc)} m)...`;
      }
    },
    () => {
      if (bestPosition) {
        finalizeLocation(bestPosition);
        return;
      }
      if (timerId) clearTimeout(timerId);
      if (activeGpsWatchId !== null) {
        navigator.geolocation.clearWatch(activeGpsWatchId);
        activeGpsWatchId = null;
      }
      gpsStatus.textContent =
        "Could not access location. Please allow location permission or enter the landmark manually.";
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
  );
}

document.getElementById("gpsBtn").addEventListener("click", () => {
  captureCurrentLocation("Requesting location permission...");
});

document.getElementById("photo").addEventListener("change", (event) => {
  if (event.target.files && event.target.files.length > 0) {
    captureCurrentLocation("Capturing location from where photo was taken...");
  }
});

// Mobile number OTP verification (Free In-App / Demo OTP)
const sendOtpBtn = document.getElementById("sendOtpBtn");
const verifyOtpBtn = document.getElementById("verifyOtpBtn");
const phoneInputEl = document.getElementById("phone");
const phoneOtpEl = document.getElementById("phoneOtp");
const otpVerifyRow = document.getElementById("otpVerifyRow");
const phoneVerifyStatus = document.getElementById("phoneVerifyStatus");
let activeDemoOtp = null;

function generateSixDigitOtp() {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(100000 + (buf[0] % 900000));
}

if (phoneInputEl) {
  phoneInputEl.addEventListener("input", () => {
    if (phoneInputEl.dataset.verifiedPhone !== phoneInputEl.value.trim()) {
      delete phoneInputEl.dataset.verifiedPhone;
      activeDemoOtp = null;
      if (phoneVerifyStatus) {
        phoneVerifyStatus.style.color = "";
        phoneVerifyStatus.textContent =
          "Mobile number must be verified before submitting a complaint.";
      }
    }
  });
}

if (sendOtpBtn) {
  sendOtpBtn.addEventListener("click", () => {
    const rawPhone = phoneInputEl ? phoneInputEl.value.trim() : "";
    if (!/^[6-9][0-9]{9}$/.test(rawPhone)) {
      if (phoneVerifyStatus) {
        phoneVerifyStatus.textContent =
          "Please enter a valid 10-digit Indian mobile number.";
        phoneVerifyStatus.style.color = "var(--red)";
      }
      toast("Enter a valid 10-digit mobile number.");
      return;
    }

    const code = generateSixDigitOtp();
    activeDemoOtp = {
      phone: rawPhone,
      code,
      expiresAt: Date.now() + 5 * 60 * 1000,
    };

    if (phoneOtpEl) phoneOtpEl.value = "";
    if (otpVerifyRow) otpVerifyRow.style.display = "flex";
    if (phoneVerifyStatus) {
      phoneVerifyStatus.style.color = "var(--blue, #1d4ed8)";
      phoneVerifyStatus.textContent = `Demo OTP for +91 ${rawPhone}: ${code} (valid for 5 min)`;
    }
    sendOtpBtn.textContent = "Resend OTP";
    toast(`Your Demo OTP is: ${code}`);
  });
}

if (verifyOtpBtn) {
  verifyOtpBtn.addEventListener("click", () => {
    const rawPhone = phoneInputEl ? phoneInputEl.value.trim() : "";
    const otp = phoneOtpEl ? phoneOtpEl.value.trim() : "";

    if (!activeDemoOtp || activeDemoOtp.phone !== rawPhone) {
      toast("Please click Send OTP first.");
      return;
    }
    if (Date.now() > activeDemoOtp.expiresAt) {
      activeDemoOtp = null;
      if (phoneVerifyStatus) {
        phoneVerifyStatus.style.color = "var(--red)";
        phoneVerifyStatus.textContent = "OTP expired. Please click Resend OTP.";
      }
      toast("OTP expired. Request a new one.");
      return;
    }
    if (otp !== activeDemoOtp.code) {
      if (phoneVerifyStatus) {
        phoneVerifyStatus.style.color = "var(--red)";
        phoneVerifyStatus.textContent = `Invalid OTP. Enter the 6-digit code (${activeDemoOtp.code}).`;
      }
      toast("Invalid OTP. Please try again.");
      return;
    }

    activeDemoOtp = null;
    if (phoneInputEl) phoneInputEl.dataset.verifiedPhone = rawPhone;
    if (otpVerifyRow) otpVerifyRow.style.display = "none";
    if (phoneVerifyStatus) {
      phoneVerifyStatus.style.color = "var(--green, #15803d)";
      phoneVerifyStatus.textContent = `Verified: +91 ${rawPhone}`;
    }
    sendOtpBtn.textContent = "Send OTP";
    toast("Mobile number verified!");
  });
}

// Sign in form
document
  .getElementById("signInForm")
  .addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!supabaseClient) {
      setAuthMessage(
        "Supabase is not configured. Add the project URL and publishable key to supabase-config.js.",
        true,
      );
      return;
    }

    const button = document.getElementById("signInSubmit");
    const email = document.getElementById("signInEmail").value.trim();
    const password = document.getElementById("signInPassword").value;

    button.disabled = true;
    button.textContent = "Signing in...";
    setAuthMessage("Signing in...");
    isSubmittingAuth = true;

    try {
      const { error } = await supabaseClient.auth.signInWithPassword({
        email,
        password,
      });
      if (error) {
        setAuthMessage(`Sign-in failed: ${error.message}`, true);
        return;
      }

      document.getElementById("signInPassword").value = "";
      await verifyAuthState();

      const destination =
        pendingRedirectRoute && allowedRoutes.has(pendingRedirectRoute)
          ? pendingRedirectRoute
          : "account";
      pendingRedirectRoute = null;
      setAuthMessage("");
      toast("Signed in successfully.");
      await showPage(destination, { replaceHash: true });
    } finally {
      isSubmittingAuth = false;
      button.disabled = false;
      button.textContent = "Sign in";
    }
  });

// Sign up form
document
  .getElementById("signUpForm")
  .addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!supabaseClient) {
      setAuthMessage(
        "Supabase is not configured. Add the project URL and publishable key to supabase-config.js.",
        true,
      );
      return;
    }

    const email = document.getElementById("signUpEmail").value.trim();
    const password = document.getElementById("signUpPassword").value;
    const confirm = document.getElementById("signUpPasswordConfirm").value;

    if (password !== confirm) {
      setAuthMessage("Passwords do not match.", true);
      return;
    }

    const button = document.getElementById("signUpSubmit");
    button.disabled = true;
    button.textContent = "Creating account...";
    setAuthMessage("Creating account...");
    isSubmittingAuth = true;

    try {
      const redirectTo = getSafeRedirectUrl();
      const { data, error } = await supabaseClient.auth.signUp({
        email,
        password,
        options: redirectTo ? { emailRedirectTo: redirectTo } : undefined,
      });
      if (error) {
        setAuthMessage(`Sign-up failed: ${error.message}`, true);
        return;
      }

      document.getElementById("signUpPassword").value = "";
      document.getElementById("signUpPasswordConfirm").value = "";

      if (data.session) {
        await verifyAuthState();
        const destination = pendingRedirectRoute || "account";
        pendingRedirectRoute = null;
        toast("Account created and signed in.");
        await showPage(destination, { replaceHash: true });
      } else {
        setAuthMessage(
          "Account created. Check your email to confirm your address before signing in.",
          false,
        );
      }
    } finally {
      isSubmittingAuth = false;
      button.disabled = false;
      button.textContent = "Create account";
    }
  });

// Forgot password form
document
  .getElementById("forgotPasswordForm")
  .addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!supabaseClient) {
      setAuthMessage(
        "Supabase is not configured. Add the project URL and publishable key to supabase-config.js.",
        true,
      );
      return;
    }

    const email = document.getElementById("forgotEmail").value.trim();
    const button = document.getElementById("forgotSubmit");
    button.disabled = true;
    button.textContent = "Sending...";
    setAuthMessage("Requesting password reset link...");

    try {
      const redirectTo = getSafeRedirectUrl();
      const { error } = await supabaseClient.auth.resetPasswordForEmail(
        email,
        redirectTo ? { redirectTo } : undefined,
      );
      if (error) {
        setAuthMessage(`Could not send reset email: ${error.message}`, true);
        return;
      }
      setAuthMessage(
        "If an account exists for that email, a password reset link has been sent.",
        false,
      );
    } finally {
      button.disabled = false;
      button.textContent = "Send reset link";
    }
  });

// Reset password form (active recovery session)
document
  .getElementById("resetPasswordForm")
  .addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!supabaseClient) {
      setStatusText(
        "resetPasswordMessage",
        "Supabase is not configured.",
        true,
      );
      return;
    }

    const newPassword = document.getElementById("newPassword").value;
    const confirmPassword = document.getElementById("newPasswordConfirm").value;
    if (newPassword !== confirmPassword) {
      setStatusText("resetPasswordMessage", "Passwords do not match.", true);
      return;
    }

    const button = document.getElementById("resetPasswordSubmit");
    button.disabled = true;
    button.textContent = "Updating...";
    setStatusText("resetPasswordMessage", "Updating your password...");

    try {
      const { error } = await supabaseClient.auth.updateUser({
        password: newPassword,
      });
      if (error) {
        setStatusText(
          "resetPasswordMessage",
          `Could not update password: ${error.message}`,
          true,
        );
        return;
      }

      document.getElementById("newPassword").value = "";
      document.getElementById("newPasswordConfirm").value = "";
      authState.inRecovery = false;
      await verifyAuthState();
      toast("Password updated successfully.");
      await showPage("account", { replaceHash: true });
    } finally {
      button.disabled = false;
      button.textContent = "Update password";
    }
  });

// Sign out & refresh buttons
document.getElementById("navSignOut").addEventListener("click", handleSignOut);
document
  .getElementById("accountSignOut")
  .addEventListener("click", handleSignOut);
document
  .getElementById("accountRefresh")
  .addEventListener("click", renderAccount);
document
  .getElementById("publicComplaintsRefresh")
  .addEventListener("click", renderPublicComplaints);

// Sync with browser back/forward navigation
window.addEventListener("hashchange", () => {
  if (isAuthCallbackUrl()) return;
  const route = parseRouteFromHash();
  if (route) {
    showPage(route, { skipHashUpdate: true });
  }
});

async function handleAuthEvent(event) {
  if (isHandlingAuthNav || (isSubmittingAuth && event === "SIGNED_IN")) return;
  isHandlingAuthNav = true;
  try {
    await verifyAuthState();

    if (event === "PASSWORD_RECOVERY") {
      authState.inRecovery = true;
      await showPage("reset-password", { replaceHash: true });
      setStatusText(
        "resetPasswordMessage",
        "Recovery link verified. Enter your new password below.",
      );
      return;
    }

    if (event === "SIGNED_OUT") {
      authState.inRecovery = false;
      clearProtectedData();
      if (routeConfig[currentPage]?.requiresAuth) {
        await showPage("login", { replaceHash: true, silent: true });
      }
      return;
    }

    if (event === "SIGNED_IN" && currentPage === "login") {
      const destination =
        pendingRedirectRoute && allowedRoutes.has(pendingRedirectRoute)
          ? pendingRedirectRoute
          : "account";
      pendingRedirectRoute = null;
      await showPage(destination, { replaceHash: true });
      return;
    }

    if (currentPage === "account") {
      await renderAccount();
    }
  } finally {
    isHandlingAuthNav = false;
  }
}

async function initApp() {
  const initialHashRoute = parseRouteFromHash();
  if (!supabaseClient) {
    document.getElementById("supabaseNotice").hidden = false;
    authState.initialized = true;
    updateAuthNav();
    await showPage(initialHashRoute || "home", { skipHashUpdate: true });
    updateStats();
    return;
  }

  // Defer async Supabase calls inside onAuthStateChange to avoid lock deadlocks.
  supabaseClient.auth.onAuthStateChange((event) => {
    if (event === "INITIAL_SESSION") return;
    setTimeout(() => {
      handleAuthEvent(event);
    }, 0);
  });

  await verifyAuthState();

  const startRoute = authState.inRecovery
    ? "reset-password"
    : initialHashRoute || "home";
  await showPage(startRoute, {
    skipHashUpdate: isAuthCallbackUrl(),
    replaceHash: !isAuthCallbackUrl(),
  });

  updateStats();
  setInterval(updateStats, 60000);
}

const loadingScreenStartedAt = performance.now();

function dismissLoadingScreen() {
  const loadingScreen = document.getElementById("loadingScreen");
  if (!loadingScreen) return;

  const minimumDisplayTime = 900;
  const slideDuration = 780;
  const remainingDisplayTime = Math.max(
    0,
    minimumDisplayTime - (performance.now() - loadingScreenStartedAt),
  );
  window.setTimeout(() => {
    const loadingLogo = document.getElementById("loadingLogo");
    const headerLogo = document.querySelector("header .brand-logo");
    const shouldAnimate = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    loadingScreen.classList.add("is-leaving");
    loadingScreen.setAttribute("aria-hidden", "true");
    if (!loadingLogo || !headerLogo || !shouldAnimate || typeof loadingLogo.animate !== "function") {
      window.setTimeout(() => {
        loadingScreen.hidden = true;
      }, 450);
      return;
    }

    const sourceRect = loadingLogo.getBoundingClientRect();
    const targetRect = headerLogo.getBoundingClientRect();
    const translateX =
      targetRect.left + targetRect.width / 2 - (sourceRect.left + sourceRect.width / 2);
    const translateY =
      targetRect.top + targetRect.height / 2 - (sourceRect.top + sourceRect.height / 2);
    const scaleX = targetRect.width / sourceRect.width;
    const scaleY = targetRect.height / sourceRect.height;
    const slide = loadingLogo.animate(
      [
        { transform: "translate3d(0, 0, 0) scale(1, 1)" },
        {
          transform: `translate3d(${translateX}px, ${translateY}px, 0) scale(${scaleX}, ${scaleY})`,
        },
      ],
      {
        duration: slideDuration,
        easing: "cubic-bezier(0.22, 0.72, 0.14, 1)",
        fill: "forwards",
      },
    );
    const hideLoadingScreen = () => {
      slide.removeEventListener("cancel", hideLoadingScreen);
      slide.cancel();
      loadingLogo.style.transform = "";
      loadingScreen.hidden = true;
    };
    slide.addEventListener("finish", hideLoadingScreen, { once: true });
    slide.addEventListener("cancel", hideLoadingScreen, { once: true });
  }, remainingDisplayTime);
}

initApp().finally(dismissLoadingScreen);

// Lightweight English/Hindi UI switch. Text nodes keep their original value so
// the page can switch back without replacing or losing dynamic content.
const languageTranslations = {
  "Home": "मुखपृष्ठ",
  "Report an Issue": "शिकायत दर्ज करें",
  "All Complaints": "सभी शिकायतें",
  "Track Complaint": "शिकायत ट्रैक करें",
  "🎤 Voice": "🎤 आवाज़",
  "My Account": "मेरा खाता",
  "Sign out": "साइन आउट",
  "Citizen Grievance & Resolution Portal": "नागरिक शिकायत एवं समाधान पोर्टल",
  "VikasJan Citizen Portal": "विकासजन नागरिक पोर्टल",
  "Citizen Watch · Public Works Reporting": "नागरिक निगरानी · सार्वजनिक कार्य रिपोर्टिंग",
  "Preparing the citizen portal...": "नागरिक पोर्टल तैयार हो रहा है...",
  "Your city. Your voice. Our responsibility.": "आपका शहर। आपकी आवाज़। हमारी जिम्मेदारी।",
  "Report civic issues, share their location and follow progress from submission to resolution — all in one place.":
    "नागरिक समस्याएँ दर्ज करें, स्थान साझा करें और शिकायत से समाधान तक की स्थिति एक ही जगह देखें।",
  "🎤 Bilingual Voice": "🎤 द्विभाषी आवाज़",
  "✨ AI Smart Triage": "✨ एआई स्मार्ट वर्गीकरण",
  "🔍 On-Device OCR": "🔍 डिवाइस OCR",
  "🛡️ RLS & Consent": "🛡️ आरएलएस और सहमति",
  "＋ Report a problem": "＋ समस्या दर्ज करें",
  "Track a complaint": "शिकायत ट्रैक करें",
  "🔊 Read summary": "🔊 सारांश सुनें",
  "Total complaints": "कुल शिकायतें",
  "Under review": "समीक्षा में",
  "In progress": "प्रगति में",
  "Resolved": "सुलझाई गई",
  "Report a civic issue": "नागरिक समस्या दर्ज करें",
  "Submit a complaint in a few simple steps.": "कुछ आसान चरणों में शिकायत दर्ज करें।",
  "Roads & potholes": "सड़कें और गड्ढे",
  "Damaged roads, potholes and unsafe streets": "क्षतिग्रस्त सड़कें, गड्ढे और असुरक्षित मार्ग",
  "Water & drainage": "पानी और नालियां",
  "Water supply, leakage and blocked drains": "पानी की आपूर्ति, रिसाव और जाम नालियां",
  "Sanitation & waste": "स्वच्छता और कचरा",
  "Garbage collection and cleanliness": "कचरा संग्रह और सफाई",
  "Streetlights & public assets": "स्ट्रीटलाइट और सार्वजनिक संपत्ति",
  "Broken lights and damaged public property": "टूटे लाइट और क्षतिग्रस्त सार्वजनिक संपत्ति",
  "How VikasJan works": "विकासजन कैसे काम करता है",
  "A transparent complaint journey.": "एक पारदर्शी शिकायत प्रक्रिया।",
  "1. Report": "1. दर्ज करें",
  "Describe the issue and attach evidence.": "समस्या बताएं और साक्ष्य जोड़ें।",
  "2. Locate": "2. स्थान जोड़ें",
  "Share the affected location.": "प्रभावित स्थान साझा करें।",
  "3. Assign": "3. जिम्मेदारी तय करें",
  "Route it to the responsible team.": "जिम्मेदार टीम को भेजें।",
  "4. Resolve": "4. समाधान करें",
  "Follow updates and give feedback.": "अपडेट देखें और प्रतिक्रिया दें।",
  "Location-based reporting": "स्थान-आधारित शिकायत",
  "Attach an address or GPS coordinates to help teams find the issue.":
    "टीम को समस्या खोजने में मदद के लिए पता या जीपीएस निर्देशांक जोड़ें।",
  "Status updates": "स्थिति अपडेट",
  "Follow complaint progress using a unique tracking ID.":
    "विशिष्ट ट्रैकिंग आईडी से शिकायत की स्थिति देखें।",
  "Transparent administration": "पारदर्शी प्रशासन",
  "Give officials a central view of issues and resolution trends.":
    "अधिकारियों को समस्याओं और समाधान की प्रगति का एक केंद्रीकृत दृश्य दें।",
  "Citizen services / New complaint": "नागरिक सेवाएं / नई शिकायत",
  "Report a public issue": "सार्वजनिक समस्या दर्ज करें",
  "Please provide accurate details so the concerned team can understand the issue.":
    "कृपया सही जानकारी दें ताकि संबंधित टीम समस्या समझ सके।",
  "Your name *": "आपका नाम *",
  "Mobile number *": "मोबाइल नंबर *",
  "Send OTP": "ओटीपी भेजें",
  "Verify": "सत्यापित करें",
  "Mobile number must be verified before submitting a complaint.":
    "शिकायत दर्ज करने से पहले मोबाइल नंबर सत्यापित होना आवश्यक है।",
  "Issue category *": "समस्या श्रेणी *",
  "Select category": "श्रेणी चुनें",
  "Area / locality *": "क्षेत्र / मोहल्ला *",
  "Issue location / landmark *": "समस्या का स्थान / पहचान चिन्ह *",
  "Describe the problem *": "समस्या का विवरण दें *",
  "🎤 Dictate": "🎤 बोलकर लिखें",
  "Photo / video evidence": "फोटो / वीडियो साक्ष्य",
  "Choose a photo or short video": "फोटो या छोटा वीडियो चुनें",
  "Use my location": "मेरा स्थान उपयोग करें",
  "Location": "स्थान",
  "Location not captured": "स्थान दर्ज नहीं हुआ",
  "I consent to submit this complaint, location and uploaded evidence.":
    "मैं यह शिकायत, स्थान और अपलोड साक्ष्य जमा करने की सहमति देता/देती हूँ।",
  "Submit complaint": "शिकायत जमा करें",
  "All complaints": "सभी शिकायतें",
  "Search by ID, name, category or area": "आईडी, नाम, श्रेणी या क्षेत्र से खोजें",
  "Search": "खोजें",
  "Track your complaint": "अपनी शिकायत ट्रैक करें",
  "Enter your complaint ID": "अपनी शिकायत आईडी दर्ज करें",
  "Track": "ट्रैक करें",
  "Submitted": "दर्ज की गई",
  "Sign in": "साइन इन करें",
  "Create account": "खाता बनाएं",
  "Forgot password": "पासवर्ड भूल गए",
  "Email": "ईमेल",
  "Password": "पासवर्ड",
  "Continue": "जारी रखें",
  "Name": "नाम",
  "Back": "वापस",
  "VikasJan Voice Assistant": "विकासजन आवाज़ सहायक",
  "Ready. Tap Start listening and speak a command or issue.":
    "तैयार। सुनना शुरू करें दबाएं और कमांड या समस्या बोलें।",
  "Report pothole": "गड्ढे की शिकायत",
  "Track complaint": "शिकायत ट्रैक करें",
  "Read stats": "आंकड़े सुनें",
  "Security": "सुरक्षा",
  "English (India)": "अंग्रेज़ी (भारत)",
  "हिन्दी (Hindi)": "हिन्दी",
  "Voice replies": "आवाज़ में जवाब",
  "🎤 Start listening": "🎤 सुनना शुरू करें",
  "Security & Data Privacy": "सुरक्षा और डेटा गोपनीयता",
  "Close": "बंद करें",
  "Government work update photo": "सरकारी कार्य अपडेट फोटो",
};

const reverseLanguageTranslations = Object.fromEntries(
  Object.entries(languageTranslations).map(([english, hindi]) => [hindi, english]),
);
const originalTextByNode = new WeakMap();
const originalPlaceholderByElement = new WeakMap();
let activeLanguage = localStorage.getItem("vikasJan-language") || "en";

function translateTextNode(node) {
  if (node.nodeType !== Node.TEXT_NODE) return;
  const text = node.textContent;
  if (!text || !text.trim()) return;
  if (!originalTextByNode.has(node)) originalTextByNode.set(node, text);
  const original = originalTextByNode.get(node);
  node.textContent = activeLanguage === "hi"
    ? (languageTranslations[original] || reverseLanguageTranslations[original] || original)
    : original;
}

function translateElementAttributes(element) {
  for (const attribute of ["placeholder", "aria-label", "title"]) {
    if (!element.hasAttribute(attribute)) continue;
    const key = `${attribute}:${element.getAttribute(attribute)}`;
    if (!originalPlaceholderByElement.has(element)) {
      originalPlaceholderByElement.set(element, new Map());
    }
    const originals = originalPlaceholderByElement.get(element);
    if (!originals.has(attribute)) originals.set(attribute, element.getAttribute(attribute));
    const original = originals.get(attribute);
    const translated = languageTranslations[original] || reverseLanguageTranslations[original] || original;
    element.setAttribute(attribute, activeLanguage === "hi" ? translated : original);
  }

  if (element.tagName === "OPTION" && element.value === "") {
    // The category placeholder is translated through its text node.
  }
}

function translateLanguageSwitchButton() {
  const button = document.getElementById("languageToggle");
  if (!button) return;
  const isHindi = activeLanguage === "hi";
  button.setAttribute("aria-checked", String(isHindi));
  button.querySelector(".language-option-en")?.classList.toggle("active", !isHindi);
  button.querySelector(".language-option-hi")?.classList.toggle("active", isHindi);
  button.setAttribute("aria-label", activeLanguage === "hi" ? "हिन्दी सक्रिय है। अंग्रेज़ी में बदलें" : "English active. Switch to Hindi");
  button.title = activeLanguage === "hi" ? "अंग्रेज़ी में बदलें" : "हिन्दी में बदलें";
  document.documentElement.lang = activeLanguage === "hi" ? "hi" : "en";
}

function translatePage(language) {
  activeLanguage = language === "hi" ? "hi" : "en";
  localStorage.setItem("vikasJan-language", activeLanguage);

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let node = walker.currentNode;
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      translateTextNode(node);
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      translateElementAttributes(node);
    }
    node = walker.nextNode();
  }
  translateLanguageSwitchButton();
}

function setLanguage(language) {
  translatePage(language);
  if (typeof voiceState === "object" && language === "hi") {
    const voiceSelect = document.getElementById("voiceLangSelect");
    if (voiceSelect) voiceSelect.value = "hi-IN";
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const toggle = document.getElementById("languageToggle");
  if (toggle) {
    toggle.addEventListener("click", () => {
      setLanguage(activeLanguage === "hi" ? "en" : "hi");
    });
  }
  setLanguage(activeLanguage);

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const addedNode of mutation.addedNodes) {
        if (addedNode.nodeType === Node.TEXT_NODE) {
          translateTextNode(addedNode);
        } else if (addedNode.nodeType === Node.ELEMENT_NODE) {
          const elementWalker = document.createTreeWalker(
            addedNode,
            NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
          );
          let node = elementWalker.currentNode;
          while (node) {
            if (node.nodeType === Node.TEXT_NODE) translateTextNode(node);
            else translateElementAttributes(node);
            node = elementWalker.nextNode();
          }
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
});
