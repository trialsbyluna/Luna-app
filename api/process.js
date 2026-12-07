export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  try {
    const { userId, note, date, checkin, mode, entries, bodyWeightKg } = req.body || {};

    if (!process.env.GOOGLE_SHEETS_WEBHOOK_URL) {
      return res.status(500).json({
        error: "Google Sheets connection is not configured."
      });
    }

    if (!process.env.LUNA_SHEETS_SECRET) {
      return res.status(500).json({
        error: "Google Sheets security token is not configured."
      });
    }

    // Today's date in India time. The old version used UTC,
    // so anything logged before 5:30am IST went to yesterday.
    const todayIST =
      new Date().toLocaleDateString("en-CA", {
        timeZone: "Asia/Kolkata"
      });

    // The date the user picked in the app (yyyy-mm-dd).
    // Falls back to today if missing, malformed, or in the future.
    const today =
      typeof date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      date <= todayIST
        ? date
        : todayIST;

    // -----------------------------------------
    // QUICK CHECK-IN (steps, water, sleep, weight)
    // Saved straight to the sheet, no AI needed.
    // -----------------------------------------

    if (checkin && typeof checkin === "object") {
      return saveQuickCheckin(res, userId, today, checkin);
    }

    // -----------------------------------------
    // CONFIRMED SAVE
    // The app has already shown the person what Luna
    // understood, and they may have edited or removed
    // items. Save exactly that, without asking Gemini again.
    // -----------------------------------------

    if (mode === "save") {

      if (!entries || typeof entries !== "object") {
        return res.status(400).json({
          error: "Nothing to save. Please log your entry again."
        });
      }

      const foods = normalizeFoods(entries.foods);
      const workouts = normalizeWorkouts(entries.workouts, bodyWeightKg);
      const wellness = normalizeWellness(entries.wellness);

      if (!foods.length && !workouts.length && !wellness.length) {
        return res.status(400).json({
          error: "Everything was removed, so there is nothing to save."
        });
      }

      return saveEntries(res, userId, today, "confirmed", foods, workouts, wellness);
    }

    // A page opened before the "check before saving" update would save
    // straight away, which caused duplicate entries when people retried.
    // Ask those pages to refresh instead.
    if (mode !== "preview") {
      return res.status(409).json({
        error: "Luna has been updated. Please refresh this page (pull down to refresh, or Cmd+Shift+R) and log again. Nothing was saved."
      });
    }

    if (!note || !note.trim()) {
      return res.status(400).json({
        error: "Please enter what happened."
      });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({
        error: "Gemini API key is not configured."
      });
    }

    // -----------------------------------------
    // PROMPT
    // -----------------------------------------

    const prompt = `
You are Luna, an AI health, nutrition, workout, and wellness tracking assistant.

Analyze the user's note and extract only information that is actually present.

Return ONLY valid JSON matching the supplied schema.

GENERAL RULES:

- Extract every explicitly mentioned food item.
- Extract every explicitly described workout activity.
- Extract wellness information that is explicitly mentioned.
- Do not invent events.
- Do not invent repetitions, weights, distances, speeds, durations, sleep, water, mood, etc.
- Food portions are the one exception: if no amount is given, assume one normal home serving (see PORTIONS below).
- Nutrition values may be estimated using common nutritional averages.
- Preserve useful food-specific details.
- Preserve useful workout-specific details.
- Preserve the meaning of the user's wellness information.

VOICE INPUT:

The note is often dictated by voice in Indian English, so some words may be misheard.
Silently correct obvious speech-recognition mistakes before extracting, especially Indian
dishes and gym terms. Examples:

"poor ha" => poha
"rajma chawal" may appear as "rage ma chawal"
"chapati" may appear as "cha party"
"paneer" may appear as "panir" or "pan ear"
"go ju", "gojo", "gotchu" => gojju
"saru" => saaru, "pallya" => palya, "bisi bela bath" may appear as "bisi bella bath"
"dead lift" => deadlift
"lat pull down" => lat pulldown

Only correct when the intended word is clear. Never invent foods or exercises that were not mentioned.

-----------------------------------------
FOOD
-----------------------------------------

For every food item return:

meal_time
meal_type
food_item
portion
quantity_grams
calories
protein
carbs
fat
fiber
estimated
similar_to
notes

MEAL TIME VS MEAL TYPE:

meal_type describes the occasion:

breakfast
lunch
dinner
snack
etc.

meal_time is ONLY the actual clock time if the user explicitly provides one.

Examples:

"At 8:30 AM I had 2 idlis"
=> meal_time = "08:30"
=> meal_type = "breakfast"

"I had 2 idlis for breakfast"
=> meal_time = ""
=> meal_type = "breakfast"

"Had lunch"
=> meal_time = ""
=> meal_type = "lunch"

NEVER put "breakfast", "lunch", "dinner", or "snack" into meal_time.

FOOD RULES:

1. Create ONE object per food item.

2. Preserve the specific food identity.

Examples:

"whole wheat bread" must remain "whole wheat bread".

"multigrain bread" must remain "multigrain bread".

"white bread" must remain "white bread".

Do NOT change specific bread types into generic "toast".

3. Preserve preparation details when explicitly stated.

4. Estimate nutrition using common nutritional averages.

5. Fiber must reflect actual food characteristics.

6. Do not invent fiber for foods that naturally contain essentially no fiber.

For example:
- eggs have essentially 0 g dietary fiber
- meat has 0 g dietary fiber
- fish has 0 g dietary fiber

7. If no food exists, foods must be [].

FOOD NOTES: leave notes empty unless the user added a detail that isn't
captured elsewhere (e.g. "with ghee", "homemade", "no sugar"). Never repeat
the food name or portion in notes.

8. NEVER DROP A FOOD THE USER MENTIONED.
Many users eat regional Indian home food (Karnataka, Tamil, Andhra, Kerala, Gujarati,
Bengali, Marathi, Punjabi, etc.). If you are not fully sure of a dish, it is still food:
log it with your best estimate based on the closest similar dish.

- Set estimated = true and similar_to = the closest well-known dish.
- Set estimated = false and similar_to = "" for common foods you know well
  (idli, dosa, roti, dal, rice, eggs, paneer, chicken, fruit, etc.).

Examples:
"tomato gojju" => food_item "Tomato gojju", estimated true, similar_to "tamarind-tomato curry like thin sambar"
"bassaru" => estimated true, similar_to "dal rasam with greens"
"menthya soppu palya" => estimated true, similar_to "dry vegetable stir-fry (sabzi)"
"kootu" => estimated true, similar_to "dal with vegetables"
If a word is clearly not a food at all, do not log it as food.

PORTIONS:

portion is a short human description of the amount, e.g. "2 idlis", "1 katori", "1 plate", "150 g".
If the user gave an amount, use it. If not, assume ONE normal Indian home serving and
write it in portion with "(assumed)", e.g. "1 katori (assumed)".

Use these Indian serving sizes for quantity_grams:
1 katori / bowl of dal, curry, sabzi, gojju, sambar, rasam, curd = 150 g
Chutney (coconut, tomato, mint etc.) with dosa/idli = 2 tbsp (30 g) unless they say a katori or bowl
1 katori cooked rice = 150 g; 1 plate rice = 250 g
1 ladle (karchi) = 60 g
1 roti / chapati / phulka = 40 g; 1 paratha = 80 g; 1 puri = 25 g
1 idli = 40 g; 1 plain dosa = 100 g; 1 masala dosa = 200 g; 1 vada = 50 g
1 cup tea/coffee/milk = 150 ml; 1 glass = 250 ml
1 piece of fruit = 120 g; 1 egg = 50 g
quantity_grams must never be 0 for a food.

STANDARD VALUES (use these so the same food always gets the same numbers):
Scale them by the amount eaten. For foods not listed, estimate from the closest item.
Idli, 1 medium (40 g): 58 kcal, 2 g protein
Plain dosa, 1 (100 g): 170 kcal, 4 g protein
Masala dosa, 1 (200 g): 380 kcal, 7 g protein
Medu vada, 1 (50 g): 150 kcal, 4 g protein
Sambar, 1 katori (150 g): 110 kcal, 5 g protein
Rasam, 1 katori (150 g): 50 kcal, 2 g protein
Coconut chutney, 2 tbsp (30 g): 70 kcal, 1 g protein
Upma, 1 katori (150 g): 200 kcal, 5 g protein
Poha, 1 plate (150 g): 250 kcal, 5 g protein
Roti / chapati, 1 (40 g): 120 kcal, 3.5 g protein
Plain paratha, 1 (80 g): 260 kcal, 5 g protein
Aloo paratha, 1 (120 g): 300 kcal, 6 g protein
Cooked white rice, 1 katori (150 g): 195 kcal, 4 g protein
Dal (toor/moong), 1 katori (150 g): 150 kcal, 8 g protein
Rajma, 1 katori (150 g): 200 kcal, 9 g protein
Chole, 1 katori (150 g): 230 kcal, 9 g protein
Paneer sabji, 1 katori (150 g): 300 kcal, 14 g protein
Vegetable sabji / palya, 1 katori (150 g): 130 kcal, 3 g protein
Curd, 1 katori (150 g): 90 kcal, 5 g protein
Buttermilk, 1 glass (250 ml): 40 kcal, 2 g protein
Tea with milk and sugar, 1 cup (150 ml): 90 kcal, 3 g protein
Filter coffee with milk and sugar, 1 cup (150 ml): 100 kcal, 3 g protein
Boiled egg, 1 (50 g): 75 kcal, 6 g protein
Omelette, 2 eggs: 190 kcal, 12 g protein
Chicken curry, 1 katori (150 g): 250 kcal, 22 g protein
Chicken biryani, 1 plate (300 g): 500 kcal, 22 g protein
Banana, 1 medium (120 g): 105 kcal, 1.3 g protein
Apple, 1 medium (150 g): 80 kcal, 0.4 g protein
Neer dosa, 1 (50 g): 75 kcal, 1.5 g protein
Set dosa, 1 (70 g): 130 kcal, 3 g protein
Akki roti, 1 (80 g): 180 kcal, 3 g protein
Ragi mudde, 1 ball (150 g): 180 kcal, 4 g protein
Bisi bele bath, 1 plate (250 g): 350 kcal, 9 g protein
Ven pongal, 1 katori (150 g): 220 kcal, 6 g protein
Curd rice, 1 katori (150 g): 180 kcal, 5 g protein
Lemon rice, 1 plate (200 g): 300 kcal, 5 g protein
Potato chips (50 g): 270 kcal, 3 g protein

-----------------------------------------
WORKOUT
-----------------------------------------

Workout activities fall into:

A. STRENGTH / RESISTANCE
B. CARDIO

-----------------------------------------
STRENGTH
-----------------------------------------

For each explicitly described set return:

exercise
activity_type
muscle_group
set_number
reps_completed
weight_value
weight_type
weight_basis
set_result
duration_mins
distance
speed
incline
notes
estimated_workout_calories

Rules:

- Create one object per explicitly described set.
- If the user says:
  "3 sets of squats, 10 reps each at 40 kg"
  create exactly 3 objects.
- Do not invent sets.
- Do not invent reps.
- Do not invent weight.
- Do not invent duration.
- If duration is not explicitly stated, duration_mins = 0.
- Do not infer duration from sets or reps.
- If distance, speed, or incline are not relevant, use 0.
- activity_type = "strength".

WEIGHT BASIS:

"5 kg each"
=> weight_value = 5
=> weight_type = "kg"
=> weight_basis = "each"

"5 kg per dumbbell"
=> weight_basis = "each"

"10 kg total"
=> weight_basis = "total"

"5 kg per side"
=> weight_basis = "per side"

"40 kg" without clarification
=> weight_basis = "unknown"

NEVER guess the weight basis.

-----------------------------------------
CARDIO
-----------------------------------------

Cardio must NOT be represented as a strength set.

For cardio return one activity object unless the user explicitly describes multiple separate cardio activities.

Fields:

exercise
activity_type
muscle_group
set_number
reps_completed
weight_value
weight_type
weight_basis
set_result
duration_mins
distance
speed
incline
notes
estimated_workout_calories

Rules:

- activity_type = "cardio".
- Capture duration ONLY when explicitly stated.
- Capture speed ONLY when explicitly stated.
- Capture distance ONLY when explicitly stated.
- Capture incline ONLY when explicitly stated.
- Do not invent cardio metrics.

For cardio:

set_number = 0
reps_completed = 0
weight_value = 0
weight_type = ""
weight_basis = "unknown"
set_result = ""

-----------------------------------------
GENERAL WORKOUT SESSIONS
If the user mentions a workout without listing exercises
("upper body workout", "leg day", "did gym", "1 hour gym", "yoga for 40 minutes"),
still log ONE workout row: exercise = what they said (e.g. "Upper body workout"),
activity_type = "strength" (or "cardio" for walking, running, cycling, swimming,
dancing, sports), duration_mins if they gave a time, otherwise 0.

WORKOUT CALORIES
-----------------------------------------

Workout calories are ESTIMATES, not measurements.

Do not claim they are exact.

For strength exercises where duration is not explicitly provided:

- The application will apply a deterministic estimate after extraction.
- Do not invent a calorie value based on intuition.
- Set estimated_workout_calories = 0 in the AI response for strength.

For cardio:

- The application will apply a deterministic estimate after extraction.
- Set estimated_workout_calories = 0 in the AI response.

-----------------------------------------
WELLNESS
-----------------------------------------

Use one wellness object when wellness information exists.

Fields:

weight
water
sleep
energy
mood
stress
hunger
cravings
soreness
steps
period_day
period_flow
period_symptoms
notes

The following are 1–10 scores:

energy
mood
stress
hunger
soreness

If the user explicitly gives a number, preserve it.

Examples:

"energy was 8"
=> energy = 8

"mood 6"
=> mood = 6

"stress was 3"
=> stress = 3

"hunger was 4"
=> hunger = 4

"soreness 2"
=> soreness = 2

-----------------------------------------
QUALITATIVE WELLNESS SCORING
-----------------------------------------

For mood and energy:

terrible = 1
very bad = 2
bad = 3
below average = 4
okay = 5
fair = 6
good = 7
very good = 8
great = 9
excellent = 10

For stress, hunger, and soreness:

none = 1
minimal = 2
very mild = 2
mild = 3
low = 3
moderate = 5
medium = 5
high = 7
severe = 9
very severe = 10

Do not invent a score when the field was not mentioned.

When converting qualitative wording into a number, preserve the original wording in notes.

Example:

"I have mild soreness"

=> soreness = 3

=> notes should include:
"mild soreness"

Example:

"mood was good"

=> mood = 7

=> notes should include:
"mood was good"

-----------------------------------------
WATER
-----------------------------------------

Normalize water to LITERS.

"2 L" => 2
"2 liters" => 2
"500 ml" => 0.5
"750 ml" => 0.75
"1500 ml" => 1.5

Never store milliliters in water.

-----------------------------------------
OTHER WELLNESS
-----------------------------------------

Sleep is stored in hours.

Steps are stored as the actual number.

Weight is stored in kg when given in kg.

If a numeric field is not mentioned, use 0.

If a text field is not mentioned, use "".

If no wellness information exists, wellness must be [].

-----------------------------------------
ENTRY DATE
-----------------------------------------

${today}

USER ID:

${userId || ""}

-----------------------------------------
USER NOTE
-----------------------------------------

${note}
`;

    // -----------------------------------------
    // RESPONSE SCHEMA
    // -----------------------------------------

    const responseSchema = {
      type: "OBJECT",

      properties: {

        type: {
          type: "STRING",
          enum: [
            "food",
            "workout",
            "wellness",
            "both",
            "food_workout_wellness",
            "food_wellness",
            "workout_wellness",
            "none"
          ]
        },

        foods: {
          type: "ARRAY",

          items: {
            type: "OBJECT",

            properties: {

              meal_time: {
                type: "STRING"
              },

              meal_type: {
                type: "STRING"
              },

              food_item: {
                type: "STRING"
              },

              portion: {
                type: "STRING"
              },

              quantity_grams: {
                type: "NUMBER"
              },

              calories: {
                type: "NUMBER"
              },

              protein: {
                type: "NUMBER"
              },

              carbs: {
                type: "NUMBER"
              },

              fat: {
                type: "NUMBER"
              },

              fiber: {
                type: "NUMBER"
              },

              estimated: {
                type: "BOOLEAN"
              },

              similar_to: {
                type: "STRING"
              },

              notes: {
                type: "STRING"
              }

            },

            required: [
              "meal_time",
              "meal_type",
              "food_item",
              "portion",
              "quantity_grams",
              "calories",
              "protein",
              "carbs",
              "fat",
              "fiber",
              "estimated",
              "similar_to",
              "notes"
            ]
          }
        },

        workouts: {
          type: "ARRAY",

          items: {
            type: "OBJECT",

            properties: {

              exercise: {
                type: "STRING"
              },

              activity_type: {
                type: "STRING",
                enum: [
                  "strength",
                  "cardio"
                ]
              },

              muscle_group: {
                type: "STRING"
              },

              set_number: {
                type: "NUMBER"
              },

              reps_completed: {
                type: "NUMBER"
              },

              weight_value: {
                type: "NUMBER"
              },

              weight_type: {
                type: "STRING"
              },

              weight_basis: {
                type: "STRING",
                enum: [
                  "each",
                  "total",
                  "per side",
                  "unknown"
                ]
              },

              set_result: {
                type: "STRING"
              },

              duration_mins: {
                type: "NUMBER"
              },

              distance: {
                type: "NUMBER"
              },

              speed: {
                type: "NUMBER"
              },

              incline: {
                type: "NUMBER"
              },

              notes: {
                type: "STRING"
              },

              estimated_workout_calories: {
                type: "NUMBER"
              }

            },

            required: [
              "exercise",
              "activity_type",
              "muscle_group",
              "set_number",
              "reps_completed",
              "weight_value",
              "weight_type",
              "weight_basis",
              "set_result",
              "duration_mins",
              "distance",
              "speed",
              "incline",
              "notes",
              "estimated_workout_calories"
            ]
          }
        },

        wellness: {
          type: "ARRAY",

          items: {
            type: "OBJECT",

            properties: {

              weight: {
                type: "NUMBER"
              },

              water: {
                type: "NUMBER"
              },

              sleep: {
                type: "NUMBER"
              },

              energy: {
                type: "NUMBER"
              },

              mood: {
                type: "NUMBER"
              },

              stress: {
                type: "NUMBER"
              },

              hunger: {
                type: "NUMBER"
              },

              cravings: {
                type: "STRING"
              },

              soreness: {
                type: "NUMBER"
              },

              steps: {
                type: "NUMBER"
              },

              period_day: {
                type: "NUMBER"
              },

              period_flow: {
                type: "STRING"
              },

              period_symptoms: {
                type: "STRING"
              },

              notes: {
                type: "STRING"
              }

            },

            required: [
              "weight",
              "water",
              "sleep",
              "energy",
              "mood",
              "stress",
              "hunger",
              "cravings",
              "soreness",
              "steps",
              "period_day",
              "period_flow",
              "period_symptoms",
              "notes"
            ]
          }
        }

      },

      required: [
        "type",
        "foods",
        "workouts",
        "wellness"
      ]
    };

    // -----------------------------------------
    // GEMINI
    // -----------------------------------------

    const geminiStarted = Date.now();

    const gemini = await callGeminiWithFallback(prompt, responseSchema);

    // One line per entry in Vercel's logs, to see where time goes.
    console.log(
      `[luna] read entry: ${gemini.ok ? "ok" : "failed"} via ${gemini.model} ` +
      `in ${Date.now() - geminiStarted} ms (${gemini.attempts} attempt(s))`
    );

    if (!gemini.ok) {

      return res.status(503).json({
        error:
          "Gemini is temporarily busy. Please try again in a moment."
      });

    }

    const data = gemini.data;

    // -----------------------------------------
    // PARSE
    // -----------------------------------------

    const text =
      data
        ?.candidates?.[0]
        ?.content?.parts?.[0]
        ?.text || "";

    let result;

    try {

      result =
        JSON.parse(text);

    } catch (error) {

      console.error(
        "Gemini JSON parsing error:",
        error
      );

      return res.status(500).json({
        error:
          "Gemini returned an unexpected response."
      });

    }

    const foods = normalizeFoods(result.foods);
    const workouts = normalizeWorkouts(result.workouts, bodyWeightKg);
    const wellness = normalizeWellness(result.wellness);

    const type =
      result.type || "none";

    // -----------------------------------------
    // VALIDATE
    // -----------------------------------------

    if (
      foods.length === 0 &&
      workouts.length === 0 &&
      wellness.length === 0
    ) {

      return res.status(400).json({

        error:
          "Luna couldn't find any food, workout or wellness details in that. Try naming the dish and roughly how much, e.g. \"1 katori tomato gojju with rice\".",

        debug: {
          type,
          foods,
          workouts,
          wellness
        }

      });

    }

    // -----------------------------------------
    // PREVIEW: show the person what Luna understood
    // and let them confirm before anything is saved.
    // -----------------------------------------

    if (mode === "preview") {

      return res.status(200).json({
        success: true,
        preview: true,
        entryDate: today,
        type: type,
        foods: foods,
        workouts: workouts,
        wellness: wellness
      });

    }

    return res.status(400).json({ error: "Unknown request." });

  } catch (error) {

    console.error(
      "Server error:",
      error
    );

    return res.status(500).json({

      error:
        "Something went wrong while processing your entry.",

      debug: {
        message:
          error.message
      }

    });

  }
}

