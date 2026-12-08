/*
 * Luna — Google Sheets backend
 *
 * BEFORE SAVING: put your real secret back on the next line
 * (copy it from your current Code.gs). Everything else can be
 * pasted as-is.
 */

const LUNA_SECRET = "PASTE_YOUR_REAL_SECRET_HERE";

const SPREADSHEET_ID =
  "1kZHKS_HJbwyklQjerkrNqCDo-b3nil311c6asHmh2Kw";

/*
 * How many days of history the dashboard sends back.
 * The app shows at most 30 days, so 60 leaves headroom.
 */
const DASHBOARD_DEFAULT_DAYS = 60;

const SHEET_NAMES = {
  food: "Food Log",
  workout: "Workout",
  wellness: "Daily Check-in"
};

/*
 * PROFILE TAB
 *
 * Leave this blank and the script finds the profile tab
 * by its headers ("User ID" and "Height CM"). Or type the
 * tab's exact name between the quotes.
 */
const PROFILE_SHEET_NAME = "";

/*
 * Profile columns, matched by header text (not position),
 * ignoring capitals and extra spaces.
 */
const PROFILE_COLUMNS = {
  userId: "User ID",
  email: "Email Id",
  name: "Name",
  gender: "Gender",
  age: "Age",
  heightCm: "Height CM",
  currentWeight: "Current Weight",
  goalWeight: "Goal Weight",
  activityLevel: "Activity Level",
  dietaryPreference: "Dietary Preference",
  injuries: "Injuries",
  medical: "Medical Cond.",
  bmr: "BMR",
  maintenance: "Maintenance Cal",
  fatLoss: "Fat Loss Calories",
  proteinTarget: "Protein Target",
  calorieTarget: "Calorie Target",
  stepsGoal: "Steps Goal",
  customCalorieTarget: "Custom Calorie Target"
};

// Filled in by the script (unless the column has formulas).
const CALCULATED_FIELDS = [
  "bmr",
  "maintenance",
  "fatLoss",
  "proteinTarget",
  "calorieTarget"
];

const DEFAULT_STEPS_GOAL = 8000;


function doPost(e) {

  try {

    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({
        success: false,
        error: "No POST data received."
      });
    }

    const data = JSON.parse(e.postData.contents);

    if (data.token !== LUNA_SECRET) {
      return jsonResponse({
        success: false,
        error: "Unauthorized request."
      });
    }

    // Open the spreadsheet ONCE per request and reuse it.
    const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);

    if (data.action === "saveProfile") {
      return saveProfile(spreadsheet, data.userId || "", data.profile || {});
    }

    if (data.action === "feedback") {
      return saveFeedback(spreadsheet, data);
    }

    const sheets = getLunaSheets(spreadsheet);

    if (sheets.error) {
      return jsonResponse({
        success: false,
        error: sheets.error
      });
    }

    if (data.action === "deleteEntry") {
      return deleteEntry(spreadsheet, sheets, data);
    }

    if (data.action === "admin") {
      return getAdminData(spreadsheet, sheets, data.days);
    }

    if (data.action === "dashboard") {
      return getDashboardData(
        spreadsheet,
        sheets,
        data.userId || "",
        data.days
      );
    }

    return logEntry(spreadsheet, sheets, data);

  } catch (error) {

    return jsonResponse({
      success: false,
      error: error.message
    });

  }

}


function getLunaSheets(spreadsheet) {

  const food = spreadsheet.getSheetByName(SHEET_NAMES.food);
  const workout = spreadsheet.getSheetByName(SHEET_NAMES.workout);
  const wellness = spreadsheet.getSheetByName(SHEET_NAMES.wellness);

  if (!food) return { error: 'Sheet "' + SHEET_NAMES.food + '" not found.' };
  if (!workout) return { error: 'Sheet "' + SHEET_NAMES.workout + '" not found.' };
  if (!wellness) return { error: 'Sheet "' + SHEET_NAMES.wellness + '" not found.' };

  return { food: food, workout: workout, wellness: wellness };

}


/*
 * LOGGING
 */

