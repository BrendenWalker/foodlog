import { dateFromKey, targetRecordFor, todayKey } from "./dates.js";
import {
  bindSyncLifecycle,
  downloadServerToLocal,
  healthShortcutRunUrl,
  loadHealthShortcutName,
  loadSyncConfig,
  noteLocalWrite,
  pendingCount,
  saveHealthShortcutName,
  saveSyncConfig,
  syncEnabled,
  syncNow,
  uploadLocalToServer,
} from "./sync.js";
import {
  ACTIVITY_LEVELS,
  BODY_LIMITS,
  CATEGORY_NAME_MAX,
  LOSS_RATES,
  activityFactor,
  addEntry,
  applyTrendAdjust,
  calorieFloor,
  dailyTargetCalories,
  defaultCategories,
  compositeFoodIds,
  deleteActiveEnergy,
  deleteEntry,
  deleteFood,
  deleteWeight,
  deleteWeightGoal,
  burnScale,
  effectiveDailyTarget,
  ensureDefaultTarget,
  exportAll,
  loadCategories,
  loadDistribution,
  loadMealDraft,
  emptyMealDraft,
  clearMealDraft,
  saveMealDraft,
  GRAM_MAX,
  MEAL_LINES_MAX,
  MEAL_NAME_MAX,
  getActiveEnergy,
  getAllFoodComponents,
  getComponentsByFoodId,
  gramsForKcal,
  gramsInServing,
  scaleByGrams,
  getAllFoods,
  getAllWeightGoals,
  getAllWeights,
  getEntriesByDate,
  getRecentFoods,
  getTargets,
  moveFoodsToCategory,
  mealRemainders,
  onLocalWrite,
  paceCap,
  paceKcal,
  parseActiveEnergy,
  parsePounds,
  parsePositiveInt,
  putEntry,
  replaceAll,
  SERVING_MAX,
  saveCategories,
  saveDistribution,
  saveFood,
  saveFoodWithComponents,
  saveWeight,
  saveWeightGoal,
  scaleServing,
  scaledActiveEnergy,
  sedentaryBaseCalories,
  servingText,
  setActiveEnergy,
  profileFromTarget,
  setTarget,
  targetAdjust,
  targetMode,
  targetOffset,
  validProfile,
  validateImport,
} from "./db.js";
import {
  daysToGoal,
  goalProgress,
  latestTrend,
  progressGoals,
  rateMeetsTarget,
  totalLoss,
  trendSeries,
  weeklyRate,
} from "./weight.js";

const TITLES = {
  today: "Today",
  meal: "Meal",
  weight: "Weight",
  library: "Library",
  settings: "Settings",
  categories: "Categories",
  select: "Add from Library",
  calories: "Calories",
  goals: "Goals",
  distribution: "Distribution",
  sync: "Sync Settings",
  import: "Import/Export",
};

const PARENT = {
  "food-form": "library",
  select: "today",
  serve: "select",
  calories: "settings",
  goals: "settings",
  distribution: "settings",
  categories: "settings",
  sync: "settings",
  import: "settings",
};

const SCREEN_ICONS = {
  today: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  meal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11h16v2a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6v-2z"/><path d="M8 11V8M12 11V6M16 11V8"/></svg>',
  library: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h6v14H4zM10 5h6v14h-6zM16 7h4v12h-4"/></svg>',
  weight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M12 9v4M9 16h6"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"/></svg>',
};

const STATUS_VIEWS = new Set(["today", "meal", "select", "serve"]);

let view = "today";
let foods = [];
let categories = defaultCategories();
let editingCategoryId = null;
let deletingCategoryId = null;
let categoryMovePending = false;
let editingId = null;
let weightTab = "progress";
let undoEntry = null;
let undoTimer = 0;
let settingsTarget = null;
let settingsTried = false;
let settingsTrendLb = null;
let settingsSeries = [];
let servingFood = null;
let mealDraft = null;
let mealSession = null;
let mealWindowLeft = null;
let mealLibraryKey = "";
let mealLibrarySaving = false;
let compositeIds = new Set();

const $ = (id) => document.getElementById(id);

function formatNum(value) {
  return Number(value).toLocaleString();
}

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function formatDayLabel(dateKey, now = new Date()) {
  const date = dateFromKey(dateKey);
  const options =
    date.getFullYear() === now.getFullYear()
      ? { month: "short", day: "numeric" }
      : { month: "short", day: "numeric", year: "numeric" };
  return date.toLocaleDateString(undefined, options);
}

