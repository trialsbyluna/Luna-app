const GEMINI_MODEL = "gemini-3.8-flash";
const GEMINI_FALLBACK_MODEL = "gemini-3.5-flash-lite";

/*
 * Luna's weekly insights.
 *
 * The numbers (averages, days on target, streak, best day) are
 * calculated here in code, so they are always correct. Gemini only
 * writes the words around them: a headline, one win, one thing to
 * watch, and one specific thing to try tomorrow.
 */


// ---------------------------------------------
// DATES (India time, plain yyyy-mm-dd strings)
// ---------------------------------------------

function todayIST() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function addDays(key, days) {
  const date = new Date(key + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function lastNDays(endKey, count) {
  const days = [];
  for (let i = count - 1; i >= 0; i--) {
    days.push(addDays(endKey, -i));
  }
  return days;
}

function getDateKey(value) {

  if (!value) return null;

  const match = String(value).trim().match(/^(\d{4}-\d{2}-\d{2})/);

  if (match) return match[1];

  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

}


// ---------------------------------------------
// NUMBERS
// ---------------------------------------------

function toNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(String(value).replace(/,/g, "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(number) ? number : null;
}

// For wellness, 0 means "not mentioned" (older rows saved blanks as 0).
function wellnessNumber(value) {
  const number = toNumber(value);
  return number === null || number === 0 ? null : number;
}

function round(value, digits = 0) {
  if (value === null || value === undefined) return null;
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

function average(values) {
  const list = values.filter(value => value !== null && value !== undefined);
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
}


// ---------------------------------------------
// DAILY TOTALS
// ---------------------------------------------

function groupByDate(rows) {
  const groups = {};
  (rows || []).forEach(function(row) {
    const key = getDateKey(row && (row.Date || row.date));
    if (!key) return;
    (groups[key] = groups[key] || []).push(row);
  });
  return groups;
}

function foodName(row) {
  return String(row["Food Item"] || row["Food"] || row["Item"] || row.food_item || "").trim();
}

function buildDays(foods, workouts, wellness) {

  const foodByDate = groupByDate(foods);
  const workoutByDate = groupByDate(workouts);
  const wellnessByDate = groupByDate(wellness);

  const keys = new Set([
    ...Object.keys(foodByDate),
    ...Object.keys(workoutByDate),
    ...Object.keys(wellnessByDate)
  ]);

  const days = {};

  keys.forEach(function(key) {

    const dayFoods = foodByDate[key] || [];
    const dayWorkouts = workoutByDate[key] || [];
    const dayWellness = wellnessByDate[key] || [];

    const day = {
      date: key,
      hasFood: dayFoods.length > 0,
      calories: null,
      protein: null,
      foods: dayFoods.map(foodName).filter(Boolean),
      workoutSets: dayWorkouts.length,
      workoutMinutes: 0,
      workoutCalories: 0,
      exercises: [],
      sleep: null,
      water: null,
      steps: null,
      weight: null,
      mood: null,
      energy: null
    };

    if (dayFoods.length) {
      day.calories = dayFoods.reduce((sum, row) => sum + (toNumber(row.Calories) || 0), 0);
      day.protein = dayFoods.reduce((sum, row) => sum + (toNumber(row.Protein) || 0), 0);
    }

    dayWorkouts.forEach(function(row) {
      day.workoutMinutes += toNumber(row["Duration Mins"]) || 0;
      day.workoutCalories += toNumber(row["Estimated Workout Calories"]) || 0;
      const exercise = String(row.Exercise || "").trim();
      if (exercise && !day.exercises.includes(exercise)) day.exercises.push(exercise);
    });

    // Same merge rules as the app: latest value wins, water adds up,
    // steps takes the highest number logged that day.
    dayWellness.forEach(function(row) {
      ["Sleep", "Weight", "Mood", "Energy"].forEach(function(field) {
        const value = wellnessNumber(row[field]);
        if (value !== null) day[field.toLowerCase()] = value;
      });
      const water = wellnessNumber(row.Water);
      if (water !== null) day.water = (day.water || 0) + water;
      const steps = wellnessNumber(row.Steps);
      if (steps !== null) day.steps = Math.max(day.steps || 0, steps);
    });

    days[key] = day;

  });

  return days;

}


// ---------------------------------------------
// WEEKLY STATS
// ---------------------------------------------

function calculateStreak(days, today) {

  let cursor = days[today] ? today : addDays(today, -1);
  let streak = 0;

  while (days[cursor]) {
    streak++;
    cursor = addDays(cursor, -1);
  }

  return { current: streak, loggedToday: Boolean(days[today]) };

}

function getTargets(profile) {

  if (!profile) {
    return { calories: null, protein: null, steps: 8000, goalWeight: null, goal: "" };
  }

  // The sheet and app don't show calorie targets to under-18s,
  // so insights don't use one either.
  const calories = profile.isAdult === false ? null : toNumber(profile.calorieTarget);

  return {
    calories: calories,
    protein: toNumber(profile.proteinTarget),
    steps: toNumber(profile.stepsGoal) || 8000,
    goalWeight: toNumber(profile.goalWeight),
    goal: String(profile.goal || "")
  };

}

function weekSummary(days, keys, targets) {

  const week = keys.map(key => days[key]).filter(Boolean);
  const foodDays = week.filter(day => day.hasFood);

  const summary = {
    daysLogged: week.length,
    foodDays: foodDays.length,
    avgCalories: round(average(foodDays.map(day => day.calories))),
    avgProtein: round(average(foodDays.map(day => day.protein))),
    avgSteps: round(average(week.map(day => day.steps))),
    avgSleep: round(average(week.map(day => day.sleep)), 1),
    avgWater: round(average(week.map(day => day.water)), 1),
    workoutDays: week.filter(day => day.workoutSets > 0).length,
    calorieDaysOnTarget: null,
    proteinDaysHit: null,
    stepDaysHit: null
  };

  // "On target" = within 85–105% of the daily calorie target.
  if (targets.calories) {
    summary.calorieDaysOnTarget = foodDays.filter(day =>
      day.calories >= targets.calories * 0.85 &&
      day.calories <= targets.calories * 1.05
    ).length;
  }

  // Protein counts as hit at 90% of target or more.
  if (targets.protein) {
    summary.proteinDaysHit = foodDays.filter(day => day.protein >= targets.protein * 0.9).length;
  }

  if (targets.steps) {
    summary.stepDaysHit = week.filter(day => day.steps !== null && day.steps >= targets.steps).length;
  }

  return summary;

}

function findBestDay(days, keys, targets) {

  const foodDays = keys.map(key => days[key]).filter(day => day && day.hasFood);

  if (!foodDays.length) return null;

  function score(day) {
    let points = 0;
    if (targets.calories) points -= Math.abs(day.calories - targets.calories) / targets.calories;
    if (targets.protein) points += Math.min(day.protein / targets.protein, 1);
    if (targets.steps && day.steps) points += Math.min(day.steps / targets.steps, 1) * 0.5;
    return points;
  }

  const best = foodDays.slice().sort((a, b) => score(b) - score(a))[0];

  return { date: best.date, calories: round(best.calories), protein: round(best.protein), steps: best.steps };

}

function topFoods(days, keys, count) {

  const counts = {};

  keys.forEach(function(key) {
    (days[key] ? days[key].foods : []).forEach(function(name) {
      const label = name.toLowerCase();
      counts[label] = (counts[label] || 0) + 1;
    });
  });

  return Object.keys(counts)
    .sort((a, b) => counts[b] - counts[a])
    .slice(0, count);

}

function weightChange(days, today) {

  const entries = lastNDays(today, 28)
    .map(key => days[key])
    .filter(day => day && day.weight);

  if (entries.length < 2) return null;

  const first = entries[0];
  const last = entries[entries.length - 1];

  return {
    from: first.weight,
    to: last.weight,
    change: round(last.weight - first.weight, 1),
    fromDate: first.date,
    toDate: last.date
  };

}

function direction(current, previous) {
  if (current === null || previous === null || previous === 0) return null;
  const change = (current - previous) / previous;
  if (Math.abs(change) < 0.05) return "same";
  return change > 0 ? "up" : "down";
}

function calculateInsightsData(dashboard) {

  const today = todayIST();
  const thisWeek = lastNDays(today, 7);
  const lastWeek = lastNDays(addDays(today, -7), 7);

  const days = buildDays(dashboard.foods, dashboard.workouts, dashboard.wellness);
  const targets = getTargets(dashboard.profile);

  const week = weekSummary(days, thisWeek, targets);
  const previous = weekSummary(days, lastWeek, targets);

  return {
    today: today,
    period: { from: thisWeek[0], to: today },
    targets: targets,
    week: week,
    previousWeek: previous,
    trends: {
      calories: direction(week.avgCalories, previous.avgCalories),
      protein: direction(week.avgProtein, previous.avgProtein),
      steps: direction(week.avgSteps, previous.avgSteps),
      sleep: direction(week.avgSleep, previous.avgSleep)
    },
    streak: calculateStreak(days, today),
    bestDay: findBestDay(days, thisWeek, targets),
    topFoods: topFoods(days, thisWeek, 8),
    weight: weightChange(days, today),
    isAdult: dashboard.profile ? dashboard.profile.isAdult !== false : null,
    dailyLog: thisWeek.map(function(key) {
      const day = days[key];
      if (!day) return { date: key, logged: false };
      return {
        date: key,
        logged: true,
        calories: day.hasFood ? round(day.calories) : null,
        protein: day.hasFood ? round(day.protein) : null,
        steps: day.steps,
        sleep: day.sleep,
        water: day.water === null ? null : round(day.water, 1),
        workout: day.exercises.slice(0, 5).join(", ") || null,
        mood: day.mood
      };
    })
  };

}


// ---------------------------------------------
// TILES (shown above the AI text; no AI involved)
// ---------------------------------------------

function buildTiles(stats) {

  const { week, targets, trends } = stats;
  const tiles = [];

  tiles.push({
    label: "Days logged",
    value: week.daysLogged + " of 7",
    note: stats.streak.current ? "🔥 " + stats.streak.current + "-day streak" : "",
    trend: null
  });

  if (week.avgCalories !== null) {
    tiles.push({
      label: "Avg calories",
      value: week.avgCalories.toLocaleString("en-IN") + " kcal",
      note: targets.calories
        ? "Target " + Math.round(targets.calories).toLocaleString("en-IN") +
          (week.calorieDaysOnTarget !== null ? " · on target " + week.calorieDaysOnTarget + " of " + week.foodDays + " days" : "")
        : "Per day you logged food",
      trend: trends.calories
    });
  }

  if (week.avgProtein !== null) {
    tiles.push({
      label: "Avg protein",
      value: week.avgProtein + " g",
      note: targets.protein
        ? "Target " + Math.round(targets.protein) + " g · hit " + week.proteinDaysHit + " of " + week.foodDays + " days"
        : "Per day you logged food",
      trend: trends.protein
    });
  }

  if (week.avgSteps !== null) {
    tiles.push({
      label: "Avg steps",
      value: week.avgSteps.toLocaleString("en-IN"),
      note: targets.steps ? "Goal " + targets.steps.toLocaleString("en-IN") + " · hit " + week.stepDaysHit + " days" : "",
      trend: trends.steps
    });
  }

  if (week.avgSleep !== null) {
    tiles.push({ label: "Avg sleep", value: week.avgSleep + " hrs", note: "", trend: trends.sleep });
  }

  if (stats.weight) {
    const change = stats.weight.change;
    tiles.push({
      label: "Weight",
      value: stats.weight.to + " kg",
      note: change === 0 ? "No change" : (change > 0 ? "+" : "") + change + " kg since " + stats.weight.fromDate,
      trend: null
    });
  }

  return tiles;

}


// ---------------------------------------------
// GEMINI
// ---------------------------------------------

function buildPrompt(stats) {

  const safety = stats.isAdult === false
    ? `- This user is under 18. Do not mention calorie targets, weight loss, or eating less. Focus on regular meals, protein foods, sleep, water, steps and enjoying activity.`
    : `- Never suggest eating below the user's calorie target, skipping meals, or eating under 1,200 kcal.`;

  return `
You are Luna, a warm and encouraging health coach for people in India.

Write a short weekly check-in from the numbers below. All numbers are already
calculated correctly; use them as given and do not recalculate or invent numbers.

THIS WEEK (${stats.period.from} to ${stats.period.to})
${JSON.stringify({
  targets: stats.targets,
  week: stats.week,
  previousWeek: stats.previousWeek,
  trendsVsLastWeek: stats.trends,
  streak: stats.streak,
  bestDay: stats.bestDay,
  weight: stats.weight,
  frequentFoods: stats.topFoods,
  dailyLog: stats.dailyLog
}, null, 1)}

WRITE FOUR THINGS:

headline: one upbeat line, max 12 words, that sums up the week.
  e.g. "Protein on point 5 of 7 days. Strong week!"

win: one specific thing that went well, with a real number from above.
  e.g. "You hit your protein target on 5 of 6 days you logged food."

watch: one thing to keep an eye on, said kindly, with a real number.
  e.g. "Steps averaged 4,200, about half your 8,000 goal."
  If there is nothing worrying, pick the area with most room to grow.

try_tomorrow: ONE small, concrete action for tomorrow that fixes the "watch" point.
  Use Indian food and daily-life examples where they fit
  (e.g. "Add a katori of curd or a boiled egg at breakfast for about 6–10 g more protein",
  "Take a 15-minute walk after dinner").

RULES
- Speak to the user as "you". Warm, simple English. No medical jargon.
- Never shame or scold. A bad week gets encouragement, not criticism.
- Only use numbers that appear above. If a target is null, don't mention a target for it.
- Logged data may be incomplete. Missing days mean "not logged", not "didn't eat" or "didn't exercise".
- If fewer than 3 days are logged, say this is an early snapshot and encourage logging daily.
- Workout calories are estimates.
- Do not diagnose, mention medicines, or comment on body shape or appearance.
${safety}

Return ONLY JSON with keys: headline, win, watch, try_tomorrow.
`;

}

async function callGemini(model, prompt) {

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": process.env.GEMINI_API_KEY
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          ...(model === GEMINI_MODEL ? { thinkingConfig: { thinkingLevel: "LOW" } } : {}),
          responseSchema: {
            type: "OBJECT",
            properties: {
              headline: { type: "STRING" },
              win: { type: "STRING" },
              watch: { type: "STRING" },
              try_tomorrow: { type: "STRING" }
            },
            required: ["headline", "win", "watch", "try_tomorrow"]
          }
        }
      })
    }
  );

  const text = await response.text();

  let data;

  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Gemini returned an invalid response.");
  }

  if (!response.ok) {
    const apiError = new Error(data?.error?.message || "Gemini request failed.");
    apiError.status = response.status;
    throw apiError;
  }

  const output = data?.candidates?.[0]?.content?.parts?.[0]?.text;

  if (!output) {
    throw new Error("Gemini returned no insights.");
  }

  try {
    return JSON.parse(output);
  } catch {
    throw new Error("Gemini returned invalid insights.");
  }

}