function logEntry(spreadsheet, sheets, data) {

  const timezone = spreadsheet.getSpreadsheetTimeZone();

  const foods = Array.isArray(data.foods) ? data.foods : [];
  const workouts = Array.isArray(data.workouts) ? data.workouts : [];
  const wellness = Array.isArray(data.wellness) ? data.wellness : [];

  const userId = data.userId || "";
  const date = resolveEntryDate(data.date, timezone);

  const foodRows = foods.map(function(food) {
    return [
      date,
      food.meal_time || "",
      food.meal_type || "",
      food.food_item || "",
      food.quantity_grams ?? "",
      food.calories ?? "",
      food.protein ?? "",
      food.carbs ?? "",
      food.fat ?? "",
      food.fiber ?? "",
      food.notes || "",
      userId,
      "",
      ""
    ];
  });

  const workoutRows = workouts.map(function(workout) {
    return [
      date,
      workout.exercise || "",
      workout.muscle_group || "",
      workout.set_number ?? "",
      workout.reps_completed ?? "",
      workout.weight_value ?? "",
      workout.weight_type || "",
      workout.set_result || "",
      workout.duration_mins ?? "",
      workout.notes || "",
      workout.estimated_workout_calories ?? "",
      userId,
      "",
      ""
    ];
  });

  const wellnessRows = wellness.map(function(checkin) {
    return [
      date,
      checkin.weight ?? "",
      checkin.water ?? "",
      checkin.sleep ?? "",
      checkin.energy ?? "",
      checkin.mood ?? "",
      checkin.stress ?? "",
      checkin.hunger ?? "",
      checkin.cravings || "",
      checkin.soreness ?? "",
      checkin.steps ?? "",
      checkin.period_day ?? "",
      checkin.period_flow || "",
      checkin.period_symptoms || "",
      checkin.notes || "",
      userId,
      "",
      ""
    ];
  });

  // Lock so two entries saved at the same moment
  // can't write into the same rows.
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);

  try {
    appendRows(sheets.food, foodRows);
    appendRows(sheets.workout, workoutRows);
    appendRows(sheets.wellness, wellnessRows);
  } finally {
    lock.releaseLock();
  }

  // A weight logged for today also updates the profile,
  // so targets follow the person's current weight.
  const entryDateKey = Utilities.formatDate(date, timezone, "yyyy-MM-dd");
  const todayKey = Utilities.formatDate(new Date(), timezone, "yyyy-MM-dd");

  let profileUpdated = false;

  if (entryDateKey === todayKey) {

    const latestWeight = wellness
      .map(function(checkin) { return Number(checkin.weight); })
      .filter(function(weight) { return weight >= 25 && weight <= 300; })
      .pop();

    if (latestWeight) {
      try {
        profileUpdated = updateProfileWeight(spreadsheet, userId, latestWeight);
      } catch (error) {
        // The entry is saved either way.
      }
    }

  }

  return jsonResponse({
    success: true,
    entryDate: entryDateKey,
    profileUpdated: profileUpdated,
    receivedFoods: foods.length,
    receivedWorkouts: workouts.length,
    receivedWellness: wellness.length,
    foodRowsAdded: foodRows.length,
    workoutRowsAdded: workoutRows.length,
    wellnessRowsAdded: wellnessRows.length,
    rowsAdded: foodRows.length + workoutRows.length + wellnessRows.length,
    spreadsheetName: spreadsheet.getName(),
    foodSheetName: sheets.food.getName(),
    workoutSheetName: sheets.workout.getName(),
    wellnessSheetName: sheets.wellness.getName(),
    workoutLastRow: sheets.workout.getLastRow(),
    wellnessLastRow: sheets.wellness.getLastRow()
  });

}


/*
 * Writes all rows for one sheet in a single call,
 * instead of one appendRow call per row.
 */
function appendRows(sheet, rows) {

  if (!rows.length) {
    return;
  }

  sheet
    .getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length)
    .setValues(rows);

}


/*
 * Turns "2026-10-15" into a real date in the
 * spreadsheet's timezone. Anything else (missing,
 * malformed, or in the future) falls back to now.
 */
function resolveEntryDate(value, timezone) {

  const now = new Date();

  if (typeof value !== "string") {
    return now;
  }

  const text = value.trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return now;
  }

  const todayKey = Utilities.formatDate(now, timezone, "yyyy-MM-dd");

  if (text > todayKey) {
    return now;
  }

  // Midday avoids any edge case around midnight.
  return Utilities.parseDate(text + " 12:00", timezone, "yyyy-MM-dd HH:mm");

}