function formatDayLong(dateKey) {
  return dateFromKey(dateKey).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function setError(id, message) {
  const node = $(id);
  node.hidden = !message;
  node.textContent = message || "";
}

function setList(listId, emptyId, nodes, emptyText) {
  const list = $(listId);
  const empty = $(emptyId);
  list.replaceChildren(...nodes);
  const isEmpty = nodes.length === 0;
  list.hidden = isEmpty;
  empty.hidden = !isEmpty;
  if (emptyText) empty.textContent = emptyText;
}

function show(name, title) {
  view = name;
  for (const section of document.querySelectorAll("[data-view]")) {
    section.hidden = section.dataset.view !== name;
  }
  let tab = name;
  while (tab in PARENT) tab = PARENT[tab];
  for (const button of document.querySelectorAll("[data-tab]")) {
    if (button.dataset.tab === tab) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  $("screen-title").textContent = title || TITLES[name] || "Calories";
  $("screen-icon").innerHTML = SCREEN_ICONS[tab] || SCREEN_ICONS.today;
  $("back-btn").hidden = !(name in PARENT);
  $("day-status").hidden = !STATUS_VIEWS.has(name);
}

function currentMinutes(now = new Date()) {
  return now.getHours() * 60 + now.getMinutes();
}

function minutesToTime(minutes) {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

function timeToMinutes(value) {
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(String(value ?? ""));
  if (!match) return null;
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (hours > 23 || mins > 59) return null;
  return hours * 60 + mins;
}

function parsePercent(raw) {
  const text = String(raw ?? "").trim();
  if (!/^\d{1,3}$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isInteger(value) || value > 100) return null;
  if (text !== String(value)) return null;
  return value;
}

function placeMark(node, percent) {
  if (percent <= 0 || percent >= 100) {
    node.hidden = true;
    return;
  }
  node.hidden = false;
  node.style.left = `${percent}%`;
}

function paintMarks(distribution, show) {
  const breakfast = $("status-mark-breakfast");
  const lunch = $("status-mark-lunch");
  if (!breakfast || !lunch) return;
  if (!show) {
    breakfast.hidden = true;
    lunch.hidden = true;
    return;
  }
  const breakfastAt = distribution.breakfast;
  const lunchAt = distribution.breakfast + distribution.lunch;
  placeMark(breakfast, breakfastAt);
  placeMark(lunch, lunchAt === breakfastAt ? 0 : lunchAt);
}

function paintStatus(consumed, target, distribution, minutes, burnInfo = null) {
  const main = $("status-main");
  const hero = $("status-sub");
  const extra = $("status-extra");
  const bar = $("status-bar");
  const fill = $("status-fill");
  paintMarks(distribution, target != null);

  const burnLine =
    burnInfo && Number.isInteger(burnInfo.base) && Number.isInteger(burnInfo.burn)
      ? `${formatNum(burnInfo.base)} + ${formatNum(burnInfo.burn)} active${
          burnInfo.scale === 25 || burnInfo.scale === 50 || burnInfo.scale === 75 ? ` (${burnInfo.scale}%)` : ""
        }`
      : null;

  const setExtra = (lines) => {
    if (!extra) return;
    if (!lines.length) {
      extra.hidden = true;
      extra.textContent = "";
      return;
    }
    extra.hidden = false;
    extra.textContent = lines.join("\n");
  };

  if (target == null) {
    main.textContent = `${formatNum(consumed)} kcal`;
    hero.textContent = "Set a daily target";
    hero.classList.remove("over");
    setExtra([]);
    bar.classList.remove("over", "pace");
    fill.style.width = "0%";
    bar.setAttribute("aria-valuemax", "0");
    bar.setAttribute("aria-valuenow", String(consumed));
    bar.setAttribute("aria-valuetext", hero.textContent);
    return;
  }

  main.textContent = `${formatNum(consumed)} / ${formatNum(target)} kcal`;
  const percent = paceCap(distribution, minutes);
  const cap = paceKcal(target, percent);
  const over = consumed > target;
  const paceOver = !over && percent < 100 && consumed > cap;
  const meal = minutes < distribution.lunchStart ? "breakfast" : "lunch";
  hero.classList.toggle("over", over || paceOver);
  bar.classList.toggle("over", over);
  bar.classList.toggle("pace", paceOver);

  if (over) {
    hero.textContent = `${formatNum(consumed - target)} kcal over`;
    setExtra(burnLine ? [burnLine] : []);
    fill.style.width = "100%";
  } else if (paceOver) {
    hero.textContent = `${formatNum(consumed - cap)} kcal over ${meal}`;
    setExtra(burnLine ? [burnLine] : []);
    fill.style.width = `${Math.min(100, (consumed / target) * 100)}%`;
  } else {
    const remainders = mealRemainders(consumed, target, distribution, minutes);
    hero.textContent = remainders
      ? `${formatNum(remainders.left)} kcal left for ${remainders.meal}`
      : `${formatNum(target - consumed)} kcal remaining`;
    const detailLines = [];
    if (burnLine) detailLines.push(burnLine);
    if (remainders) {
      for (const row of remainders.upcoming) {
        detailLines.push(`${formatNum(row.kcal)} kcal ${row.meal}`);
      }
    }
    setExtra(detailLines);
    fill.style.width = `${Math.min(100, (consumed / target) * 100)}%`;
  }

  bar.setAttribute("aria-valuemax", String(target));
  bar.setAttribute("aria-valuenow", String(consumed));
  bar.setAttribute("aria-valuetext", hero.textContent);
}

async function loadTodayBudget() {
  // Keep Today's stored target in step with the Settings preview.
  await refreshCalculatedTargetIfNeeded();
  const dateKey = todayKey();
  const [targets, burnRow, logs] = await Promise.all([getTargets(), getActiveEnergy(dateKey), getAllWeights()]);
  const series = trendSeries(logs);
  const trendLb = series.length ? series[series.length - 1].trend : null;
  const record = targetRecordFor(dateKey, targets);
  const target = effectiveDailyTarget(dateKey, targets, burnRow, trendLb);
  const base = burnRow ? sedentaryBaseCalories(record, trendLb) : null;
  const scale = burnScale(record);
  const burnInfo =
    burnRow && base != null ? { base, burn: scaledActiveEnergy(burnRow.kcal, scale), scale } : null;
  return { dateKey, targets, burnRow, target, burnInfo };
}

function paintActiveEnergyField(burnRow) {
  const input = $("active-energy");
  if (!input || document.activeElement === input) return;
  input.value = burnRow ? String(burnRow.kcal) : "";
}

function paintHealthShortcutLink() {
  const wrap = $("health-shortcut-wrap");
  const link = $("health-shortcut-link");
  if (!wrap || !link) return;
  const name = loadHealthShortcutName();
  const href = healthShortcutRunUrl(name);
  if (!href) {
    wrap.hidden = true;
    link.removeAttribute("href");
    return;
  }
  link.href = href;
  link.textContent = name;
  wrap.hidden = false;
}

async function refreshStatus() {
  const dateKey = todayKey();
  const [entries, budget] = await Promise.all([getEntriesByDate(dateKey), loadTodayBudget()]);
  const consumed = entries.reduce((sum, entry) => sum + entry.calories, 0);
  paintStatus(consumed, budget.target, loadDistribution(), currentMinutes(), budget.burnInfo);
  paintActiveEnergyField(budget.burnRow);
  paintHealthShortcutLink();
}

function kcalLabel(item) {
  const kcal = `${formatNum(item.calories)} kcal`;
  const serving = servingText(item);
  return serving ? `(${serving}) ${kcal}` : kcal;
}

function entryRow(entry) {
  const li = el("li", "row entry");
  li.append(
    el("span", "entry-time", formatTime(entry.timestamp)),
    el("span", "entry-name", entry.name),
    el("span", "entry-cal", kcalLabel(entry)),
  );
  const remove = el("button", "remove-btn", "Remove");
  remove.type = "button";
  remove.setAttribute("aria-label", `Remove ${entry.name}`);
  remove.addEventListener("click", () => removeEntry(entry));
  li.append(remove);
  return li;
}

function recentRow(food) {
  const li = el("li", "row");
  const main = el("div", "row-main");
  main.append(el("div", "row-name", food.name), el("div", "row-meta", kcalLabel(food)));
  const add = el("button", "add-btn", "Add");
  add.type = "button";
  add.setAttribute("aria-label", `Add ${food.name}`);
  add.addEventListener("click", () => beginLibraryAdd(food));
  li.append(main, add);
  return li;
}

function groupFoods(items, list = categories) {
  const buckets = new Map(list.map((category) => [category.id, []]));
  const uncategorized = [];
  for (const food of items) {
    const bucket = buckets.get(food.category);
    if (bucket) bucket.push(food);
    else uncategorized.push(food);
  }
  const groups = [];
  for (const category of list) {
    const foodsInGroup = buckets.get(category.id);
    if (foodsInGroup.length === 0) continue;
    groups.push({ id: category.id, label: category.label, foods: foodsInGroup });
  }
  if (uncategorized.length > 0) groups.push({ id: "uncategorized", label: "Uncategorized", foods: uncategorized });
  return groups;
}

function assertServingLabel() {
  if (kcalLabel({ calories: 100 }) !== "100 kcal") throw new Error("serving label");
  if (kcalLabel({ calories: 100, serving: "1 cup" }) !== "(1 cup) 100 kcal") throw new Error("serving label");
  if (kcalLabel({ calories: 100, grams: 30 }) !== "(30 g) 100 kcal") throw new Error("serving label");
  if (defaultMealGrams({ serving: "40 g" }) !== "40") throw new Error("meal grams prefill");
  if (defaultMealGrams({ serving: "40.5 g" }) !== "41") throw new Error("meal grams round");
  if (defaultMealGrams({ serving: "1 cup" }) !== "") throw new Error("meal grams cup");
}

function assertCategoryOrder() {
  const ids = groupFoods(
    [
      { name: "Z", category: "dinner" },
      { name: "A", category: "drink" },
      { name: "M", category: null },
    ],
    defaultCategories(),
  )
    .map((group) => group.id)
    .join(",");
  if (ids !== "dinner,drink,uncategorized") throw new Error("category grouping");
}

function assertSelectFilter() {
  const saved = foods;
  foods = [
    { name: "Tea", category: "drink" },
    { name: "Toast", category: "breakfast" },
  ];
  const drinks = filteredFoods("", "drink").map((food) => food.name).join(",");
  const searched = filteredFoods("t", "").map((food) => food.name).join(",");
  const both = filteredFoods("to", "drink").map((food) => food.name).join(",");
  foods = saved;
  if (drinks !== "Tea") throw new Error("category filter");
  if (searched !== "Tea,Toast") throw new Error("search filter");
  if (both !== "") throw new Error("category and search");
}

function foodRow(food, onPress, label) {
  const button = el("button", "food-row");
  button.type = "button";
  button.append(el("span", "food-name", food.name), el("span", "food-cal", kcalLabel(food)));
  button.setAttribute("aria-label", label);
  button.addEventListener("click", () => onPress(food));
  const li = el("li");
  li.append(button);
  return li;
}

function filteredFoods(query, category = "") {
  const needle = query.trim().toLowerCase();
  if (!needle && !category) return foods;
  return foods.filter((food) => {
    if (category && food.category !== category) return false;
    return !needle || food.name.toLowerCase().includes(needle);
  });
}

async function loadFoods() {
  foods = await getAllFoods();
  foods.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  compositeIds = compositeFoodIds(await getAllFoodComponents());
}

function isComposite(food) {
  return Boolean(food && compositeIds.has(food.id));
}

async function renderToday() {
  const dateKey = todayKey();
  const [entries, recent, budget] = await Promise.all([
    getEntriesByDate(dateKey),
    getRecentFoods(),
    loadTodayBudget(),
  ]);
  const consumed = entries.reduce((sum, entry) => sum + entry.calories, 0);
  paintStatus(consumed, budget.target, loadDistribution(), currentMinutes(), budget.burnInfo);
  paintActiveEnergyField(budget.burnRow);
  setList("recent-list", "recent-empty", recent.map(recentRow), "No recent foods yet.");
  setList("today-entries", "today-empty", entries.map(entryRow), "Nothing logged today.");
  setError("today-error", "");
  setError("active-energy-error", "");
}

function paintRate(el, rate, lbPerWeek) {
  el.textContent = formatRate(rate);
  el.classList.remove("good", "bad");
  const meet = rateMeetsTarget(rate, lbPerWeek);
  if (meet === true) el.classList.add("good");
  else if (meet === false) el.classList.add("bad");
}

function showWeightTab(name) {
  weightTab = name === "history" ? "history" : "progress";
  const progress = weightTab === "progress";
  $("weight-tab-progress").setAttribute("aria-selected", progress ? "true" : "false");
  $("weight-tab-history").setAttribute("aria-selected", progress ? "false" : "true");
  $("weight-panel-progress").hidden = !progress;
  $("weight-panel-history").hidden = progress;
}

function goalRow(goal, series) {
  const progress = goalProgress(series, goal.pounds);
  const li = el("li");
  const row = el("div", `goal-row${progress.state === "relapsed" ? " goal-relapsed" : ""}`);
  const check = el("span", "goal-check", progress.state === "achieved" ? "✓" : "");
  check.setAttribute("aria-hidden", progress.state === "achieved" ? "false" : "true");
  const copy = el("span", "goal-copy");
  const poundsLabel = `${formatPounds(goal.pounds)} lb`;
  if (progress.state === "achieved" || progress.state === "relapsed") {
    copy.append(el("span", "goal-title", poundsLabel));
    const dayLabel = progress.days === 1 ? "day" : "days";
    copy.append(
      el(
        "span",
        "goal-meta",
        `Reached ${formatDayLabel(progress.achievedOn)} · ${progress.days} ${dayLabel}`,
      ),
    );
  } else {
    const eta = daysToGoal(series, goal.pounds);
    if (eta != null) {
      const dayLabel = eta === 1 ? "day" : "days";
      copy.append(el("span", "goal-title", `${poundsLabel} - Est ${eta} ${dayLabel}`));
    } else {
      copy.append(el("span", "goal-title", poundsLabel));
      copy.append(el("span", "goal-meta", "Not reached yet"));
    }
  }
  row.append(check, copy);
  li.append(row);
  return li;
}

async function renderGoals() {
  const goals = await getAllWeightGoals();
  setError("goal-pounds-error", "");
  const nodes = goals.map((goal) => {
    const li = el("li", "row");
    li.append(el("span", "row-name", `${formatPounds(goal.pounds)} lb`));
    const remove = el("button", "remove-btn", "Remove");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${formatPounds(goal.pounds)} lb goal`);
    remove.addEventListener("click", async () => {
      if (!confirm(`Remove the ${formatPounds(goal.pounds)} lb goal?`)) return;
      try {
        await deleteWeightGoal(goal.id);
        await renderGoals();
      } catch (error) {
        console.error(error);
        setError("goal-pounds-error", "Could not remove that goal.");
      }
    });
    li.append(remove);
    return li;
  });
  setList("goal-list", "goal-empty", nodes, "No goals yet.");
}

async function onSaveGoal(event) {
  event.preventDefault();
  const pounds = parsePounds($("goal-pounds").value);
  setError("goal-pounds-error", pounds == null ? "Enter a weight from 70 to 700 lb, with at most one decimal." : "");
  if (pounds == null) return;
  try {
    await saveWeightGoal(pounds);
    $("goal-pounds").value = "";
    await renderGoals();
  } catch (error) {
    setError("goal-pounds-error", error.message || "Could not save that goal.");
  }
}

function renderLibraryList() {
  const category = $("library-category").value;
  const matches = filteredFoods($("library-search").value, category);
  let nodes;
  if (category) {
    const list = el("ul", "rows");
    list.append(...matches.map((food) => foodRow(food, openLibraryItem, `Edit ${food.name}`)));
    nodes = [list];
  } else {
    nodes = groupFoods(matches).flatMap((group) => {
      const list = el("ul", "rows");
      list.append(...group.foods.map((food) => foodRow(food, openLibraryItem, `Edit ${food.name}`)));
      return [el("h2", "", group.label), list];
    });
  }
  const emptyText = foods.length === 0 ? "No foods yet." : "No matching foods.";
  setList("library-list", "library-empty", nodes, emptyText);
}

function renderSelectList() {
  const matches = filteredFoods($("select-search").value, $("select-category").value);
  const nodes = matches.map((food) => foodRow(food, beginLibraryAdd, `Add ${food.name}`));
  const emptyText = foods.length === 0 ? "No foods yet. Add them in Library." : "No matching foods.";
  setList("select-list", "select-empty", nodes, emptyText);
}

function onSelectSearch() {
  if ($("select-search").value !== "") $("select-category").value = "";
  renderSelectList();
}

async function renderLibrary() {
  await loadFoods();
  renderLibraryList();
}

function rateLabel(rate) {
  return rate === 0.5 ? ".5" : String(rate);
}

function fillActivitySelect() {
  const select = $("activity-input");
  for (const level of ACTIVITY_LEVELS) {
    const option = el("option", "", level.label);
    option.value = level.id;
    select.append(option);
  }
}

function fillRateRadios() {
  const row = $("rate-row");
  for (const rate of LOSS_RATES) {
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "lb-per-week";
    input.value = String(rate);
    const label = el("label", "choice");
    label.append(input, rateLabel(rate));
    row.append(label);
  }
}

function checkedValue(name) {
  const node = $("target-form").querySelector(`input[name="${name}"]:checked`);
  return node ? node.value : "";
}

function parseInches(raw) {
  const text = String(raw ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  if (text !== String(value) || value > 11) return null;
  return value;
}

function readTargetMode() {
  const mode = checkedValue("target-mode");
  return mode === "calculated" ? "calculated" : mode === "manual" ? "manual" : "";
}

function applyTargetModeUi(mode) {
  const calculated = mode === "calculated";
  $("target-manual").hidden = calculated;
  $("target-calculated").hidden = !calculated;
}

function readProfile() {
  const sex = checkedValue("sex");
  const age = parsePositiveInt($("age-input").value);
  const feet = parsePositiveInt($("height-ft").value);
  const inches = parseInches($("height-in").value);
  const rateRaw = checkedValue("lb-per-week");
  const lbPerWeek = rateRaw && LOSS_RATES.includes(Number(rateRaw)) ? Number(rateRaw) : null;
  const activity = $("activity-input").value;
  const heightIn = feet != null && inches != null ? feet * 12 + inches : null;
  const sexOk = sex === "male" || sex === "female";
  const ageOk = age != null && age >= BODY_LIMITS.ageMin && age <= BODY_LIMITS.ageMax;
  const heightOk =
    heightIn != null && heightIn >= BODY_LIMITS.heightMin && heightIn <= BODY_LIMITS.heightMax && inches <= 11;
  const activityOk = activityFactor(activity) != null;
  const value = { sex, age, heightIn, lbPerWeek, activity };
  return {
    ok: sexOk && ageOk && heightOk && lbPerWeek != null && activityOk && validProfile(value),
    value,
    errors: {
      sex: sexOk ? "" : "Select male or female.",
      age: ageOk ? "" : `Age must be ${BODY_LIMITS.ageMin} to ${BODY_LIMITS.ageMax}.`,
      height: heightOk ? "" : "Height must be 4 ft 0 in to 8 ft 0 in.",
      activity: activityOk ? "" : "Select an activity level.",
      rate: lbPerWeek != null ? "" : "Select pounds per week.",
    },
  };
}

function showProfileErrors(errors) {
  setError("sex-error", errors.sex || "");
  setError("age-error", errors.age || "");
  setError("height-error", errors.height || "");
  setError("activity-error", errors.activity || "");
  setError("rate-error", errors.rate || "");
}

function clearTargetErrors() {
  setError("mode-error", "");
  setError("manual-calories-error", "");
  showProfileErrors({ sex: "", age: "", height: "", activity: "", rate: "" });
  setError("target-error", "");
}

function fillTargetForm(record) {
  const mode = targetMode(record) || "manual";
  for (const input of $("target-form").querySelectorAll('input[name="target-mode"]')) {
    input.checked = input.value === mode;
  }
  applyTargetModeUi(mode);
  $("manual-calories").value =
    record && mode === "manual" && Number.isInteger(record.calories) ? String(record.calories) : "";

  const sex = record && (record.sex === "male" || record.sex === "female") ? record.sex : "";
  for (const input of $("target-form").querySelectorAll('input[name="sex"]')) {
    input.checked = input.value === sex;
  }
  $("age-input").value = record && Number.isInteger(record.age) ? String(record.age) : "";
  if (record && Number.isInteger(record.heightIn)) {
    $("height-ft").value = String(Math.floor(record.heightIn / 12));
    $("height-in").value = String(record.heightIn % 12);
  } else {
    $("height-ft").value = "";
    $("height-in").value = "";
  }
  const activity = record && activityFactor(record.activity) != null ? record.activity : "sedentary";
  $("activity-input").value = activity;
  for (const input of $("target-form").querySelectorAll('input[name="lb-per-week"]')) {
    input.checked = record != null && Number(input.value) === record.lbPerWeek;
  }
  const adjust = targetAdjust(record);
  for (const input of $("target-form").querySelectorAll('input[name="adjust-target"]')) {
    input.checked = input.value === adjust;
  }
  const scale = String(burnScale(record));
  for (const input of $("target-form").querySelectorAll('input[name="burn-scale"]')) {
    input.checked = input.value === scale;
  }
}

function trendWeightOk(trendLb) {
  return typeof trendLb === "number" && Number.isFinite(trendLb) && trendLb >= BODY_LIMITS.weightMin && trendLb <= BODY_LIMITS.weightMax;
}

function readAdjust() {
  const value = checkedValue("adjust-target");
  return value === "7" || value === "30" ? value : "off";
}

function readBurnScale() {
  const value = Number(checkedValue("burn-scale"));
  return value === 25 || value === 50 || value === 75 ? value : 100;
}

function rememberWeights(logs) {
  settingsSeries = trendSeries(logs);
  settingsTrendLb = settingsSeries.length ? settingsSeries[settingsSeries.length - 1].trend : null;
}

const MIFFLIN_HINT =
  "Uses your current weight trend. Mifflin–St Jeor times activity level, minus 500 kcal for each pound per week.";

function adjustHint(adjust, rate) {
  if (adjust !== "7" && adjust !== "30") return MIFFLIN_HINT;
  const days = adjust === "7" ? "7" : "30";
  if (rate == null) return `${MIFFLIN_HINT} Not enough weigh-ins for a ${days}-day trend yet.`;
  return `${MIFFLIN_HINT} The trend adjustment moves halfway toward the correction for any difference from your goal (500 kcal/day per lb/week). After an adjustment, it waits for a new weigh-in at least ${days} days later.`;
}

function targetPreviewText(calories, formula, adjustKcal) {
  const eat = `Eat ${formatNum(calories)} kcal / day`;
  if (!adjustKcal) return eat;
  const sign = adjustKcal > 0 ? "+" : "−";
  return `${eat} (${formatNum(formula)} formula ${sign} ${formatNum(Math.abs(adjustKcal))} trend)`;
}

function adjustBaseline(profile, adjust) {
  const empty = { adjustKcal: 0, adjustOn: null };
  if (!settingsTarget || targetMode(settingsTarget) !== "calculated") return empty;
  const stored = profileFromTarget(settingsTarget);
  if (!stored) return empty;
  if (
    stored.sex !== profile.sex ||
    stored.age !== profile.age ||
    stored.heightIn !== profile.heightIn ||
    stored.lbPerWeek !== profile.lbPerWeek ||
    stored.activity !== profile.activity ||
    targetAdjust(settingsTarget) !== adjust
  ) {
    return empty;
  }
  return targetOffset(settingsTarget);
}

function profileWithAdjust(profile, result, scale) {
  const saved = { ...profile };
  if (result.adjust === "7" || result.adjust === "30") {
    saved.adjust = result.adjust;
    saved.adjustKcal = result.adjustKcal;
    if (result.adjustOn) saved.adjustOn = result.adjustOn;
  }
  if (scale === 25 || scale === 50 || scale === 75) saved.burnScale = scale;
  return saved;
}

function resolveCalculated(profile, adjust) {
  const mode = adjust === "7" || adjust === "30" ? adjust : "off";
  const baseline = adjustBaseline(profile, mode);
  return applyTrendAdjust({
    formula: dailyTargetCalories({ ...profile, weightLb: settingsTrendLb }),
    goal: profile.lbPerWeek,
    rate: mode === "off" ? null : weeklyRate(settingsSeries, mode === "7" ? 7 : 30),
    rateOn: settingsSeries.at(-1)?.dateKey,
    adjust: mode,
    offset: baseline.adjustKcal,
    adjustOn: baseline.adjustOn,
    today: todayKey(),
    floor: calorieFloor(),
  });
}

function paintPreview() {
  const preview = $("target-preview");
  const hint = $("target-hint");
  if (readTargetMode() !== "calculated") {
    preview.textContent = "";
    hint.hidden = true;
    setError("target-error", "");
    return;
  }
  const profile = readProfile();
  if (!profile.ok || !trendWeightOk(settingsTrendLb)) {
    const current = settingsTarget && settingsTarget.calories;
    preview.textContent = current ? `Current target: ${formatNum(current)} kcal` : "";
    preview.classList.toggle("is-current", Boolean(current));
    hint.hidden = true;
    if (!profile.ok) setError("target-error", "");
    else setError("target-error", "Log a weight on the Weight page first.");
    return;
  }
  const result = resolveCalculated(profile.value, readAdjust());
  const floor = calorieFloor();
  const formula = dailyTargetCalories({ ...profile.value, weightLb: settingsTrendLb });
  preview.textContent = targetPreviewText(result.calories, formula, result.adjustKcal);
  preview.classList.remove("is-current");
  hint.hidden = false;
  hint.textContent = adjustHint(result.adjust, result.rate);
  setError(
    "target-error",
    result.blocked ? `${formatNum(result.calories)} kcal is under the ${formatNum(floor)} kcal minimum.` : "",
  );
}

function onProfileInput() {
  setSettingsMsg("");
  const mode = readTargetMode();
  applyTargetModeUi(mode);
  if (
    mode === "manual" &&
    !$("manual-calories").value.trim() &&
    settingsTarget &&
    Number.isInteger(settingsTarget.calories)
  ) {
    $("manual-calories").value = String(settingsTarget.calories);
  }
  if (settingsTried) {
    if (mode === "manual") {
      const calories = parsePositiveInt($("manual-calories").value);
      setError("mode-error", "");
      setError("manual-calories-error", calories == null ? "Calories must be a positive whole number." : "");
      showProfileErrors({ sex: "", age: "", height: "", activity: "", rate: "" });
    } else if (mode === "calculated") {
      setError("mode-error", "");
      setError("manual-calories-error", "");
      showProfileErrors(readProfile().errors);
    } else {
      setError("mode-error", "Select manual or calculated.");
    }
  }
  paintPreview();
}

async function renderSettings() {
  const [targets, logs] = await Promise.all([getTargets(), getAllWeights()]);
  settingsTarget = targetRecordFor(todayKey(), targets);
  rememberWeights(logs);
  if (!$("target-form").contains(document.activeElement)) {
    settingsTried = false;
    fillTargetForm(settingsTarget);
    clearTargetErrors();
  } else {
    applyTargetModeUi(readTargetMode() || targetMode(settingsTarget) || "manual");
  }
  paintPreview();
}

async function refreshCalculatedTargetIfNeeded() {
  try {
    const [targets, logs] = await Promise.all([getTargets(), getAllWeights()]);
    const today = todayKey();
    const current = targetRecordFor(today, targets);
    if (targetMode(current) !== "calculated") return;
    const profile = profileFromTarget(current);
    if (!profile) return;
    const series = trendSeries(logs);
    const trendLb = series.length ? series[series.length - 1].trend : null;
    if (!trendWeightOk(trendLb)) return;
    const adjust = targetAdjust(current);
    const offset = targetOffset(current);
    const result = applyTrendAdjust({
      formula: dailyTargetCalories({ ...profile, weightLb: trendLb }),
      goal: profile.lbPerWeek,
      rate: adjust === "off" ? null : weeklyRate(series, adjust === "7" ? 7 : 30),
      rateOn: series.at(-1)?.dateKey,
      adjust,
      offset: offset.adjustKcal,
      adjustOn: offset.adjustOn,
      today,
      floor: calorieFloor(),
    });
    if (result.blocked) return;
    if (
      current.calories === result.calories &&
      targetAdjust(current) === result.adjust &&
      (current.adjustKcal || 0) === result.adjustKcal &&
      (current.adjustOn || null) === result.adjustOn
    ) {
      return;
    }
    await setTarget(today, result.calories, profileWithAdjust(profile, result, burnScale(current)), "calculated");
  } catch (error) {
    console.error(error);
  }
}

async function paintSyncStatus() {
  const cfg = loadSyncConfig();
  const status = $("sync-status");
  if (!cfg.enabled) {
    status.textContent = "Sync is off. This device keeps data locally only.";
    return;
  }
  const pending = await pendingCount();
  const parts = [];
  if (cfg.lastSyncAt) parts.push(`Last sync ${new Date(cfg.lastSyncAt).toLocaleString()}`);
  else parts.push("Not synced yet");
  parts.push(pending ? `${pending} change${pending === 1 ? "" : "s"} queued` : "Queue empty");
  if (cfg.lastError) parts.push(cfg.lastError);
  status.textContent = parts.join(" · ");
}

function renderSync() {
  const cfg = loadSyncConfig();
  if (!$("sync-form").contains(document.activeElement)) {
    $("sync-enabled").checked = cfg.enabled;
    $("sync-url").value = cfg.url;
    $("sync-secret").value = cfg.secret;
    $("health-shortcut-name").value = loadHealthShortcutName();
    $("sync-saved").hidden = true;
    setError("sync-url-error", "");
    setError("sync-secret-error", "");
    setError("health-shortcut-name-error", "");
    $("sync-msg").textContent = "";
  }
  paintSyncStatus();
}

function onSyncInput() {
  $("sync-saved").hidden = true;
  $("sync-msg").textContent = "";
  setError("sync-url-error", "");
  setError("sync-secret-error", "");
  setError("health-shortcut-name-error", "");
}

function onSaveSync(event) {
  event.preventDefault();
  const enabled = $("sync-enabled").checked;
  const url = $("sync-url").value.trim().replace(/\/+$/, "");
  const secret = $("sync-secret").value;
  const shortcutName = $("health-shortcut-name").value.trim();
  let bad = false;
  if (enabled && !/^https?:\/\//i.test(url)) {
    setError("sync-url-error", "Enter a full URL starting with http:// or https://.");
    bad = true;
  }
  if (enabled && secret.trim().length < 4) {
    setError("sync-secret-error", "Secret must be at least 4 characters.");
    bad = true;
  }
  if (shortcutName && shortcutName.includes("://")) {
    setError("health-shortcut-name-error", "Enter the Shortcut name only, not a URL.");
    bad = true;
  }
  if (bad) return;
  const prev = loadSyncConfig();
  saveSyncConfig({ ...prev, enabled, url, secret, lastError: "" });
  saveHealthShortcutName(shortcutName);
  paintHealthShortcutLink();
  $("sync-saved").hidden = false;
  $("sync-saved").textContent = "Saved.";
  paintSyncStatus();
}

async function onSyncNow() {
  $("sync-msg").textContent = "Syncing…";
  const result = await syncNow();
  categories = loadCategories();
  await paintSyncStatus();
  if (result.ok) {
    $("sync-msg").textContent = "Synced.";
    await refresh();
  } else if (result.offline) $("sync-msg").textContent = "Offline — changes stay queued.";
  else $("sync-msg").textContent = loadSyncConfig().lastError || "Sync failed.";
}

async function onSyncUpload() {
  if (!syncEnabled()) {
    $("sync-msg").textContent = "Save sync settings with Sync turned on first.";
    return;
  }
  if (!confirm("Replace the server copy with everything on this device?")) return;
  $("sync-msg").textContent = "Uploading…";
  try {
    await uploadLocalToServer();
    await paintSyncStatus();
    $("sync-msg").textContent = "Server updated from this device.";
  } catch (error) {
    $("sync-msg").textContent = error.message || "Upload failed.";
    await paintSyncStatus();
  }
}

async function onSyncDownload() {
  if (!syncEnabled()) {
    $("sync-msg").textContent = "Save sync settings with Sync turned on first.";
    return;
  }
  if (!confirm("Replace everything on this device with the server copy?")) return;
  $("sync-msg").textContent = "Downloading…";
  try {
    await downloadServerToLocal();
    categories = loadCategories();
    await paintSyncStatus();
    $("sync-msg").textContent = "This device now matches the server.";
    await refresh();
  } catch (error) {
    $("sync-msg").textContent = error.message || "Download failed.";
    await paintSyncStatus();
  }
}

async function refresh() {
  if (view === "today") await renderToday();
  else if (view === "weight") await renderWeight();
  else if (view === "meal") {
    await renderMeal();
    await refreshStatus();
  } else if (view === "library") await renderLibrary();
  else if (view === "select") {
    await loadFoods();
    renderSelectList();
    await refreshStatus();
  } else if (view === "serve") await refreshStatus();
  else if (view === "calories") await renderSettings();
  else if (view === "goals") await renderGoals();
  else if (view === "distribution") renderDistribution();
  else if (view === "categories") await renderCategories();
  else if (view === "sync") renderSync();
}

function formatPounds(value) {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

// weeklyRate / totalLoss are pounds lost (positive = down). The page shows the
// weight change instead: minus when the trend falls, plus when it rises.
function formatChange(delta, unit) {
  if (delta == null) return "—";
  const shown = Math.round(-delta * 10) / 10;
  if (shown === 0) return `0.0 ${unit}`;
  const sign = shown > 0 ? "+" : "−";
  return `${sign}${Math.abs(shown).toFixed(1)} ${unit}`;
}

function formatRate(rate) {
  return formatChange(rate, "lb/week");
}

function formatTotal(total) {
  if (total == null) return "—";
  const dayLabel = total.days === 1 ? "day" : "days";
  return `${formatChange(total.loss, "lb")} in ${total.days} ${dayLabel}`;
}

function applyWeightSelection(logs) {
  const dateKey = $("weight-date").value;
  const row = logs.find((item) => item.dateKey === dateKey);
  $("weight-pounds").value = row ? formatPounds(row.pounds) : "";
  $("delete-weight").hidden = !row;
  setError("weight-saved", "");
}

function dayStamp(dateKey) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function svgEl(name, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function paintWeightChart(series) {
  const svg = $("weight-chart");
  const legend = $("weight-legend");
  const empty = $("weight-chart-empty");
  svg.replaceChildren();
  if (!series.length) {
    svg.toggleAttribute("hidden", true);
    svg.removeAttribute("aria-label");
    legend.hidden = true;
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  legend.hidden = series.length < 2;
  svg.toggleAttribute("hidden", false);
  const width = 320;
  const height = 188;
  const padL = 46;
  const padR = 8;
  const padT = 10;
  const padB = 24;
  const values = series.flatMap((point) => [point.pounds, point.trend]);
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (max - min < 1) {
    min -= 0.5;
    max += 0.5;
  } else {
    const pad = (max - min) * 0.08;
    min -= pad;
    max += pad;
  }
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const start = dayStamp(series[0].dateKey);
  const end = dayStamp(series[series.length - 1].dateKey);
  const span = Math.max(end - start, 1);
  const xOf = (dateKey) => {
    if (series.length === 1) return padL + plotW / 2;
    return padL + ((dayStamp(dateKey) - start) / span) * plotW;
  };
  const yOf = (value) => padT + ((max - value) / (max - min)) * plotH;
  const last = series[series.length - 1];
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute(
    "aria-label",
    `Weight and trend through ${formatDayLabel(last.dateKey)}. Latest ${formatPounds(last.pounds)} pounds, trend ${formatPounds(last.trend)} pounds.`,
  );
  svg.append(
    svgEl("text", { x: padL - 6, y: padT + 4, "text-anchor": "end" }),
    svgEl("text", { x: padL - 6, y: height - padB, "text-anchor": "end" }),
  );
  svg.children[0].textContent = (Math.round(max * 10) / 10).toFixed(1);
  svg.children[1].textContent = (Math.round(min * 10) / 10).toFixed(1);
  if (series.length > 1) {
    svg.append(
      svgEl("polyline", {
        class: "scale",
        points: series.map((point) => `${xOf(point.dateKey).toFixed(1)},${yOf(point.pounds).toFixed(1)}`).join(" "),
      }),
      svgEl("polyline", {
        class: "trend",
        points: series.map((point) => `${xOf(point.dateKey).toFixed(1)},${yOf(point.trend).toFixed(1)}`).join(" "),
      }),
    );
  }
  for (const point of series) {
    svg.append(
      svgEl("circle", {
        class: "scale-dot",
        cx: xOf(point.dateKey).toFixed(1),
        cy: yOf(point.pounds).toFixed(1),
        r: series.length === 1 ? 4 : 2.5,
      }),
    );
  }
  const firstLabel = svgEl("text", { x: padL, y: height - 6 });
  firstLabel.textContent = formatDayLabel(series[0].dateKey);
  svg.append(firstLabel);
  if (series.length > 1) {
    const lastLabel = svgEl("text", { x: width - padR, y: height - 6, "text-anchor": "end" });
    lastLabel.textContent = formatDayLabel(last.dateKey);
    svg.append(lastLabel);
  }
}

async function renderWeight() {
  const [logs, goals, targets] = await Promise.all([getAllWeights(), getAllWeightGoals(), getTargets()]);
  const dateInput = $("weight-date");
  dateInput.max = todayKey();
  if (!dateInput.value || dateInput.value > todayKey()) dateInput.value = todayKey();
  setError("weight-date-error", "");
  setError("weight-pounds-error", "");
  applyWeightSelection(logs);
  showWeightTab(weightTab);
  const series = trendSeries(logs);
  const profile = targetRecordFor(todayKey(), targets);
  const lbPerWeek = profile && typeof profile.lbPerWeek === "number" ? profile.lbPerWeek : null;
  const trend = latestTrend(logs);
  $("weight-trend").textContent = trend == null ? "—" : `${formatPounds(trend)} lb`;
  paintRate($("weight-week"), weeklyRate(series, 7), lbPerWeek);
  paintRate($("weight-month"), weeklyRate(series, 30), lbPerWeek);
  const total = totalLoss(series);
  const totalEl = $("weight-total");
  totalEl.hidden = total == null;
  totalEl.textContent = total == null ? "" : formatTotal(total);
  paintWeightChart(series);
  setList(
    "weight-goals",
    "weight-goals-empty",
    progressGoals(goals, series).map((goal) => goalRow(goal, series)),
    "No goals yet. Add them in Settings.",
  );
  const selected = dateInput.value;
  const newest = [...logs].sort((a, b) => (a.dateKey < b.dateKey ? 1 : a.dateKey > b.dateKey ? -1 : 0));
  const nodes = newest.map((row) => {
    const button = el("button", "day-row");
    button.type = "button";
    button.dataset.dateKey = row.dateKey;
    if (row.dateKey === selected) button.setAttribute("aria-current", "true");
    const copy = el("span", "day-copy");
    copy.append(el("span", "day-date", formatDayLabel(row.dateKey)), el("span", "day-meta", `${formatPounds(row.pounds)} lb`));
    button.append(copy);
    button.addEventListener("click", () => {
      dateInput.value = row.dateKey;
      applyWeightSelection(logs);
      setError("weight-date-error", "");
      setError("weight-pounds-error", "");
      for (const node of $("weight-list").querySelectorAll(".day-row")) {
        if (node === button) node.setAttribute("aria-current", "true");
        else node.removeAttribute("aria-current");
      }
    });
    const li = el("li");
    li.append(button);
    return li;
  });
  setList("weight-list", "weight-empty", nodes, "Nothing logged yet.");
}

async function onWeightDateChange() {
  setError("weight-date-error", "");
  setError("weight-pounds-error", "");
  const logs = await getAllWeights();
  applyWeightSelection(logs);
  const selected = $("weight-date").value;
  for (const button of $("weight-list").querySelectorAll(".day-row")) {
    if (button.dataset.dateKey === selected) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
  }
}

async function onSaveWeight(event) {
  event.preventDefault();
  const dateKey = $("weight-date").value;
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(dateKey) && dateKey <= todayKey();
  const pounds = parsePounds($("weight-pounds").value);
  setError("weight-date-error", dateOk ? "" : "Pick a date that is today or earlier.");
  setError("weight-pounds-error", pounds == null ? "Enter a weight from 70 to 700 lb, with at most one decimal." : "");
  setError("weight-saved", "");
  if (!dateOk || pounds == null) return;
  try {
    await saveWeight(dateKey, pounds);
    await refreshCalculatedTargetIfNeeded();
    await renderWeight();
    setError("weight-saved", "Saved.");
  } catch (error) {
    console.error(error);
    setError("weight-pounds-error", "Could not save that weigh-in.");
  }
}

async function onDeleteWeight() {
  const dateKey = $("weight-date").value;
  if (!dateKey) return;
  if (!confirm(`Delete the weigh-in for ${formatDayLong(dateKey)}?`)) return;
  await deleteWeight(dateKey);
  $("weight-pounds").value = "";
  await refreshCalculatedTargetIfNeeded();
  await renderWeight();
}

function clearUndo() {
  clearTimeout(undoTimer);
  undoEntry = null;
  $("undo").hidden = true;
  document.body.classList.remove("undo-open");
}

function armUndo(entry) {
  undoEntry = entry;
  clearTimeout(undoTimer);
  $("undo-label").textContent = `Removed ${entry.name}`;
  $("undo").hidden = false;
  document.body.classList.add("undo-open");
  undoTimer = setTimeout(clearUndo, 5000);
}

async function removeEntry(entry) {
  await deleteEntry(entry.id);
  armUndo(entry);
  await refresh();
}

async function onUndo() {
  const entry = undoEntry;
  if (!entry) return;
  clearTimeout(undoTimer);
  try {
    await putEntry(entry);
    clearUndo();
    await refresh();
  } catch (error) {
    console.error(error);
    armUndo(entry);
  }
}

async function onQuickAdd(event) {
  event.preventDefault();
  const input = $("quick-calories");
  const calories = parsePositiveInt(input.value);
  if (calories == null) {
    setError("quick-error", "Calories must be a positive whole number.");
    return;
  }
  setError("quick-error", "");
  try {
    await addEntry({ name: "Quick add", calories });
    input.value = "";
    setError("today-error", "");
    await renderToday();
  } catch (error) {
    console.error(error);
    setError("quick-error", "Could not save that entry.");
  }
}

async function onAdd(food) {
  const returnToToday = view === "select" || view === "serve";
  try {
    await addEntry(food);
    setError("today-error", "");
    if (returnToToday) show("today");
    await renderToday();
  } catch (error) {
    console.error(error);
    setError("today-error", "Could not save that entry.");
    if (!returnToToday && view !== "today") return;
    if (returnToToday) show("today");
  }
}

function paintServePreview() {
  const preview = $("serve-preview");
  if (!servingFood) {
    preview.textContent = "";
    return;
  }
  const scaled = scaleServing(servingFood.calories, servingText(servingFood), $("serve-amount").value);
  preview.textContent = scaled.calories == null ? "" : `${formatNum(scaled.calories)} kcal`;
}

async function libraryFoodForAdd(row) {
  if (!row || typeof row.id !== "string") return row;
  let match = foods.find((food) => food.id === row.id);
  if (match) return match;
  try {
    await loadFoods();
  } catch (error) {
    console.error(error);
    return row;
  }
  match = foods.find((food) => food.id === row.id);
  return match || row;
}

async function beginLibraryAdd(food) {
  let components;
  try {
    components = await getComponentsByFoodId(food.id);
  } catch (error) {
    console.error(error);
    setError("today-error", "Could not open that meal.");
    return;
  }
  if (components.length > 0) {
    const returnTo = view === "select" ? "select" : "today";
    openMealSession({
      mode: "log",
      foodId: food.id,
      returnTo,
      draft: {
        name: food.name,
        nameEdited: true,
        category: typeof food.category === "string" ? food.category : "",
        lines: components.map((row) => ({ foodId: row.componentFoodId, grams: String(row.grams) })),
      },
    });
    return;
  }
  const libraryFood = await libraryFoodForAdd(food);
  if (!servingText(libraryFood) || categoryFixed(libraryFood.category)) {
    onAdd(libraryFood);
    return;
  }
  servingFood = libraryFood;
  PARENT.serve = view === "select" ? "select" : "today";
  const input = $("serve-amount");
  input.value = servingText(libraryFood);
  setError("serve-error", "");
  paintServePreview();
  show("serve", libraryFood.name);
  input.focus();
  input.select();
}

async function onServeAdd(event) {
  event.preventDefault();
  const food = servingFood;
  if (!food) return;
  const scaled = scaleServing(food.calories, servingText(food), $("serve-amount").value);
  if (scaled.error) {
    setError("serve-error", scaled.error);
    paintServePreview();
    return;
  }
  setError("serve-error", "");
  await onAdd({ ...food, calories: scaled.calories, serving: scaled.serving });
}

async function openSelect() {
  await loadFoods();
  $("select-search").value = "";
  $("select-category").value = "";
  show("select");
  renderSelectList();
  window.scrollTo(0, 0);
  await refreshStatus();
}

function openFoodForm(food) {
  clearMealSession();
  editingId = food ? food.id : null;
  $("food-name").value = food ? food.name : "";
  $("food-serving").value = food ? servingText(food) : "";
  $("food-calories").value = food ? String(food.calories) : "";
  fillCategorySelect();
  $("food-category").value = food && categories.some((category) => category.id === food.category) ? food.category : "";
  setError("food-name-error", "");
  setError("food-serving-error", "");
  setError("food-cal-error", "");
  setError("food-category-error", "");
  $("delete-food").hidden = !food;
  show("food-form", food ? "Edit Food" : "Add Food");
  $("food-name").focus();
}

function openLibraryItem(food) {
  if (isComposite(food)) openMealEdit(food);
  else openFoodForm(food);
}

async function openMealEdit(food) {
  let components;
  try {
    components = await getComponentsByFoodId(food.id);
  } catch (error) {
    console.error(error);
    return;
  }
  if (components.length === 0) {
    openFoodForm(food);
    return;
  }
  openMealSession({
    mode: "edit",
    foodId: food.id,
    returnTo: "library",
    draft: {
      name: food.name,
      nameEdited: true,
      category: typeof food.category === "string" ? food.category : "",
      lines: components.map((row) => ({ foodId: row.componentFoodId, grams: String(row.grams) })),
    },
  });
}

async function onSaveFood(event) {
  event.preventDefault();
  const name = $("food-name").value.trim();
  const serving = $("food-serving").value.trim();
  const calories = parsePositiveInt($("food-calories").value);
  const category = $("food-category").value;
  const nameOk = name.length > 0;
  const servingOk = serving.length <= SERVING_MAX;
  const caloriesOk = calories != null;
  const categoryOk = categories.some((item) => item.id === category);
  setError("food-name-error", nameOk ? "" : "Name is required.");
  setError("food-serving-error", servingOk ? "" : `Serving size must be ${SERVING_MAX} characters or less.`);
  setError("food-cal-error", caloriesOk ? "" : "Calories must be a positive whole number.");
  setError("food-category-error", categoryOk ? "" : "Category is required.");
  if (!nameOk || !servingOk || !caloriesOk || !categoryOk) return;
  await saveFood({ id: editingId, name, calories, category, serving });
  show("library");
  await renderLibrary();
}

async function onDeleteFood() {
  const food = foods.find((item) => item.id === editingId);
  if (!food) return;
  if (!confirm(`Delete ${food.name}? Logged entries will stay.`)) return;
  await deleteFood(food.id);
  show("library");
  await renderLibrary();
}

function paintDistributionSum() {
  const parts = ["dist-breakfast", "dist-lunch", "dist-dinner"].map((id) => parsePercent($(id).value));
  const known = parts.every((value) => value != null);
  const sum = parts.reduce((total, value) => total + (value ?? 0), 0);
  $("dist-sum").textContent = known ? `Sum ${sum}%` : "Sum —";
  return known ? sum : null;
}

function clearDistributionErrors() {
  setError("dist-breakfast-error", "");
  setError("dist-lunch-error", "");
  setError("dist-dinner-error", "");
  setError("dist-sum-error", "");
  setError("dist-time-error", "");
}

function renderDistribution() {
  if ($("distribution-form").contains(document.activeElement)) return;
  const distribution = loadDistribution();
  $("dist-breakfast").value = String(distribution.breakfast);
  $("dist-lunch").value = String(distribution.lunch);
  $("dist-dinner").value = String(distribution.dinner);
  $("dist-lunch-start").value = minutesToTime(distribution.lunchStart);
  $("dist-dinner-start").value = minutesToTime(distribution.dinnerStart);
  clearDistributionErrors();
  paintDistributionSum();
  $("distribution-saved").hidden = true;
}

function onDistributionInput() {
  $("distribution-saved").hidden = true;
  clearDistributionErrors();
  paintDistributionSum();
}

function onSaveDistribution(event) {
  event.preventDefault();
  const breakfast = parsePercent($("dist-breakfast").value);
  const lunch = parsePercent($("dist-lunch").value);
  const dinner = parsePercent($("dist-dinner").value);
  const lunchStart = timeToMinutes($("dist-lunch-start").value);
  const dinnerStart = timeToMinutes($("dist-dinner-start").value);
  const percentError = "Enter a whole number from 0 to 100.";
  setError("dist-breakfast-error", breakfast == null ? percentError : "");
  setError("dist-lunch-error", lunch == null ? percentError : "");
  setError("dist-dinner-error", dinner == null ? percentError : "");
  const sum = paintDistributionSum();
  setError("dist-sum-error", sum != null && sum !== 100 ? "Percents must add up to 100." : "");
  let timeError = "";
  if (lunchStart == null || dinnerStart == null) timeError = "Enter a start time.";
  else if (lunchStart >= dinnerStart) timeError = "Lunch must start before dinner.";
  setError("dist-time-error", timeError);
  if (breakfast == null || lunch == null || dinner == null || sum !== 100 || timeError) return;
  try {
    saveDistribution({ breakfast, lunch, dinner, lunchStart, dinnerStart });
  } catch (error) {
    console.error(error);
    setError("dist-sum-error", "Could not save.");
    return;
  }
  $("distribution-saved").hidden = false;
  $("distribution-saved").textContent = "Saved.";
}

async function onSaveTarget(event) {
  event.preventDefault();
  settingsTried = true;
  const mode = readTargetMode();
  clearTargetErrors();
  if (mode !== "manual" && mode !== "calculated") {
    setError("mode-error", "Select manual or calculated.");
    return;
  }
  applyTargetModeUi(mode);
  if (mode === "manual") {
    const calories = parsePositiveInt($("manual-calories").value);
    setError("manual-calories-error", calories == null ? "Calories must be a positive whole number." : "");
    if (calories == null) return;
    await setTarget(todayKey(), calories, null, "manual");
    settingsTarget = { effectiveDate: todayKey(), calories, mode: "manual" };
    settingsTried = false;
    setSettingsMsg("Saved.");
    return;
  }
  const profile = readProfile();
  showProfileErrors(profile.errors);
  paintPreview();
  if (!profile.ok) return;
  if (!trendWeightOk(settingsTrendLb)) {
    setError("target-error", "Log a weight on the Weight page first.");
    return;
  }
  const result = resolveCalculated(profile.value, readAdjust());
  if (result.blocked) return;
  const savedProfile = profileWithAdjust(profile.value, result, readBurnScale());
  await setTarget(todayKey(), result.calories, savedProfile, "calculated");
  settingsTarget = { effectiveDate: todayKey(), calories: result.calories, mode: "calculated", ...savedProfile };
  settingsTried = false;
  setSettingsMsg("Saved.");
}

function setSettingsMsg(message) {
  $("settings-msg").textContent = message;
}

async function onExport() {
  try {
    const data = await exportAll();
    const json = JSON.stringify(data, null, 2);
    const name = `foodlog-${todayKey()}.json`;
    const file = new File([json], name, { type: "application/json" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: "Calorie Tracker backup" });
        setSettingsMsg("Backup ready to share.");
        return;
      } catch (error) {
        if (error && error.name === "AbortError") return;
      }
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    setSettingsMsg("Backup downloaded.");
  } catch (error) {
    console.error(error);
    setSettingsMsg("Could not export.");
  }
}

async function onImportFile(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    setSettingsMsg("That file is not valid JSON. Nothing was changed.");
    return;
  }
  let clean;
  try {
    clean = validateImport(parsed);
  } catch (error) {
    setSettingsMsg(`${error.message} Nothing was changed.`);
    return;
  }
  const scope = clean.distribution
    ? "foods, meal components, entries, targets, weigh-ins, categories, and meal distribution"
    : "foods, meal components, entries, targets, weigh-ins, and categories";
  if (!confirm(`Replace all current ${scope} with this backup?`)) return;
  try {
    await replaceAll(clean);
    categories = loadCategories();
    fillCategorySelect();
    const [targets, logs] = await Promise.all([ensureDefaultTarget(todayKey()), getAllWeights()]);
    settingsTarget = targetRecordFor(todayKey(), targets);
    rememberWeights(logs);
    settingsTried = false;
    fillTargetForm(settingsTarget);
    clearTargetErrors();
    paintPreview();
    setSettingsMsg("Backup restored.");
  } catch (error) {
    console.error(error);
    setSettingsMsg("Could not restore that backup. Nothing was changed.");
  }
}

async function onTab(name) {
  if (name === "settings") setSettingsMsg("");
  if (name === "weight" && view !== "weight") $("weight-date").value = todayKey();
  if (name === "categories") {
    resetCategoryForm();
    hideCategoryMove();
    setError("category-error", "");
  }
  if (name === "meal") clearMealSession();
  else if (mealSession && name !== "meal") clearMealSession();
  if (syncEnabled() && name !== "sync") {
    await syncNow();
    categories = loadCategories();
  }
  show(name);
  await refresh();
}

function onBack() {
  const parent = PARENT[view];
  if (view === "meal" && mealSession) {
    const returnTo = mealSession.returnTo || parent;
    clearMealSession();
    if (returnTo) onTab(returnTo);
    return;
  }
  if (parent) onTab(parent);
}

function fillCategorySelect() {
  const select = $("food-category");
  const filter = $("select-category");
  const library = $("library-category");
  const meal = $("meal-category");
  const selectedFood = select.value;
  const selectedFilter = filter.value;
  const selectedLibrary = library.value;
  const selectedMeal = meal.value;
  const foodBlank = el("option", "", "");
  foodBlank.value = "";
  const filterAll = el("option", "", "- All -");
  filterAll.value = "";
  const libraryAll = el("option", "", "- All -");
  libraryAll.value = "";
  const mealBlank = el("option", "", "");
  mealBlank.value = "";
  select.replaceChildren(foodBlank);
  filter.replaceChildren(filterAll);
  library.replaceChildren(libraryAll);
  meal.replaceChildren(mealBlank);
  for (const category of categories) {
    const option = el("option", "", category.label);
    option.value = category.id;
    select.append(option);
    filter.append(option.cloneNode(true));
    library.append(option.cloneNode(true));
    meal.append(option.cloneNode(true));
  }
  select.value = categories.some((category) => category.id === selectedFood) ? selectedFood : "";
  filter.value = categories.some((category) => category.id === selectedFilter) ? selectedFilter : "";
  library.value = categories.some((category) => category.id === selectedLibrary) ? selectedLibrary : "";
  const mealValue = categories.some((category) => category.id === selectedMeal) ? selectedMeal : "";
  meal.value = mealValue;
  const activeMeal = mealSession ? mealSession.draft : mealDraft;
  if (activeMeal && activeMeal.category !== mealValue) {
    activeMeal.category = mealValue;
    clearMealSaved();
    persistMeal();
  }
}

function categoryFixed(id) {
  return categories.some((category) => category.id === id && category.fixed === true);
}

function categoryLabelError(label, ignoreId) {
  if (label === "") return "Name is required.";
  if (label.length > CATEGORY_NAME_MAX) return `Name must be ${CATEGORY_NAME_MAX} characters or less.`;
  if (label.toLowerCase() === "uncategorized") return "That name is reserved.";
  const taken = categories.some(
    (category) => category.id !== ignoreId && category.label.toLowerCase() === label.toLowerCase(),
  );
  if (taken) return "That category already exists.";
  return "";
}

function resetCategoryForm() {
  editingCategoryId = null;
  $("category-name").value = "";
  $("category-fixed").checked = false;
  $("category-save").textContent = "Add";
  $("category-cancel").hidden = true;
  setError("category-name-error", "");
}

function hideCategoryMove() {
  deletingCategoryId = null;
  $("category-move").hidden = true;
  setError("category-move-error", "");
}

function renderCategoryList() {
  const nodes = categories.map((category) => {
    const count = foods.filter((food) => food.category === category.id).length;
    const countLabel = count === 1 ? "1 food" : `${count} foods`;
    const meta = category.fixed === true ? `Fixed amount · ${countLabel}` : countLabel;
    const li = el("li", "row");
    const main = el("button", "row-main category-edit");
    main.type = "button";
    main.append(el("div", "row-name", category.label), el("div", "row-meta", meta));
    main.addEventListener("click", () => beginCategoryEdit(category));
    const remove = el("button", "remove-btn", "Delete");
    remove.type = "button";
    remove.setAttribute("aria-label", `Delete ${category.label}`);
    remove.addEventListener("click", () => beginCategoryDelete(category));
    li.append(main, remove);
    return li;
  });
  $("category-list").replaceChildren(...nodes);
}

async function renderCategories() {
  categories = loadCategories();
  await loadFoods();
  fillCategorySelect();
  renderCategoryList();
}

function beginCategoryEdit(category) {
  if (categoryMovePending) return;
  hideCategoryMove();
  editingCategoryId = category.id;
  $("category-name").value = category.label;
  $("category-fixed").checked = category.fixed === true;
  $("category-save").textContent = "Save";
  $("category-cancel").hidden = false;
  setError("category-name-error", "");
  setError("category-error", "");
  $("category-name").focus();
  $("category-name").select();
}

function deleteEmptyCategory(id) {
  try {
    categories = saveCategories(categories.filter((category) => category.id !== id));
  } catch (error) {
    console.error(error);
    setError("category-error", "Could not delete that category.");
    return;
  }
  if (editingCategoryId === id) resetCategoryForm();
  hideCategoryMove();
  setError("category-error", "");
  fillCategorySelect();
  renderCategoryList();
}

function beginCategoryDelete(category) {
  if (categoryMovePending) return;
  setError("category-error", "");
  if (categories.length < 2) {
    setError("category-error", "Keep at least one category.");
    return;
  }
  const count = foods.filter((food) => food.category === category.id).length;
  if (count === 0) {
    if (!confirm(`Delete ${category.label}?`)) return;
    deleteEmptyCategory(category.id);
    return;
  }
  resetCategoryForm();
  deletingCategoryId = category.id;
  const select = $("category-move-select");
  select.replaceChildren();
  for (const other of categories) {
    if (other.id === category.id) continue;
    const option = el("option", "", other.label);
    option.value = other.id;
    select.append(option);
  }
  $("category-move-count").textContent =
    count === 1 ? `1 food uses ${category.label}.` : `${count} foods use ${category.label}.`;
  $("category-move").hidden = false;
  setError("category-move-error", "");
  $("category-move").scrollIntoView({ block: "nearest" });
  select.focus();
}

function onSaveCategory(event) {
  event.preventDefault();
  if (categoryMovePending) return;
  const label = $("category-name").value.trim();
  const message = categoryLabelError(label, editingCategoryId);
  setError("category-name-error", message);
  if (message) return;
  const fixed = $("category-fixed").checked === true;
  const next = editingCategoryId
    ? categories.map((category) =>
        category.id === editingCategoryId ? { id: category.id, label, fixed } : category,
      )
    : [...categories, { id: crypto.randomUUID(), label, fixed }];
  try {
    categories = saveCategories(next);
  } catch (error) {
    console.error(error);
    setError("category-name-error", "Could not save that category.");
    return;
  }
  resetCategoryForm();
  setError("category-error", "");
  fillCategorySelect();
  renderCategoryList();
}

async function onCategoryMoveDelete() {
  if (categoryMovePending || !deletingCategoryId) return;
  const fromId = deletingCategoryId;
  const toId = $("category-move-select").value;
  const others = categories.filter((category) => category.id !== fromId);
  if (!others.some((category) => category.id === toId)) {
    setError("category-move-error", "Pick a category.");
    return;
  }
  categoryMovePending = true;
  $("category-move-delete").disabled = true;
  try {
    try {
      await moveFoodsToCategory(fromId, toId);
    } catch (error) {
      console.error(error);
      setError("category-move-error", "Could not move those foods. Nothing was changed.");
      return;
    }
    try {
      categories = saveCategories(others);
    } catch (error) {
      console.error(error);
      await loadFoods();
      hideCategoryMove();
      fillCategorySelect();
      renderCategoryList();
      setError("category-error", "Foods were moved. Delete the category to finish.");
      return;
    }
    await loadFoods();
    hideCategoryMove();
    resetCategoryForm();
    setError("category-error", "");
    fillCategorySelect();
    renderCategoryList();
  } finally {
    categoryMovePending = false;
    $("category-move-delete").disabled = false;
  }
}

function assertRateSign() {
  if (formatRate(1) !== "−1.0 lb/week") throw new Error("loss sign");
  if (formatRate(-0.4) !== "+0.4 lb/week") throw new Error("gain sign");
  if (formatRate(0) !== "0.0 lb/week") throw new Error("flat sign");
  if (formatRate(null) !== "—") throw new Error("empty rate");
  if (formatTotal({ loss: 12.34, days: 45 }) !== "−12.3 lb in 45 days") throw new Error("total loss sign");
  if (formatTotal({ loss: -0.4, days: 1 }) !== "+0.4 lb in 1 day") throw new Error("total gain sign");
  if (formatTotal(null) !== "—") throw new Error("empty total");
}

function assertCalorieFormula() {
  const calories = dailyTargetCalories({ sex: "male", age: 40, heightIn: 72, weightLb: 200, lbPerWeek: 1 });
  if (calories !== 1726) throw new Error("calorie formula");
  const active = dailyTargetCalories({
    sex: "male",
    age: 40,
    heightIn: 72,
    weightLb: 200,
    lbPerWeek: 1,
    activity: "moderate",
  });
  if (active !== 2376) throw new Error("calorie activity");
  const low = dailyTargetCalories({ sex: "female", age: 40, heightIn: 60, weightLb: 100, lbPerWeek: 2.5 });
  if (low !== 4) throw new Error("calorie floor fixture");
  if (targetPreviewText(1926, 1926, 0) !== `Eat ${formatNum(1926)} kcal / day`) throw new Error("preview formula only");
  if (
    targetPreviewText(1376, 1676, -300) !==
    `Eat ${formatNum(1376)} kcal / day (${formatNum(1676)} formula − ${formatNum(300)} trend)`
  ) {
    throw new Error("preview trend offset");
  }
}

function ensureMealDraft() {
  if (!mealDraft) mealDraft = loadMealDraft();
  return mealDraft;
}

function currentMeal() {
  if (mealSession) return mealSession.draft;
  return ensureMealDraft();
}

function clearMealSession() {
  mealSession = null;
  delete PARENT.meal;
}

function paintMealChrome() {
  const mode = mealSession?.mode;
  const logging = mode === "log";
  const editing = mode === "edit";
  $("meal-library").hidden = logging || editing;
  $("meal-category").hidden = logging;
  $("meal-category-label").hidden = logging;
  $("meal-delete").hidden = !editing;
  $("meal-add").textContent = logging ? "Add" : editing ? "Save" : "Add to today";
  const hint = $("meal-hint");
  if (hint) {
    hint.textContent =
      logging && categoryFixed(currentMeal().category)
        ? "Amounts are fixed. Add the total to today."
        : logging
          ? "Change weights, then add the total to today."
          : editing
            ? "Saving updates this meal in the library."
            : "Stays on this phone until you add it to today.";
  }
}

function openMealSession({ mode, foodId, returnTo, draft }) {
  mealSession = { mode, foodId, returnTo, draft };
  PARENT.meal = returnTo;
  clearMealSaved();
  setError("meal-error", "");
  setError("meal-category-error", "");
  setError("meal-saved", "");
  $("meal-search").value = "";
  show("meal", draft.name || (mode === "edit" ? "Edit Meal" : "Meal"));
  renderMeal();
}

function mealFood(foodId) {
  return foods.find((food) => food.id === foodId) || null;
}

function joinedMealName(lines) {
  const names = [];
  for (const line of lines) {
    const food = mealFood(line.foodId);
    if (food) names.push(food.name);
  }
  return names.join(" + ").slice(0, MEAL_NAME_MAX);
}

function syncMealName() {
  const meal = currentMeal();
  if (meal.nameEdited) return;
  meal.name = joinedMealName(meal.lines);
  const input = $("meal-name");
  if (document.activeElement !== input) input.value = meal.name;
}

function portionOf(line) {
  const food = mealFood(line.foodId);
  if (!food) return { error: "This food is no longer in the library." };
  if (gramsInServing(servingText(food)) == null) return { error: "This serving is not in grams." };
  if (line.grams === "") return { pending: true };
  const grams = parsePositiveInt(line.grams);
  if (grams == null) return { error: `Enter a weight from 1 to ${GRAM_MAX} g.` };
  return scaleByGrams(food.calories, servingText(food), grams);
}

function draftKcal(meal) {
  let calories = 0;
  for (const line of meal.lines) {
    const portion = portionOf(line);
    if (portion.calories == null) continue;
    if (!Number.isSafeInteger(calories + portion.calories)) break;
    calories += portion.calories;
  }
  return calories;
}

function persistMeal() {
  if (mealSession) return;
  try {
    saveMealDraft(mealDraft);
  } catch (error) {
    console.error(error);
    setError("meal-error", "Could not keep this meal on the phone.");
  }
}

function clearMealSaved() {
  mealLibraryKey = "";
  setError("meal-saved", "");
}

function paintMealTotal() {
  const meal = currentMeal();
  let calories = 0;
  let grams = 0;
  let ready = 0;
  for (const line of meal.lines) {
    const portion = portionOf(line);
    if (portion.calories == null) continue;
    if (!Number.isSafeInteger(calories + portion.calories) || !Number.isSafeInteger(grams + portion.grams)) break;
    calories += portion.calories;
    grams += portion.grams;
    ready += 1;
  }
  $("meal-total").textContent = ready === 0 ? "" : `${formatNum(calories)} kcal · ${formatNum(grams)} g`;
}

function mealProblem() {
  const meal = currentMeal();
  if (meal.lines.length === 0) return "Add a food and its weight.";
  let calories = 0;
  let grams = 0;
  let ready = 0;
  for (const line of meal.lines) {
    const food = mealFood(line.foodId);
    const portion = portionOf(line);
    const label = food ? food.name : "Removed food";
    if (portion.pending) return `Enter a weight for ${label}.`;
    if (portion.error) return `${label}: ${portion.error}`;
    calories += portion.calories;
    grams += portion.grams;
    ready += 1;
    if (!Number.isSafeInteger(calories) || !Number.isSafeInteger(grams)) return "That meal is too large to log.";
  }
  if (ready === 0 || calories <= 0) return "That meal is too small to log.";
  const name = meal.name.trim();
  if (!name) return "Name is required.";
  if (name.length > MEAL_NAME_MAX) return `Name must be ${MEAL_NAME_MAX} characters or less.`;
  return "";
}

function mealPayload() {
  const meal = currentMeal();
  const problem = mealProblem();
  if (problem) return { error: problem };
  let calories = 0;
  let grams = 0;
  for (const line of meal.lines) {
    const portion = portionOf(line);
    calories += portion.calories;
    grams += portion.grams;
  }
  return { name: meal.name.trim(), calories, grams };
}

function mealComponentPayload() {
  const meal = mealPayload();
  if (meal.error) return meal;
  const components = currentMeal().lines.map((line) => ({
    componentFoodId: line.foodId,
    grams: parsePositiveInt(line.grams),
  }));
  return { ...meal, components };
}

function mealLineGramsLocked(line) {
  const food = mealFood(line.foodId);
  if (food && categoryFixed(food.category)) return true;
  return mealSession?.mode === "log" && categoryFixed(currentMeal().category);
}

function renderMealLines() {
  const meal = currentMeal();
  const nodes = meal.lines.map((line, index) => {
    const food = mealFood(line.foodId);
    const name = food ? food.name : "Removed food";
    const portion = portionOf(line);
    const locked = mealLineGramsLocked(line);
    const li = el("li", "meal-line");
    const head = el("div", "meal-line-head");
    const kcal = el("span", "meal-kcal", portion.calories == null ? "" : `${formatNum(portion.calories)} kcal`);
    head.append(el("span", "row-name", name), kcal);
    const field = el("div", "inline-field");
    const input = document.createElement("input");
    input.inputMode = "numeric";
    input.autocomplete = "off";
    input.enterKeyHint = "done";
    input.maxLength = String(GRAM_MAX).length + 1;
    input.className = "meal-grams";
    input.setAttribute("aria-label", `${name} grams`);
    input.value = line.grams;
    input.readOnly = locked;
    const remove = el("button", "remove-btn", "Remove");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${name}`);
    const err = el("p", "error", portion.error || "");
    err.hidden = !portion.error;
    if (!locked) {
      input.addEventListener("input", () => {
        const digits = input.value.replace(/\D/g, "").slice(0, input.maxLength);
        if (input.value !== digits) input.value = digits;
        currentMeal().lines[index].grams = digits;
        setError("meal-error", "");
        clearMealSaved();
        persistMeal();
        const next = portionOf(currentMeal().lines[index]);
        kcal.textContent = next.calories == null ? "" : `${formatNum(next.calories)} kcal`;
        err.hidden = !next.error;
        err.textContent = next.error || "";
        paintMealTotal();
      });
    }
    remove.addEventListener("click", () => {
      currentMeal().lines.splice(index, 1);
      syncMealName();
      setError("meal-error", "");
      clearMealSaved();
      persistMeal();
      renderMealLines();
      paintMealTotal();
    });
    field.append(input, el("span", "", "g"), remove);
    li.append(head, field, err);
    return li;
  });
  setList("meal-lines", "meal-lines-empty", nodes, "Search for a food and enter its weight.");
}

function renderMealSearch() {
  const query = $("meal-search").value.trim();
  if (!query) {
    $("meal-results").replaceChildren();
    $("meal-results").hidden = true;
    $("meal-results-empty").hidden = true;
    return;
  }
  const matches = filteredFoods(query);
  const nodes = matches.map((food) => foodRow(food, addMealLine, `Add ${food.name}`));
  const emptyText = foods.length === 0 ? "No foods yet. Add them in Library." : "No matching foods.";
  setList("meal-results", "meal-results-empty", nodes, emptyText);
}

function defaultMealGrams(food) {
  const grams = gramsInServing(servingText(food));
  if (grams == null) return "";
  const whole = Math.round(grams);
  if (whole < 1 || whole > GRAM_MAX) return "";
  return String(whole);
}

function addMealLine(food) {
  const meal = currentMeal();
  if (meal.lines.length >= MEAL_LINES_MAX) {
    setError("meal-error", `A meal can include ${MEAL_LINES_MAX} foods.`);
    return;
  }
  let grams = defaultMealGrams(food);
  const lockFullPortion =
    categoryFixed(food.category) || (mealSession?.mode === "log" && categoryFixed(meal.category));
  if (!lockFullPortion && mealSession?.mode !== "edit" && mealWindowLeft != null) {
    const budget = mealWindowLeft - draftKcal(meal);
    const full = portionOf({ foodId: food.id, grams });
    if (full.calories != null && budget > 0 && full.calories > budget) {
      const fitted = gramsForKcal(food.calories, servingText(food), budget);
      if (fitted != null) grams = String(fitted);
    }
  }
  meal.lines.push({ foodId: food.id, grams });
  syncMealName();
  $("meal-search").value = "";
  setError("meal-error", "");
  clearMealSaved();
  persistMeal();
  renderMealSearch();
  renderMealLines();
  paintMealTotal();
  const input = $("meal-lines").querySelector("li:last-child input");
  if (input && !input.readOnly) {
    input.focus();
    input.select();
  }
}

function onMealName() {
  const meal = currentMeal();
  const input = $("meal-name");
  if (input.value.length > MEAL_NAME_MAX) input.value = input.value.slice(0, MEAL_NAME_MAX);
  meal.name = input.value;
  meal.nameEdited = true;
  setError("meal-error", "");
  clearMealSaved();
  persistMeal();
}

function onMealCategory() {
  const meal = currentMeal();
  const value = $("meal-category").value;
  meal.category = categories.some((item) => item.id === value) ? value : "";
  setError("meal-category-error", "");
  clearMealSaved();
  persistMeal();
}

function resetMealForm() {
  $("meal-name").value = "";
  $("meal-category").value = "";
  $("meal-search").value = "";
  setError("meal-category-error", "");
  clearMealSaved();
}

async function loadMealWindowLeft() {
  mealWindowLeft = null;
  try {
    const dateKey = todayKey();
    const [entries, budget] = await Promise.all([getEntriesByDate(dateKey), loadTodayBudget()]);
    const consumed = entries.reduce((sum, entry) => sum + entry.calories, 0);
    if (budget.target == null) return;
    const remainders = mealRemainders(consumed, budget.target, loadDistribution(), currentMinutes());
    mealWindowLeft = remainders ? remainders.left : null;
  } catch (error) {
    console.error(error);
  }
}

function stripActiveEnergyParam() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("activeEnergy")) return;
  url.searchParams.delete("activeEnergy");
  const next = `${url.pathname}${url.search}${url.hash}`;
  history.replaceState({}, "", next);
}