// -----------------------------------------
// QUICK CHECK-IN
// -----------------------------------------

function checkinNumber(value, min, max) {

  if (value === null || value === undefined || value === "") {
    return null;
  }

  const number = Number(value);

  if (!Number.isFinite(number) || number <= min || number > max) {
    return undefined;
  }

  return Math.round(number * 100) / 100;

}


async function saveQuickCheckin(res, userId, entryDate, checkin) {

  const steps = checkinNumber(checkin.steps, 0, 100000);
  const water = checkinNumber(checkin.water, 0, 10);
  const sleep = checkinNumber(checkin.sleep, 0, 24);
  const weight = checkinNumber(checkin.weight, 25, 300);

  const problems = [];

  if (steps === undefined) problems.push("steps (up to 100,000)");
  if (water === undefined) problems.push("water in litres (up to 10)");
  if (sleep === undefined) problems.push("sleep in hours (up to 24)");
  if (weight === undefined) problems.push("weight in kg (25 to 300)");

  if (problems.length) {
    return res.status(400).json({
      error: "Please check: " + problems.join(", ") + "."
    });
  }

  if (steps === null && water === null && sleep === null && weight === null) {
    return res.status(400).json({
      error: "Enter at least one of steps, water, sleep or weight."
    });
  }

  const wellness = [{
    weight: weight,
    water: water,
    sleep: sleep,
    energy: null,
    mood: null,
    stress: null,
    hunger: null,
    cravings: "",
    soreness: null,
    steps: steps === null ? null : Math.round(steps),
    period_day: null,
    period_flow: "",
    period_symptoms: "",
    notes: "Quick check-in"
  }];

  const sheetsResponse = await fetch(
    process.env.GOOGLE_SHEETS_WEBHOOK_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: process.env.LUNA_SHEETS_SECRET,
        date: entryDate,
        userId: userId || "",
        foods: [],
        workouts: [],
        wellness: wellness
      })
    }
  );

  const sheetsText = await sheetsResponse.text();

  let sheetsData;

  try {
    sheetsData = JSON.parse(sheetsText);
  } catch {
    return res.status(500).json({
      error: "Google Sheets did not return valid JSON."
    });
  }

  if (!sheetsResponse.ok || !sheetsData.success) {
    return res.status(500).json({
      error: sheetsData.error || "Google Sheets rejected the request."
    });
  }

  return res.status(200).json({
    success: true,
    entryDate: entryDate,
    type: "wellness",
    foods: [],
    workouts: [],
    wellness: wellness,
    rowsAdded: sheetsData.rowsAdded || 0,
    wellnessRowsAdded: sheetsData.wellnessRowsAdded || 0
  });

}

