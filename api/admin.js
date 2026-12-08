import { timingSafeEqual } from "crypto";

/*
 * Admin summary for Luna's owner: who logged today, who dropped off,
 * streaks, and whether people are still logging after a week.
 *
 * Protected by ADMIN_PASSCODE, a Vercel environment variable.
 */

function passcodeMatches(given, expected) {

  const a = Buffer.from(String(given || ""));
  const b = Buffer.from(String(expected || ""));

  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);

}

function addDays(key, days) {
  const date = new Date(key + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  return Math.round((new Date(to + "T00:00:00Z") - new Date(from + "T00:00:00Z")) / 86400000);
}

function dateKey(value) {
  const match = String(value || "").match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function percent(part, whole) {
  return whole ? Math.round((part / whole) * 100) : null;
}

export function summarise(data) {

  const today = data.today;
  const names = {};

  (data.people || []).forEach(function(person) {
    if (person.userId) names[person.userId] = person.name || "";
  });

  const users = {};

  function touch(userId) {
    const id = String(userId || "").trim();
    if (!id) return null;
    users[id] = users[id] || {
      userId: id,
      name: names[id] || "",
      days: new Set(),
      foodDays: new Set(),
      entries7: 0,
      caloriesToday: 0,
      foodToday: 0,
      workoutToday: 0,
      checkinToday: 0
    };
    return users[id];
  }

  function add(rows, kind) {
    (rows || []).forEach(function(row) {
      const user = touch(row["User Id"]);
      const day = dateKey(row["Date"]);
      if (!user || !day) return;
      user.days.add(day);
      if (kind === "food") user.foodDays.add(day);
      if (daysBetween(day, today) < 7) user.entries7++;
      if (day === today) {
        if (kind === "food") {
          user.foodToday++;
          user.caloriesToday += Number(row["Calories"]) || 0;
        }
        if (kind === "workout") user.workoutToday++;
        if (kind === "wellness") user.checkinToday++;
      }
    });
  }

  add(data.foods, "food");
  add(data.workouts, "workout");
  add(data.wellness, "wellness");

  const list = Object.values(users).map(function(user) {

    const days = Array.from(user.days).sort();
    const first = days[0];
    const last = days[days.length - 1];
    const loggedToday = user.days.has(today);

    let cursor = loggedToday ? today : addDays(today, -1);
    let streak = 0;
    while (user.days.has(cursor)) {
      streak++;
      cursor = addDays(cursor, -1);
    }

    const daysSinceLast = daysBetween(last, today);
    const last7 = days.filter(day => daysBetween(day, today) < 7).length;

    let status;
    if (loggedToday) status = "today";
    else if (daysSinceLast === 1) status = "yesterday";
    else status = "inactive";

    return {
      userId: user.userId,
      name: user.name,
      firstDate: first,
      lastDate: last,
      daysSinceLast: daysSinceLast,
      daysLogged: days.length,
      daysLogged7: last7,
      streak: streak,
      loggedToday: loggedToday,
      status: status,
      today: {
        food: user.foodToday,
        calories: Math.round(user.caloriesToday),
        workouts: user.workoutToday,
        checkins: user.checkinToday
      },
      daySet: days
    };

  });

  // Still logging after a week / two weeks: of people who started at
  // least 7 (or 14) days ago, how many logged again 7+ (14+) days after
  // their first day.
  function retention(afterDays) {
    const eligible = list.filter(user => daysBetween(user.firstDate, today) >= afterDays);
    const kept = eligible.filter(user => user.daySet.some(day => daysBetween(user.firstDate, day) >= afterDays));
    return { kept: kept.length, of: eligible.length, percent: percent(kept.length, eligible.length) };
  }

  // People logging per day, last 14 days.
  const daily = [];
  for (let i = 13; i >= 0; i--) {
    const day = addDays(today, -i);
    daily.push({ date: day, people: list.filter(user => user.daySet.includes(day)).length });
  }

  const order = { today: 2, yesterday: 0, inactive: 1 };

  list.sort(function(a, b) {
    // People to nudge first: missed today but logged yesterday (streak at risk).
    return order[a.status] - order[b.status] || a.daysSinceLast - b.daysSinceLast || b.streak - a.streak;
  });

  const week1 = retention(7);
  const week2 = retention(14);

  list.forEach(user => delete user.daySet);

  return {
    today: today,
    totals: {
      people: list.length,
      loggedToday: list.filter(user => user.loggedToday).length,
      active7: list.filter(user => user.daysLogged7 > 0).length,
      newThisWeek: list.filter(user => daysBetween(user.firstDate, today) < 7).length
    },
    retention: {
      week1: week1,
      week2: week2
    },
    daily: daily,
    users: list,
    feedback: (data.feedback || []).slice(0, 50)
  };

}

export default async function handler(req, res) {

  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  res.setHeader("Cache-Control", "no-store");

  const expected = process.env.ADMIN_PASSCODE;

  if (!expected) {
    return res.status(503).json({
      success: false,
      error: "The admin passcode isn't set up yet. Add ADMIN_PASSCODE in Vercel's environment variables."
    });
  }

  const { passcode } = req.body || {};

  if (!passcodeMatches(passcode, expected)) {
    // Small delay makes guessing slower.
    await new Promise(resolve => setTimeout(resolve, 600));
    return res.status(401).json({ success: false, error: "Wrong passcode." });
  }

  try {

    const response = await fetch(process.env.GOOGLE_SHEETS_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "admin",
        token: process.env.LUNA_SHEETS_SECRET,
        days: 120
      })
    });

    const text = await response.text();

    let data;

    try {
      data = JSON.parse(text);
    } catch {
      return res.status(502).json({ success: false, error: "Google Sheets returned an invalid response." });
    }

    // An older Apps Script doesn't know the "admin" action.
    if (!response.ok || !data.success || !Array.isArray(data.foods)) {
      return res.status(502).json({
        success: false,
        error: data.error || "Couldn't load admin data. Paste the latest Apps Script and redeploy it (Deploy → Manage deployments → New version)."
      });
    }

    return res.status(200).json(Object.assign({ success: true }, summarise(data)));

  } catch (error) {

    console.error("Admin error:", error);

    return res.status(500).json({ success: false, error: error.message || "Admin request failed." });

  }

}