async function ingestActiveEnergyFromUrl() {
  const params = new URLSearchParams(window.location.search);
  if (!params.has("activeEnergy")) return false;
  const raw = params.get("activeEnergy");
  stripActiveEnergyParam();
  const kcal = parseActiveEnergy(raw);
  if (kcal == null) {
    setError("today-error", "Active energy must be a number from 0 to 20,000.");
    return false;
  }
  await setActiveEnergy(todayKey(), kcal);
  // ponytail: best-effort; Safari often ignores unless the tab is shallow/script-opened. Upgrade: Shortcuts PUT to sync (no browser).
  window.close();
  return true;
}

async function onSaveActiveEnergy(event) {
  event.preventDefault();
  const raw = $("active-energy").value.trim();
  if (raw === "") {
    setError("active-energy-error", "");
    await deleteActiveEnergy(todayKey());
    await renderToday();
    return;
  }
  const kcal = parseActiveEnergy(raw);
  if (kcal == null) {
    setError("active-energy-error", "Enter a number from 0 to 20,000, or clear the field.");
    return;
  }
  setError("active-energy-error", "");
  await setActiveEnergy(todayKey(), kcal);
  await renderToday();
}

async function renderMeal() {
  await Promise.all([loadFoods(), loadMealWindowLeft()]);
  const meal = currentMeal();
  syncMealName();
  paintMealChrome();
  const nameInput = $("meal-name");
  if (document.activeElement !== nameInput) nameInput.value = meal.name;
  const categoryInput = $("meal-category");
  if (document.activeElement !== categoryInput) categoryInput.value = meal.category;
  setError("meal-error", "");
  if (mealSession?.mode !== "log") setError("meal-category-error", "");
  renderMealSearch();
  renderMealLines();
  paintMealTotal();
}

