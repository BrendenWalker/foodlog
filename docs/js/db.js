import { APP_ID } from "./channel.js";
import { localDateKey, targetFor, targetRecordFor, todayKey } from "./dates.js";
import { trendSeries, weeklyRate } from "./weight.js";

const DB_NAME = APP_ID;
const DB_VERSION = 6;
export const SCHEMA_VERSION = 5;
export const SYNC_TABLES = Object.freeze([
  "foods",
  "foodComponents",
  "entries",
  "targets",
  "weights",
  "weightGoals",
  "activeEnergy",
  "categories",
  "distribution",
]);
export const ACTIVE_ENERGY_MAX = 20000;
export const CATEGORY_NAME_MAX = 40;
const CATEGORY_ID_MAX = 80;
const CATEGORIES_KEY = `${APP_ID}.categories`;

export const DEFAULT_CATEGORIES = Object.freeze([
  Object.freeze({ id: "drink", label: "Drink", fixed: false }),
  Object.freeze({ id: "snack", label: "Snack", fixed: false }),
  Object.freeze({ id: "breakfast", label: "Breakfast", fixed: false }),
  Object.freeze({ id: "lunch", label: "Lunch", fixed: false }),
  Object.freeze({ id: "dinner", label: "Dinner", fixed: false }),
]);

function compareCategories(a, b) {
  const fixedA = a.fixed === true ? 1 : 0;
  const fixedB = b.fixed === true ? 1 : 0;
  if (fixedA !== fixedB) return fixedA - fixedB;
  return a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
}

export function defaultCategories() {
  return DEFAULT_CATEGORIES.map((category) => ({
    id: category.id,
    label: category.label,
    fixed: category.fixed === true,
  })).sort(compareCategories);
}

export function normalizeCategories(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const categories = [];
  const ids = new Set();
  const labels = new Set();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    if (typeof item.id !== "string") return null;
    const id = item.id.trim();
    if (id === "" || id.length > CATEGORY_ID_MAX || id.toLowerCase() === "uncategorized") return null;
    if (typeof item.label !== "string") return null;
    const label = item.label.trim();
    if (label === "" || label.length > CATEGORY_NAME_MAX || label.toLowerCase() === "uncategorized") return null;
    const labelKey = label.toLowerCase();
    if (ids.has(id) || labels.has(labelKey)) return null;
    ids.add(id);
    labels.add(labelKey);
    categories.push({ id, label, fixed: item.fixed === true });
  }
  categories.sort(compareCategories);
  return categories;
}

export function loadCategories() {
  try {
    if (typeof localStorage === "undefined") return defaultCategories();
    const raw = localStorage.getItem(CATEGORIES_KEY);
    if (raw == null) return defaultCategories();
    return normalizeCategories(JSON.parse(raw)) || defaultCategories();
  } catch {
    return defaultCategories();
  }
}

export function saveCategories(value) {
  const clean = normalizeCategories(value);
  if (!clean) throw new Error("The categories are invalid.");
  localStorage.setItem(CATEGORIES_KEY, JSON.stringify(clean));
  notifyLocalWrite({ table: "categories", op: "replaceAll" });
  return clean;
}

export function reassignFoods(foods, fromId, toId) {
  if (typeof fromId !== "string" || typeof toId !== "string" || fromId === "" || fromId === toId) {
    throw new Error("Pick a different category.");
  }
  return foods.map((food) => (food && food.category === fromId ? { ...food, category: toId } : food));
}

let dbPromise;
let localWriteHook = null;
let silentWrites = 0;

// App wires sync here so db.js never imports the sync module.
export function onLocalWrite(hook) {
  localWriteHook = typeof hook === "function" ? hook : null;
}

export async function withSilentWrites(fn) {
  silentWrites += 1;
  try {
    return await fn();
  } finally {
    silentWrites -= 1;
  }
}

function notifyLocalWrite(change) {
  if (silentWrites > 0 || !localWriteHook) return;
  try {
    const result = localWriteHook(change);
    if (result && typeof result.then === "function") result.catch(() => {});
  } catch {
    /* sync must not break local writes */
  }
}

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("foods")) {
          const foods = db.createObjectStore("foods", { keyPath: "id" });
          foods.createIndex("lastUsedAt", "lastUsedAt");
        }
        if (!db.objectStoreNames.contains("entries")) {
          const entries = db.createObjectStore("entries", { keyPath: "id" });
          entries.createIndex("dateKey", "dateKey");
        }
        if (!db.objectStoreNames.contains("targets")) {
          db.createObjectStore("targets", { keyPath: "effectiveDate" });
        }
        if (!db.objectStoreNames.contains("weights")) {
          db.createObjectStore("weights", { keyPath: "dateKey" });
        }
        if (!db.objectStoreNames.contains("activeEnergy")) {
          db.createObjectStore("activeEnergy", { keyPath: "dateKey" });
        }
        if (!db.objectStoreNames.contains("weightGoals")) {
          db.createObjectStore("weightGoals", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("foodComponents")) {
          const components = db.createObjectStore("foodComponents", { keyPath: "id" });
          components.createIndex("foodId", "foodId");
          components.createIndex("componentFoodId", "componentFoodId");
        }
        if (!db.objectStoreNames.contains("outbox")) {
          db.createObjectStore("outbox", { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onblocked = () => {
        dbPromise = null;
        reject(new Error("Saved data is open in another window."));
      };
      request.onerror = () => {
        dbPromise = null;
        const error = request.error;
        if (error && error.name === "VersionError") {
          const older = new Error(
            "This version is older than the data on this phone. Open the current app. Your data was not changed.",
          );
          older.name = "VersionError";
          reject(older);
          return;
        }
        reject(error);
      };
    });
  }
  return dbPromise;
}

function finish(tx, value) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("The save was aborted."));
  });
}

function readAll(storeName) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, "readonly");
        const request = tx.objectStore(storeName).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }),
  );
}

export function replaceStore(storeName, rows) {
  if (
    !["foods", "foodComponents", "entries", "targets", "weights", "weightGoals", "activeEnergy", "outbox"].includes(
      storeName,
    )
  ) {
    return Promise.reject(new Error("Unknown store."));
  }
  return openDb().then((db) => {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    store.clear();
    for (const row of rows) store.put(row);
    return finish(tx);
  });
}

export function listOutbox() {
  return readAll("outbox");
}

export function addOutbox(entry) {
  return openDb().then((db) => {
    const tx = db.transaction("outbox", "readwrite");
    tx.objectStore("outbox").put(entry);
    return finish(tx, entry);
  });
}

export function removeOutbox(id) {
  return openDb().then((db) => {
    const tx = db.transaction("outbox", "readwrite");
    tx.objectStore("outbox").delete(id);
    return finish(tx);
  });
}

export function clearOutbox() {
  return replaceStore("outbox", []);
}

export function getAllFoods() {
  return readAll("foods");
}

export function getAllFoodComponents() {
  return readAll("foodComponents");
}

export function getComponentsByFoodId(foodId) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction("foodComponents", "readonly");
        const request = tx.objectStore("foodComponents").index("foodId").getAll(foodId);
        request.onsuccess = () => {
          const rows = request.result;
          rows.sort((a, b) => a.sort - b.sort || String(a.id).localeCompare(String(b.id)));
          resolve(rows);
        };
        request.onerror = () => reject(request.error);
      }),
  );
}

// Parents that have at least one component row.
export function compositeFoodIds(components) {
  const ids = new Set();
  for (const row of components) {
    if (row && typeof row.foodId === "string" && row.foodId !== "") ids.add(row.foodId);
  }
  return ids;
}

// True when a component chain walks back into a parent, including a meal that contains itself.
function mealComponentCycle(components) {
  const children = new Map();
  for (const row of components) {
    if (!row || typeof row.foodId !== "string" || typeof row.componentFoodId !== "string") continue;
    let list = children.get(row.foodId);
    if (!list) {
      list = [];
      children.set(row.foodId, list);
    }
    list.push(row.componentFoodId);
  }
  const state = new Map();
  const visit = (id) => {
    const mark = state.get(id);
    if (mark === 1) return true;
    if (mark === 2) return false;
    state.set(id, 1);
    const next = children.get(id);
    if (next) {
      for (const child of next) {
        if (visit(child)) return true;
      }
    }
    state.set(id, 2);
    return false;
  };
  for (const id of children.keys()) {
    if (visit(id)) return true;
  }
  return false;
}

export function getTargets() {
  return readAll("targets");
}

export function getAllEntries() {
  return readAll("entries");
}

const DAY_MS = 86400000;

function newerEntry(entry, current) {
  if (!current || entry.timestamp !== current.timestamp) return !current || entry.timestamp > current.timestamp;
  return String(entry.id) > String(current.id);
}

// ponytail: ranks by scanning every entry. Fine for one person's log; a use-count index is the upgrade if this list gets slow.
export function rankRecentFoods(foods, entries, now, limit = 5) {
  const stats = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry.foodId !== "string" || entry.foodId === "") continue;
    if (typeof entry.timestamp !== "number" || !Number.isFinite(entry.timestamp)) continue;
    let stat = stats.get(entry.foodId);
    if (!stat) {
      stat = { count: 0, lastEntry: null };
      stats.set(entry.foodId, stat);
    }
    stat.count += 1;
    if (newerEntry(entry, stat.lastEntry)) stat.lastEntry = entry;
  }
  const ranked = [];
  for (const food of foods) {
    const stat = stats.get(food.id);
    const lastAt = stat?.lastEntry?.timestamp ?? (typeof food.lastUsedAt === "number" ? food.lastUsedAt : null);
    if (lastAt == null) continue;
    const count = stat ? stat.count : 1;
    const ageDays = Math.max(0, (now - lastAt) / DAY_MS);
    const display = { ...food };
    if (stat?.lastEntry) {
      display.calories = stat.lastEntry.calories;
      const serving = servingText(stat.lastEntry);
      delete display.grams;
      if (serving) display.serving = serving;
      else delete display.serving;
    }
    ranked.push({ food: display, score: count / (1 + ageDays), lastAt });
  }
  ranked.sort(
    (a, b) => b.score - a.score || b.lastAt - a.lastAt || a.food.name.localeCompare(b.food.name, undefined, { sensitivity: "base" }),
  );
  return ranked.slice(0, limit).map((row) => row.food);
}

export function getRecentFoods(limit = 5) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(["foods", "entries"], "readonly");
        const foodsRequest = tx.objectStore("foods").getAll();
        const entriesRequest = tx.objectStore("entries").getAll();
        tx.oncomplete = () => resolve(rankRecentFoods(foodsRequest.result, entriesRequest.result, Date.now(), limit));
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("The save was aborted."));
      }),
  );
}

export function getEntriesByDate(dateKey) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction("entries", "readonly");
        const request = tx.objectStore("entries").index("dateKey").getAll(dateKey);
        request.onsuccess = () => {
          const rows = request.result;
          rows.sort((a, b) => a.timestamp - b.timestamp || String(a.id).localeCompare(String(b.id)));
          resolve(rows);
        };
        request.onerror = () => reject(request.error);
      }),
  );
}

export const SERVING_MAX = 80;

// Free-form serving text. Older rows stored a gram count; show that as "40 g" until resaved.
export function servingText(item) {
  if (!item) return "";
  if (typeof item.serving === "string" && item.serving.trim()) return item.serving.trim();
  if (typeof item.grams === "number" && Number.isInteger(item.grams) && item.grams > 0) return `${item.grams} g`;
  return "";
}

function copyServing(raw, index, label) {
  if (raw.serving != null) {
    if (typeof raw.serving !== "string") fail(`${label} ${index} has an invalid serving size.`);
    const text = raw.serving.trim();
    if (text.length > SERVING_MAX) fail(`${label} ${index} has an invalid serving size.`);
    return text;
  }
  if (raw.grams != null) {
    if (!isPositiveInt(raw.grams)) fail(`${label} ${index} has an invalid serving size.`);
    return `${raw.grams} g`;
  }
  return "";
}

function applyServing(record, serving) {
  delete record.grams;
  if (!serving) delete record.serving;
  else record.serving = serving;
}

const VULGAR_FRACTIONS = {
  "½": 1 / 2,
  "⅓": 1 / 3,
  "⅔": 2 / 3,
  "¼": 1 / 4,
  "¾": 3 / 4,
  "⅛": 1 / 8,
  "⅜": 3 / 8,
  "⅝": 5 / 8,
  "⅞": 7 / 8,
};
const VULGAR_CHARS = Object.keys(VULGAR_FRACTIONS).join("");
const SERVING_QUANTITY = new RegExp(
  `(\\d+)([${VULGAR_CHARS}])|(\\d+)\\s*/\\s*(\\d+(?:\\.\\d+)?)|(\\d+(?:\\.\\d+)?)|[${VULGAR_CHARS}]`,
);