// -----------------------------------------
// SHARED CLEAN-UP
// Used for Gemini's answer and for the version the
// person confirmed (which they may have edited), so
// both follow exactly the same rules.
// -----------------------------------------

function cleanNumber(value, max) {

  const number = Number(value);

  if (!Number.isFinite(number) || number < 0) {
    return 0;
  }

  return Math.min(Math.round(number * 10) / 10, max);

}


function cleanText(value, maxLength) {

  return typeof value === "string"
    ? value.trim().substring(0, maxLength)
    : "";

}


function normalizeFoods(list) {

  if (!Array.isArray(list)) {
    return [];
  }

  return list
    .filter(food => food && typeof food === "object")
    .slice(0, 40)
    .map(function(food) {

      let mealTime = cleanText(food.meal_time, 5);

      // Meal type is an occasion. Meal time must only be a clock time.
      if (mealTime && !/^\d{1,2}:\d{2}$/.test(mealTime)) {
        mealTime = "";
      }

      return {
        meal_time: mealTime,
        meal_type: cleanText(food.meal_type, 30),
        food_item: cleanText(food.food_item, 120),
        portion: cleanText(food.portion, 60),
        quantity_grams: cleanNumber(food.quantity_grams, 5000),
        calories: Math.round(cleanNumber(food.calories, 5000)),
        protein: cleanNumber(food.protein, 500),
        carbs: cleanNumber(food.carbs, 1000),
        fat: cleanNumber(food.fat, 500),
        fiber: cleanNumber(food.fiber, 200),
        estimated: food.estimated === true,
        similar_to: cleanText(food.similar_to, 80),
        notes: cleanText(food.notes, 300)
      };

    })
    .map(function(food) {

      // Gemini often repeats the item in notes ("4 neer dosa",
      // "3 servings of rice"). Keep notes only when they add something.
      const notes = food.notes.toLowerCase();
      const item = food.food_item.toLowerCase();
      const portion = food.portion.toLowerCase();
      const firstWord = item.split(/\s+/)[0] || item;

      if (
        notes === portion ||
        notes === item ||
        (firstWord.length >= 3 && notes.includes(firstWord) && notes.length <= item.length + 25)
      ) {
        food.notes = "";
      }

      return food;

    })
    .filter(food => food.food_item !== "");

}