async function onMealAdd() {
  syncMealName();
  const meal = mealPayload();
  if (meal.error) {
    setError("meal-error", meal.error);
    return;
  }
  setError("meal-error", "");
  if (mealSession?.mode === "log") {
    try {
      await addEntry({ id: mealSession.foodId, name: meal.name, calories: meal.calories });
    } catch (error) {
      console.error(error);
      setError("meal-error", "Could not save that entry.");
      return;
    }
    clearMealSession();
    show("today");
    await renderToday();
    return;
  }
  if (mealSession?.mode === "edit") {
    await onMealSaveEdit();
    return;
  }
  try {
    await addEntry({ name: meal.name, calories: meal.calories, serving: `${meal.grams} g` });
  } catch (error) {
    console.error(error);
    setError("meal-error", "Could not save that entry.");
    return;
  }
  mealDraft = emptyMealDraft();
  try {
    clearMealDraft();
  } catch (error) {
    console.error(error);
  }
  resetMealForm();
  show("today");
  await renderToday();
}

async function onMealSaveEdit() {
  if (mealLibrarySaving || !mealSession || mealSession.mode !== "edit") return;
  const meal = mealComponentPayload();
  const category = $("meal-category").value;
  const chosen = categories.find((item) => item.id === category);
  setError("meal-error", meal.error || "");
  setError("meal-category-error", chosen ? "" : "Category is required.");
  if (meal.error || !chosen) return;
  mealLibrarySaving = true;
  try {
    await saveFoodWithComponents({
      id: mealSession.foodId,
      name: meal.name,
      calories: meal.calories,
      category,
      serving: `${meal.grams} g`,
      components: meal.components,
    });
    clearMealSession();
    show("library");
    await renderLibrary();
  } catch (error) {
    console.error(error);
    setError("meal-error", error.message || "Could not save that meal.");
  } finally {
    mealLibrarySaving = false;
  }
}