// ponytail: first number in the serving text wins. "1 container (113g)" scales off 1, not 113.
function servingQuantity(text) {
  const match = String(text ?? "").match(SERVING_QUANTITY);
  if (!match) return null;
  let value = null;
  if (match[2]) value = Number(match[1]) + VULGAR_FRACTIONS[match[2]];
  else if (match[3]) {
    const denom = Number(match[4]);
    if (denom === 0) return null;
    value = Number(match[3]) / denom;
  } else if (match[5]) value = Number(match[5]);
  else value = VULGAR_FRACTIONS[match[0]];
  return Number.isFinite(value) ? value : null;
}

export function scaleServing(baseCalories, baseServing, nextServing) {
  const base = String(baseServing ?? "").trim();
  const next = String(nextServing ?? "").trim();
  if (next.length > SERVING_MAX) return { error: `Serving size must be ${SERVING_MAX} characters or less.` };
  if (next === base) return { calories: baseCalories, serving: next };
  const baseQty = servingQuantity(base);
  const nextQty = servingQuantity(next);
  if (baseQty == null || baseQty === 0) return { error: "This serving has no number to scale from." };
  if (nextQty == null) return { error: "Enter a serving with a number, like 2 or 80 g." };
  const calories = Math.round(baseCalories * (nextQty / baseQty));
  if (!isPositiveInt(calories)) return { error: "That serving is too small to log." };
  return { calories, serving: next };
}

// A weighed meal only scales servings that are already grams. "1 cup" stays on the serve screen.
export const GRAM_MAX = 5000;

export function gramsInServing(text) {
  const match = /^(\d+(?:\.\d+)?)\s*(g|grams?)?$/i.exec(String(text ?? "").trim());
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

export function scaleByGrams(baseCalories, baseServing, grams) {
  if (!isPositiveInt(baseCalories)) return { error: "That portion is too small to log." };
  const base = gramsInServing(baseServing);
  if (base == null) return { error: "This serving is not in grams." };
  if (!isPositiveInt(grams) || grams > GRAM_MAX) return { error: `Enter a weight from 1 to ${GRAM_MAX} g.` };
  const calories = Math.round(baseCalories * (grams / base));
  if (!isPositiveInt(calories)) return { error: "That portion is too small to log." };
  return { calories, grams };
}

// Largest whole gram count whose scaled kcal is at least 1 and no more than targetKcal.
// Null when the serving is not grams, or when 1 g is already over the target.
export function gramsForKcal(baseCalories, baseServing, targetKcal) {
  const base = gramsInServing(baseServing);
  if (!isPositiveInt(baseCalories) || base == null || !isPositiveInt(targetKcal)) return null;
  let grams = Math.round((targetKcal * base) / baseCalories);
  if (!Number.isFinite(grams)) return null;
  if (grams > GRAM_MAX) grams = GRAM_MAX;
  if (grams < 1) grams = 1;
  const caloriesAt = (amount) => Math.round(baseCalories * (amount / base));
  while (grams > 1 && caloriesAt(grams) > targetKcal) grams -= 1;
  const fitted = caloriesAt(grams);
  if (!isPositiveInt(fitted) || fitted > targetKcal) return null;
  while (grams < GRAM_MAX) {
    const next = caloriesAt(grams + 1);
    if (!isPositiveInt(next) || next > targetKcal) break;
    grams += 1;
  }
  return grams;
}

// ponytail: same localStorage pocket as the meal distribution. Survives a closed phone.
// Cleared when the meal is logged. Not part of the backup. Ceiling is 20 lines.
const MEAL_DRAFT_KEY = `${APP_ID}.mealDraft`;
export const MEAL_NAME_MAX = 120;
export const MEAL_LINES_MAX = 20;

export function emptyMealDraft() {
  return { name: "", nameEdited: false, category: "", lines: [] };
}

export function normalizeMealDraft(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyMealDraft();
  const name = typeof raw.name === "string" ? raw.name.slice(0, MEAL_NAME_MAX) : "";
  const nameEdited = raw.nameEdited === true;
  const allowed = new Set(loadCategories().map((item) => item.id));
  const category = typeof raw.category === "string" && allowed.has(raw.category) ? raw.category : "";
  const lines = [];
  if (Array.isArray(raw.lines)) {
    for (const line of raw.lines) {
      if (lines.length >= MEAL_LINES_MAX) break;
      if (!line || typeof line !== "object" || Array.isArray(line)) continue;
      if (typeof line.foodId !== "string" || line.foodId === "" || line.foodId.length > 80) continue;
      if (typeof line.grams !== "string" || !/^\d{0,6}$/.test(line.grams)) continue;
      lines.push({ foodId: line.foodId, grams: line.grams });
    }
  }
  return { name, nameEdited, category, lines };
}

export function loadMealDraft() {
  try {
    if (typeof localStorage === "undefined") return emptyMealDraft();
    const raw = localStorage.getItem(MEAL_DRAFT_KEY);
    if (raw == null) return emptyMealDraft();
    return normalizeMealDraft(JSON.parse(raw));
  } catch {
    return emptyMealDraft();
  }
}

export function saveMealDraft(draft) {
  const clean = normalizeMealDraft(draft);
  if (typeof localStorage === "undefined") return clean;
  if (clean.lines.length === 0 && clean.name.trim() === "" && clean.category === "") {
    localStorage.removeItem(MEAL_DRAFT_KEY);
    return clean;
  }
  localStorage.setItem(MEAL_DRAFT_KEY, JSON.stringify(clean));
  return clean;
}

export function clearMealDraft() {
  if (typeof localStorage === "undefined") return;
  localStorage.removeItem(MEAL_DRAFT_KEY);
}

function validateFoodFields({ name, calories, category, serving }) {
  const allowed = new Set(loadCategories().map((item) => item.id));
  if (!allowed.has(category)) throw new Error("Category is required.");
  if (typeof name !== "string" || name.trim() === "") throw new Error("Name is required.");
  if (!isPositiveInt(calories)) throw new Error("Calories must be a positive whole number.");
  if (typeof serving !== "string" || serving.trim().length > SERVING_MAX) {
    throw new Error("Serving size must be 80 characters or less.");
  }
  return { name: name.trim(), calories, category, serving: serving.trim() };
}

function normalizeComponentLines(components) {
  if (!Array.isArray(components) || components.length === 0) {
    throw new Error("A library meal needs at least one food.");
  }
  if (components.length > MEAL_LINES_MAX) {
    throw new Error(`A meal can include ${MEAL_LINES_MAX} foods.`);
  }
  const lines = [];
  for (let index = 0; index < components.length; index++) {
    const raw = components[index];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`Meal food ${index + 1} is invalid.`);
    }
    if (typeof raw.componentFoodId !== "string" || raw.componentFoodId.trim() === "" || raw.componentFoodId.length > 80) {
      throw new Error(`Meal food ${index + 1} is invalid.`);
    }
    if (!isPositiveInt(raw.grams) || raw.grams > GRAM_MAX) {
      throw new Error(`Meal food ${index + 1} has an invalid weight.`);
    }
    lines.push({ componentFoodId: raw.componentFoodId.trim(), grams: raw.grams, sort: index });
  }
  return lines;
}

export function saveFood({ id, name, calories, category, serving = "" }) {
  let fields;
  try {
    fields = validateFoodFields({ name, calories, category, serving });
  } catch (error) {
    return Promise.reject(error);
  }
  serving = fields.serving;
  name = fields.name;
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction("foods", "readwrite");
        const store = tx.objectStore("foods");
        const now = Date.now();
        let food = null;
        let settled = false;
        const fail = (error) => {
          if (settled) return;
          settled = true;
          reject(error);
        };
        if (!id) {
          food = {
            id: crypto.randomUUID(),
            name,
            calories,
            category,
            lastUsedAt: null,
            createdAt: now,
            updatedAt: now,
          };
          applyServing(food, serving);
          store.put(food);
        } else {
          const getRequest = store.get(id);
          getRequest.onsuccess = () => {
            const row = getRequest.result;
            if (!row) {
              fail(new Error("Food not found."));
              tx.abort();
              return;
            }
            row.name = name;
            row.calories = calories;
            row.category = category;
            applyServing(row, serving);
            row.updatedAt = now;
            food = row;
            store.put(row);
          };
        }
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          notifyLocalWrite({ table: "foods", op: "put", id: food.id, doc: food });
          resolve(food);
        };
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error || new Error("The save was aborted."));
      }),
  );
}

// Parent food plus live component rows. Replaces that parent's components in one write.
export function saveFoodWithComponents({ id, name, calories, category, serving = "", components }) {
  let fields;
  let lines;
  try {
    fields = validateFoodFields({ name, calories, category, serving });
    lines = normalizeComponentLines(components);
  } catch (error) {
    return Promise.reject(error);
  }
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(["foods", "foodComponents"], "readwrite");
        const foods = tx.objectStore("foods");
        const store = tx.objectStore("foodComponents");
        const now = Date.now();
        let food = null;
        let settled = false;
        const fail = (error) => {
          if (settled) return;
          settled = true;
          try {
            tx.abort();
          } catch {
            /* already failing */
          }
          reject(error);
        };
        const allComps = store.getAll();
        allComps.onsuccess = () => {
          const existing = allComps.result;
          const graph = [];
          for (const row of existing) {
            if (id && row.foodId === id) continue;
            graph.push(row);
          }
          const parentId = id || "\0new";
          for (const line of lines) graph.push({ foodId: parentId, componentFoodId: line.componentFoodId });
          if (mealComponentCycle(graph)) {
            fail(new Error("A meal cannot include itself."));
            return;
          }
          const foodIds = new Set(lines.map((line) => line.componentFoodId));
          if (id) foodIds.add(id);
          let pending = foodIds.size;
          let missing = false;
          const note = () => {
            pending -= 1;
            if (pending > 0 || missing) return;
            writeParent();
          };
          for (const foodId of foodIds) {
            const getRequest = foods.get(foodId);
            getRequest.onsuccess = () => {
              if (!getRequest.result && foodId !== id) {
                missing = true;
                fail(new Error("A meal food is no longer in the library."));
                return;
              }
              if (id && foodId === id && !getRequest.result) {
                missing = true;
                fail(new Error("Food not found."));
                return;
              }
              note();
            };
            getRequest.onerror = () => fail(getRequest.error);
          }
          function writeParent() {
            if (settled) return;
            if (!id) {
              food = {
                id: crypto.randomUUID(),
                name: fields.name,
                calories: fields.calories,
                category: fields.category,
                lastUsedAt: null,
                createdAt: now,
                updatedAt: now,
              };
              applyServing(food, fields.serving);
              foods.put(food);
              writeComponents(food.id);
              return;
            }
            const getRequest = foods.get(id);
            getRequest.onsuccess = () => {
              const row = getRequest.result;
              if (!row) {
                fail(new Error("Food not found."));
                return;
              }
              row.name = fields.name;
              row.calories = fields.calories;
              row.category = fields.category;
              applyServing(row, fields.serving);
              row.updatedAt = now;
              food = row;
              foods.put(row);
              writeComponents(row.id);
            };
            getRequest.onerror = () => fail(getRequest.error);
          }
          function writeComponents(parentId) {
            const byParent = store.index("foodId").getAll(parentId);
            byParent.onsuccess = () => {
              for (const row of byParent.result) store.delete(row.id);
              for (const line of lines) {
                store.put({
                  id: crypto.randomUUID(),
                  foodId: parentId,
                  componentFoodId: line.componentFoodId,
                  grams: line.grams,
                  sort: line.sort,
                });
              }
            };
            byParent.onerror = () => fail(byParent.error);
          }
        };
        allComps.onerror = () => fail(allComps.error);
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          notifyLocalWrite({ table: "foods", op: "put", id: food.id, doc: food });
          notifyLocalWrite({ table: "foodComponents", op: "replaceAll" });
          resolve(food);
        };
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error || new Error("The save was aborted."));
      }),
  );
}

export function deleteFood(id) {
  return openDb().then((db) => {
    const tx = db.transaction(["foods", "foodComponents"], "readwrite");
    tx.objectStore("foods").delete(id);
    const store = tx.objectStore("foodComponents");
    const asParent = store.index("foodId").getAll(id);
    asParent.onsuccess = () => {
      for (const row of asParent.result) store.delete(row.id);
    };
    const asChild = store.index("componentFoodId").getAll(id);
    asChild.onsuccess = () => {
      for (const row of asChild.result) store.delete(row.id);
    };
    return finish(tx).then(() => {
      notifyLocalWrite({ table: "foods", op: "delete", id });
      notifyLocalWrite({ table: "foodComponents", op: "replaceAll" });
    });
  });
}

