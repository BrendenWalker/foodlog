# Library category filter and fixed amounts

Plan only. The PWA behavior described here is not implemented yet.

## Goal

The Library tab can show one category at a time. A category can be marked fixed, for foods bought at a set size (fast food, restaurants, packaged items). Adding a fixed item to Today or to a meal does not let you change its weight or calories.

## Decisions

- The flag lives on the category, not on each food. One checkbox covers every item in that category.
- The field is `fixed: true | false`. Only a real boolean `true` locks portions. Missing, `false`, or any other value stays adjustable, so an old backup or a sync pull cannot lock every food.
- Built-in categories stay adjustable. Nothing is fixed until someone ticks the box.
- No schema version bump and no server change. Categories are already a JSON blob in local storage and on the sync API.
- Library search and the category filter both apply. Typing in the library search does not clear the category. The add screen's existing clear-on-type behavior stays as it is.
- A fixed single food added to Today skips the serving screen and logs the library row.
- A fixed meal added to Today still opens the meal screen. The flow does not change. Weights stay visible and are locked. Do not skip the screen and do not log the meal in one step.
- Editing a meal in the library is where the set size is defined. That screen keeps editable weights, except for a component whose own category is fixed.

## Library filter

In `docs/index.html`, under the Library `+ Add Food` button, add:

```html
<select id="library-category" aria-label="Category">
  <option value="">- All -</option>
</select>
```

`fillCategorySelect` in `docs/js/app.js` already fills `#select-category`. Fill `#library-category` the same way, and restore its selected value when categories reload.

`renderLibraryList` passes the selected id to `filteredFoods`, which already requires both the search text and the category. When a category is selected, render a flat list and skip the category heading. "All" keeps `groupFoods` and the headings.

Share the `#select-category` rule in `docs/css/app.css` with `#library-category`, and give the library select a top margin so it sits under the button.

## Category flag

`normalizeCategories` in `docs/js/db.js` currently writes `{ id, label }` and drops everything else. Keep that shape and add `fixed: item.fixed === true`. `defaultCategories` sets `fixed: false` on the five built-in categories.

`onSaveCategory` must store the checkbox on the category it writes. Rebuilding `{ id, label }` would wipe the flag. Other categories keep the `fixed` value they already have.

Settings → Categories:

- Checkbox labeled "Fixed amount".
- Hint: "Foods in this category are logged at their saved size. Weight and calories can't be changed when adding them to a meal or today."
- New categories start unchecked. `resetCategoryForm` clears the box. `beginCategoryEdit` loads it.
- The category row meta includes "Fixed amount" when the flag is on, so it is visible without opening the row.

`selfCheckCategories` asserts that `true` survives normalize, and that a missing value or a non-boolean becomes `false`.

## What "fixed" changes

`categoryFixed(id)` is true when the loaded category has `fixed === true`.

Recent rows are not the source of truth. `rankRecentFoods` copies the last logged calories onto the display object. A fixed add uses the library food (`loadFoods` when that id is not already in memory, then `foods.find`). If the id is gone, use the row in hand.

### Today, single food

In `beginLibraryAdd`, a fixed food with no components does not open the serve screen. Call `onAdd` with the library food so the saved name, calories, and serving are what get logged. Foods with no serving text already take this path.

### Today, meal

A food with components still calls `openMealSession` in `log` mode, including when the meal's category is fixed. Lines still come from the saved component grams.

On that log screen, when the meal's category is fixed:

- `renderMealLines` shows each line's grams in the existing gram field, `readOnly`, with no `input` listener. The "g" suffix and the kcal label stay, so the row looks the same and the number cannot change.
- Do not run `gramsForKcal` for lines added on this screen. A new line uses `defaultMealGrams` and is locked the same way.
- `paintMealChrome` hint for this case: "Amounts are fixed. Add the total to today." The other hints stay.
- Add, Back, search, and Remove stay. Remove still drops a line. The lock is the weight, which is what also fixes the line's calories.

Logging a meal whose category is not fixed is unchanged, except a component whose own category is fixed uses the same locked gram field.

### Meal being built, or a meal being edited in the library

`addMealLine` locks a food whose own category is fixed: grams are `defaultMealGrams`, and the remaining-calorie shrink is skipped. The full saved portion is the point of the flag. The line renders with the same read-only gram field.

A draft that already has different grams keeps those grams. Ticking the category box does not rewrite the draft. The input just locks.

`edit` mode stays the place to change a meal's saved weights. Lines lock only when that component's category is fixed, not because the meal's own category is fixed.

Servings that are not grams still cannot become a meal component. `portionOf` already reports that. Today-add of a fixed "1 sandwich" food still logs the saved calories.

## Files

- `docs/index.html` — library select, category checkbox and hint
- `docs/css/app.css` — library select spacing
- `docs/js/app.js` — filter, checkbox, `categoryFixed`, locked gram field, meal hint, skip serve for a fixed single food
- `docs/js/db.js` — `fixed` on normalize, defaults, and the category self-check

## Out of scope

- A per-food lock
- A read-only serving screen for single foods (that screen is skipped)
- Skipping the meal screen for a fixed meal
- Changing add-screen search so it stops clearing the category
- Server or schema changes