async function onMealDelete() {
  if (!mealSession || mealSession.mode !== "edit") return;
  const food = foods.find((item) => item.id === mealSession.foodId);
  if (!food) return;
  if (!confirm(`Delete ${food.name}? Logged entries will stay.`)) return;
  try {
    await deleteFood(food.id);
  } catch (error) {
    console.error(error);
    setError("meal-error", "Could not delete that meal.");
    return;
  }
  clearMealSession();
  show("library");
  await renderLibrary();
}

async function onMealLibrary() {
  if (mealLibrarySaving || mealSession) return;
  ensureMealDraft();
  syncMealName();
  const meal = mealComponentPayload();
  const category = $("meal-category").value;
  const chosen = categories.find((item) => item.id === category);
  setError("meal-error", meal.error || "");
  setError("meal-category-error", chosen ? "" : "Category is required.");
  if (meal.error || !chosen) return;
  const key = `${category}\n${meal.name}\n${meal.calories}\n${meal.grams}\n${meal.components.map((row) => `${row.componentFoodId}:${row.grams}`).join(",")}`;
  const label = chosen.label;
  if (key === mealLibraryKey) {
    setError("meal-saved", `Saved to Library as ${label}.`);
    return;
  }
  mealLibrarySaving = true;
  try {
    await saveFoodWithComponents({
      name: meal.name,
      calories: meal.calories,
      category,
      serving: `${meal.grams} g`,
      components: meal.components,
    });
    mealLibraryKey = key;
    mealDraft = emptyMealDraft();
    try {
      clearMealDraft();
    } catch (error) {
      console.error(error);
    }
    resetMealForm();
    setError("meal-error", "");
    setError("meal-category-error", "");
    setError("meal-saved", `Saved to Library as ${label}.`);
    paintMealChrome();
    renderMealSearch();
    renderMealLines();
    paintMealTotal();
    try {
      await loadFoods();
    } catch (error) {
      console.error(error);
    }
  } catch (error) {
    console.error(error);
    setError("meal-error", error.message || "Could not save that meal to the library.");
  } finally {
    mealLibrarySaving = false;
  }
}