export function moveFoodsToCategory(fromId, toId) {
  const known = new Set(loadCategories().map((category) => category.id));
  if (!known.has(fromId) || !known.has(toId) || fromId === toId) {
    return Promise.reject(new Error("Pick a different category."));
  }
  return openDb().then((db) => {
    const tx = db.transaction("foods", "readwrite");
    const store = tx.objectStore("foods");
    const request = store.getAll();
    const changed = [];
    request.onsuccess = () => {
      const next = reassignFoods(request.result, fromId, toId);
      for (let index = 0; index < next.length; index++) {
        if (next[index] !== request.result[index]) {
          store.put(next[index]);
          changed.push(next[index]);
        }
      }
    };
    return finish(tx).then(() => {
      for (const food of changed) notifyLocalWrite({ table: "foods", op: "put", id: food.id, doc: food });
    });
  });
}

export function addEntry(food, timestamp = Date.now()) {
  const entry = {
    id: crypto.randomUUID(),
    foodId: food.id ?? null,
    name: food.name,
    calories: food.calories,
    timestamp,
    dateKey: localDateKey(new Date(timestamp)),
  };
  const serving = servingText(food);
  if (serving) entry.serving = serving;
  return openDb().then((db) => {
    const tx = db.transaction(["entries", "foods"], "readwrite");
    tx.objectStore("entries").put(entry);
    if (food.id) {
      const foods = tx.objectStore("foods");
      const getRequest = foods.get(food.id);
      getRequest.onsuccess = () => {
        const row = getRequest.result;
        if (!row) return;
        row.lastUsedAt = Math.max(row.lastUsedAt || 0, timestamp);
        row.updatedAt = timestamp;
        foods.put(row);
      };
    }
    return finish(tx, entry).then((saved) => {
      notifyLocalWrite({ table: "entries", op: "put", id: saved.id, doc: saved });
      if (food.id) notifyLocalWrite({ table: "foods", op: "touch", id: food.id });
      return saved;
    });
  });
}

export function deleteEntry(id) {
  return openDb().then((db) => {
    const tx = db.transaction("entries", "readwrite");
    tx.objectStore("entries").delete(id);
    return finish(tx).then(() => notifyLocalWrite({ table: "entries", op: "delete", id }));
  });
}

export function putEntry(entry) {
  return openDb().then((db) => {
    const tx = db.transaction("entries", "readwrite");
    tx.objectStore("entries").put(entry);
    return finish(tx, entry).then((saved) => {
      notifyLocalWrite({ table: "entries", op: "put", id: saved.id, doc: saved });
      return saved;
    });
  });
}

export function getAllWeights() {
  return readAll("weights");
}

export function saveWeight(dateKey, pounds) {
  const normalized = normalizePounds(pounds);
  if (!isDateKey(dateKey) || dateKey > todayKey() || normalized == null) {
    return Promise.reject(new Error("That weigh-in is not valid."));
  }
  return openDb().then((db) => {
    const tx = db.transaction("weights", "readwrite");
    const record = { dateKey, pounds: normalized, updatedAt: Date.now() };
    tx.objectStore("weights").put(record);
    return finish(tx, record).then((saved) => {
      notifyLocalWrite({ table: "weights", op: "put", id: saved.dateKey, doc: saved });
      return saved;
    });
  });
}

export function deleteWeight(dateKey) {
  return openDb().then((db) => {
    const tx = db.transaction("weights", "readwrite");
    tx.objectStore("weights").delete(dateKey);
    return finish(tx).then(() => notifyLocalWrite({ table: "weights", op: "delete", id: dateKey }));
  });
}

export function getAllActiveEnergy() {
  return readAll("activeEnergy");
}

export function getActiveEnergy(dateKey) {
  if (!isDateKey(dateKey)) return Promise.resolve(null);
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction("activeEnergy", "readonly");
        const request = tx.objectStore("activeEnergy").get(dateKey);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      }),
  );
}

// Health/Shortcuts often send floats (many decimals). Round to whole kcal.
export function parseActiveEnergy(raw) {
  let text = String(raw ?? "").trim();
  if (text === "") return null;
  if (/^\d+,\d+$/.test(text)) text = text.replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return null;
  const rounded = Math.round(value);
  if (!Number.isSafeInteger(rounded) || rounded > ACTIVE_ENERGY_MAX) return null;
  return rounded;
}

// Sync/import may see Health floats (server used to store them). Round like parseActiveEnergy.
export function normalizeActiveEnergyKcal(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (!Number.isSafeInteger(rounded) || rounded < 0 || rounded > ACTIVE_ENERGY_MAX) return null;
  return rounded;
}

// Replaces the day's Active Energy (Health cumulative total). Never stacks runs.
export function setActiveEnergy(dateKey, kcal) {
  const normalized = normalizeActiveEnergyKcal(kcal);
  if (!isDateKey(dateKey) || normalized == null) {
    return Promise.reject(new Error("That active energy value is not valid."));
  }
  return openDb().then((db) => {
    const tx = db.transaction("activeEnergy", "readwrite");
    const record = { dateKey, kcal: normalized, updatedAt: Date.now() };
    tx.objectStore("activeEnergy").put(record);
    return finish(tx, record).then((saved) => {
      notifyLocalWrite({ table: "activeEnergy", op: "put", id: saved.dateKey, doc: saved });
      return saved;
    });
  });
}

export function deleteActiveEnergy(dateKey) {
  return openDb().then((db) => {
    const tx = db.transaction("activeEnergy", "readwrite");
    tx.objectStore("activeEnergy").delete(dateKey);
    return finish(tx).then(() => notifyLocalWrite({ table: "activeEnergy", op: "delete", id: dateKey }));
  });
}

// Sedentary Mifflin (+ stored trend kcal offset) for calculated targets; manual calories otherwise.
// trendLb is the current weight trend in pounds; without it, calculated targets fall back to stored calories.
export function sedentaryBaseCalories(record, trendLb = null) {
  if (!record || !Number.isInteger(record.calories)) return null;
  if (targetMode(record) !== "calculated") return record.calories;
  const profile = profileFromTarget(record);
  if (!profile) return record.calories;
  if (trendLb == null || !Number.isFinite(trendLb)) return record.calories;
  const formula = dailyTargetCalories({ ...profile, activity: "sedentary", weightLb: trendLb });
  const held = targetAdjust(record) === "off" ? 0 : targetOffset(record).adjustKcal;
  let calories = formula + held;
  const floor = calorieFloor();
  if (calories < floor) calories = floor;
  return calories;
}

// Missing, manual, or 100% keeps the full burn. 25, 50, and 75 are the only stored cuts.
export function burnScale(record) {
  if (!record || targetMode(record) !== "calculated") return 100;
  const scale = record.burnScale;
  return scale === 25 || scale === 50 || scale === 75 ? scale : 100;
}

export function scaledActiveEnergy(kcal, scale) {
  const factor = scale === 25 || scale === 50 || scale === 75 ? scale : 100;
  return Math.round((kcal * factor) / 100);
}

// When a day has an activeEnergy row, budget is sedentary base + scaled burn. Otherwise the normal target.
export function effectiveDailyTarget(dateKey, targets, activeEnergyRow, trendLb = null) {
  const burnRow = activeEnergyRow && activeEnergyRow.dateKey === dateKey ? activeEnergyRow : null;
  if (!burnRow) return targetFor(dateKey, targets);
  const record = targetRecordFor(dateKey, targets);
  const base = sedentaryBaseCalories(record, trendLb);
  if (base == null) return null;
  return base + scaledActiveEnergy(burnRow.kcal, burnScale(record));
}

export function getAllWeightGoals() {
  return readAll("weightGoals").then((rows) =>
    [...rows].sort((a, b) => (a.pounds !== b.pounds ? a.pounds - b.pounds : a.id < b.id ? -1 : 1)),
  );
}

export function saveWeightGoal(pounds, id) {
  const normalized = normalizePounds(pounds);
  if (normalized == null) return Promise.reject(new Error("That goal weight is not valid."));
  return getAllWeightGoals().then((goals) => {
    const existingId = typeof id === "string" && id.trim() !== "" ? id : null;
    if (goals.some((goal) => goal.pounds === normalized && goal.id !== existingId)) {
      return Promise.reject(new Error("That goal weight is already on the list."));
    }
    const record = {
      id: existingId || crypto.randomUUID(),
      pounds: normalized,
      updatedAt: Date.now(),
    };
    return openDb().then((db) => {
      const tx = db.transaction("weightGoals", "readwrite");
      tx.objectStore("weightGoals").put(record);
      return finish(tx, record).then((saved) => {
        notifyLocalWrite({ table: "weightGoals", op: "put", id: saved.id, doc: saved });
        return saved;
      });
    });
  });
}

export function deleteWeightGoal(id) {
  if (typeof id !== "string" || id.trim() === "") {
    return Promise.reject(new Error("That goal is not valid."));
  }
  return openDb().then((db) => {
    const tx = db.transaction("weightGoals", "readwrite");
    tx.objectStore("weightGoals").delete(id);
    return finish(tx).then(() => notifyLocalWrite({ table: "weightGoals", op: "delete", id }));
  });
}

export const LOSS_RATES = [0.5, 1, 1.5, 2, 2.5];
export const BODY_LIMITS = { ageMin: 15, ageMax: 100, heightMin: 48, heightMax: 96, weightMin: 70, weightMax: 700 };

// Factors applied to Mifflin–St Jeor. Stored by id so the floats are not compared.
export const ACTIVITY_LEVELS = [
  { id: "sedentary", label: "Sedentary, little or no exercise", factor: 1.2 },
  { id: "light", label: "Lightly active, 1 to 3 days a week", factor: 1.375 },
  { id: "moderate", label: "Moderately active, 3 to 5 days a week", factor: 1.55 },
  { id: "active", label: "Very active, 6 to 7 days a week", factor: 1.725 },
  { id: "extra", label: "Extra active, hard daily exercise", factor: 1.9 },
];

export function activityFactor(id) {
  const level = ACTIVITY_LEVELS.find((item) => item.id === id);
  return level ? level.factor : null;
}

// Mifflin–St Jeor, kcal/day. Weight is pounds, height is inches.
// Missing activity is sedentary, which is what older targets used.
export function dailyTargetCalories({ sex, age, heightIn, weightLb, lbPerWeek, activity = "sedentary" }) {
  const factor = activityFactor(activity);
  if (factor == null) throw new Error("calorie activity");
  const kg = weightLb * 0.45359237;
  const cm = heightIn * 2.54;
  const bmr = 10 * kg + 6.25 * cm - 5 * age + (sex === "male" ? 5 : -161);
  return Math.round(bmr * factor - lbPerWeek * 500);
}

// Calculated targets and trend steps do not go under this.
export function calorieFloor() {
  return 1000;
}