/*
 * DASHBOARD
 */

function getDashboardData(spreadsheet, sheets, userId, days) {

  const timezone = spreadsheet.getSpreadsheetTimeZone();

  const windowDays = Math.min(
    Math.max(Number(days) || DASHBOARD_DEFAULT_DAYS, 1),
    400
  );

  const cutoff = Utilities.formatDate(
    new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000),
    timezone,
    "yyyy-MM-dd"
  );

  let profile = null;

  try {
    profile = getProfile(spreadsheet, userId);
  } catch (error) {
    // The dashboard still loads without a profile.
  }

  return jsonResponse({
    success: true,
    userId: userId,
    profile: profile,
    foods: getSheetRows(sheets.food, userId, timezone, cutoff),
    workouts: getSheetRows(sheets.workout, userId, timezone, cutoff),
    wellness: getSheetRows(sheets.wellness, userId, timezone, cutoff)
  });

}


/*
 * Reads one sheet and returns this user's rows from
 * the cutoff date onwards. The user check happens first,
 * so other people's rows cost almost nothing.
 */
function getSheetRows(sheet, userId, timezone, cutoff) {

  const values = sheet.getDataRange().getValues();

  if (values.length <= 1) {
    return [];
  }

  const headers = values[0].map(function(header) {
    return String(header).trim();
  });

  const userColumn = headers.indexOf("User Id");
  const dateColumn = headers.indexOf("Date");
  const wantedUser = String(userId || "").trim();

  const rows = [];

  for (let i = 1; i < values.length; i++) {

    const row = values[i];

    if (wantedUser) {
      if (userColumn === -1) continue;
      if (String(row[userColumn] || "").trim() !== wantedUser) continue;
    }

    let dateValue = dateColumn === -1 ? "" : row[dateColumn];

    if (dateValue instanceof Date) {
      dateValue = Utilities.formatDate(dateValue, timezone, "yyyy-MM-dd");
    }

    if (
      cutoff &&
      typeof dateValue === "string" &&
      /^\d{4}-\d{2}-\d{2}/.test(dateValue) &&
      dateValue.slice(0, 10) < cutoff
    ) {
      continue;
    }

    const item = {};

    headers.forEach(function(header, index) {
      item[header] = index === dateColumn ? dateValue : row[index];
    });

    // Sheet row number, so the app can delete this exact entry.
    item._row = i + 1;

    rows.push(item);

  }

  return rows;

}


/*
 * FEEDBACK ("Report a problem" in the app)
 * Saved to a "Feedback" tab, created the first time it's needed.
 */
const FEEDBACK_SHEET_NAME = "Feedback";
const FEEDBACK_HEADERS = ["Timestamp", "User Id", "Message", "Context", "Status"];

function getFeedbackSheet(spreadsheet, create) {

  let sheet = spreadsheet.getSheetByName(FEEDBACK_SHEET_NAME);

  if (!sheet && create) {
    sheet = spreadsheet.insertSheet(FEEDBACK_SHEET_NAME);
    sheet.getRange(1, 1, 1, FEEDBACK_HEADERS.length).setValues([FEEDBACK_HEADERS]);
    sheet.setFrozenRows(1);
  }

  return sheet;

}

function saveFeedback(spreadsheet, data) {

  const message = String(data.message || "").trim().substring(0, 2000);

  if (!message) {
    return jsonResponse({ success: false, error: "Please describe the problem." });
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);

  try {

    const sheet = getFeedbackSheet(spreadsheet, true);

    sheet.appendRow([
      new Date(),
      String(data.userId || "").trim().substring(0, 100),
      message,
      String(data.context || "").substring(0, 5000),
      "New"
    ]);

  } finally {
    lock.releaseLock();
  }

  return jsonResponse({ success: true });

}


/*
 * ADMIN
 * Everyone's entries from the last N days, people's names from the
 * profile tab, and recent feedback. Only the app's admin page asks for
 * this, and it checks its own passcode first.
 */