function bind() {
  fillCategorySelect();
  fillActivitySelect();
  fillRateRadios();
  $("back-btn").addEventListener("click", onBack);
  $("undo-btn").addEventListener("click", onUndo);
  $("add-from-library").addEventListener("click", openSelect);
  $("quick-add").addEventListener("submit", onQuickAdd);
  $("add-food").addEventListener("click", () => openFoodForm(null));
  $("food-form").addEventListener("submit", onSaveFood);
  $("delete-food").addEventListener("click", onDeleteFood);
  $("target-form").addEventListener("submit", onSaveTarget);
  $("target-form").addEventListener("input", onProfileInput);
  $("target-form").addEventListener("change", onProfileInput);
  $("distribution-form").addEventListener("submit", onSaveDistribution);
  $("distribution-form").addEventListener("input", onDistributionInput);
  $("distribution-form").addEventListener("change", onDistributionInput);
  $("sync-form").addEventListener("submit", onSaveSync);
  $("sync-form").addEventListener("input", onSyncInput);
  $("sync-form").addEventListener("change", onSyncInput);
  $("sync-now").addEventListener("click", onSyncNow);
  $("sync-upload").addEventListener("click", onSyncUpload);
  $("sync-download").addEventListener("click", onSyncDownload);
  $("category-form").addEventListener("submit", onSaveCategory);
  $("category-cancel").addEventListener("click", resetCategoryForm);
  $("category-move-delete").addEventListener("click", onCategoryMoveDelete);
  $("category-move-cancel").addEventListener("click", hideCategoryMove);
  $("category-name").maxLength = CATEGORY_NAME_MAX;
  $("category-name").addEventListener("input", () => {
    setError("category-name-error", "");
    setError("category-error", "");
  });
  $("weight-form").addEventListener("submit", onSaveWeight);
  $("weight-date").addEventListener("change", onWeightDateChange);
  $("delete-weight").addEventListener("click", onDeleteWeight);
  $("weight-tab-progress").addEventListener("click", () => showWeightTab("progress"));
  $("weight-tab-history").addEventListener("click", () => showWeightTab("history"));
  $("goal-form").addEventListener("submit", onSaveGoal);
  $("active-energy-form").addEventListener("submit", onSaveActiveEnergy);
  $("active-energy").addEventListener("input", () => setError("active-energy-error", ""));
  $("export-btn").addEventListener("click", onExport);
  $("import-btn").addEventListener("click", () => $("import-file").click());
  $("import-file").addEventListener("change", onImportFile);
  $("library-search").addEventListener("input", renderLibraryList);
  $("library-category").addEventListener("change", renderLibraryList);
  $("select-search").addEventListener("input", onSelectSearch);
  $("select-category").addEventListener("change", renderSelectList);
  $("meal-form").addEventListener("submit", (event) => event.preventDefault());
  $("meal-add").addEventListener("click", onMealAdd);
  $("meal-library").addEventListener("click", onMealLibrary);
  $("meal-delete").addEventListener("click", onMealDelete);
  $("meal-name").maxLength = MEAL_NAME_MAX;
  $("meal-name").addEventListener("input", onMealName);
  $("meal-category").addEventListener("change", onMealCategory);
  $("meal-search").addEventListener("input", () => {
    setError("meal-error", "");
    renderMealSearch();
  });
  $("serve-form").addEventListener("submit", onServeAdd);
  $("serve-amount").addEventListener("input", () => {
    setError("serve-error", "");
    paintServePreview();
  });
  for (const button of document.querySelectorAll("[data-tab]")) {
    button.addEventListener("click", () => onTab(button.dataset.tab));
  }
  for (const button of document.querySelectorAll("[data-open]")) {
    button.addEventListener("click", () => onTab(button.dataset.open));
  }
}