function cleanInsight(value) {
  return typeof value === "string" ? value.trim().substring(0, 300) : "";
}


// ---------------------------------------------
// HANDLER
// ---------------------------------------------

export default async function handler(req, res) {

  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  try {

    const { userId } = req.body || {};

    if (!userId) {
      return res.status(400).json({ success: false, error: "User ID is required." });
    }

    const webhookUrl = process.env.GOOGLE_SHEETS_WEBHOOK_URL;
    const secret = process.env.LUNA_SHEETS_SECRET;

    if (!webhookUrl || !secret || !process.env.GEMINI_API_KEY) {
      return res.status(500).json({ success: false, error: "Insights configuration is missing." });
    }

    const dashboardResponse = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "dashboard", token: secret, userId: userId })
    });

    const dashboardText = await dashboardResponse.text();

    let dashboard;

    try {
      dashboard = JSON.parse(dashboardText);
    } catch {
      return res.status(502).json({ success: false, error: "Google Sheets returned an invalid response." });
    }

    if (!dashboardResponse.ok || !dashboard.success) {
      return res.status(502).json({ success: false, error: dashboard.error || "Unable to load health data." });
    }

    const stats = calculateInsightsData(dashboard);

    // Don't spend an AI call on someone with nothing logged this week.
    if (stats.week.daysLogged === 0) {
      return res.status(200).json({
        success: true,
        userId: userId,
        stats: stats,
        tiles: [],
        insights: {
          headline: "Nothing logged in the last 7 days yet.",
          win: "",
          watch: "",
          try_tomorrow: "Log just one meal today. Even a quick \"2 idlis and chai\" gets your week started."
        }
      });
    }

    const prompt = buildPrompt(stats);

    const started = Date.now();

    let raw;

    try {
      raw = await callGemini(GEMINI_MODEL, prompt);
    } catch (error) {
      // Gemini is sometimes busy; try the smaller model once.
      // 400 too, in case the main model rejects the thinking setting.
      if (error.status === 400 || error.status === 429 || error.status === 500 || error.status === 503) {
        raw = await callGemini(GEMINI_FALLBACK_MODEL, prompt);
      } else {
        throw error;
      }
    }

    console.log(`[luna] insights ready in ${Date.now() - started} ms`);

    const insights = {
      headline: cleanInsight(raw.headline),
      win: cleanInsight(raw.win),
      watch: cleanInsight(raw.watch),
      try_tomorrow: cleanInsight(raw.try_tomorrow)
    };

    return res.status(200).json({
      success: true,
      userId: userId,
      stats: stats,
      tiles: buildTiles(stats),
      insights: insights,
      // Older page versions read this shape.
      recommendations: {
        summary: insights.headline,
        positives: insights.win ? [insights.win] : [],
        patterns: insights.watch ? [insights.watch] : [],
        suggestions: insights.try_tomorrow ? [insights.try_tomorrow] : []
      }
    });

  } catch (error) {

    console.error("Insights error:", error);

    return res.status(500).json({
      success: false,
      error: error.message || "Unable to generate insights."
    });

  }

}
