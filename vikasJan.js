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
                    ? `<div style="margin-top: 6px;"><a class="photo-link" href="${escapeHtml(signedUrl)}" target="_blank" rel="noopener noreferrer"><img class="complaint-thumb" src="${escapeHtml(signedUrl)}" alt="Government work update photo" loading="lazy" style="max-width: 180px; border-radius: 6px; display: block; margin-bottom: 4px;" />View update photo</a></div>`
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

// Auth tabs
document.querySelectorAll(".auth-tab").forEach((tab) => {
  tab.addEventListener("click", () => activateAuthTab(tab.dataset.authTab));
});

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
    submitButton.textContent = "Submitting...";
    let complaintSaved = false;

    try {
      const categoryValue = document.getElementById("category").value;
      const areaValue = document.getElementById("area").value.trim();
      const locationValue = gpsStatus.dataset.coords || "";

      const { data: existingData, error: existingError } =
        await supabaseClient.rpc("find_existing_complaint", {
          p_category: categoryValue,
          p_area: areaValue,
          p_location: locationValue,
        });

      if (!existingError && Array.isArray(existingData) && existingData.length > 0) {
        const existing = existingData[0];
        const existingId = escapeHtml(existing.tracking_id);
        document.getElementById("submitResult").innerHTML = `
          <div class="ticket" style="border-left: 4px solid var(--red, #dc2626);">
            <b>यह समस्या पहले से रिपोर्टेड है (Already Reported)</b>
            <p class="muted" style="margin: 8px 0;">A similar <b>${escapeHtml(existing.category)}</b> issue in <b>${escapeHtml(existing.area)}</b> has already been submitted and is currently <b>${escapeHtml(existing.status)}</b>.</p>
            <p class="muted" style="margin: 0 0 10px;">Existing Tracking ID: <b>${existingId}</b></p>
            <div class="actions">
              <button class="btn secondary" type="button" onclick="copyId('${existingId}')">Copy complaint ID</button>
              <button class="btn" type="button" onclick="document.getElementById('trackId').value='${existingId}'; showPage('track'); trackComplaint();">Track existing issue</button>
            </div>
          </div>
        `;
        toast("This issue is already reported.");
        return;
      }

      const photoPath = photo ? await uploadComplaintPhoto(photo) : null;
      const complaint = {
        tracking_id: generateTrackingId(),
        name: document.getElementById("name").value.trim(),
        phone: document.getElementById("phone").value.trim(),
        category: document.getElementById("category").value,
        area: document.getElementById("area").value.trim(),
        address: document.getElementById("address").value.trim(),
        description: document.getElementById("description").value.trim(),
        severity: document.getElementById("severity").value,
        location: gpsStatus.dataset.coords || "",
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

initApp();