function daysBetween(earlier, later) {
  if (!isDateKey(earlier) || !isDateKey(later)) return null;
  const [y1, m1, d1] = earlier.split("-").map(Number);
  const [y2, m2, d2] = later.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

function desiredTrendKcal(rate, goal) {
  const missKcal = (rate - goal) * 500;
  return Math.sign(missKcal) * Math.round(Math.abs(missKcal));
}

function steppedOffset(formula, previous, desired, floor) {
  const gap = desired - previous;
  // Round toward the desired offset so a one-kcal gap can still close.
  const candidate = previous + Math.sign(gap) * Math.ceil(Math.abs(gap) / 2);
  const calories = Math.max(floor, formula + candidate);
  return calories === Math.max(floor, formula + previous) ? null : calories - formula;
}

// Blend 50/50 with the current miss, once per window of new weigh-ins.
function applyTrendAdjust({
  formula, goal, rate, rateOn, adjust, offset = 0, adjustOn = null, adjustStep = null, revised = null, today, floor,
}) {
  const mode = adjust === "7" || adjust === "30" ? adjust : "off";
  const windowDays = mode === "7" ? 7 : mode === "30" ? 30 : 0;
  const known = windowDays !== 0 && rate != null && Number.isFinite(rate);
  if (!known) {
    return {
      calories: formula,
      adjust: mode,
      adjustKcal: 0,
      adjustOn: null,
      adjustStep: null,
      blocked: formula < floor,
      rate: null,
    };
  }
  let held = Number.isInteger(offset) ? offset : 0;
  let nextOn = isDateKey(adjustOn) ? adjustOn : null;
  let nextStep = adjustStep;
  // Replay only the last step, from its original baseline. A newer weigh-in
  // does not change the rate through the original endpoint.
  if (nextStep && (!revised || revised.desiredKcal !== nextStep.desiredKcal || revised.formula !== nextStep.formula)) {
    const { previousKcal, previousOn } = nextStep;
    const corrected = revised && steppedOffset(revised.formula, previousKcal, revised.desiredKcal, floor);
    held = corrected ?? previousKcal;
    if (corrected == null) {
      nextOn = previousOn;
      nextStep = null;
    } else {
      nextStep = { ...nextStep, ...revised };
    }
  }
  const cooled = isDateKey(rateOn) && isDateKey(today) && rateOn <= today &&
    (nextOn == null || daysBetween(nextOn, rateOn) >= windowDays);
  if (cooled) {
    const desiredKcal = desiredTrendKcal(rate, goal);
    const stepped = steppedOffset(formula, held, desiredKcal, floor);
    if (stepped != null) {
      nextStep = { rateOn, formula, desiredKcal, previousKcal: held, previousOn: nextOn };
      nextOn = today;
      held = stepped;
    }
  }
  // Clamping alone must not change the stored offset or start a cooldown.
  return {
    calories: Math.max(floor, formula + held), adjust: mode, adjustKcal: held,
    adjustOn: nextOn, adjustStep: nextStep, blocked: false, rate,
  };
}

export function resolveTrendTarget(profile, series, adjust, state, today) {
  const windowDays = adjust === "7" ? 7 : adjust === "30" ? 30 : 0;
  const end = series.at(-1);
  const formulaAt = (point) => dailyTargetCalories({ ...profile, weightLb: point.trend });
  let revised = null;
  if (windowDays && state.adjustStep) {
    const index = series.findIndex((point) => point.dateKey === state.adjustStep.rateOn);
    if (index >= 0) {
      const rate = weeklyRate(series, windowDays, index);
      if (rate != null) revised = { formula: formulaAt(series[index]), desiredKcal: desiredTrendKcal(rate, profile.lbPerWeek) };
    }
  }
  return applyTrendAdjust({
    formula: formulaAt(end),
    goal: profile.lbPerWeek,
    rate: windowDays ? weeklyRate(series, windowDays) : null,
    rateOn: end.dateKey,
    adjust,
    offset: state.adjustKcal,
    adjustOn: state.adjustOn,
    adjustStep: state.adjustStep,
    revised,
    today,
    floor: calorieFloor(),
  });
}

export function validProfile(profile) {
  if (!profile || (profile.sex !== "male" && profile.sex !== "female")) return false;
  if (!isPositiveInt(profile.age) || profile.age < BODY_LIMITS.ageMin || profile.age > BODY_LIMITS.ageMax) return false;
  if (!isPositiveInt(profile.heightIn) || profile.heightIn < BODY_LIMITS.heightMin || profile.heightIn > BODY_LIMITS.heightMax) {
    return false;
  }
  if (activityFactor(profile.activity) == null) return false;
  return LOSS_RATES.includes(profile.lbPerWeek);
}

// Explicit mode wins. Legacy records: a body profile means calculated, otherwise manual.
export function targetMode(record) {
  if (!record) return null;
  if (record.mode === "manual" || record.mode === "calculated") return record.mode;
  return profileFromTarget(record) ? "calculated" : "manual";
}

export function profileFromTarget(record) {
  if (!record) return null;
  const profile = {
    sex: record.sex,
    age: record.age,
    heightIn: record.heightIn,
    lbPerWeek: record.lbPerWeek,
    activity: record.activity == null ? "sedentary" : record.activity,
  };
  return validProfile(profile) ? profile : null;
}

export function targetAdjust(record) {
  return record && (record.adjust === "7" || record.adjust === "30") ? record.adjust : "off";
}

function readAdjustStep(step, adjustOn) {
  if (!isDateKey(step?.rateOn) || !isDateKey(adjustOn) || step.rateOn > adjustOn ||
      !Number.isSafeInteger(step.formula) || !Number.isSafeInteger(step.desiredKcal) ||
      !Number.isSafeInteger(step.previousKcal)) return null;
  const previousOn = step.previousOn ?? null;
  if (previousOn != null && (!isDateKey(previousOn) || previousOn >= step.rateOn)) return null;
  const { rateOn, formula, desiredKcal, previousKcal } = step;
  return { rateOn, formula, desiredKcal, previousKcal, previousOn };
}

export function targetOffset(record) {
  if (targetAdjust(record) === "off") return { adjustKcal: 0, adjustOn: null, adjustStep: null };
  return {
    adjustKcal: Number.isInteger(record.adjustKcal) ? record.adjustKcal : 0,
    adjustOn: isDateKey(record.adjustOn) ? record.adjustOn : null,
    adjustStep: readAdjustStep(record.adjustStep, record.adjustOn),
  };
}

export function setTarget(effectiveDate, calories, profile = null, mode = "manual") {
  const resolved = mode === "calculated" ? "calculated" : "manual";
  const record = { effectiveDate, calories, mode: resolved };
  if (resolved === "calculated") {
    if (!validProfile(profile)) return Promise.reject(new Error("Invalid body profile."));
    record.sex = profile.sex;
    record.age = profile.age;
    record.heightIn = profile.heightIn;
    record.lbPerWeek = profile.lbPerWeek;
    record.activity = profile.activity;
    if (profile.adjust === "7" || profile.adjust === "30") {
      record.adjust = profile.adjust;
      record.adjustKcal = Number.isInteger(profile.adjustKcal) ? profile.adjustKcal : 0;
      if (isDateKey(profile.adjustOn)) record.adjustOn = profile.adjustOn;
      const step = readAdjustStep(profile.adjustStep, record.adjustOn);
      if (step) record.adjustStep = step;
    }
    if (profile.burnScale === 25 || profile.burnScale === 50 || profile.burnScale === 75) {
      record.burnScale = profile.burnScale;
    }
  }
  return openDb().then((db) => {
    const tx = db.transaction("targets", "readwrite");
    tx.objectStore("targets").put(record);
    return finish(tx, record).then((saved) => {
      notifyLocalWrite({ table: "targets", op: "put", id: saved.effectiveDate, doc: saved });
      return saved;
    });
  });
}

export async function ensureDefaultTarget(dateKey = todayKey()) {
  const targets = await getTargets();
  if (targets.length > 0) return targets;
  await setTarget(dateKey, 2000, null, "manual");
  return [{ effectiveDate: dateKey, calories: 2000, mode: "manual" }];
}

export function exportAll() {
  const distribution = loadDistribution();
  const categories = loadCategories();
  const stores = ["foods", "foodComponents", "entries", "targets", "weights", "weightGoals", "activeEnergy"];
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(stores, "readonly");
        const result = {
          schemaVersion: SCHEMA_VERSION,
          exportedAt: new Date().toISOString(),
          foods: null,
          foodComponents: null,
          entries: null,
          targets: null,
          weights: null,
          weightGoals: null,
          activeEnergy: null,
          categories,
          distribution,
        };
        let pending = stores.length;
        for (const name of stores) {
          const request = tx.objectStore(name).getAll();
          request.onsuccess = () => {
            result[name] = request.result;
            pending -= 1;
            if (pending === 0) resolve(result);
          };
          request.onerror = () => reject(request.error);
        }
      }),
  );
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

function fail(message) {
  throw new Error(message);
}