function getAdminData(spreadsheet, sheets, days) {

  const timezone = spreadsheet.getSpreadsheetTimeZone();

  const windowDays = Math.min(Math.max(Number(days) || 120, 7), 400);

  const cutoff = Utilities.formatDate(
    new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000),
    timezone,
    "yyyy-MM-dd"
  );

  const people = [];

  try {

    const table = readProfileTable(spreadsheet, false);

    if (table && table.columns.userId !== -1) {
      table.values.slice(1).forEach(function(row) {
        const userId = String(row[table.columns.userId] || "").trim();
        if (!userId) return;
        people.push({
          userId: userId,
          name: String(cell(table, row, "name") || "").trim()
        });
      });
    }

  } catch (error) {
    // Admin page still works without names.
  }

  let feedback = [];

  const feedbackSheet = getFeedbackSheet(spreadsheet, false);

  if (feedbackSheet && feedbackSheet.getLastRow() > 1) {

    const first = Math.max(2, feedbackSheet.getLastRow() - 99);
    const values = feedbackSheet
      .getRange(first, 1, feedbackSheet.getLastRow() - first + 1, FEEDBACK_HEADERS.length)
      .getValues();

    feedback = values.reverse().map(function(row) {
      return {
        time: row[0] instanceof Date
          ? Utilities.formatDate(row[0], timezone, "yyyy-MM-dd HH:mm")
          : String(row[0]),
        userId: String(row[1] || ""),
        message: String(row[2] || ""),
        context: String(row[3] || ""),
        status: String(row[4] || "")
      };
    });

  }

  return jsonResponse({
    success: true,
    today: Utilities.formatDate(new Date(), timezone, "yyyy-MM-dd"),
    people: people,
    foods: getSheetRows(sheets.food, "", timezone, cutoff),
    workouts: getSheetRows(sheets.workout, "", timezone, cutoff),
    wellness: getSheetRows(sheets.wellness, "", timezone, cutoff),
    feedback: feedback
  });

}


/*
 * DELETE ONE ENTRY
 *
 * The app sends the sheet row number it got from the dashboard,
 * plus the User ID, date and item name it expects to find there.
 * The row is only deleted if all of them still match, so a row
 * that moved (because something above it was deleted) or belongs
 * to someone else is never removed by mistake.
 */
function deleteEntry(spreadsheet, sheets, data) {

  const sheet = sheets[data.type];
  const rowNumber = Number(data.row);
  const wantedUser = String(data.userId || "").trim();

  if (!sheet || ["food", "workout", "wellness"].indexOf(data.type) === -1) {
    return jsonResponse({ success: false, error: "Unknown entry type." });
  }

  if (!wantedUser) {
    return jsonResponse({ success: false, error: "User ID is required." });
  }

  if (!Number.isInteger(rowNumber) || rowNumber < 2) {
    return jsonResponse({ success: false, error: "Invalid entry." });
  }

  const timezone = spreadsheet.getSpreadsheetTimeZone();

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);

  try {

    if (rowNumber > sheet.getLastRow()) {
      return jsonResponse({ success: false, error: "That entry has changed. Refresh and try again." });
    }

    const width = sheet.getLastColumn();

    const headers = sheet.getRange(1, 1, 1, width).getValues()[0].map(function(header) {
      return String(header).trim();
    });

    const row = sheet.getRange(rowNumber, 1, 1, width).getValues()[0];

    const userColumn = headers.indexOf("User Id");
    const dateColumn = headers.indexOf("Date");

    let rowDate = dateColumn === -1 ? "" : row[dateColumn];

    if (rowDate instanceof Date) {
      rowDate = Utilities.formatDate(rowDate, timezone, "yyyy-MM-dd");
    }

    const sameUser = userColumn !== -1 && String(row[userColumn] || "").trim() === wantedUser;
    const sameDate = !data.date || String(rowDate).slice(0, 10) === String(data.date);
    const wantedName = String(data.name || "").trim().toLowerCase();
    const sameName = !wantedName || row.some(function(value) {
      return String(value).trim().toLowerCase() === wantedName;
    });

    if (!sameUser || !sameDate || !sameName) {
      return jsonResponse({ success: false, error: "That entry has changed. Refresh and try again." });
    }

    sheet.deleteRow(rowNumber);

    return jsonResponse({ success: true, deleted: 1 });

  } finally {
    lock.releaseLock();
  }

}


/*
 * PROFILE — finding and reading the tab
 */

function normaliseHeader(text) {
  return String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
}