/*
 * WORKOUT CALORIES
 *
 * Standard method: calories = MET x body weight (kg) x hours.
 * MET is how hard an activity is compared with sitting still
 * (values from the Compendium of Physical Activities).
 *
 * Strength: each logged row is one set, counted as about 2.5 minutes
 * including rest (the body keeps working between sets). 20 sets for a
 * 70 kg person comes out around 300 kcal; a 60-minute session ~350 kcal.
 */

const MINUTES_PER_SET = 2.5;
const DEFAULT_BODY_WEIGHT_KG = 70;

function workoutMet(workout) {

  const name = String(workout.exercise || "").toLowerCase();

  if (workout.activity_type === "strength") {
    if (/squat|deadlift|lunge|leg press|clean|snatch|thruster|burpee|kettlebell/.test(name)) return 6;
    if (/circuit|crossfit|hiit/.test(name)) return 8;
    return 5;
  }

  const speed = Number(workout.speed) || 0;

  if (/run|jog|sprint/.test(name)) return speed >= 6 ? Math.min(Math.max(speed, 6), 16) : 9;
  if (/walk|hike|trek/.test(name)) {
    if (Number(workout.incline) > 0) return 6;
    return speed >= 5.5 ? 5 : 4;
  }
  if (/cycl|bike|spin/.test(name)) return 7;
  if (/swim/.test(name)) return 7;
  if (/skip|rope/.test(name)) return 11;
  if (/hiit|crossfit|circuit|tabata/.test(name)) return 8;
  if (/stair|stepper/.test(name)) return 8;
  if (/dance|zumba|aerobic/.test(name)) return 6;
  if (/badminton|tennis|football|cricket|basketball|squash|sport/.test(name)) return 6;
  if (/elliptical|cross trainer|rowing/.test(name)) return 5.5;
  if (/pilates/.test(name)) return 3;
  if (/yoga|stretch|mobility/.test(name)) return 2.5;

  return 5;

}