function isDateKey(value) {
  if (typeof value !== "string" || !DATE_KEY.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

function isPositiveInt(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && Number.isSafeInteger(value);
}

function isTimestamp(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function normalizePounds(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value * 10) / 10;
  if (Math.abs(rounded - value) > 1e-6) return null;
  if (rounded < BODY_LIMITS.weightMin || rounded > BODY_LIMITS.weightMax) return null;
  return rounded;
}

export function parsePounds(raw) {
  const text = String(raw ?? "").trim();
  if (!/^\d+(\.\d)?$/.test(text)) return null;
  return normalizePounds(Number(text));
}

export function parsePositiveInt(raw) {
  const text = String(raw ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  const canonical = text.replace(/^0+/, "");
  if (String(value) !== canonical) return null;
  return value;
}

export const DEFAULT_DISTRIBUTION = Object.freeze({
  breakfast: 45,
  lunch: 35,
  dinner: 20,
  lunchStart: 12 * 60,
  dinnerStart: 17 * 60,
});

const DISTRIBUTION_KEY = `${APP_ID}.distribution`;

function isPercent(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
}

function isMinute(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 24 * 60;
}

export function normalizeDistribution(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { breakfast, lunch, dinner, lunchStart, dinnerStart } = raw;
  if (!isPercent(breakfast) || !isPercent(lunch) || !isPercent(dinner)) return null;
  if (breakfast + lunch + dinner !== 100) return null;
  if (!isMinute(lunchStart) || !isMinute(dinnerStart) || lunchStart >= dinnerStart) return null;
  return { breakfast, lunch, dinner, lunchStart, dinnerStart };
}

export function loadDistribution() {
  try {
    if (typeof localStorage === "undefined") return { ...DEFAULT_DISTRIBUTION };
    const raw = localStorage.getItem(DISTRIBUTION_KEY);
    if (raw == null) return { ...DEFAULT_DISTRIBUTION };
    return normalizeDistribution(JSON.parse(raw)) || { ...DEFAULT_DISTRIBUTION };
  } catch {
    return { ...DEFAULT_DISTRIBUTION };
  }
}

export function saveDistribution(value) {
  const clean = normalizeDistribution(value);
  if (!clean) throw new Error("The meal distribution is invalid.");
  localStorage.setItem(DISTRIBUTION_KEY, JSON.stringify(clean));
  notifyLocalWrite({ table: "distribution", op: "replaceAll" });
  return clean;
}

// Percent of the daily target allowed by this minute of the local day.
export function paceCap(distribution, minutes) {
  if (minutes < distribution.lunchStart) return distribution.breakfast;
  if (minutes < distribution.dinnerStart) return distribution.breakfast + distribution.lunch;
  return 100;
}

export function paceKcal(target, percent) {
  return Math.round((target * percent) / 100);
}

// Calories still allowed before the next distribution boundary.
// Null after dinner starts, and null once consumption has passed the cap.
export function windowLeft(consumed, target, distribution, minutes) {
  const percent = paceCap(distribution, minutes);
  if (percent >= 100) return null;
  const cap = paceKcal(target, percent);
  if (consumed > cap) return null;
  return cap - consumed;
}

// Remaining kcal for the current meal (leftovers rolled in) plus future meal allotments.
// Null once consumption has passed the current window cap.
export function mealRemainders(consumed, target, distribution, minutes) {
  const breakfastKcal = paceKcal(target, distribution.breakfast);
  const lunchCap = paceKcal(target, distribution.breakfast + distribution.lunch);
  const lunchKcal = lunchCap - breakfastKcal;
  const dinnerKcal = target - lunchCap;
  if (minutes < distribution.lunchStart) {
    if (consumed > breakfastKcal) return null;
    return {
      meal: "breakfast",
      left: breakfastKcal - consumed,
      upcoming: [
        { meal: "lunch", kcal: lunchKcal },
        { meal: "dinner", kcal: dinnerKcal },
      ],
    };
  }
  if (minutes < distribution.dinnerStart) {
    if (consumed > lunchCap) return null;
    return {
      meal: "lunch",
      left: lunchCap - consumed,
      upcoming: [{ meal: "dinner", kcal: dinnerKcal }],
    };
  }
  if (consumed > target) return null;
  return { meal: "dinner", left: target - consumed, upcoming: [] };
}

function requireUnique(items, keyFn, label) {
  const seen = new Set();
  for (const item of items) {
    const key = keyFn(item);
    if (seen.has(key)) fail(`The backup has a duplicate ${label}.`);
    seen.add(key);
  }
}

function copyFood(raw, index, allowed) {
  if (!raw || typeof raw !== "object") fail(`Food ${index} is not an object.`);
  if (typeof raw.id !== "string" || raw.id.trim() === "") fail(`Food ${index} is missing an id.`);
  if (typeof raw.name !== "string" || raw.name.trim() === "") fail(`Food ${index} is missing a name.`);
  if (!isPositiveInt(raw.calories)) fail(`Food ${index} has an invalid calorie value.`);
  let lastUsedAt = null;
  if (raw.lastUsedAt != null) {
    if (!isTimestamp(raw.lastUsedAt)) fail(`Food ${index} has an invalid last-used time.`);
    lastUsedAt = raw.lastUsedAt;
  }
  const now = Date.now();
  const createdAt = raw.createdAt == null ? now : raw.createdAt;
  const updatedAt = raw.updatedAt == null ? now : raw.updatedAt;
  if (!isTimestamp(createdAt) || !isTimestamp(updatedAt)) fail(`Food ${index} has an invalid timestamp.`);
  let category = null;
  if (raw.category != null) {
    if (typeof raw.category !== "string" || !allowed.has(raw.category)) {
      fail(`Food ${index} has an invalid category.`);
    }
    category = raw.category;
  }
  const food = {
    id: raw.id,
    name: raw.name.trim(),
    calories: raw.calories,
    category,
    lastUsedAt,
    createdAt,
    updatedAt,
  };
  const serving = copyServing(raw, index, "Food");
  if (serving) food.serving = serving;
  return food;
}

function copyEntry(raw, index) {
  if (!raw || typeof raw !== "object") fail(`Entry ${index} is not an object.`);
  if (typeof raw.id !== "string" || raw.id.trim() === "") fail(`Entry ${index} is missing an id.`);
  if (typeof raw.name !== "string" || raw.name.trim() === "") fail(`Entry ${index} is missing a name.`);
  if (!isPositiveInt(raw.calories)) fail(`Entry ${index} has an invalid calorie value.`);
  if (!isTimestamp(raw.timestamp)) fail(`Entry ${index} has an invalid time.`);
  if (raw.foodId != null && typeof raw.foodId !== "string") fail(`Entry ${index} has an invalid food id.`);
  const dateKey = raw.dateKey == null ? localDateKey(new Date(raw.timestamp)) : raw.dateKey;
  if (!isDateKey(dateKey)) fail(`Entry ${index} has an invalid date.`);
  const entry = {
    id: raw.id,
    foodId: raw.foodId ?? null,
    name: raw.name.trim(),
    calories: raw.calories,
    timestamp: raw.timestamp,
    dateKey,
  };
  const serving = copyServing(raw, index, "Entry");
  if (serving) entry.serving = serving;
  return entry;
}

function copyTarget(raw, index) {
  if (!raw || typeof raw !== "object") fail(`Calorie target ${index} is not an object.`);
  if (!isDateKey(raw.effectiveDate)) fail(`Calorie target ${index} has an invalid date.`);
  if (!isPositiveInt(raw.calories)) fail(`Calorie target ${index} has an invalid calorie value.`);
  if (raw.mode != null && raw.mode !== "manual" && raw.mode !== "calculated") {
    fail(`Calorie target ${index} has an invalid mode.`);
  }
  if (raw.mode === "manual") {
    return { effectiveDate: raw.effectiveDate, calories: raw.calories, mode: "manual" };
  }
  const keys = ["sex", "age", "heightIn", "lbPerWeek", "activity"];
  const hasProfile = keys.some((key) => raw[key] != null);
  if (!hasProfile) {
    if (raw.mode === "calculated") fail(`Calorie target ${index} is calculated but has no body profile.`);
    return { effectiveDate: raw.effectiveDate, calories: raw.calories, mode: "manual" };
  }
  const profile = {
    sex: raw.sex,
    age: raw.age,
    heightIn: raw.heightIn,
    lbPerWeek: raw.lbPerWeek,
    activity: raw.activity == null ? "sedentary" : raw.activity,
  };
  if (!validProfile(profile)) fail(`Calorie target ${index} has an invalid body profile.`);
  const saved = {
    effectiveDate: raw.effectiveDate,
    calories: raw.calories,
    mode: "calculated",
    ...profile,
  };
  const adjust = copyAdjust(raw, index);
  if (adjust) Object.assign(saved, adjust);
  const scale = copyBurnScale(raw, index);
  if (scale != null) saved.burnScale = scale;
  return saved;
}

function copyAdjust(raw, index) {
  if (raw.adjust == null) return null;
  if (raw.adjust !== "off" && raw.adjust !== "7" && raw.adjust !== "30") {
    fail(`Calorie target ${index} has an invalid adjust setting.`);
  }
  if (raw.adjust === "off") return null;
  const adjustKcal = raw.adjustKcal == null ? 0 : raw.adjustKcal;
  if (typeof adjustKcal !== "number" || !Number.isInteger(adjustKcal) || !Number.isSafeInteger(adjustKcal)) {
    fail(`Calorie target ${index} has an invalid calorie adjustment.`);
  }
  const extra = { adjust: raw.adjust, adjustKcal };
  if (raw.adjustOn != null) {
    if (!isDateKey(raw.adjustOn) || raw.adjustOn > todayKey()) {
      fail(`Calorie target ${index} has an invalid adjust date.`);
    }
    extra.adjustOn = raw.adjustOn;
  }
  if (raw.adjustStep != null) {
    extra.adjustStep = readAdjustStep(raw.adjustStep, extra.adjustOn);
    if (!extra.adjustStep) fail(`Calorie target ${index} has an invalid trend adjustment step.`);
  }
  return extra;
}

function copyBurnScale(raw, index) {
  if (raw.burnScale == null) return null;
  if (raw.burnScale !== 25 && raw.burnScale !== 50 && raw.burnScale !== 75 && raw.burnScale !== 100) {
    fail(`Calorie target ${index} has an invalid active energy scaling factor.`);
  }
  return raw.burnScale === 100 ? null : raw.burnScale;
}

function copyWeight(raw, index) {
  if (!raw || typeof raw !== "object") fail(`Weigh-in ${index} is not an object.`);
  if (!isDateKey(raw.dateKey)) fail(`Weigh-in ${index} has an invalid date.`);
  if (raw.dateKey > todayKey()) fail(`Weigh-in ${index} is in the future.`);
  const pounds = normalizePounds(raw.pounds);
  if (pounds == null) fail(`Weigh-in ${index} has an invalid weight.`);
  const updatedAt = raw.updatedAt == null ? Date.now() : raw.updatedAt;
  if (!isTimestamp(updatedAt)) fail(`Weigh-in ${index} has an invalid timestamp.`);
  return { dateKey: raw.dateKey, pounds, updatedAt };
}

function copyActiveEnergy(raw, index) {
  if (!raw || typeof raw !== "object") fail(`Active energy ${index} is not an object.`);
  if (!isDateKey(raw.dateKey)) fail(`Active energy ${index} has an invalid date.`);
  const kcal = normalizeActiveEnergyKcal(raw.kcal);
  if (kcal == null) fail(`Active energy ${index} has an invalid calorie value.`);
  const updatedAt = raw.updatedAt == null ? Date.now() : raw.updatedAt;
  if (!isTimestamp(updatedAt)) fail(`Active energy ${index} has an invalid timestamp.`);
  return { dateKey: raw.dateKey, kcal, updatedAt };
}

function copyWeightGoal(raw, index) {
  if (!raw || typeof raw !== "object") fail(`Weight goal ${index} is not an object.`);
  if (typeof raw.id !== "string" || raw.id.trim() === "") fail(`Weight goal ${index} is missing an id.`);
  const pounds = normalizePounds(raw.pounds);
  if (pounds == null) fail(`Weight goal ${index} has an invalid weight.`);
  const updatedAt = raw.updatedAt == null ? Date.now() : raw.updatedAt;
  if (!isTimestamp(updatedAt)) fail(`Weight goal ${index} has an invalid timestamp.`);
  return { id: raw.id, pounds, updatedAt };
}

function copyFoodComponent(raw, index) {
  if (!raw || typeof raw !== "object") fail(`Meal component ${index} is not an object.`);
  if (typeof raw.id !== "string" || raw.id.trim() === "") fail(`Meal component ${index} is missing an id.`);
  if (typeof raw.foodId !== "string" || raw.foodId.trim() === "") fail(`Meal component ${index} is missing a meal id.`);
  if (typeof raw.componentFoodId !== "string" || raw.componentFoodId.trim() === "") {
    fail(`Meal component ${index} is missing a food id.`);
  }
  if (!isPositiveInt(raw.grams) || raw.grams > GRAM_MAX) fail(`Meal component ${index} has an invalid weight.`);
  if (!Number.isInteger(raw.sort) || raw.sort < 0 || !Number.isSafeInteger(raw.sort)) {
    fail(`Meal component ${index} has an invalid sort order.`);
  }
  return {
    id: raw.id,
    foodId: raw.foodId,
    componentFoodId: raw.componentFoodId,
    grams: raw.grams,
    sort: raw.sort,
  };
}

export function validateImport(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) fail("That file is not a backup.");
  if (
    data.schemaVersion !== 1 &&
    data.schemaVersion !== 2 &&
    data.schemaVersion !== 3 &&
    data.schemaVersion !== 4 &&
    data.schemaVersion !== 5
  ) {
    fail("This backup version is not supported.");
  }
  if (!Array.isArray(data.foods) || !Array.isArray(data.entries) || !Array.isArray(data.targets)) {
    fail("The backup is missing foods, entries, or targets.");
  }
  let weights;
  if (data.schemaVersion === 1) {
    if (Object.hasOwn(data, "weights")) fail("This backup version is not supported.");
    weights = [];
  } else {
    if (!Array.isArray(data.weights)) fail("The backup is missing weigh-ins.");
    weights = data.weights.map((raw, index) => copyWeight(raw, index + 1));
  }
  let weightGoals;
  if (data.schemaVersion === 1 || data.schemaVersion === 2 || data.schemaVersion === 3) {
    if (Object.hasOwn(data, "weightGoals")) fail("This backup version is not supported.");
    weightGoals = [];
  } else {
    if (!Array.isArray(data.weightGoals)) fail("The backup is missing weight goals.");
    weightGoals = data.weightGoals.map((raw, index) => copyWeightGoal(raw, index + 1));
  }
  let activeEnergy;
  if (data.schemaVersion === 1 || data.schemaVersion === 2 || data.schemaVersion === 3 || data.schemaVersion === 4) {
    if (Object.hasOwn(data, "activeEnergy")) fail("This backup version is not supported.");
    activeEnergy = [];
  } else {
    if (!Array.isArray(data.activeEnergy)) fail("The backup is missing active energy.");
    activeEnergy = data.activeEnergy.map((raw, index) => copyActiveEnergy(raw, index + 1));
  }
  let foodComponents;
  if (data.schemaVersion === 1 || data.schemaVersion === 2) {
    if (Object.hasOwn(data, "foodComponents")) fail("This backup version is not supported.");
    foodComponents = [];
  } else {
    if (!Array.isArray(data.foodComponents)) fail("The backup is missing meal components.");
    foodComponents = data.foodComponents.map((raw, index) => copyFoodComponent(raw, index + 1));
  }
  let categories;
  if (Object.hasOwn(data, "categories")) {
    categories = normalizeCategories(data.categories);
    if (!categories) fail("The categories are invalid.");
  }
  const allowed = new Set((categories || defaultCategories()).map((category) => category.id));
  const foods = data.foods.map((raw, index) => copyFood(raw, index + 1, allowed));
  const entries = data.entries.map((raw, index) => copyEntry(raw, index + 1));
  const targets = data.targets.map((raw, index) => copyTarget(raw, index + 1));
  requireUnique(foods, (food) => food.id, "food");
  requireUnique(entries, (entry) => entry.id, "entry");
  requireUnique(targets, (target) => target.effectiveDate, "calorie target");
  requireUnique(weights, (weight) => weight.dateKey, "weigh-in");
  requireUnique(weightGoals, (goal) => goal.id, "weight goal");
  requireUnique(weightGoals, (goal) => goal.pounds, "weight goal pounds");
  requireUnique(activeEnergy, (row) => row.dateKey, "active energy");
  requireUnique(foodComponents, (row) => row.id, "meal component");
  const foodIds = new Set(foods.map((food) => food.id));
  const counts = new Map();
  for (const row of foodComponents) {
    if (!foodIds.has(row.foodId) || !foodIds.has(row.componentFoodId)) {
      fail("A meal component points at a missing food.");
    }
    if (row.foodId === row.componentFoodId) fail("A meal cannot include itself.");
    const n = (counts.get(row.foodId) || 0) + 1;
    if (n > MEAL_LINES_MAX) fail(`A meal can include ${MEAL_LINES_MAX} foods.`);
    counts.set(row.foodId, n);
  }
  if (mealComponentCycle(foodComponents)) fail("A meal cannot include itself.");
  const result = { foods, foodComponents, entries, targets, weights, weightGoals, activeEnergy };
  if (categories) result.categories = categories;
  if (Object.hasOwn(data, "distribution")) {
    const distribution = normalizeDistribution(data.distribution);
    if (!distribution) fail("The meal distribution is invalid.");
    result.distribution = distribution;
  }
  return result;
}

export function replaceAll(data) {
  return openDb().then((db) => {
    const storeNames = ["foods", "foodComponents", "entries", "targets", "weights", "weightGoals", "activeEnergy"];
    const tx = db.transaction(storeNames, "readwrite");
    const foods = tx.objectStore("foods");
    const foodComponents = tx.objectStore("foodComponents");
    const entries = tx.objectStore("entries");
    const targets = tx.objectStore("targets");
    const weights = tx.objectStore("weights");
    const weightGoals = tx.objectStore("weightGoals");
    const activeEnergy = tx.objectStore("activeEnergy");
    foods.clear();
    foodComponents.clear();
    entries.clear();
    targets.clear();
    weights.clear();
    weightGoals.clear();
    activeEnergy.clear();
    for (const food of data.foods) foods.put(food);
    for (const row of data.foodComponents || []) foodComponents.put(row);
    for (const entry of data.entries) entries.put(entry);
    for (const target of data.targets) targets.put(target);
    for (const weight of data.weights) weights.put(weight);
    for (const goal of data.weightGoals || []) weightGoals.put(goal);
    for (const row of data.activeEnergy || []) activeEnergy.put(row);
    return finish(tx).then(() => {
      saveCategories(data.categories || defaultCategories());
      if (data.distribution) saveDistribution(data.distribution);
      notifyLocalWrite({ table: "foods", op: "replaceAll" });
      notifyLocalWrite({ table: "foodComponents", op: "replaceAll" });
      notifyLocalWrite({ table: "entries", op: "replaceAll" });
      notifyLocalWrite({ table: "targets", op: "replaceAll" });
      notifyLocalWrite({ table: "weights", op: "replaceAll" });
      notifyLocalWrite({ table: "weightGoals", op: "replaceAll" });
      notifyLocalWrite({ table: "activeEnergy", op: "replaceAll" });
    });
  });
}

function assertImport(condition, message) {
  if (!condition) throw new Error(`db: ${message}`);
}

function assertImportFails(fn, snippet) {
  try {
    fn();
  } catch (error) {
    if (!String(error.message).toLowerCase().includes(snippet)) {
      throw new Error(`db: expected "${snippet}" but got "${error.message}"`);
    }
    return;
  }
  throw new Error(`db: expected a failure containing "${snippet}"`);
}

function selfCheckImport() {
  const version1 = validateImport({ schemaVersion: 1, foods: [], entries: [], targets: [] });
  assertImport(version1.weights.length === 0, "version 1 has no weigh-ins");
  assertImport(version1.weightGoals.length === 0, "version 1 has no weight goals");
  assertImport(version1.foodComponents.length === 0, "version 1 has no meal components");
  assertImportFails(
    () => validateImport({ schemaVersion: 1, foods: [], entries: [], targets: [], weights: [] }),
    "not supported",
  );
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 6,
        foods: [],
        entries: [],
        targets: [],
        weights: [],
        foodComponents: [],
        weightGoals: [],
        activeEnergy: [],
      }),
    "not supported",
  );
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 3,
        foods: [],
        entries: [],
        targets: [],
        weights: [],
        foodComponents: [],
        weightGoals: [],
      }),
    "not supported",
  );
  const version4 = validateImport({
    schemaVersion: 4,
    foods: [],
    entries: [],
    targets: [],
    weights: [],
    foodComponents: [],
    weightGoals: [{ id: "g1", pounds: 180, updatedAt: 1 }],
  });
  assertImport(version4.weightGoals[0].pounds === 180, "version 4 weight goal");
  assertImport(version4.activeEnergy.length === 0, "version 4 has no active energy");
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 4,
        foods: [],
        entries: [],
        targets: [],
        weights: [],
        foodComponents: [],
        weightGoals: [],
        activeEnergy: [],
      }),
    "not supported",
  );
  const version5 = validateImport({
    schemaVersion: 5,
    foods: [],
    entries: [],
    targets: [],
    weights: [],
    foodComponents: [],
    weightGoals: [],
    activeEnergy: [{ dateKey: "2026-03-01", kcal: 350, updatedAt: 1 }],
  });
  assertImport(version5.activeEnergy[0].kcal === 350, "version 5 active energy");
  const healthFloat = validateImport({
    schemaVersion: 5,
    foods: [],
    entries: [],
    targets: [],
    weights: [],
    foodComponents: [],
    weightGoals: [],
    activeEnergy: [{ dateKey: "2026-12-04", kcal: 522.1489999999945, updatedAt: 1 }],
  });
  assertImport(healthFloat.activeEnergy[0].kcal === 522, "round Health float active energy on import");
  assertImportFails(
    () => validateImport({ schemaVersion: 2, foods: [], entries: [], targets: [] }),
    "missing weigh-ins",
  );
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 2,
        foods: [],
        entries: [],
        targets: [],
        weights: [],
        foodComponents: [],
      }),
    "not supported",
  );
  const version2 = validateImport({
    schemaVersion: 2,
    foods: [],
    entries: [],
    targets: [],
    weights: [{ dateKey: "2020-01-01", pounds: 180.5, updatedAt: 1 }],
  });
  assertImport(version2.weights[0].pounds === 180.5, "version 2 weigh-in");
  assertImport(version2.weightGoals.length === 0, "version 2 has no weight goals");
  assertImport(version2.foodComponents.length === 0, "version 2 has no meal components");
  assertImport(version2.distribution == null, "missing distribution stays unset");
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 2,
        foods: [],
        entries: [],
        targets: [],
        weights: [
          { dateKey: "2020-01-01", pounds: 180 },
          { dateKey: "2020-01-01", pounds: 181 },
        ],
      }),
    "duplicate",
  );
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 2,
        foods: [],
        entries: [],
        targets: [],
        weights: [{ dateKey: "2099-01-01", pounds: 180 }],
      }),
    "future",
  );
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 2,
        foods: [],
        entries: [],
        targets: [],
        weights: [{ dateKey: "2020-01-01", pounds: 180.25 }],
      }),
    "invalid weight",
  );
  assertImportFails(
    () => validateImport({ schemaVersion: 3, foods: [], entries: [], targets: [], weights: [] }),
    "missing meal components",
  );
  const version3 = validateImport({
    schemaVersion: 3,
    foods: [
      { id: "meal", name: "Bowl", calories: 300, category: "lunch", createdAt: 1, updatedAt: 1 },
      { id: "rice", name: "Rice", calories: 130, category: "lunch", serving: "100 g", createdAt: 1, updatedAt: 1 },
      { id: "bean", name: "Beans", calories: 120, category: "lunch", serving: "100 g", createdAt: 1, updatedAt: 1 },
    ],
    foodComponents: [
      { id: "c1", foodId: "meal", componentFoodId: "rice", grams: 150, sort: 0 },
      { id: "c2", foodId: "meal", componentFoodId: "bean", grams: 100, sort: 1 },
    ],
    entries: [],
    targets: [],
    weights: [],
    categories: [
      { id: "lunch", label: "Lunch" },
      { id: "drink", label: "Drink" },
      { id: "snack", label: "Snack" },
      { id: "breakfast", label: "Breakfast" },
      { id: "dinner", label: "Dinner" },
    ],
  });
  assertImport(version3.foodComponents.length === 2, "version 3 meal components");
  assertImport(compositeFoodIds(version3.foodComponents).has("meal"), "composite parent set");
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 3,
        foods: [
          { id: "meal", name: "Bowl", calories: 1, createdAt: 1, updatedAt: 1 },
          { id: "rice", name: "Rice", calories: 1, createdAt: 1, updatedAt: 1 },
        ],
        foodComponents: [{ id: "c1", foodId: "meal", componentFoodId: "missing", grams: 10, sort: 0 }],
        entries: [],
        targets: [],
        weights: [],
      }),
    "missing food",
  );
  const nested = validateImport({
    schemaVersion: 3,
    foods: [
      { id: "outer", name: "Outer", calories: 1, createdAt: 1, updatedAt: 1 },
      { id: "inner", name: "Inner", calories: 1, createdAt: 1, updatedAt: 1 },
      { id: "rice", name: "Rice", calories: 1, createdAt: 1, updatedAt: 1 },
    ],
    foodComponents: [
      { id: "c1", foodId: "outer", componentFoodId: "inner", grams: 10, sort: 0 },
      { id: "c2", foodId: "inner", componentFoodId: "rice", grams: 10, sort: 0 },
    ],
    entries: [],
    targets: [],
    weights: [],
  });
  assertImport(nested.foodComponents.length === 2, "a meal may include another meal");
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 3,
        foods: [
          { id: "outer", name: "Outer", calories: 1, createdAt: 1, updatedAt: 1 },
          { id: "inner", name: "Inner", calories: 1, createdAt: 1, updatedAt: 1 },
        ],
        foodComponents: [
          { id: "c1", foodId: "outer", componentFoodId: "inner", grams: 10, sort: 0 },
          { id: "c2", foodId: "inner", componentFoodId: "outer", grams: 10, sort: 0 },
        ],
        entries: [],
        targets: [],
        weights: [],
      }),
    "include itself",
  );
  assertImport(parsePounds("180.5") === 180.5, "parse one decimal");
  assertImport(parsePounds("180") === 180, "parse whole pounds");
  assertImport(parsePounds("700") === 700, "allow the maximum");
  assertImport(parsePounds("180.55") === null, "reject two decimals");
  assertImport(parsePounds("69.9") === null, "reject under the minimum");

  assertImport(validProfile({ sex: "male", age: 40, heightIn: 72, lbPerWeek: 1, activity: "sedentary" }), "profile needs no weight");
  assertImport(targetMode({ calories: 2000 }) === "manual", "legacy calories-only is manual");
  assertImport(
    targetMode({
      calories: 1800,
      sex: "female",
      age: 30,
      heightIn: 64,
      lbPerWeek: 1,
      activity: "light",
    }) === "calculated",
    "legacy profile is calculated",
  );
  assertImport(targetMode({ calories: 1900, mode: "manual", sex: "male" }) === "manual", "explicit manual wins");

  const calcImport = validateImport({
    schemaVersion: 4,
    foods: [],
    entries: [],
    targets: [
      {
        effectiveDate: "2026-01-01",
        calories: 1800,
        mode: "calculated",
        sex: "male",
        age: 40,
        heightIn: 72,
        lbPerWeek: 1,
        activity: "sedentary",
      },
    ],
    weights: [],
    foodComponents: [],
    weightGoals: [],
  });
  assertImport(calcImport.targets[0].mode === "calculated", "import calculated mode");
  assertImport(calcImport.targets[0].weightLb == null, "import drops settings weight");

  const legacyWeight = validateImport({
    schemaVersion: 4,
    foods: [],
    entries: [],
    targets: [
      {
        effectiveDate: "2026-01-01",
        calories: 1800,
        sex: "male",
        age: 40,
        heightIn: 72,
        weightLb: 200,
        lbPerWeek: 1,
        activity: "sedentary",
      },
    ],
    weights: [],
    foodComponents: [],
    weightGoals: [],
  });
  assertImport(legacyWeight.targets[0].mode === "calculated", "legacy profile gets calculated mode");
  assertImport(legacyWeight.targets[0].weightLb == null, "legacy weightLb is ignored");
  assertImport(targetAdjust(calcImport.targets[0]) === "off", "legacy calculated target does not adjust");
  assertImport(calcImport.targets[0].adjust == null, "legacy import omits adjust");

  const adjustedImport = validateImport({
    schemaVersion: 4,
    foods: [],
    entries: [],
    targets: [
      {
        effectiveDate: "2026-01-01",
        calories: 1800,
        mode: "calculated",
        sex: "male",
        age: 40,
        heightIn: 72,
        lbPerWeek: 1,
        activity: "sedentary",
        adjust: "30",
        adjustKcal: -150,
        adjustOn: "2026-11-01",
      },
    ],
    weights: [],
    foodComponents: [],
    weightGoals: [],
  });
  assertImport(adjustedImport.targets[0].adjust === "30", "import keeps adjust window");
  assertImport(adjustedImport.targets[0].adjustKcal === -150, "import keeps calorie offset");
  assertImport(adjustedImport.targets[0].adjustOn === "2026-11-01", "import keeps adjust date");
  assertImport(targetOffset(adjustedImport.targets[0]).adjustStep == null, "legacy offset has no replay inputs");
  const step = { rateOn: "2026-10-31", formula: 1950, desiredKcal: -300, previousKcal: 0, previousOn: "2026-10-01" };
  const withStep = { ...adjustedImport.targets[0], adjustStep: step };
  const replayBackup = { ...adjustedImport, schemaVersion: SCHEMA_VERSION, targets: [withStep] };
  const replayImport = validateImport(replayBackup);
  assertImport(JSON.stringify(replayImport.targets[0].adjustStep) === JSON.stringify(step), "import keeps replay inputs");
  assertImportFails(
    () => validateImport({ ...replayBackup, targets: [{ ...withStep, adjustStep: { ...step, rateOn: "2026-11-02" } }] }),
    "trend adjustment step",
  );
  const scaleBackup = (burnScale) => ({
    schemaVersion: 4,
    foods: [],
    entries: [],
    targets: [
      {
        effectiveDate: "2026-01-01",
        calories: 1800,
        mode: "calculated",
        sex: "male",
        age: 40,
        heightIn: 72,
        lbPerWeek: 1,
        activity: "sedentary",
        burnScale,
      },
    ],
    weights: [],
    foodComponents: [],
    weightGoals: [],
  });
  assertImport(validateImport(scaleBackup(50)).targets[0].burnScale === 50, "import keeps active energy scaling factor");
  assertImport(validateImport(scaleBackup(100)).targets[0].burnScale == null, "import omits a 100 percent scaling factor");
  assertImportFails(() => validateImport(scaleBackup(40)), "scaling factor");
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 4,
        foods: [],
        entries: [],
        targets: [
          {
            effectiveDate: "2026-01-01",
            calories: 1800,
            mode: "calculated",
            sex: "male",
            age: 40,
            heightIn: 72,
            lbPerWeek: 1,
            activity: "sedentary",
            adjust: "week",
          },
        ],
        weights: [],
        foodComponents: [],
        weightGoals: [],
      }),
    "adjust setting",
  );
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 4,
        foods: [],
        entries: [],
        targets: [
          {
            effectiveDate: "2026-01-01",
            calories: 1800,
            mode: "calculated",
            sex: "male",
            age: 40,
            heightIn: 72,
            lbPerWeek: 1,
            activity: "sedentary",
            adjust: "7",
            adjustKcal: 1.5,
          },
        ],
        weights: [],
        foodComponents: [],
        weightGoals: [],
      }),
    "calorie adjustment",
  );
}