function findProfileSheet(spreadsheet) {

  if (PROFILE_SHEET_NAME) {
    return spreadsheet.getSheetByName(PROFILE_SHEET_NAME);
  }

  const sheets = spreadsheet.getSheets();
  const userIdHeader = normaliseHeader(PROFILE_COLUMNS.userId);
  const heightHeader = normaliseHeader(PROFILE_COLUMNS.heightCm);

  for (let i = 0; i < sheets.length; i++) {

    const lastColumn = sheets[i].getLastColumn();

    if (lastColumn < 2) continue;

    const headers = sheets[i]
      .getRange(1, 1, 1, lastColumn)
      .getValues()[0]
      .map(normaliseHeader);

    if (headers.indexOf(userIdHeader) !== -1 && headers.indexOf(heightHeader) !== -1) {
      return sheets[i];
    }

  }

  return null;

}


/*
 * Returns { sheet, values, columns, formulaColumns }.
 * columns maps each PROFILE_COLUMNS key to its 0-based
 * index (or -1). Adds a "Steps Goal" column at the end
 * of the headers if asked to.
 */
function readProfileTable(spreadsheet, addMissingStepsColumn) {

  const sheet = findProfileSheet(spreadsheet);

  if (!sheet) {
    return null;
  }

  let values = sheet.getDataRange().getValues();
  let headers = values[0].map(normaliseHeader);

  if (addMissingStepsColumn && headers.indexOf(normaliseHeader(PROFILE_COLUMNS.stepsGoal)) === -1) {

    let lastUsed = headers.length;
    while (lastUsed > 0 && headers[lastUsed - 1] === "") lastUsed--;

    sheet.getRange(1, lastUsed + 1).setValue(PROFILE_COLUMNS.stepsGoal);

    values = sheet.getDataRange().getValues();
    headers = values[0].map(normaliseHeader);

  }

  const columns = {};

  Object.keys(PROFILE_COLUMNS).forEach(function(key) {
    columns[key] = headers.indexOf(normaliseHeader(PROFILE_COLUMNS[key]));
  });

  // Which columns are driven by formulas (never overwritten).
  const width = values[0].length;
  const formulaColumns = new Array(width).fill(false);

  if (values.length > 1) {

    const formulas = sheet.getRange(2, 1, values.length - 1, width).getFormulas();

    formulas.forEach(function(row) {
      row.forEach(function(formula, c) {
        if (formula !== "") formulaColumns[c] = true;
      });
    });

  }

  return {
    sheet: sheet,
    values: values,
    columns: columns,
    formulaColumns: formulaColumns
  };

}


function findProfileRowIndex(table, userId) {

  const wantedUser = String(userId || "").trim();

  if (!wantedUser || table.columns.userId === -1) {
    return -1;
  }

  for (let i = 1; i < table.values.length; i++) {
    if (String(table.values[i][table.columns.userId] || "").trim() === wantedUser) {
      return i;
    }
  }

  return -1;

}


function cell(table, row, key) {

  const index = table.columns[key];

  if (index === -1 || index >= row.length) {
    return "";
  }

  return row[index];

}


function profileNumber(value) {

  if (value === null || value === undefined || value === "") {
    return null;
  }

  const number = Number(String(value).replace(/[^\d.\-]/g, ""));

  return Number.isFinite(number) && number !== 0 ? number : null;

}


function getProfile(spreadsheet, userId) {

  const table = readProfileTable(spreadsheet, false);

  if (!table) {
    return null;
  }

  const rowIndex = findProfileRowIndex(table, userId);

  if (rowIndex === -1) {
    return null;
  }

  return profileFromRow(table, table.values[rowIndex]);

}


