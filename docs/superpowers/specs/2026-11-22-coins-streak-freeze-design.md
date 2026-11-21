# Coins + Streak Freeze — Design

## Intent / Why

Completing a habit should feel immediately rewarding, and the payoff should
feed back into protecting the thing users already care about — their
streak — rather than being a number that just sits there.

## Goals

- Every habit completion earns coins; un-completing claws them back.
- Coins can be spent to protect a streak after a missed scheduled day.
- Ride on the existing missed-habit banner on the Today screen — no new
  screens or navigation.

## Non-goals

- No shop/cosmetics, no per-habit wallets, no cross-device sync of coins.
- No auto-apply of freezes — always a manual, explicit spend.

## Constraints (exact values)

- Coin reward per completion: **100**.
- Un-completing a habit the same day claws back **100** coins. Balance
  never goes below 0.
- Streak Freeze cost: **300** coins (more than a single day's earning, so
  it's a deliberate trade-off, not a reflex tap).
- A freeze only ever protects **yesterday** — the one day the existing
  missed-habit banner already surfaces. No freezing further back, no
  pre-buying freezes for a day that hasn't happened yet.

## Approaches considered

- **A — Manual "Freeze" button on the existing missed-habit banner
  (chosen).** Reuses the banner that's already shown exactly when it
  matters; no new purchase flow or inventory concept.
- **B — Pre-bought freeze tokens**, auto-applied the next time a day is
  missed. Smoother, but needs a shop UI and an auto-apply flow that don't
  exist anywhere in this app — too much new surface for what was asked.
- **C — Per-habit coin wallets.** Adds bookkeeping with no clear benefit;
  the user described one reward, not per-habit currencies.

## Data model changes

- New global AsyncStorage key `coins` (number, stored as a JSON string of
  the number, matching how other scalar keys are stored in this app, e.g.
  `last_auto_share_date`).
- `Habit.frozenDates?: string[]` — dates manually frozen for that habit.
  Separate from `history`: a frozen date is never added to `history`
  (it's not shown as completed, earns no coins, and can't itself be
  spent on another freeze).

## Behavior

- `calculateStreak(history, repeatDays, frozenDates = [])`: a scheduled
  day keeps the streak alive if it's in `history` **or** `frozenDates`.
- `missedPreviousScheduledDay(history, repeatDays, today, frozenDates = [])`:
  a scheduled day that's frozen no longer counts as "missed" for the
  two-days-missed push notification warning.
- Today screen header: a small coin badge (`🪙 <balance>`) next to the
  existing greeting/date, so the reward is visible right away.
- Missed-habit banner: instead of one combined message when multiple
  habits were missed, list each missed habit with its own
  "Use Streak Freeze (300 🪙)" button. Tapping it (if the balance covers
  the cost): deducts 300 coins, adds yesterday's date to that habit's
  `frozenDates`, recalculates that habit's streak, and removes that habit
  from the missed list (since it's no longer "missed"). If the balance is
  too low, the button is shown disabled. If the banner's list becomes
  empty, the whole banner disappears, same as today.
- Every other screen that calls `calculateStreak` (the habit calendar
  modal, the stats tab) must pass the habit's `frozenDates` too, so the
  streak shown is consistent everywhere, not just on the Today screen.

## Left to the builder

- Exact badge/button styling and placement within the existing header and
  banner layout.
- Icon/emoji choice beyond the `🪙` specified above for the balance badge.
- Whether a haptic/animation accompanies the coin gain, reusing the
  patterns already in `HabitCard`'s completion animation.
