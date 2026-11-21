# Coins + Streak Freeze Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reward habit completions with coins, and let the user spend coins to protect a streak after missing a scheduled day.

**Architecture:** A new `utils/coins.ts` module owns a single global AsyncStorage-backed coin balance. `utils/streak.ts`'s `calculateStreak` and `missedPreviousScheduledDay` learn an optional `frozenDates` list, so a manually-frozen day counts the same as a completed one for streak purposes without being marked as completed. The Today screen (`app/(tabs)/index.tsx`) is the only place that mutates coins or `frozenDates`; the calendar modal and stats tab are updated only to read `frozenDates` so the streak they display stays consistent.

**Tech Stack:** React Native (Expo Router), TypeScript, `@react-native-async-storage/async-storage`. No test runner exists in this project (no Jest config, no test files) — verification uses `npx tsc --noEmit` for type safety, standalone `node`-run scratch scripts for the pure functions in `utils/`, and manual exercise of the running app (`npm run web`, in the browser pane) for anything touching AsyncStorage or UI.

**Spec:** `docs/superpowers/specs/2026-11-22-coins-streak-freeze-design.md`

## Global Constraints

- Coin reward per habit completion: **100**.
- Un-completing a habit the same day claws back **100** coins; balance never goes below 0.
- Streak Freeze cost: **300** coins.
- A freeze only ever protects **yesterday** (the one day the existing missed-habit banner surfaces).
- No shop, no per-habit wallets, no auto-applied freezes — every spend is an explicit tap.
- Coin balance badge copy: `🪙 <balance>`. Freeze button copy: `Use Streak Freeze (300 🪙)`.

## Review Focus

- **Balance going negative.** Un-completing a habit when the balance is already below 100 (e.g. user spent coins on a freeze, then un-checks a habit) must clamp to 0, not go negative.
- **Double-dipping a freeze.** A habit whose yesterday is already in `frozenDates` must not be offered the freeze button again, and must not reappear in the missed-habit list after the page reloads.
- **Insufficient balance.** Tapping-adjacent code must never silently deduct coins below the 300 cost — the button must be disabled (and do nothing if pressed) when `coins < 300`.
- **Streak display drift between screens.** The calendar modal and stats tab must show the same streak number as the Today screen for a habit with a frozen date — easy to miss since they each keep their own local `Habit` type and their own `calculateStreak` call.
- **Toggling a habit off on a day that isn't today.** The calendar modal's `toggleDate` can mark/unmark *any* date, not just today; only today's toggle should move coins (per spec, coin reward is for completions, and freezes only ever target yesterday) — editing past history in the modal must not also move the coin balance.

---

## File Structure

- **Create** `utils/coins.ts` — the coin wallet: read/write the AsyncStorage balance, plus the two constants (`COIN_REWARD`, `STREAK_FREEZE_COST`).
- **Modify** `utils/streak.ts` — `calculateStreak` and `missedPreviousScheduledDay` gain an optional `frozenDates` parameter.
- **Modify** `app/(tabs)/index.tsx` — `Habit` interface gains `frozenDates`; coin balance state + header badge; `toggleHabit` awards/claws back coins; missed-habit banner redesigned to list each habit with its own Freeze button; all `calculateStreak`/`missedPreviousScheduledDay` call sites pass `frozenDates`.
- **Modify** `app/modal.tsx` — local `Habit` interface gains `frozenDates`; its `calculateStreak` call passes it through. No coin logic here (see Review Focus above).
- **Modify** `app/(tabs)/explore.tsx` — local `Habit` interface gains `frozenDates`; its `calculateStreak` call passes it through.
- **Modify** `app.json`, `package.json`, `CHANGELOG.md` — version bump and changelog entry.

---

### Task 1: Coin wallet utility

**Files:**
- Create: `utils/coins.ts`

**Interfaces:**
- Produces: `COIN_REWARD: number` (100), `STREAK_FREEZE_COST: number` (300), `getCoins(): Promise<number>`, `addCoins(delta: number): Promise<number>` (reads the stored balance, adds `delta`, clamps the result to a minimum of 0, persists it, and resolves with the new balance).