async function init() {
  categories = loadCategories();
  assertCategoryOrder();
  assertSelectFilter();
  assertServingLabel();
  assertCalorieFormula();
  assertRateSign();
  onLocalWrite(noteLocalWrite);
  bind();
  bindSyncLifecycle(async () => {
    categories = loadCategories();
    if (view === "sync") await paintSyncStatus();
    else await refresh();
  });
  await ensureDefaultTarget(todayKey());
  if (syncEnabled()) await syncNow();
  categories = loadCategories();
  show("today");
  try {
    await ingestActiveEnergyFromUrl();
  } catch (error) {
    console.error(error);
    setError("today-error", "Could not save active energy from the link.");
  }
  await renderToday();
  window.addEventListener("pageshow", () => {
    ingestActiveEnergyFromUrl()
      .then((changed) => (changed ? renderToday() : null))
      .catch((error) => console.error(error));
  });
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(() => {});
  }
  if ("serviceWorker" in navigator) {
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    });
    navigator.serviceWorker
      .register("./sw.js", { updateViaCache: "none" })
      .then((registration) => registration.update())
      .catch((error) => console.error(error));
  }
}

init().catch((error) => {
  console.error(error);
  $("screen-title").textContent =
    error && error.name === "VersionError"
      ? "This version is older than the data on this phone"
      : "Could not open saved data";
});