function selfCheckServing() {
  assertImport(scaleServing(150, "40 g", " 40 g ").calories === 150, "unchanged serving");
  assertImport(scaleServing(150, "40 g", "80 g").calories === 300, "double grams");
  assertImport(scaleServing(150, "1 cup", "2 cups").calories === 300, "double cups");
  assertImport(scaleServing(200, "½ cup", "1 cup").calories === 400, "half parses");
  assertImport(servingQuantity("1½") === 1.5, "mixed fraction");
  assertImport(scaleServing(100, "1 cup", "0.004 cup").error === "That serving is too small to log.", "zero calories");
  assertImport(scaleServing(100, "a bowl", "two bowls").error === "This serving has no number to scale from.", "unscaled edit");
  assertImport(scaleServing(100, "a bowl", "a bowl").calories === 100, "unnumbered unchanged");
  assertImport(gramsInServing("40 g") === 40, "grams with unit");
  assertImport(gramsInServing("40") === 40, "bare grams");
  assertImport(gramsInServing("100g") === 100, "grams without a space");
  assertImport(gramsInServing("40 grams") === 40, "grams word");
  assertImport(gramsInServing(" 40 g ") === 40, "trimmed grams");
  assertImport(gramsInServing("1 cup") === null, "cups are not grams");
  assertImport(gramsInServing("40 g cooked") === null, "extra words are not grams");
  assertImport(scaleByGrams(150, "40 g", 80).calories === 300, "double weight");
  assertImport(scaleByGrams(100, "40.5 g", 81).calories === 200, "decimal base grams");
  assertImport(scaleByGrams(200, "1 cup", 150).error === "This serving is not in grams.", "cup refused");
  assertImport(scaleByGrams(1, "100 g", 1).error === "That portion is too small to log.", "rounds to zero");
  assertImport(scaleByGrams(150, "40 g", 5001).error === "Enter a weight from 1 to 5000 g.", "gram cap");
  assertImport(gramsForKcal(400, "250 g", 200) === 125, "grams for half the kcal");
  assertImport(scaleByGrams(400, "250 g", gramsForKcal(400, "250 g", 200)).calories === 200, "fitted grams hit the kcal");
  assertImport(gramsForKcal(100, "3 g", 50) === 1, "grams round down to the last fit");
  assertImport(gramsForKcal(100, "40 g", 1) === null, "one gram already over");
  assertImport(gramsForKcal(100, "1 cup", 50) === null, "grams for kcal needs grams");
  const draft = normalizeMealDraft({
    name: "x".repeat(200),
    nameEdited: true,
    lines: [
      { foodId: "rice", grams: "180" },
      { foodId: "", grams: "1" },
      { foodId: "bad", grams: "80g" },
      ...Array.from({ length: 25 }, (_, index) => ({ foodId: `f${index}`, grams: "" })),
    ],
  });
  assertImport(draft.name.length === MEAL_NAME_MAX && draft.nameEdited === true, "draft name cap");
  assertImport(draft.lines[0].foodId === "rice" && draft.lines[0].grams === "180", "draft keeps a weighed line");
  assertImport(draft.lines.length === MEAL_LINES_MAX, "draft line cap");
  assertImport(draft.category === "", "draft drops a missing category");
  assertImport(normalizeMealDraft(null).lines.length === 0, "missing draft");
  assertImport(normalizeMealDraft({ nameEdited: "yes", lines: [{ foodId: 4, grams: "1" }] }).nameEdited === false, "draft rejects junk");
  assertImport(normalizeMealDraft({ category: "lunch" }).category === "lunch", "draft keeps a category");
  assertImport(normalizeMealDraft({ category: "brunch" }).category === "", "draft rejects a bad category");
  assertImport(emptyMealDraft().category === "", "empty draft category");

  const now = Date.UTC(2026, 9, 17);
  const foods = [
    { id: "often", name: "Oats", calories: 150, serving: "40 g", lastUsedAt: now },
    { id: "once", name: "Cake", calories: 400, serving: "1 slice", lastUsedAt: now },
    { id: "old", name: "Tea", calories: 5, lastUsedAt: now - 30 * DAY_MS },
    { id: "never", name: "New", calories: 10, lastUsedAt: null },
  ];
  const entries = [
    { id: "1", foodId: "often", name: "Oats", calories: 300, serving: "80 g", timestamp: now - DAY_MS },
    { id: "2", foodId: "often", name: "Oats", calories: 150, serving: "40 g", timestamp: now },
    { id: "3", foodId: "often", name: "Oats", calories: 150, serving: "40 g", timestamp: now - 2 * DAY_MS },
    { id: "4", foodId: "once", name: "Cake", calories: 400, serving: "1 slice", timestamp: now },
    { id: "5", foodId: null, name: "Quick add", calories: 50, timestamp: now },
    { id: "6", foodId: "old", name: "Tea", calories: 5, timestamp: now - 30 * DAY_MS },
  ];
  const ranked = rankRecentFoods(foods, entries, now, 5);
  assertImport(ranked.map((food) => food.id).join(",") === "often,once,old", "frequent recent ranks above a one-off");
  assertImport(ranked[0].calories === 150 && ranked[0].serving === "40 g", "latest serving and calories");
  assertImport(!ranked.some((food) => food.id === "never"), "never logged stays off the list");
  const many = Array.from({ length: 6 }, (_, index) => ({
    id: `f${index}`,
    name: `Food ${index}`,
    calories: 10,
    lastUsedAt: now,
  }));
  const manyEntries = many.map((food, index) => ({
    id: `e${index}`,
    foodId: food.id,
    name: food.name,
    calories: 10,
    timestamp: now - index * DAY_MS,
  }));
  assertImport(rankRecentFoods(many, manyEntries, now, 5).length === 5, "recent list caps at 5");
}