function profileFromRow(table, row) {

  const profile = {
    name: String(cell(table, row, "name") || ""),
    email: String(cell(table, row, "email") || ""),
    gender: String(cell(table, row, "gender") || ""),
    age: profileNumber(cell(table, row, "age")),
    heightCm: profileNumber(cell(table, row, "heightCm")),
    currentWeight: profileNumber(cell(table, row, "currentWeight")),
    goalWeight: profileNumber(cell(table, row, "goalWeight")),
    activityLevel: String(cell(table, row, "activityLevel") || ""),
    dietaryPreference: String(cell(table, row, "dietaryPreference") || ""),
    injuries: String(cell(table, row, "injuries") || ""),
    medical: String(cell(table, row, "medical") || ""),
    bmr: profileNumber(cell(table, row, "bmr")),
    maintenance: profileNumber(cell(table, row, "maintenance")),
    fatLoss: profileNumber(cell(table, row, "fatLoss")),
    proteinTarget: profileNumber(cell(table, row, "proteinTarget")),
    calorieTarget: profileNumber(cell(table, row, "calorieTarget")),
    stepsGoal: profileNumber(cell(table, row, "stepsGoal")) || DEFAULT_STEPS_GOAL,
    customCalorieTarget: profileNumber(cell(table, row, "customCalorieTarget"))
  };

  // Fill any targets the sheet doesn't have.
  const calculated = calculateTargets(profile);

  CALCULATED_FIELDS.forEach(function(field) {
    if (profile[field] === null && calculated[field] !== null) {
      profile[field] = calculated[field];
    }
  });

  profile.goal = calculated.goal;
  profile.note = calculated.note;
  profile.isAdult = calculated.isAdult;

  // Safety rules apply to what the app shows, even when the
  // targets come from the sheet's own formulas.
  if (calculated.isAdult === false) {
    profile.calorieTarget = null;
    profile.proteinTarget = null;
    profile.fatLoss = null;
  } else if (calculated.isAdult === true && calculated.goal === "lose" && calculated.note) {
    profile.calorieTarget = profile.maintenance || calculated.maintenance;
  }

  return profile;

}


/*
 * TARGETS
 *
 * Mifflin-St Jeor resting burn x activity level.
 * Safety rules:
 *  - under 18: no calorie or protein targets
 *  - no calorie cut if BMI is under 18.5, or if the goal
 *    weight would put BMI under 18.5
 *  - calorie target never below 1,500 (men) / 1,200 (others)
 */
function activityFactor(text) {

  const value = String(text || "").toLowerCase();

  if (/sedent|little|desk|none/.test(value)) return 1.2;
  if (/light/.test(value)) return 1.375;
  if (/moder/.test(value)) return 1.55;
  if (/very|extra|hard|intense|athlete|active/.test(value)) return 1.725;

  return 1.2;

}


function genderKey(text) {

  const value = String(text || "").trim().toLowerCase();

  if (/^m/.test(value)) return "male";
  if (/^f/.test(value)) return "female";

  return "other";

}


function roundTo(value, step) {
  return Math.round(value / step) * step;
}


function calculateTargets(profile) {

  const empty = {
    bmr: null,
    maintenance: null,
    fatLoss: null,
    proteinTarget: null,
    calorieTarget: null,
    goal: "",
    note: "",
    isAdult: null
  };

  const age = profile.age;
  const height = profile.heightCm;
  const weight = profile.currentWeight;
  const goalWeight = profile.goalWeight;

  if (!age || !height || !weight) {
    empty.note = "Add age, height and current weight to see targets.";
    return empty;
  }

  let goal = "maintain";

  if (goalWeight && goalWeight < weight - 0.5) goal = "lose";
  if (goalWeight && goalWeight > weight + 0.5) goal = "gain";

  if (age < 18) {
    empty.goal = goal;
    empty.isAdult = false;
    empty.note = "Calorie and protein targets are only calculated for adults (18+).";
    return empty;
  }

  const sex = genderKey(profile.gender);
  const sexAdjustment = sex === "male" ? 5 : sex === "female" ? -161 : -78;
  const floor = sex === "male" ? 1500 : 1200;
  const factor = activityFactor(profile.activityLevel);

  const bmr = 10 * weight + 6.25 * height - 5 * age + sexAdjustment;
  const maintenance = bmr * factor;
  const fatLoss = Math.max(maintenance - 500, floor);

  const heightM = height / 100;
  const bmi = weight / (heightM * heightM);
  const goalBmi = goalWeight ? goalWeight / (heightM * heightM) : null;

  let calorieTarget = maintenance;
  let note = "";

  if (goal === "lose") {

    if (bmi < 18.5 || (goalBmi !== null && goalBmi < 18.5)) {
      note = "No calorie cut set: the current or goal weight is below a healthy BMI of 18.5.";
    } else {
      calorieTarget = fatLoss;
    }

  } else if (goal === "gain") {

    calorieTarget = maintenance + 300;

  }

  // A target set by a coach or dietitian replaces the formula,
  // except where the safety rule above applies.
  if (profile.customCalorieTarget && !note) {
    calorieTarget = profile.customCalorieTarget;
  }

  // Protein: 1.8 g per kg of the lower of current and goal weight
  // (same as the sheet's Protein Target formula).
  const proteinWeight = goalWeight ? Math.min(weight, goalWeight) : weight;
  const proteinPerKg = 1.8;

  return {
    bmr: Math.round(bmr),
    maintenance: roundTo(maintenance, 10),
    fatLoss: roundTo(fatLoss, 10),
    proteinTarget: Math.round(proteinWeight * proteinPerKg),
    calorieTarget: roundTo(calorieTarget, 10),
    goal: goal,
    note: note,
    isAdult: true
  };

}


