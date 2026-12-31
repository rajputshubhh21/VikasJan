# Hackathon Prayas 2026 — VikasJan Evaluation Mapping & Demo Guide

Target: **>= 90 / 100** (Qualified for next round)

## 1. Evaluation Criteria Checklist (100 Marks)

| Criterion | Max | How VikasJan Addresses It |
| :--- | :---: | :--- |
| **Problem clarity** | 10 | Citizens face fragmented, slow, and opaque civic grievance reporting (potholes, water leaks, garbage, streetlights). Target users: urban/semi-urban citizens (including non-English/low-literacy users) and municipal departments. |
| **Innovation & originality** | 10 | Combines **bilingual Voice Assistant (English/Hindi)**, **on-device privacy-first OCR** (scans signs/pole IDs locally), **real-time AI Smart Triage** (auto-routes category, severity & department), and **GPS-verified photo evidence** in one lightweight portal. |
| **Technical implementation (AI, OCR)** | 25 | Working prototype with Supabase backend (`vikasJan.js` + SQL schemas), **AI Smart Triage** NLP scorer, **Tesseract.js client-side OCR** on uploaded evidence photos, OTP verification, GPS capture, and live tracking (`vikasJan-features.js`). |
| **Feasibility & scalability** | 10 | Static frontend + managed Supabase Postgres/Auth/Storage scales effortlessly with zero server maintenance. Zero paid AI API keys required for triage or OCR. |
| **Impact & usefulness** | 10 | Faster department routing, higher citizen transparency via public dashboard & tracking IDs, and improved accessibility for visually impaired or regional-language citizens via voice. |
| **Presentation & Q&A** | 5 | Clear 2-minute live demo flow and concise answers below. |
| **UI/UX design** | 10 | Clean, high-contrast, responsive portal with accessible labels (`aria-live`, `aria-label`), consistent design tokens, and one-click smart actions. |
| **Voice enablement (functional)** | 10 | Live **Web Speech API** voice input (`en-IN` & `hi-IN`) + **Text-to-Speech** output: floating Voice Assistant, inline description dictation, dashboard **Read summary**, and tracking **Read** button. |
| **Security & data privacy** | 10 | Supabase Auth, **Row Level Security (RLS)**, `escapeHtml()` XSS protection, file type/size validation, anti-spam rate limiting, **explicit Privacy Consent checkbox**, **Security & Privacy modal**, **local OCR** (images never leave device for OCR), and **no exposed secret keys**. |

## 2. Live 2-Minute Demo Script

1. **Home & Voice Output (20s):** Open `index.html`, click **🔊 Read summary** to prove live Text-to-Speech.
2. **Voice Input Navigation (25s):** Click **🎤 Voice**, select `en-IN` or `hi-IN`, say *"Report a pothole"*. Show it navigating automatically to **Report an Issue**.
3. **Dictation + AI Smart Triage (30s):** Click **🎤 Dictate** next to the description and speak *"There is a huge open manhole and dangerous pothole near the school gate"*. Point out **AI Smart Triage** detecting `Roads & potholes`, `Critical`, `Public Works Dept. (PWD)` — click **Apply suggestions**.
4. **On-Device OCR (20s):** Upload a photo containing a street sign, pole number, or printed notice. Watch **In-Browser OCR** extract the text locally and click **Use as landmark** or **Append to description**.
5. **Security & Consent (25s):** Highlight the mandatory **Privacy Consent** checkbox and click **View Security & Privacy** to show RLS, zero exposed secret keys, client-side OCR, and rate limiting.

## 3. Quick Judge Q&A

- **Why client-side AI triage & OCR?** Zero exposed API keys, zero recurring inference cost, works even with limited budgets, and keeps citizen photos private during OCR.
- **How do you prevent fake or spam reports?** Mandatory photo evidence, GPS capture, phone OTP verification, and a Postgres trigger limiting submissions to 5 per 10 minutes per user.
- **What happens if a browser doesn't support Voice Input?** Graceful fallback message notifies the user to use Chrome/Edge while keeping all form controls and Text-to-Speech functional.