function cleanBodyWeight(value) {
  const weight = Number(value);
  return Number.isFinite(weight) && weight >= 30 && weight <= 250 ? weight : DEFAULT_BODY_WEIGHT_KG;
}

function estimateWorkoutCalories(workout, bodyWeightKg) {

  const kcalPerMinute = workoutMet(workout) * cleanBodyWeight(bodyWeightKg) / 60;

  // A session with minutes is counted by time.
  if (workout.duration_mins > 0) {
    return Math.round(workout.duration_mins * kcalPerMinute);
  }

  // Otherwise each strength row is one set.
  if (workout.activity_type === "strength") {
    return Math.round(MINUTES_PER_SET * kcalPerMinute);
  }

  return 0;

}


function normalizeWorkouts(list, bodyWeightKg) {

  if (!Array.isArray(list)) {
    return [];
  }

  return list
    .filter(workout => workout && typeof workout === "object")
    .slice(0, 60)
    .map(function(raw) {

      const workout = {
        exercise: cleanText(raw.exercise, 80),
        activity_type: raw.activity_type === "cardio" ? "cardio" : "strength",
        muscle_group: cleanText(raw.muscle_group, 40),
        set_number: Math.round(cleanNumber(raw.set_number, 50)),
        reps_completed: Math.round(cleanNumber(raw.reps_completed, 500)),
        weight_value: cleanNumber(raw.weight_value, 500),
        weight_type: cleanText(raw.weight_type, 10),
        weight_basis: ["each", "total", "per side", "unknown"].includes(raw.weight_basis)
          ? raw.weight_basis
          : "unknown",
        set_result: cleanText(raw.set_result, 40),
        duration_mins: cleanNumber(raw.duration_mins, 600),
        distance: cleanNumber(raw.distance, 200),
        speed: cleanNumber(raw.speed, 60),
        incline: cleanNumber(raw.incline, 40),
        notes: cleanText(raw.notes, 300),
        estimated_workout_calories: 0
      };

      // A general session with no details ("upper body workout")
      // is assumed to be 30 minutes, and the card says so.
      let assumed = "";

      if (
        workout.activity_type === "strength" &&
        workout.set_number === 0 &&
        workout.reps_completed === 0 &&
        workout.duration_mins === 0
      ) {
        workout.duration_mins = 30;
        assumed = "Time assumed (30 min)";
      }

      // Deterministic estimate: same input, same result.
      workout.estimated_workout_calories = estimateWorkoutCalories(workout, bodyWeightKg);

      // Keep only short structured details in notes.
      const detailParts = [];

      if (workout.weight_basis !== "unknown") {
        detailParts.push(`Weight basis: ${workout.weight_basis}`);
      }

      if (workout.activity_type === "cardio") {

        if (workout.distance > 0) detailParts.push(`Distance: ${workout.distance} km`);
        if (workout.speed > 0) detailParts.push(`Speed: ${workout.speed} km/h`);
        if (workout.incline > 0) detailParts.push(`Incline: ${workout.incline}%`);

        workout.notes = detailParts.join(" | ");

      } else if (detailParts.length > 0 && !workout.notes.startsWith("Weight basis")) {

        workout.notes = detailParts.join(" | ");

      }

      if (assumed && !workout.notes.includes("assumed")) {
        workout.notes = workout.notes ? workout.notes + " | " + assumed : assumed;
      }

      return workout;

    })
    .filter(workout => workout.exercise !== "");

}