/*
 * PROFILE — saving
 *
 * Writes the given fields into the user's row (adding a
 * row if they're new) and recalculates the targets.
 * Columns that hold formulas are never overwritten.
 */
/*
 * The first row with no User ID and none of the main
 * details filled in. New profiles go here, so they land
 * inside the rows the sheet's formulas already cover.
 */
const PROFILE_KEY_FIELDS = [
  "userId",
  "name",
  "email",
  "age",
  "heightCm",
  "currentWeight"
];

function findEmptyProfileRow(table) {

  for (let i = 1; i < table.values.length; i++) {

    const row = table.values[i];

    const isEmpty = PROFILE_KEY_FIELDS.every(function(key) {
      const value = cell(table, row, key);
      return value === "" || value === null || String(value).trim() === "";
    });

    if (isEmpty) {
      return i;
    }

  }

  return -1;

}


/*
 * If a formula column is empty in this row, copy the
 * formula down from row 2 (Sheets adjusts the row numbers).
 */
function fillMissingFormulas(table, sheetRow) {

  if (sheetRow <= 2) {
    return;
  }

  table.formulaColumns.forEach(function(isFormula, c) {

    if (!isFormula) return;

    const target = table.sheet.getRange(sheetRow, c + 1);

    if (target.getFormula()) return;

    const source = table.sheet.getRange(2, c + 1);

    if (source.getFormula()) {
      source.copyTo(target);
    }

  });

}


function writeProfileRow(table, rowIndex, updates) {

  const sheet = table.sheet;
  const width = table.values[0].length;

  if (rowIndex === -1) {
    rowIndex = findEmptyProfileRow(table);
  }

  const isNewRow = rowIndex === -1;
  const sheetRow = isNewRow ? table.values.length + 1 : rowIndex + 1;

  const row = isNewRow
    ? new Array(width).fill("")
    : table.values[rowIndex].slice();

  Object.keys(updates).forEach(function(key) {
    const index = table.columns[key];
    if (index !== -1 && updates[key] !== undefined) {
      row[index] = updates[key] === null ? "" : updates[key];
    }
  });

  // Recalculate from the row's inputs (age, height, weight...).
  const calculated = calculateTargets({
    age: profileNumber(cell(table, row, "age")),
    heightCm: profileNumber(cell(table, row, "heightCm")),
    currentWeight: profileNumber(cell(table, row, "currentWeight")),
    goalWeight: profileNumber(cell(table, row, "goalWeight")),
    gender: cell(table, row, "gender"),
    activityLevel: cell(table, row, "activityLevel"),
    customCalorieTarget: profileNumber(cell(table, row, "customCalorieTarget"))
  });

  CALCULATED_FIELDS.forEach(function(field) {
    const index = table.columns[field];
    if (index !== -1) {
      row[index] = calculated[field] === null ? "" : calculated[field];
    }
  });

  // Write each run of non-formula columns in one call.
  let start = 0;

  while (start < width) {

    if (table.formulaColumns[start]) {
      start++;
      continue;
    }

    let end = start;
    while (end + 1 < width && !table.formulaColumns[end + 1]) end++;

    sheet
      .getRange(sheetRow, start + 1, 1, end - start + 1)
      .setValues([row.slice(start, end + 1)]);

    start = end + 1;

  }

  fillMissingFormulas(table, sheetRow);

  SpreadsheetApp.flush();

  // Read the row back so formula columns show their results.
  const saved = sheet.getRange(sheetRow, 1, 1, width).getValues()[0];

  return profileFromRow(table, saved);

}