- [ ] **Step 1: Write a scratch verification script**

Create `/tmp/claude-1001/-home-hemantkumar--claude-spares-spare-Nz6W0P/b02af83f-26e6-4c72-a094-241f87711e80/scratchpad/verify-coins.mjs` that mocks AsyncStorage with a plain in-memory object exposing `getItem`/`setItem` (async, matching the real module's shape), requires the compiled `utils/coins.js` (see Step 2) with that mock injected, and asserts:
- `getCoins()` on an empty store resolves to `0`.
- `addCoins(100)` then `getCoins()` resolves to `100`.
- `addCoins(-1000)` (clamping) then `getCoins()` resolves to `0`, never negative.
- `COIN_REWARD === 100` and `STREAK_FREEZE_COST === 300`.

Since `utils/coins.ts` imports the real `@react-native-async-storage/async-storage`, write the module so the AsyncStorage import can be swapped for a test: export a factory `createCoinsApi(storage)` internally and have the default-exported functions bind to the real import — the scratch script calls `createCoinsApi(mockStorage)` directly instead of trying to mock the RN module.

- [ ] **Step 2: Implement `utils/coins.ts`**

```ts
export const COIN_REWARD = 100;
export const STREAK_FREEZE_COST = 300;

export function createCoinsApi(storage: { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void> }) {
  // returns { getCoins, addCoins } built on `storage`
}

export function getCoins(): Promise<number>;
export function addCoins(delta: number): Promise<number>;
```

Use AsyncStorage key `'coins'`, stored as `JSON.stringify(number)` (matching how `habits` is stored elsewhere in this app). `getCoins` parses the stored value, defaulting to `0` if missing or unparseable. `addCoins` is `current + delta`, clamped with `Math.max(0, ...)`, persisted, then returned. The real `getCoins`/`addCoins` exports call `createCoinsApi(AsyncStorage)` once at module load and delegate to it.

- [ ] **Step 3: Compile and run the scratch script**

Run:
```bash
npx tsc utils/coins.ts --target es2019 --module commonjs --outDir /tmp/claude-1001/-home-hemantkumar--claude-spares-spare-Nz6W0P/b02af83f-26e6-4c72-a094-241f87711e80/scratchpad/compiled --skipLibCheck --esModuleInterop
node /tmp/claude-1001/-home-hemantkumar--claude-spares-spare-Nz6W0P/b02af83f-26e6-4c72-a094-241f87711e80/scratchpad/verify-coins.mjs
```
Expected: all four assertions pass (script exits 0, prints no assertion errors). Fix `utils/coins.ts` and re-run until it does.

- [ ] **Step 4: Commit**

```bash
git add utils/coins.ts
git commit -m "feat: add global coin wallet utility"
```

---

### Task 2: Streak calculation supports frozen dates

**Files:**
- Modify: `utils/streak.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `calculateStreak(history: string[], repeatDays: number[], frozenDates?: string[]): number`, `missedPreviousScheduledDay(history: string[], repeatDays: number[], today?: Date, frozenDates?: string[]): boolean` — both default `frozenDates` to `[]`, so every existing call site (none of which pass it yet) keeps compiling and behaving exactly as before.

- [ ] **Step 1: Write a scratch verification script**

Create `/tmp/claude-1001/-home-hemantkumar--claude-spares-spare-Nz6W0P/b02af83f-26e6-4c72-a094-241f87711e80/scratchpad/verify-streak.mjs` requiring the compiled `utils/streak.js` and `utils/date.js` (see Step 2), asserting:
- A habit scheduled every day (`repeatDays = [0,1,2,3,4,5,6]`) with `history` covering today and the 4 days before it, and no `frozenDates`, has `calculateStreak(...) === 5`.
- Same `history`, but the day before that 5-day run is missing from `history` and *present* in `frozenDates` — the streak extends through it: `calculateStreak(...) === 6`.
- A day missing from both `history` and `frozenDates` still breaks the streak (unchanged behavior) — construct a history with a real gap and assert the streak stops there.
- `missedPreviousScheduledDay` returns `false` for a habit whose only scheduled day in the last 14 is missing from `history` but present in `frozenDates` (it should no longer count as missed), and still returns `true` for the same setup with `frozenDates` empty.

Build the date strings in the script with `utils/date.ts`'s `getLocalDateString`, not hand-written strings, so the test doesn't depend on today's real date drifting between runs.

- [ ] **Step 2: Compile and run the scratch script against the *current* (unmodified) `utils/streak.ts`**

```bash
npx tsc utils/streak.ts utils/date.ts --target es2019 --module commonjs --outDir /tmp/claude-1001/-home-hemantkumar--claude-spares-spare-Nz6W0P/b02af83f-26e6-4c72-a094-241f87711e80/scratchpad/compiled --skipLibCheck --esModuleInterop
node /tmp/claude-1001/-home-hemantkumar--claude-spares-spare-Nz6W0P/b02af83f-26e6-4c72-a094-241f87711e80/scratchpad/verify-streak.mjs
```
Expected: FAIL on the frozen-date assertions (the current code has no concept of `frozenDates`), PASS on the two unchanged-behavior assertions.

- [ ] **Step 3: Implement the `frozenDates` parameter**

In `calculateStreak`, build `const frozenSet = new Set(frozenDates || [])` alongside the existing `historySet`, and change every `historySet.has(...)` check inside the backwards-walk loop (and the `isTodayCompleted` check) to `historySet.has(dateStr) || frozenSet.has(dateStr)`.

In `missedPreviousScheduledDay`, build the same `frozenSet` and change the `return !historySet.has(getLocalDateString(checkDate));` line to also return `false` when the date is frozen: `return !historySet.has(dateStr) && !frozenSet.has(dateStr);`.

- [ ] **Step 4: Re-run the scratch script**

Run the same `node` command as Step 2. Expected: all assertions pass.

- [ ] **Step 5: Commit**

```bash
git add utils/streak.ts
git commit -m "feat: let calculateStreak and missedPreviousScheduledDay treat frozen dates as satisfied"
```

---

### Task 3: Wire coins and streak freeze into the Today screen

**Files:**
- Modify: `app/(tabs)/index.tsx`

**Interfaces:**
- Consumes: `getCoins`, `addCoins`, `COIN_REWARD`, `STREAK_FREEZE_COST` from `utils/coins.ts` (Task 1); `calculateStreak(history, repeatDays, frozenDates?)`, `missedPreviousScheduledDay(history, repeatDays, today?, frozenDates?)` from `utils/streak.ts` (Task 2).
- Produces: `Habit.frozenDates?: string[]` (also consumed by Task 4's files).

- [ ] **Step 1: Add `frozenDates` to the `Habit` interface**

In the `Habit` interface (around `app/(tabs)/index.tsx:30-45`), add `frozenDates?: string[];` next to `history`.

- [ ] **Step 2: Thread `frozenDates` through every `calculateStreak`/`missedPreviousScheduledDay` call in this file**

- `loadHabits`'s streak recompute (`app/(tabs)/index.tsx:78-82`): pass `h.frozenDates` as the third argument to `calculateStreak`.
- `loadHabits`'s notification-warning loop (`app/(tabs)/index.tsx:96-102`): pass `h.frozenDates` as the fourth argument to `missedPreviousScheduledDay`.
- `toggleHabit`'s streak recompute (`app/(tabs)/index.tsx:246`): pass `habit.frozenDates` as the third argument to `calculateStreak`.

- [ ] **Step 3: Add coin balance state and load it**

Add `const [coins, setCoins] = useState<number>(0);`. In `loadHabits`, after loading habits, call `setCoins(await getCoins())`.

- [ ] **Step 4: Award/claw back coins on toggle**

In `toggleHabit`, after computing `isCompleting`, call `const delta = isCompleting ? COIN_REWARD : -COIN_REWARD;` then `addCoins(delta).then(setCoins);` (fire-and-forget alongside the existing `saveHabits(updated)` call — don't block the existing habit-save/haptic flow on it).

- [ ] **Step 5: Show the coin balance badge**

In the header (`app/(tabs)/index.tsx`'s `header`/`headerRow` View, around line 317), add a `Text` showing `🪙 {coins}` near the existing greeting/date. Exact placement/styling is yours; it must be visible without scrolling whenever the Today screen's header is.

- [ ] **Step 6: Redesign the missed-habit banner to list each habit with its own Freeze button**

Replace the single combined message in the `showMissedBanner` block (`app/(tabs)/index.tsx:333-350`) with a per-habit row for each entry in `missedYesterday`: habit title, and a Pressable reading exactly `Use Streak Freeze (300 🪙)`, disabled (reduced opacity, no-op on press) when `coins < STREAK_FREEZE_COST`. Keep the existing dismiss (`✕`) control for the whole banner. Update the `missedYesterday` computation (`app/(tabs)/index.tsx:308-312`) to also exclude a habit whose `frozenDates` already includes `yesterdayStr`, so a just-frozen habit drops out of the list immediately: `return existedYesterday && repeatDays.includes(yesterdayIdx) && !(h.history || []).includes(yesterdayStr) && !(h.frozenDates || []).includes(yesterdayStr);`.

- [ ] **Step 7: Implement the freeze action**

Add a function (e.g. `useStreakFreeze(habitId: string)`) wired to each row's button `onPress`:
```ts
const useStreakFreeze = async (habitId: string) => {
  if (coins < STREAK_FREEZE_COST) return;
  const newBalance = await addCoins(-STREAK_FREEZE_COST);
  setCoins(newBalance);
  const updated = habits.map(h => {
    if (h.id !== habitId) return h;
    const frozenDates = [...(h.frozenDates || []), yesterdayStr];
    return { ...h, frozenDates, streak: calculateStreak(h.history || [], h.repeatDays || [0,1,2,3,4,5,6], frozenDates) };
  });
  saveHabits(updated);
  DeviceEventEmitter.emit('habitsUpdated');
};
```
(`yesterdayStr` already exists in this component's render scope.)

- [ ] **Step 8: Manual verification in the browser**

Run `npm run web` (via `preview_start`), open the app in the browser pane:
- Complete a habit → coin badge increases by 100.
- Un-complete it → coin badge decreases by 100 (never below 0 — try this with a fresh/empty balance first).
- To exercise the missed-habit banner without waiting a real day, temporarily edit a habit's stored `history`/`createdAt` via the browser devtools (`localStorage`, since `expo start --web` backs AsyncStorage with it) to simulate a missed yesterday, reload, and confirm: the banner lists that habit with an enabled Freeze button (assuming balance ≥ 300), tapping it deducts 300 coins, the habit drops off the banner, and its streak (calendar badge) now continues through yesterday.
- Confirm the Freeze button is disabled and does nothing when the balance is below 300.

Revert any manual `localStorage` edits made for this check before moving on (or just reload with a cleared storage) — they're test scaffolding, not real data.

- [ ] **Step 9: Commit**

```bash
git add "app/(tabs)/index.tsx"
git commit -m "feat: award/claw back coins on habit completion, spend coins on streak freezes"
```

---

### Task 4: Keep streak display consistent on the calendar modal and stats tab

**Files:**
- Modify: `app/modal.tsx`
- Modify: `app/(tabs)/explore.tsx`

**Interfaces:**
- Consumes: `Habit.frozenDates?: string[]` (Task 3); `calculateStreak(history, repeatDays, frozenDates?)` (Task 2).

- [ ] **Step 1: Add `frozenDates` to `app/modal.tsx`'s local `Habit` interface**

Around `app/modal.tsx:15-28`, add `frozenDates?: string[];`.

- [ ] **Step 2: Pass `frozenDates` through `app/modal.tsx`'s `calculateStreak` call**

At `app/modal.tsx:152`, change `calculateStreak(newHistory, finalRepeatDays)` to `calculateStreak(newHistory, finalRepeatDays, h.frozenDates)`. Do not add any coin logic here — per the Review Focus above, editing past-date history in this modal must not move the coin balance (only `toggleHabit` in Task 3 does that, and only for today).

- [ ] **Step 3: Add `frozenDates` to `app/(tabs)/explore.tsx`'s local `Habit` interface**

Around `app/(tabs)/explore.tsx:16-27`, add `frozenDates?: string[];`.

- [ ] **Step 4: Pass `frozenDates` through `app/(tabs)/explore.tsx`'s `calculateStreak` call**

At `app/(tabs)/explore.tsx:80`, change `calculateStreak(history, repeatDays)` to `calculateStreak(history, repeatDays, h.frozenDates)`.

- [ ] **Step 5: Type-check**

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 6: Manual verification in the browser**

With the same running `npm run web` preview from Task 3, for the habit you froze: open its calendar (modal) and the Stats tab, and confirm both show the same streak number as the Today screen (the one that now includes the frozen day).

- [ ] **Step 7: Commit**

```bash
git add app/modal.tsx "app/(tabs)/explore.tsx"
git commit -m "fix: show frozen-date-adjusted streak consistently on the calendar modal and stats tab"
```

---

### Task 5: Version bump and changelog entry

**Files:**
- Modify: `app.json`
- Modify: `package.json`
- Modify: `CHANGELOG.md`

- [ ] **Step 1: Bump the version**

In `app.json:5` and `package.json:4`, change `"version": "1.4.0"` to `"version": "1.5.0"` (minor bump — new user-facing feature, no breaking change).

- [ ] **Step 2: Add a changelog entry**

At the top of `CHANGELOG.md`, above the existing `## [1.4.0] - 2026-11-09` entry, insert a new entry following the file's existing style:
```markdown
## [1.5.0] - 2026-11-22

### Added
- **Coins**: Completing a habit now earns 100 coins, shown in a balance badge on the Today screen. Un-completing a habit the same day claws the coins back.
- **Streak Freeze**: When you miss a habit yesterday, spend 300 coins right from the missed-habit banner to protect that habit's streak instead of losing it.

---
```

- [ ] **Step 3: Commit**

```bash
git add app.json package.json CHANGELOG.md
git commit -m "chore: bump version to 1.5.0 and add changelog entry for coins and streak freeze"
```

---

## Self-Review

**1. Spec coverage:** Coin reward/clawback → Task 3 Steps 3-4. Streak freeze spend/effect → Task 3 Steps 6-7. Streak/notification logic honoring frozen dates → Task 2. Coin balance visibility → Task 3 Step 5. Consistent streak elsewhere → Task 4. Version/changelog practice → Task 5. No gaps found against `docs/superpowers/specs/2026-11-22-coins-streak-freeze-design.md`.

**2. Step scan:** Each implementation step names the exact file, line anchor, and either an exact signature/value or a short code block for logic the signature doesn't determine (the backwards-walk condition change, the freeze handler). No "handle edge cases"-style steps remain.

**3. Type consistency:** `calculateStreak`/`missedPreviousScheduledDay` signatures match between Task 2 (definition) and Tasks 3-4 (call sites). `Habit.frozenDates?: string[]` is named identically in all three files that declare a local `Habit` interface. `getCoins`/`addCoins`/`COIN_REWARD`/`STREAK_FREEZE_COST` names match between Task 1 (definition) and Task 3 (usage).

**4. Review Focus:** All five items above each have a corresponding assertion or manual-verification bullet in the task that owns the relevant code (Task 1 Step 1 for clamping; Task 3 Steps 6-8 for double-dipping, insufficient balance, and the banner-disappears behavior; Task 4 Step 2 and its surrounding note for the modal not moving coins).

**5. Proportion:** This plan is longer than the diff it describes mainly because of the scratch-verification scripts needed in place of a test runner; the actual code changes are small (one new ~20-line file, two small function edits, a handful of call-site threading edits, and a UI section rewrite in one existing file).