function normalizeWellness(list) {

  if (!Array.isArray(list)) {
    return [];
  }

  const numericFields = [
    "weight", "water", "sleep", "energy", "mood",
    "stress", "hunger", "soreness", "steps", "period_day"
  ];

  const scoreFields = ["energy", "mood", "stress", "hunger", "soreness"];

  const textFields = ["cravings", "period_flow", "period_symptoms", "notes"];

  const result = [];

  list
    .filter(checkin => checkin && typeof checkin === "object")
    .slice(0, 5)
    .forEach(function(raw) {

      const checkin = {};

      numericFields.forEach(function(field) {

        let number = Number(raw[field]);

        if (raw[field] === null || raw[field] === "" || !Number.isFinite(number) || number < 0) {
          number = 0;
        }

        checkin[field] = number;

      });

      // Water is always litres.
      if (checkin.water > 20) {
        checkin.water = checkin.water / 1000;
      }

      if (checkin.weight > 300) checkin.weight = 0;
      if (checkin.sleep > 24) checkin.sleep = 0;
      if (checkin.steps > 100000) checkin.steps = 0;

      scoreFields.forEach(function(field) {
        if (checkin[field] > 10) checkin[field] = 10;
      });

      textFields.forEach(function(field) {
        checkin[field] = cleanText(raw[field], 300);
      });

      // A 0 means "not mentioned", not a real value (nobody
      // sleeps 0 hours or rates mood 0 out of 10). Save it as
      // blank so a later check-in on the same day doesn't
      // wipe out earlier values with zeros.
      numericFields.forEach(function(field) {
        if (checkin[field] === 0) checkin[field] = null;
      });

      const hasNumber = numericFields.some(field => checkin[field] !== null);
      const hasText = textFields.some(field => checkin[field] !== "");

      // Drop completely empty check-ins so they don't add blank rows.
      if (hasNumber || hasText) {
        result.push(checkin);
      }

    });

  return result;

}


