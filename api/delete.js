/*
 * Deletes one food, workout or check-in entry.
 * The Apps Script only deletes the row if the User ID, date and
 * item name still match what the app saw, so nothing else is removed.
 */

export default async function handler(req, res) {

  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  try {

    const { userId, type, row, date, name } = req.body || {};

    if (!userId) {
      return res.status(400).json({ success: false, error: "User ID is required." });
    }

    if (!["food", "workout", "wellness"].includes(type)) {
      return res.status(400).json({ success: false, error: "Unknown entry type." });
    }

    const rowNumber = Number(row);

    if (!Number.isInteger(rowNumber) || rowNumber < 2) {
      return res.status(400).json({ success: false, error: "Invalid entry." });
    }

    const webhookUrl = process.env.GOOGLE_SHEETS_WEBHOOK_URL;
    const secret = process.env.LUNA_SHEETS_SECRET;

    if (!webhookUrl || !secret) {
      return res.status(500).json({ success: false, error: "Delete configuration is missing." });
    }

    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "deleteEntry",
        token: secret,
        userId: String(userId).trim(),
        type: type,
        row: rowNumber,
        date: typeof date === "string" ? date : "",
        name: typeof name === "string" ? name.substring(0, 200) : ""
      })
    });

    const text = await response.text();

    let data;

    try {
      data = JSON.parse(text);
    } catch {
      return res.status(502).json({ success: false, error: "Google Sheets returned an invalid response." });
    }

    if (!response.ok || !data.success) {
      return res.status(400).json({ success: false, error: data.error || "Could not delete that entry." });
    }

    return res.status(200).json({ success: true });

  } catch (error) {

    console.error("Delete error:", error);

    return res.status(500).json({ success: false, error: error.message || "Delete failed." });

  }

}
