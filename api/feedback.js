/*
 * "Report a problem" from the app. Saved to the Feedback tab of the sheet.
 */

export default async function handler(req, res) {

  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  try {

    const { userId, message, context } = req.body || {};

    const text = typeof message === "string" ? message.trim() : "";

    if (!text) {
      return res.status(400).json({ success: false, error: "Please describe the problem." });
    }

    const response = await fetch(process.env.GOOGLE_SHEETS_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "feedback",
        token: process.env.LUNA_SHEETS_SECRET,
        userId: typeof userId === "string" ? userId.trim().substring(0, 100) : "",
        message: text.substring(0, 2000),
        context: typeof context === "string" ? context.substring(0, 5000) : ""
      })
    });

    const data = await response.json().catch(() => ({}));

    // An older Apps Script doesn't know "feedback" and would treat it as an
    // empty log entry, which has no "error" but also no feedback saved.
    if (!response.ok || !data.success || data.rowsAdded !== undefined) {
      console.error("[luna] feedback not saved:", data.error || "old Apps Script");
      return res.status(502).json({ success: false, error: "Couldn't send that right now. Please try again later." });
    }

    console.log(`[luna] feedback from ${userId || "unknown"}: ${text.substring(0, 120)}`);

    return res.status(200).json({ success: true });

  } catch (error) {

    console.error("Feedback error:", error);

    return res.status(500).json({ success: false, error: "Couldn't send that right now. Please try again later." });

  }

}