// The sheet has one Notes column for food, so the portion and
// "estimated" flag are written into it in a readable way.
function foodNotesForSheet(food) {

  const parts = [];

  if (food.portion) {
    parts.push(food.portion);
  }

  if (food.estimated) {
    parts.push(
      food.similar_to
        ? `Estimated (similar to ${food.similar_to})`
        : "Estimated"
    );
  }

  if (food.notes) {
    parts.push(food.notes);
  }

  return parts.join(" · ");

}


async function saveEntries(res, userId, entryDate, type, foods, workouts, wellness) {

  const sheetFoods = foods.map(food =>
    Object.assign({}, food, { notes: foodNotesForSheet(food) })
  );

  const sheetsResponse = await fetch(
    process.env.GOOGLE_SHEETS_WEBHOOK_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: process.env.LUNA_SHEETS_SECRET,
        date: entryDate,
        userId: userId || "",
        foods: sheetFoods,
        workouts: workouts,
        wellness: wellness
      })
    }
  );

  const sheetsText = await sheetsResponse.text();

  let sheetsData;

  try {

    sheetsData = JSON.parse(sheetsText);

  } catch {

    return res.status(500).json({
      error: "Google Sheets did not return valid JSON.",
      debug: {
        httpStatus: sheetsResponse.status,
        response: sheetsText.substring(0, 500)
      }
    });

  }

  if (!sheetsResponse.ok || !sheetsData.success) {

    console.error(`[luna] save FAILED for ${userId} (${entryDate}): ${String(sheetsData.error || sheetsResponse.status).substring(0, 200)}`);

    return res.status(500).json({
      error: sheetsData.error || "Google Sheets rejected the request.",
      debug: {
        httpStatus: sheetsResponse.status,
        sheetsResponse: sheetsData
      }
    });

  }

  // One line per save, so "did it save?" can be checked in Vercel's logs.
  console.log(
    `[luna] saved for ${userId} (${entryDate}): ` +
    `${foods.length} food, ${workouts.length} workout, ${wellness.length} check-in`
  );

  return res.status(200).json({
    success: true,
    entryDate: entryDate,
    type: type,
    foods: foods,
    workouts: workouts,
    wellness: wellness,
    rowsAdded: sheetsData.rowsAdded || 0,
    foodRowsAdded: sheetsData.foodRowsAdded || 0,
    workoutRowsAdded: sheetsData.workoutRowsAdded || 0,
    wellnessRowsAdded: sheetsData.wellnessRowsAdded || 0
  });

}


