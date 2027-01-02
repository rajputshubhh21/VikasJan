// Supabase Edge Function: validate-complaint
// Deploy with:
//   supabase secrets set GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
//   supabase functions deploy validate-complaint

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface ValidateRequest {
  title?: string;
  description: string;
  category: string;
  latitude: number;
  longitude: number;
  imageBase64: string;
  imageMimeType: string;
}

interface GeminiVerdict {
  is_valid: boolean;
  rejection_reason: string | null;
  is_duplicate: boolean;
  duplicate_id: string | null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const body = (await req.json()) as ValidateRequest;
    const {
      title = "",
      description,
      category,
      latitude,
      longitude,
      imageBase64,
      imageMimeType,
    } = body;

    if (
      !description ||
      !category ||
      typeof latitude !== "number" ||
      typeof longitude !== "number" ||
      !imageBase64 ||
      !imageMimeType
    ) {
      return new Response(
        JSON.stringify({
          status: "rejected",
          message:
            "Missing required fields (description, category, GPS coordinates, or image).",
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const geminiApiKey = Deno.env.get("GEMINI_API_KEY");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!geminiApiKey || !supabaseUrl || !serviceRoleKey) {
      throw new Error(
        "Missing GEMINI_API_KEY, SUPABASE_URL, or SUPABASE_SERVICE_ROLE_KEY secret.",
      );
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey);

    // 1. Fetch nearby open/pending complaints within 100 meters via Haversine RPC
    const { data: nearbyComplaints, error: nearbyError } = await supabase.rpc(
      "get_nearby_complaints",
      {
        target_lat: latitude,
        target_lng: longitude,
        radius_meters: 100,
      },
    );

    if (nearbyError) {
      throw new Error(`Failed to fetch nearby complaints: ${nearbyError.message}`);
    }

    const nearbyList = Array.isArray(nearbyComplaints) ? nearbyComplaints : [];
    const nearbySummary = nearbyList.length
      ? nearbyList
          .map(
            (c: Record<string, unknown>) =>
              `- id: "${c.id}" | tracking_id: "${c.tracking_id}" | category: "${c.category}" | distance_m: ${c.distance_meters} | description: "${c.description}"`,
          )
          .join("\n")
      : "None";

    // 2. Ask Gemini 2.0 Flash for strict JSON validation & duplicate detection
    const prompt = `You are a civic-tech grievance validation AI for VikasJan (India).
Analyze the NEW citizen complaint and its uploaded evidence photo carefully.

NEW COMPLAINT:
- Title: ${title || category}
- Category: ${category}
- Description: ${description}
- Coordinates: (${latitude}, ${longitude})

NEARBY OPEN COMPLAINTS (within 100m):
${nearbySummary}

CHECK ALL 3 RULES:
(a) Genuine civic issue: The text describes a real public/civic issue (not spam, abuse, gibberish, test text, or irrelevant content).
(b) Photo matches issue: The uploaded image plausibly shows the reported civic issue (not a selfie, meme, blank screen, screenshot, or unrelated image).
(c) Duplicate check: Check if this describes the SAME core civic issue in the same area as one of the NEARBY OPEN COMPLAINTS above (even if worded differently). If yes, set is_duplicate=true and duplicate_id to the matching complaint's exact "id" UUID.

Return ONLY a strict JSON object with no markdown or extra text:
{
  "is_valid": boolean,
  "rejection_reason": string | null,
  "is_duplicate": boolean,
  "duplicate_id": string | null
}`;

    const geminiResp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${geminiApiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                {
                  inline_data: {
                    mime_type: imageMimeType,
                    data: imageBase64,
                  },
                },
              ],
            },
          ],
          generationConfig: {
            response_mime_type: "application/json",
            temperature: 0.1,
          },
        }),
      },
    );

    if (!geminiResp.ok) {
      const errText = await geminiResp.text();
      throw new Error(`Gemini API error (${geminiResp.status}): ${errText}`);
    }

    const geminiJson = await geminiResp.json();
    const rawText: string =
      geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text || "";

    let verdict: GeminiVerdict;
    try {
      verdict = JSON.parse(rawText) as GeminiVerdict;
    } catch {
      throw new Error(`Gemini returned non-JSON output: ${rawText}`);
    }

    // 3. Handle rejected complaint
    if (!verdict.is_valid) {
      return new Response(
        JSON.stringify({
          status: "rejected",
          message:
            verdict.rejection_reason ||
            "Complaint could not be verified as a genuine civic issue matching the uploaded photo.",
        }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // 4. Handle duplicate -> merge & increment report_count
    if (verdict.is_duplicate && verdict.duplicate_id) {
      const matched = nearbyList.find(
        (c: Record<string, unknown>) => String(c.id) === String(verdict.duplicate_id),
      );

      if (matched) {
        const { data: incData, error: incError } = await supabase.rpc(
          "increment_complaint_report",
          { complaint_id: verdict.duplicate_id },
        );

        if (incError) {
          throw new Error(`Failed to increment report_count: ${incError.message}`);
        }

        const updatedRow = Array.isArray(incData) ? incData[0] : incData;
        return new Response(
          JSON.stringify({
            status: "merged",
            duplicate_id: updatedRow?.tracking_id || matched.tracking_id || verdict.duplicate_id,
            report_count: updatedRow?.report_count ?? null,
            message:
              "A similar issue is already reported nearby. Your report has been merged to boost its priority.",
          }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
    }

    // 5. Accepted
    return new Response(
      JSON.stringify({
        status: "accepted",
        message: "Complaint verified by AI and ready to submit.",
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (error) {
    console.error("validate-complaint error:", error);
    return new Response(
      JSON.stringify({
        status: "error",
        message: error instanceof Error ? error.message : "Validation failed.",
      }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
