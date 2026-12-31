/* ==========================================================================
   VikasJan — Hackathon Prayas 2026 Feature Module
   - Functional Voice Enablement (Speech-to-Text + Text-to-Speech, en-IN / hi-IN)
   - AI Smart Triage (category, severity, department & confidence scoring)
   - Privacy-First In-Browser OCR (Tesseract.js on uploaded evidence photos)
   - Explicit Privacy Consent enforcement & Security Info dialog
   Zero exposed API keys. Runs safely alongside vikasJan.js.
   ========================================================================== */

(function () {
  "use strict";

  const state = {
    voiceLang: "en-IN",
    ttsEnabled: true,
    listeningTarget: null, // "assistant" | "description" | null
    recognition: null,
    ocrText: "",
    aiSuggestion: null,
  };

  /* ------------------------------------------------------------------------
     Helpers
     ------------------------------------------------------------------------ */
  function safeToast(msg) {
    if (typeof window.toast === "function") {
      window.toast(msg);
    }
  }

  function safeShowPage(pageId) {
    if (typeof window.showPage === "function") {
      window.showPage(pageId);
    }
  }

  function getEl(id) {
    return document.getElementById(id);
  }

  /* ------------------------------------------------------------------------
     1. VOICE OUTPUT (Text-to-Speech)
     ------------------------------------------------------------------------ */
  function speak(text, force) {
    if ((!state.ttsEnabled && !force) || !("speechSynthesis" in window)) return;
    if (!text) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(String(text));
      utter.lang = state.voiceLang;
      utter.rate = 1.0;
      utter.pitch = 1.0;
      const voices = window.speechSynthesis.getVoices();
      const match =
        voices.find((v) => v.lang && v.lang.toLowerCase() === state.voiceLang.toLowerCase()) ||
        voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(state.voiceLang.slice(0, 2)));
      if (match) utter.voice = match;
      window.speechSynthesis.speak(utter);
    } catch (_) {
      // Ignore synthesis errors in restricted environments
    }
  }

  function stopSpeaking() {
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {}
    }
  }

  /* ------------------------------------------------------------------------
     2. VOICE INPUT (Speech-to-Text)
     ------------------------------------------------------------------------ */
  function getSpeechRecognitionCtor() {
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }

  function updateVoiceUI() {
    const assistBtn = getEl("voiceToggleBtn");
    const fab = getEl("voiceFab");
    const dictateBtn = getEl("dictateDescBtn");
    const status = getEl("voiceStatusText");

    const isAssist = state.listeningTarget === "assistant";
    const isDesc = state.listeningTarget === "description";

    if (assistBtn) {
      assistBtn.classList.toggle("listening", isAssist);
      assistBtn.textContent = isAssist ? "⏹ Stop listening" : "🎤 Start listening";
    }
    if (fab) {
      fab.classList.toggle("listening", isAssist || isDesc);
    }
    if (dictateBtn) {
      dictateBtn.classList.toggle("listening", isDesc);
      dictateBtn.textContent = isDesc ? "⏹ Stop dictation" : "🎤 Dictate";
    }
    if (status && !state.listeningTarget) {
      status.textContent = getSpeechRecognitionCtor()
        ? "Ready. Tap Start listening and speak a command or issue."
        : "Voice input is not supported in this browser. Try Chrome or Edge.";
    }
  }

  function stopListening() {
    if (state.recognition) {
      try {
        state.recognition.stop();
      } catch (_) {}
      state.recognition = null;
    }
    state.listeningTarget = null;
    updateVoiceUI();
  }

  function handleVoiceCommand(transcript) {
    const text = transcript.trim();
    const lower = text.toLowerCase();
    const transcriptEl = getEl("voiceTranscript");
    if (transcriptEl) transcriptEl.textContent = `“${text}”`;

    // Check "all complaints" and "track" BEFORE generic "complaint" so they never open Report
    if (/(all complaint|dashboard|public|सभी शिकायत)/i.test(lower)) {
      safeShowPage("complaints");
      const msg = "Showing all complaints reported by citizens.";
      setVoiceStatus(msg);
      speak(msg, true);
      return;
    }

    if (/(track|status|id|ट्रैक|स्थिति)/i.test(lower)) {
      safeShowPage("track");
      const msg = "Opening Track Complaint. Please enter your tracking ID.";
      setVoiceStatus(msg);
      speak(msg, true);
      return;
    }

    // Hindi & English navigation commands
    if (/(report|complaint|issue|shikayat|रिपोर्ट|शिकायत|problem)/i.test(lower)) {
      safeShowPage("report");
      const msg = "Opening the Report an Issue form.";
      setVoiceStatus(msg);
      speak(msg, true);
      if (text.split(/\s+/).length >= 4) {
        const desc = getEl("description");
        if (desc && !desc.value.trim()) {
          desc.value = text;
          desc.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
      return;
    }

    if (/(home|start|main|होम)/i.test(lower)) {
      safeShowPage("home");
      const msg = "Returning to the VikasJan home dashboard.";
      setVoiceStatus(msg);
      speak(msg);
      return;
    }

    if (/(account|profile|login|sign in|खाता)/i.test(lower)) {
      safeShowPage("account");
      const msg = "Opening your account.";
      setVoiceStatus(msg);
      speak(msg);
      return;
    }

    if (/(stat|count|total|summary|read|आंकड़े)/i.test(lower)) {
      readDashboardStats();
      return;
    }

    if (/(security|privacy|consent|सुरक्षा)/i.test(lower)) {
      openSecurityModal();
      const msg = "Opening Security and Data Privacy details.";
      setVoiceStatus(msg);
      speak(msg);
      return;
    }

    // Default: treat spoken sentence as complaint description & jump to form
    const msg = "Captured your voice note. Opening Report an Issue so you can review and submit.";
    setVoiceStatus(msg);
    speak(msg);
    safeShowPage("report");
    const desc = getEl("description");
    if (desc) {
      desc.value = desc.value.trim() ? `${desc.value.trim()} ${text}` : text;
      desc.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  function setVoiceStatus(text) {
    const status = getEl("voiceStatusText");
    if (status) status.textContent = text;
  }

  function startListening(target) {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      const msg = "Speech recognition is not supported in this browser. Please use Chrome or Edge.";
      setVoiceStatus(msg);
      safeToast(msg);
      speak(msg, true);
      return;
    }

    if (state.listeningTarget === target) {
      stopListening();
      return;
    }

    stopListening();
    stopSpeaking();

    const recognition = new Ctor();
    recognition.lang = state.voiceLang;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.continuous = target === "description";

    state.recognition = recognition;
    state.listeningTarget = target;
    updateVoiceUI();

    let finalText = "";
    let lastTranscript = "";
    const descEl = getEl("description");
    const baseDesc = descEl ? descEl.value.trim() : "";

    if (window.location.protocol === "file:") {
      setVoiceStatus("Tip: For mic access in Chrome/Edge, open via http://localhost (e.g. Live Server) instead of file://.");
    } else if (target === "assistant") {
      setVoiceStatus("Listening... try saying “Report a pothole”, “Track complaint”, or “Read stats”.");
    } else {
      setVoiceStatus("Dictating into problem description...");
    }

    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const piece = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalText += `${piece} `;
        } else {
          interim += piece;
        }
      }
      const combined = (finalText + interim).trim();
      if (combined) lastTranscript = combined;
      const transcriptEl = getEl("voiceTranscript");
      if (transcriptEl && combined) transcriptEl.textContent = `“${combined}”`;

      if (target === "description" && descEl && combined) {
        descEl.value = baseDesc ? `${baseDesc} ${combined}` : combined;
        descEl.dispatchEvent(new Event("input", { bubbles: true }));
      }
    };

    recognition.onerror = (event) => {
      const code = event.error || "unknown";
      const friendly = {
        "not-allowed": "Microphone permission denied. Allow mic access in browser settings (and use http://localhost).",
        "no-speech": "No speech detected. Speak clearly and try again.",
        "network": "Speech service unreachable. Check internet or use the Quick Command chips below.",
        "audio-capture": "No microphone found on this device.",
      };
      setVoiceStatus(friendly[code] || `Voice error: ${code}. Use the Quick Command chips below.`);
      state.listeningTarget = null;
      state.recognition = null;
      updateVoiceUI();
    };

    recognition.onend = () => {
      const completedTarget = state.listeningTarget;
      const spoken = (finalText || lastTranscript).trim();
      state.listeningTarget = null;
      state.recognition = null;
      updateVoiceUI();

      if (completedTarget === "assistant" && spoken) {
        handleVoiceCommand(spoken);
      } else if (completedTarget === "description" && spoken) {
        safeToast("Voice dictation added to description.");
      }
    };

    try {
      recognition.start();
    } catch (_) {
      state.listeningTarget = null;
      state.recognition = null;
      updateVoiceUI();
    }
  }

  function readDashboardStats() {
    const total = getEl("totalCount")?.textContent || "0";
    const pending = getEl("pendingCount")?.textContent || "0";
    const progress = getEl("progressCount")?.textContent || "0";
    const resolved = getEl("resolvedCount")?.textContent || "0";
    const msg = `VikasJan summary: ${total} total complaints. ${pending} under review, ${progress} in progress, and ${resolved} resolved.`;
    setVoiceStatus(msg);
    speak(msg, true);
    safeToast("Reading dashboard summary aloud.");
  }

  function readTrackResult() {
    const container = getEl("trackResult");
    if (!container || !container.textContent.trim()) {
      const msg = "No tracking result yet. Enter a complaint ID first.";
      safeToast(msg);
      speak(msg, true);
      return;
    }
    const text = container.innerText.replace(/\s+/g, " ").trim().slice(0, 450);
    speak(text, true);
    safeToast("Reading complaint status aloud.");
  }

  /* ------------------------------------------------------------------------
     3. AI SMART TRIAGE (Client-side NLP Classifier — No API Keys Exposed)
     ------------------------------------------------------------------------ */
  const CATEGORY_RULES = [
    {
      category: "Roads & potholes",
      dept: "Public Works Dept. (PWD)",
      keywords: [
        "pothole", "road", "street", "asphalt", "crack", "speed breaker",
        "footpath", "pavement", "manhole", "bridge", "highway", "sadak", "gadda"
      ],
    },
    {
      category: "Water supply",
      dept: "Municipal Water Board",
      keywords: [
        "water", "pipe", "leak", "leakage", "tap", "supply", "tanker",
        "contaminated", "dirty water", "no water", "paani", "pipeline"
      ],
    },
    {
      category: "Drainage & sewage",
      dept: "Drainage & Sewerage Division",
      keywords: [
        "drain", "sewer", "sewage", "clog", "blocked", "overflow",
        "gutter", "flood", "waterlog", "waterlogging", "nala", "stagnant"
      ],
    },
    {
      category: "Garbage & sanitation",
      dept: "Sanitation & Waste Management",
      keywords: [
        "garbage", "trash", "waste", "dump", "litter", "dustbin",
        "smell", "dirty", "sanitation", "dead animal", "kachra", "cleaning"
      ],
    },
    {
      category: "Streetlights",
      dept: "Electrical & Lighting Dept.",
      keywords: [
        "light", "streetlight", "lamp", "dark", "pole", "bulb",
        "wire", "electric", "spark", "power", "batti", "electricity"
      ],
    },
    {
      category: "Public property",
      dept: "Civic Assets & Maintenance",
      keywords: [
        "park", "bench", "bus stop", "wall", "fence", "sign",
        "signal", "building", "graffiti", "broken", "vandalism", "toilet"
      ],
    },
  ];

  const CRITICAL_WORDS = [
    "danger", "accident", "injury", "collapse", "electrocute", "spark",
    "open manhole", "flood", "emergency", "life", "fire", "hospital", "school"
  ];
  const URGENT_WORDS = [
    "overflow", "blocked", "leak", "no water", "dark", "broken",
    "days", "week", "smell", "urgent", "severe", "huge", "deep"
  ];

  function analyzeIssueText(rawText) {
    const text = (rawText || "").toLowerCase().trim();
    if (text.length < 8) return null;

    let best = null;
    let bestScore = 0;

    for (const rule of CATEGORY_RULES) {
      let hits = 0;
      const matched = [];
      for (const kw of rule.keywords) {
        if (text.includes(kw)) {
          hits += kw.includes(" ") ? 2 : 1;
          matched.push(kw);
        }
      }
      if (hits > bestScore) {
        bestScore = hits;
        best = { category: rule.category, dept: rule.dept, matched };
      }
    }

    if (!best) {
      return {
        category: "Other",
        dept: "General Grievance Cell",
        severity: "Normal",
        confidence: 45,
        reason: "No strong category keyword match yet; add a few more details.",
      };
    }

    let severity = "Normal";
    if (CRITICAL_WORDS.some((w) => text.includes(w))) {
      severity = "Critical";
    } else if (URGENT_WORDS.some((w) => text.includes(w))) {
      severity = "Urgent";
    }

    const confidence = Math.min(96, 62 + bestScore * 9);
    return {
      category: best.category,
      dept: best.dept,
      severity,
      confidence,
      reason: `Matched: ${best.matched.slice(0, 4).join(", ")}`,
    };
  }

  function renderAiTriage() {
    const box = getEl("aiTriageBox");
    const content = getEl("aiTriageContent");
    const applyBtn = getEl("applyAiBtn");
    if (!box || !content) return;

    const combined = [getEl("description")?.value || "", state.ocrText].filter(Boolean).join(" ");
    const result = analyzeIssueText(combined);
    state.aiSuggestion = result;

    if (!result) {
      box.hidden = true;
      return;
    }

    box.hidden = false;
    const sevClass = result.severity === "Critical" ? "sev-critical" : result.severity === "Urgent" ? "sev-urgent" : "sev-normal";
    content.innerHTML =
      `<div><strong>Suggested category:</strong> ${escapeText(result.category)}</div>` +
      `<div><strong>Department:</strong> ${escapeText(result.dept)}</div>` +
      `<div><strong>Priority:</strong> <span class="ai-sev ${sevClass}">${escapeText(result.severity)}</span> &nbsp;•&nbsp; <strong>Confidence:</strong> ${result.confidence}%</div>` +
      `<small class="hint">${escapeText(result.reason)}</small>`;
    if (applyBtn) applyBtn.hidden = false;
  }

  function applyAiSuggestions() {
    if (!state.aiSuggestion) return;
    const cat = getEl("category");
    const sev = getEl("severity");
    if (cat) {
      for (const opt of cat.options) {
        if (opt.text.trim() === state.aiSuggestion.category) {
          cat.value = opt.value || opt.text;
          break;
        }
      }
    }
    if (sev) sev.value = state.aiSuggestion.severity;
    safeToast(`AI triage applied: ${state.aiSuggestion.category} (${state.aiSuggestion.severity})`);
    speak(`Applied ${state.aiSuggestion.category} with ${state.aiSuggestion.severity} priority.`);
  }

  function escapeText(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[ch]));
  }

  /* ------------------------------------------------------------------------
     4. PRIVACY-FIRST IN-BROWSER OCR (Tesseract.js)
     ------------------------------------------------------------------------ */
  let tesseractLoadPromise = null;

  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (tesseractLoadPromise) return tesseractLoadPromise;
    tesseractLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
      script.async = true;
      script.onload = () => resolve(window.Tesseract);
      script.onerror = () => reject(new Error("OCR library could not be loaded (offline?)."));
      document.head.appendChild(script);
    });
    return tesseractLoadPromise;
  }

  async function runPhotoOcr(file) {
    const panel = getEl("ocrResultBox");
    const status = getEl("ocrStatus");
    const textEl = getEl("ocrExtractedText");
    const actions = getEl("ocrActions");
    if (!panel || !status || !textEl) return;

    panel.hidden = false;
    textEl.value = "";
    if (actions) actions.hidden = true;
    status.textContent = "Scanning photo on-device with OCR (private, no external upload)...";

    try {
      const Tesseract = await loadTesseract();
      const result = await Tesseract.recognize(file, "eng", {
        logger: (m) => {
          if (m.status === "recognizing text" && typeof m.progress === "number") {
            status.textContent = `Reading text from photo... ${Math.round(m.progress * 100)}%`;
          }
        },
      });
      const cleaned = (result?.data?.text || "").replace(/\s+\n/g, "\n").trim();
      state.ocrText = cleaned;

      if (!cleaned) {
        status.textContent = "OCR complete: no clear printed text detected in this photo.";
        return;
      }

      status.textContent = "OCR complete! Text extracted privately in your browser.";
      textEl.value = cleaned;
      if (actions) actions.hidden = false;
      renderAiTriage();
      safeToast("OCR extracted text from the uploaded photo.");
    } catch (err) {
      status.textContent = `OCR unavailable: ${err.message || "Please describe the issue manually."}`;
    }
  }

  /* ------------------------------------------------------------------------
     5. SECURITY & PRIVACY MODAL + CONSENT ENFORCEMENT
     ------------------------------------------------------------------------ */
  function openSecurityModal() {
    const dialog = getEl("securityDialog");
    if (dialog && typeof dialog.showModal === "function") {
      dialog.showModal();
    }
  }

  function closeSecurityModal() {
    const dialog = getEl("securityDialog");
    if (dialog && dialog.open) {
      dialog.close();
    }
  }

  /* ------------------------------------------------------------------------
     6. INITIALIZATION
     ------------------------------------------------------------------------ */
  function initFeatures() {
    // Voice FAB & Drawer
    const fab = getEl("voiceFab");
    const drawer = getEl("voiceDrawer");
    const closeDrawer = getEl("voiceDrawerClose");
    const navVoice = getEl("navVoiceBtn");

    function toggleDrawer() {
      if (!drawer) return;
      drawer.hidden = !drawer.hidden;
    }

    if (fab) fab.addEventListener("click", toggleDrawer);
    if (navVoice) navVoice.addEventListener("click", toggleDrawer);
    if (closeDrawer) closeDrawer.addEventListener("click", () => {
      if (drawer) drawer.hidden = true;
      stopListening();
    });

    const toggleBtn = getEl("voiceToggleBtn");
    if (toggleBtn) toggleBtn.addEventListener("click", () => startListening("assistant"));

    document.querySelectorAll("[data-voice-cmd]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const cmd = chip.getAttribute("data-voice-cmd");
        if (cmd) handleVoiceCommand(cmd);
      });
    });

    const langSelect = getEl("voiceLangSelect");
    if (langSelect) {
      langSelect.addEventListener("change", () => {
        state.voiceLang = langSelect.value;
        safeToast(`Voice language set to ${state.voiceLang === "hi-IN" ? "Hindi" : "English (India)"}`);
      });
    }

    const ttsToggle = getEl("voiceTtsToggle");
    if (ttsToggle) {
      ttsToggle.addEventListener("change", () => {
        state.ttsEnabled = ttsToggle.checked;
        if (!state.ttsEnabled) stopSpeaking();
      });
    }

    const readStatsBtn = getEl("readStatsBtn");
    if (readStatsBtn) readStatsBtn.addEventListener("click", readDashboardStats);

    const readTrackBtn = getEl("readTrackBtn");
    if (readTrackBtn) readTrackBtn.addEventListener("click", readTrackResult);

    const dictateBtn = getEl("dictateDescBtn");
    if (dictateBtn) dictateBtn.addEventListener("click", () => startListening("description"));

    // AI Smart Triage
    const desc = getEl("description");
    if (desc) {
      let debounceTimer = null;
      desc.addEventListener("input", () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(renderAiTriage, 180);
      });
    }

    const applyAiBtn = getEl("applyAiBtn");
    if (applyAiBtn) applyAiBtn.addEventListener("click", applyAiSuggestions);

    // OCR on Photo Upload
    const photoInput = getEl("photo");
    if (photoInput) {
      photoInput.addEventListener("change", () => {
        const file = photoInput.files && photoInput.files[0];
        if (!file) {
          state.ocrText = "";
          const panel = getEl("ocrResultBox");
          if (panel) panel.hidden = true;
          return;
        }
        runPhotoOcr(file);
      });
    }

    const ocrAppendBtn = getEl("ocrAppendBtn");
    if (ocrAppendBtn) {
      ocrAppendBtn.addEventListener("click", () => {
        const ocrVal = getEl("ocrExtractedText")?.value.trim();
        if (!ocrVal || !desc) return;
        desc.value = desc.value.trim() ? `${desc.value.trim()}\n[OCR]: ${ocrVal}` : `[OCR]: ${ocrVal}`;
        desc.dispatchEvent(new Event("input", { bubbles: true }));
        safeToast("OCR text appended to description.");
      });
    }

    const ocrUseAddressBtn = getEl("ocrUseAddressBtn");
    if (ocrUseAddressBtn) {
      ocrUseAddressBtn.addEventListener("click", () => {
        const ocrVal = getEl("ocrExtractedText")?.value.trim();
        const addr = getEl("address");
        if (!ocrVal || !addr) return;
        addr.value = ocrVal.split(/\n/)[0].slice(0, 120);
        safeToast("OCR text copied to location / landmark.");
      });
    }

    // Security & Privacy dialog
    const openSecBtn = getEl("openSecurityBtn");
    const footerSecBtn = getEl("footerSecurityLink");
    const closeSecBtn = getEl("securityDialogClose");
    if (openSecBtn) openSecBtn.addEventListener("click", openSecurityModal);
    if (footerSecBtn) footerSecBtn.addEventListener("click", openSecurityModal);
    if (closeSecBtn) closeSecBtn.addEventListener("click", closeSecurityModal);

    // Enforce explicit Data Privacy Consent before form submit
    const form = getEl("complaintForm");
    if (form) {
      form.addEventListener(
        "submit",
        (event) => {
          const consent = getEl("privacyConsent");
          if (consent && !consent.checked) {
            event.preventDefault();
            event.stopImmediatePropagation();
            const msg = "Please accept the data privacy consent before submitting.";
            safeToast(msg);
            speak(msg, true);
            consent.focus();
          }
        },
        true
      );
      form.addEventListener("reset", () => {
        state.ocrText = "";
        state.aiSuggestion = null;
        const ocrBox = getEl("ocrResultBox");
        const aiBox = getEl("aiTriageBox");
        if (ocrBox) ocrBox.hidden = true;
        if (aiBox) aiBox.hidden = true;
      });
    }

    updateVoiceUI();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initFeatures);
  } else {
    initFeatures();
  }
})();