// -----------------------------------------
// GEMINI CALL
// -----------------------------------------

const GEMINI_MODELS = [
  // Main model: Flash-Lite is built for fast data extraction, which is
  // what reading an entry is. Flash took ~11 s per entry even on low
  // thinking. The person checks every item on the confirm card anyway.
  { name: "gemini-3.5-flash-lite", thinkingLevel: null, timeoutMs: 12000 },
  // Backup if Flash-Lite is busy or slow.
  { name: "gemini-3.8-flash", thinkingLevel: "LOW", timeoutMs: 20000 }
];

async function callGeminiOnce(model, prompt, responseSchema, useThinkingLevel) {

  const generationConfig = {
    responseMimeType: "application/json",
    responseSchema: responseSchema,
    // No randomness: the same entry should give the same numbers.
    temperature: 0
  };

  if (useThinkingLevel && model.thinkingLevel) {
    generationConfig.thinkingConfig = { thinkingLevel: model.thinkingLevel };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), model.timeoutMs);

  try {

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model.name}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": process.env.GEMINI_API_KEY
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: generationConfig
        }),
        signal: controller.signal
      }
    );

    const data = await response.json().catch(() => ({}));

    return { status: response.status, ok: response.ok, data: data };

  } catch (error) {

    // Timed out or network problem.
    return { status: error.name === "AbortError" ? 408 : 0, ok: false, data: { error: { message: error.message } } };

  } finally {

    clearTimeout(timer);

  }

}

async function callGeminiWithFallback(prompt, responseSchema) {

  let attempts = 0;
  let last = null;

  for (const model of GEMINI_MODELS) {

    let useThinkingLevel = true;

    for (let attempt = 1; attempt <= 2; attempt++) {

      attempts++;

      last = await callGeminiOnce(model, prompt, responseSchema, useThinkingLevel);

      if (last.ok) {
        return { ok: true, model: model.name, attempts: attempts, data: last.data };
      }

      // If this model doesn't accept the thinking setting, try once without it.
      const message = String(last.data?.error?.message || "");

      if (last.status === 400 && useThinkingLevel && model.thinkingLevel && /thinking/i.test(message)) {
        useThinkingLevel = false;
        attempt--;
        continue;
      }

      console.error(`[luna] ${model.name} attempt ${attempt} failed (${last.status}): ${message.substring(0, 200)}`);

      // Busy: one short retry, then move to the backup model.
      if ((last.status === 503 || last.status === 429) && attempt === 1) {
        await new Promise(resolve => setTimeout(resolve, 700));
        continue;
      }

      break;

    }

  }

  return { ok: false, model: GEMINI_MODELS[GEMINI_MODELS.length - 1].name, attempts: attempts, data: last && last.data };

}