function saveProfile(spreadsheet, userId, input) {

  const wantedUser = String(userId || "").trim();

  if (!wantedUser) {
    return jsonResponse({
      success: false,
      error: "User ID is required."
    });
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);

  try {

    const table = readProfileTable(spreadsheet, true);

    if (!table) {
      return jsonResponse({
        success: false,
        error: 'Profile tab not found. It needs "User ID" and "Height CM" headers in row 1.'
      });
    }

    const rowIndex = findProfileRowIndex(table, wantedUser);

    const profile = writeProfileRow(table, rowIndex, {
      userId: wantedUser,
      email: input.email,
      name: input.name,
      gender: input.gender,
      age: input.age,
      heightCm: input.heightCm,
      currentWeight: input.currentWeight,
      goalWeight: input.goalWeight,
      activityLevel: input.activityLevel,
      dietaryPreference: input.dietaryPreference,
      injuries: input.injuries,
      medical: input.medical,
      stepsGoal: input.stepsGoal,
      customCalorieTarget: input.customCalorieTarget
    });

    return jsonResponse({
      success: true,
      userId: wantedUser,
      profile: profile
    });

  } finally {
    lock.releaseLock();
  }

}


function updateProfileWeight(spreadsheet, userId, weight) {

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);

  try {

    const table = readProfileTable(spreadsheet, false);

    if (!table) {
      return false;
    }

    const rowIndex = findProfileRowIndex(table, userId);

    if (rowIndex === -1) {
      return false;
    }

    writeProfileRow(table, rowIndex, { currentWeight: weight });

    return true;

  } finally {
    lock.releaseLock();
  }

}


function jsonResponse(data) {

  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);

}


/*
 * TEST — run this from the Apps Script editor:
 * pick "testLuna" in the function dropdown at the
 * top, then click Run. The result appears in the
 * Execution log at the bottom of the screen.
 * It only reads; it doesn't change your sheet.
 */
function testLuna() {

  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  lock.releaseLock();
  Logger.log("Step 1 OK: permissions are fine.");

  const result = doPost({
    postData: {
      contents: JSON.stringify({
        token: LUNA_SECRET,
        action: "dashboard",
        userId: "zz_test_user"
      })
    }
  });

  Logger.log("Step 2 result: " + result.getContent());

  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);
  const table = readProfileTable(spreadsheet, false);

  if (!table) {
    Logger.log('Step 3 PROBLEM: no profile tab found with "User ID" and "Height CM" headers.');
    return;
  }

  const missing = Object.keys(PROFILE_COLUMNS).filter(function(key) {
    return table.columns[key] === -1;
  }).map(function(key) {
    return PROFILE_COLUMNS[key];
  });

  const formulaTargets = CALCULATED_FIELDS.filter(function(field) {
    const index = table.columns[field];
    return index !== -1 && table.formulaColumns[index];
  }).map(function(field) {
    return PROFILE_COLUMNS[field];
  });

  const filled = table.values.slice(1).filter(function(row) {
    return String(row[table.columns.userId] || "").trim() !== "";
  }).length;

  const emptyRow = findEmptyProfileRow(table);

  Logger.log('Step 3 OK: profile tab is "' + table.sheet.getName() + '" with ' + filled + " people filled in.");
  Logger.log("Columns not found: " + (missing.length ? missing.join(", ") : "none"));
  Logger.log("Target columns with formulas (left alone): " + (formulaTargets.length ? formulaTargets.join(", ") : "none"));
  Logger.log("A new profile would be saved in row " + (emptyRow === -1 ? table.values.length + 1 : emptyRow + 1) + ".");

  // Step 4: what the formulas expect, so the app writes matching values.
  CALCULATED_FIELDS.forEach(function(field) {

    const index = table.columns[field];

    if (index === -1 || !table.formulaColumns[index]) return;

    const formula = table.sheet.getRange(2, index + 1).getFormula();

    Logger.log("Step 4 formula in " + PROFILE_COLUMNS[field] + " (row 2): " + formula);

  });

  ["gender", "activityLevel"].forEach(function(field) {

    const index = table.columns[field];

    if (index === -1) return;

    const values = {};

    table.values.slice(1).forEach(function(row) {
      const value = String(row[index] || "").trim();
      if (value) values[value] = true;
    });

    Logger.log("Step 4 values used in " + PROFILE_COLUMNS[field] + ": " + (Object.keys(values).slice(0, 15).join(" | ") || "(none yet)"));

  });

}