function selfCheckPace() {
  const distribution = {
    breakfast: 45,
    lunch: 35,
    dinner: 20,
    lunchStart: 12 * 60,
    dinnerStart: 17 * 60,
  };
  assertImport(paceCap(distribution, 11 * 60 + 59) === 45, "pace before lunch");
  assertImport(paceCap(distribution, 12 * 60) === 80, "pace at lunch");
  assertImport(paceCap(distribution, 17 * 60) === 100, "pace at dinner");
  assertImport(paceKcal(2000, 45) === 900, "pace kcal");
  assertImport(paceKcal(2000, 50) === 1000, "pace half");
  assertImport(windowLeft(200, 2000, distribution, 10 * 60) === 700, "window left at breakfast");
  assertImport(windowLeft(0, 2000, distribution, 11 * 60 + 59) === 900, "full breakfast window");
  assertImport(windowLeft(900, 2000, distribution, 10 * 60) === 0, "exact breakfast cap");
  assertImport(windowLeft(901, 2000, distribution, 10 * 60) === null, "past breakfast cap");
  assertImport(windowLeft(400, 2000, distribution, 12 * 60) === 1200, "window left at lunch");
  assertImport(windowLeft(400, 2000, distribution, 17 * 60) === null, "dinner has no separate window left");
  assertImport(windowLeft(0, 333, distribution, 10 * 60) === 150, "rounded breakfast window");
  assertImport(
    windowLeft(0, 2000, { ...distribution, breakfast: 0, lunch: 80, dinner: 20 }, 10 * 60) === 0,
    "zero breakfast share",
  );
  const morning = mealRemainders(200, 2000, distribution, 10 * 60);
  assertImport(morning?.meal === "breakfast" && morning.left === 700, "remainders breakfast left");
  assertImport(
    morning?.upcoming.length === 2 &&
      morning.upcoming[0].meal === "lunch" &&
      morning.upcoming[0].kcal === 700 &&
      morning.upcoming[1].meal === "dinner" &&
      morning.upcoming[1].kcal === 400,
    "remainders breakfast upcoming",
  );
  const midday = mealRemainders(200, 2000, distribution, 12 * 60);
  assertImport(midday?.meal === "lunch" && midday.left === 1400, "remainders lunch rolls leftovers");
  assertImport(
    midday?.upcoming.length === 1 && midday.upcoming[0].meal === "dinner" && midday.upcoming[0].kcal === 400,
    "remainders lunch upcoming",
  );
  const evening = mealRemainders(200, 2000, distribution, 17 * 60);
  assertImport(
    evening?.meal === "dinner" && evening.left === 1800 && evening.upcoming.length === 0,
    "remainders dinner rolls leftovers",
  );
  assertImport(mealRemainders(901, 2000, distribution, 10 * 60) === null, "remainders past breakfast cap");
  assertImport(mealRemainders(1601, 2000, distribution, 12 * 60) === null, "remainders past lunch cap");
  assertImport(mealRemainders(2001, 2000, distribution, 17 * 60) === null, "remainders past daily target");
  const imported = validateImport({
    schemaVersion: 2,
    foods: [],
    entries: [],
    targets: [],
    weights: [],
    distribution,
  });
  assertImport(imported.distribution.lunchStart === 12 * 60, "import distribution");
  assertImport(imported.distribution.dinner === 20, "import dinner share");
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 2,
        foods: [],
        entries: [],
        targets: [],
        weights: [],
        distribution: { ...distribution, dinner: 25 },
      }),
    "meal distribution",
  );
}

function selfCheckCategories() {
  const defaults = defaultCategories();
  assertImport(
    defaults.map((category) => category.id).join(",") === "breakfast,dinner,drink,lunch,snack",
    "default categories",
  );
  assertImport(normalizeCategories(defaults).length === 5, "defaults normalize");
  assertImport(normalizeCategories([]) === null, "empty categories");
  assertImport(normalizeCategories([{ id: "a", label: "  " }]) === null, "blank category");
  assertImport(
    normalizeCategories([
      { id: "a", label: "Drink" },
      { id: "b", label: "drink" },
    ]) === null,
    "duplicate category",
  );
  assertImport(normalizeCategories([{ id: "uncategorized", label: "Other" }]) === null, "reserved id");
  assertImport(normalizeCategories([{ id: "a", label: "Uncategorized" }]) === null, "reserved label");
  assertImport(normalizeCategories([{ id: "a", label: "x".repeat(CATEGORY_NAME_MAX + 1) }]) === null, "category name cap");
  const trimmed = normalizeCategories([{ id: " dessert ", label: " Dessert " }]);
  assertImport(trimmed[0].id === "dessert" && trimmed[0].label === "Dessert", "category trim");
  assertImport(defaults.every((category) => category.fixed === false), "defaults not fixed");
  assertImport(normalizeCategories([{ id: "a", label: "A", fixed: true }])[0].fixed === true, "fixed true survives");
  assertImport(normalizeCategories([{ id: "a", label: "A" }])[0].fixed === false, "missing fixed becomes false");
  assertImport(normalizeCategories([{ id: "a", label: "A", fixed: "true" }])[0].fixed === false, "non-boolean fixed becomes false");
  const sorted = normalizeCategories([
    { id: "z", label: "Zebra", fixed: false },
    { id: "f", label: "Apple", fixed: true },
    { id: "a", label: "Mango", fixed: false },
    { id: "b", label: "Banana", fixed: true },
  ]);
  assertImport(
    sorted.map((category) => category.id).join(",") === "a,z,f,b",
    "categories sort adjustable then fixed by name",
  );

  const foods = [
    { id: "1", category: "snack", name: "A" },
    { id: "2", category: "drink", name: "B" },
  ];
  const moved = reassignFoods(foods, "snack", "drink");
  assertImport(moved[0].category === "drink" && moved[1] === foods[1], "reassign moves matches");
  assertImport(foods[0].category === "snack", "reassign leaves the input alone");
  const untouched = reassignFoods(foods, "missing", "drink");
  assertImport(untouched[0] === foods[0] && untouched[1] === foods[1], "reassign ignores other foods");
  assertImportFails(() => reassignFoods(foods, "snack", "snack"), "different category");

  const bare = validateImport({
    schemaVersion: 2,
    foods: [{ id: "1", name: "Tea", calories: 1, createdAt: 1, updatedAt: 1 }],
    entries: [],
    targets: [],
    weights: [],
  });
  assertImport(bare.foods[0].category == null && bare.categories == null, "food without a category");
  const withCustom = validateImport({
    schemaVersion: 2,
    foods: [{ id: "1", name: "Cake", calories: 1, category: "dessert", createdAt: 1, updatedAt: 1 }],
    entries: [],
    targets: [],
    weights: [],
    categories: [{ id: "dessert", label: "Dessert" }],
  });
  assertImport(withCustom.categories[0].id === "dessert" && withCustom.foods[0].category === "dessert", "import categories");
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 2,
        foods: [{ id: "1", name: "Tea", calories: 1, category: "dessert", createdAt: 1, updatedAt: 1 }],
        entries: [],
        targets: [],
        weights: [],
      }),
    "invalid category",
  );
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 2,
        foods: [{ id: "1", name: "Tea", calories: 1, category: "drink", createdAt: 1, updatedAt: 1 }],
        entries: [],
        targets: [],
        weights: [],
        categories: [{ id: "dessert", label: "Dessert" }],
      }),
    "invalid category",
  );
  assertImportFails(
    () =>
      validateImport({
        schemaVersion: 2,
        foods: [],
        entries: [],
        targets: [],
        weights: [],
        categories: [
          { id: "a", label: "Drink" },
          { id: "b", label: "drink" },
        ],
      }),
    "categories",
  );
}

function selfCheckTrendReplay() {
  const profile = { sex: "male", age: 40, heightIn: 70, lbPerWeek: 1 };
  const today = "2026-12-08";
  const first = { dateKey: "2026-12-01", pounds: 200 };
  const latest = (pounds) => ({ dateKey: today, pounds });
  const resolve = (logs, state = {}, date = today) => resolveTrendTarget(profile, trendSeries(logs), "7", state, date);
  const typo = resolve([first, latest(200)]);
  assertImport(typo.adjustKcal === -250 && typo.adjustStep.rateOn === today, "applied step remembers its source");

  const tomorrow = "2026-12-09";
  const early = { dateKey: tomorrow, pounds: 205 };
  const repeated = resolve([first, latest(200), early], typo, tomorrow);
  assertImport(repeated.adjustKcal === -250 && repeated.adjustStep === typo.adjustStep, "an early new weigh-in does not replay the old step");
  const edited = resolve([first, latest(195), early], repeated, tomorrow);
  assertImport(edited.adjustKcal === -125 && edited.adjustOn === today, "edit replays the original rate window and baseline without restarting cooldown");
  const refreshed = resolve([first, latest(195), early], edited, tomorrow);
  assertImport(refreshed.adjustKcal === -125 && refreshed.adjustStep === edited.adjustStep, "refresh does not apply the corrected step twice");
  const onGoal = resolve([first, latest(190)], edited);
  assertImport(onGoal.adjustKcal === 0 && onGoal.adjustOn == null && onGoal.adjustStep == null, "correcting the rate to goal removes the unnecessary adjustment");

  const history = [{ dateKey: "2026-11-24", pounds: 200 }, { ...first, pounds: 190 }];
  const baseline = { adjustKcal: 20, adjustOn: first.dateKey };
  const withStep = resolve([...history, latest(199)], baseline);
  const deleted = resolve(history, withStep);
  assertImport(deleted.rate === 1 && deleted.adjustKcal === 20 && deleted.adjustOn === first.dateKey && !deleted.adjustStep, "deleting the source restores the preceding offset and cooldown");
}

function selfCheckTrendAdjust() {
  assertImport(calorieFloor() === 1000, "calorie floor");
  const today = "2026-11-28";
  const floor = 1500; // fixture for the clamp math below, not calorieFloor()
  const adjustTarget = (overrides) => applyTrendAdjust({
    formula: 2000,
    goal: 1,
    rate: 1.4,
    rateOn: today,
    adjust: "7",
    today,
    floor,
    ...overrides,
  });
  const off = adjustTarget({ adjust: "off", offset: -400, adjustOn: "2026-11-01" });
  assertImport(off.calories === 2000 && off.adjust === "off" && off.adjustKcal === 0 && off.adjustOn == null, "no adjust ignores the trend");
  assertImport(off.blocked === false, "formula above the floor can save");
  const under = adjustTarget({ formula: 1400, rate: null, adjust: "off" });
  assertImport(under.blocked === true && under.calories === 1400, "formula under the floor is blocked");

  const waiting = adjustTarget({ rate: null, adjust: "30", offset: -200, adjustOn: "2026-11-01" });
  assertImport(
    waiting.calories === 2000 && waiting.adjust === "30" && waiting.adjustKcal === 0 && waiting.adjustOn == null && waiting.blocked === false,
    "no rate yet keeps the formula",
  );

  const faster = adjustTarget({ rate: 1.05 });
  const slower = adjustTarget({ rate: 0.95 });
  assertImport(faster.calories === 2013 && faster.adjustKcal === 13 && faster.adjustOn === today, "small faster miss raises calories");
  assertImport(slower.calories === 1987 && slower.adjustKcal === -13 && slower.adjustOn === today, "small slower miss lowers calories");
  const onGoal = adjustTarget({ rate: 1, offset: -13, adjustOn: "2026-11-21" });
  assertImport(onGoal.adjustKcal === -6 && onGoal.adjustOn === today, "on-goal rate eases the held offset toward zero");
  const lastKcal = adjustTarget({ rate: 1, offset: 1, adjustOn: "2026-11-21" });
  assertImport(lastKcal.adjustKcal === 0, "one-kcal gap can close when easing down");
  const subKcal = adjustTarget({ rate: 0.9999 });
  assertImport(subKcal.adjustKcal === 0 && subKcal.adjustOn == null, "a miss below rounding precision does not start a cooldown");

  const cooling = adjustTarget({ offset: 100, adjustOn: "2026-11-25" });
  assertImport(cooling.adjustKcal === 100 && cooling.adjustOn === "2026-11-25", "early weigh-in holds the offset");
  const stale = adjustTarget({ offset: 100, adjustOn: "2026-11-01", rateOn: "2026-11-07" });
  assertImport(stale.adjustKcal === 100 && stale.adjustOn === "2026-11-01", "calendar time alone does not make old data due");
  const due = adjustTarget({ offset: 100, adjustOn: "2026-11-01", rateOn: "2026-11-08" });
  assertImport(due.adjustKcal === 150 && due.adjustOn === today, "recent-enough data moves halfway and the cooldown starts on application");
  const sameDay = adjustTarget({ offset: due.adjustKcal, adjustOn: due.adjustOn });
  assertImport(sameDay.adjustOn === today && sameDay.adjustKcal === 150, "same-day save does not step again");
  const backward = adjustTarget({ offset: 100, adjustOn: "2026-11-29" });
  assertImport(backward.adjustKcal === 100 && backward.adjustOn === "2026-11-29", "a future adjust date does not step");
  const future = adjustTarget({ rateOn: "2026-11-29" });
  assertImport(future.adjustKcal === 0 && future.adjustOn == null, "a future weigh-in does not step");

  const monthEarly = adjustTarget({ adjust: "30", offset: 100, adjustOn: "2026-10-30" });
  const monthDue = adjustTarget({ adjust: "30", offset: 100, adjustOn: "2026-10-29" });
  assertImport(monthEarly.adjustKcal === 100 && monthDue.adjustKcal === 150, "30-day mode waits for the full window");

  const clamped = adjustTarget({ formula: 1600, rate: 0.4 });
  assertImport(clamped.calories === 1500 && clamped.adjustKcal === -100 && clamped.adjustOn === today && clamped.blocked === false, "floor clamp stores the offset");
  const atFloor = adjustTarget({ formula: 1599, rate: 0.8, offset: -100, adjustOn: "2026-11-21" });
  assertImport(atFloor.calories === 1500 && atFloor.adjustKcal === -100 && atFloor.adjustOn === "2026-11-21", "floor-only change leaves offset and cooldown alone");
  const aboveFloor = adjustTarget({ formula: 1599, rate: 1.2, offset: atFloor.adjustKcal, adjustOn: atFloor.adjustOn });
  assertImport(aboveFloor.calories === 1599 && aboveFloor.adjustOn === today, "a real increase can lift the target off the floor");
  const pinned = adjustTarget({ formula: 1400, rate: 1.3 });
  const pinnedAgain = adjustTarget({ formula: 1400, rate: 1.3, offset: pinned.adjustKcal, adjustOn: pinned.adjustOn });
  assertImport(pinnedAgain.calories === 1500 && pinnedAgain.adjustKcal === 0 && pinnedAgain.adjustOn == null, "repeated refresh at the floor does not create an offset");
  selfCheckTrendReplay();

  let heldOffset = 0;
  let heldOn = null;
  for (const [day, expected] of [["2026-11-01", -150], ["2026-11-08", -225], ["2026-11-15", -263]]) {
    const step = adjustTarget({
      formula: 1676,
      goal: 1.5,
      rate: 0.9,
      rateOn: day,
      offset: heldOffset,
      adjustOn: heldOn,
      today: day,
      floor: calorieFloor(),
    });
    assertImport(step.adjustKcal === expected, "repeat miss converges toward the correction without stacking");
    heldOffset = step.adjustKcal;
    heldOn = step.adjustOn;
  }
  const unwound = adjustTarget({
    formula: 1676,
    goal: 1.5,
    rate: 0.9,
    offset: -676,
    adjustOn: "2026-11-01",
    floor: calorieFloor(),
  });
  assertImport(unwound.calories === 1188 && unwound.adjustKcal === -488, "a due step eases a legacy stacked offset off the floor");

  assertImport(parseActiveEnergy("0") === 0, "parse zero active energy");
  assertImport(parseActiveEnergy("350") === 350, "parse active energy");
  assertImport(parseActiveEnergy("20000") === 20000, "parse active energy max");
  assertImport(parseActiveEnergy("20001") === null, "reject active energy over max");
  assertImport(parseActiveEnergy("-1") === null, "reject negative active energy");
  assertImport(parseActiveEnergy("350.4") === 350, "round float active energy down");
  assertImport(parseActiveEnergy("350.5") === 351, "round float active energy up");
  assertImport(parseActiveEnergy("123.4567890123") === 123, "round long Health decimals");
  assertImport(parseActiveEnergy("350,6") === 351, "accept comma decimal from locale");
  assertImport(parseActiveEnergy("01") === 1, "leading zero integer from Shortcuts is fine");
  assertImport(normalizeActiveEnergyKcal(522.1489999999945) === 522, "normalize rounds Health float");
  assertImport(normalizeActiveEnergyKcal(350) === 350, "normalize keeps whole kcal");
  assertImport(normalizeActiveEnergyKcal(-1) === null, "normalize rejects negative");
  assertImport(normalizeActiveEnergyKcal(20000.5) === null, "normalize rejects over max after round");

  const manualTarget = { effectiveDate: "2026-03-01", calories: 2000, mode: "manual" };
  assertImport(sedentaryBaseCalories(manualTarget) === 2000, "manual base is the stored target");
  assertImport(effectiveDailyTarget("2026-03-01", [manualTarget], null) === 2000, "no burn keeps the normal target");
  assertImport(
    effectiveDailyTarget("2026-03-01", [manualTarget], { dateKey: "2026-03-01", kcal: 350, updatedAt: 1 }) === 2350,
    "burn adds to the sedentary/manual base",
  );
  const activeTarget = {
    effectiveDate: "2026-03-01",
    calories: 2500,
    mode: "calculated",
    sex: "male",
    age: 40,
    heightIn: 72,
    lbPerWeek: 1,
    activity: "active",
  };
  const sedentaryOnly = dailyTargetCalories({
    sex: "male",
    age: 40,
    heightIn: 72,
    weightLb: 200,
    lbPerWeek: 1,
    activity: "sedentary",
  });
  assertImport(sedentaryBaseCalories(activeTarget, 200) === sedentaryOnly, "burn mode forces sedentary factor");
  assertImport(
    effectiveDailyTarget("2026-03-01", [activeTarget], { dateKey: "2026-03-01", kcal: 400, updatedAt: 1 }, 200) ===
      sedentaryOnly + 400,
    "effective target is sedentary base plus burn",
  );
  const halfTarget = { ...activeTarget, burnScale: 50 };
  assertImport(burnScale(halfTarget) === 50, "stored scaling factor");
  assertImport(burnScale(activeTarget) === 100, "missing scaling factor is full burn");
  assertImport(burnScale({ ...manualTarget, burnScale: 50 }) === 100, "manual target does not scale burn");
  assertImport(
    effectiveDailyTarget("2026-03-01", [halfTarget], { dateKey: "2026-03-01", kcal: 500, updatedAt: 1 }, 200) ===
      sedentaryOnly + 250,
    "50 percent scaling adds half the active energy",
  );
  assertImport(
    effectiveDailyTarget("2026-03-01", [{ ...manualTarget, burnScale: 50 }], { dateKey: "2026-03-01", kcal: 500, updatedAt: 1 }) ===
      2500,
    "manual burn stays whole even if a scaling factor is present",
  );
  assertImport(scaledActiveEnergy(501, 50) === 251, "odd burn rounds to the nearest kcal");
  assertImport(scaledActiveEnergy(1, 25) === 0, "a small burn can round away");
}

selfCheckImport();
selfCheckServing();
selfCheckPace();
selfCheckCategories();
selfCheckTrendAdjust();
