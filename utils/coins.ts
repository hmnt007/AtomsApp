import AsyncStorage from '@react-native-async-storage/async-storage';

export const COIN_REWARD = 100;
export const STREAK_FREEZE_COST = 300;

const SPENT_KEY = 'coins_spent';

interface CoinStorage {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
}

/**
 * Coins are not a mutable counter — they're derived fresh every time from
 * two facts: how many habits are completed *today* (`coinsEarnedToday`,
 * below) and how much has ever been spent on streak freezes (`getSpent`).
 * A derived value can't drift or double-count: toggling the same habit off
 * and back on always contributes the same +100 while it's checked and 0
 * while it isn't, with nothing to accidentally award twice. Spending is the
 * only thing persisted, and it's a one-way ledger (`addSpent` only grows),
 * so re-toggling a habit after a freeze can't "refund" or farm coins the
 * way a mutable balance with a clamp-to-zero floor could.
 */
export function coinsEarnedToday(habits: { completed: boolean }[]): number {
    return habits.reduce((sum, h) => sum + (h.completed ? COIN_REWARD : 0), 0);
}

export function createCoinsApi(storage: CoinStorage) {
    // Every read-modify-write against `storage` is chained onto this queue,
    // so concurrent callers (two quick freeze taps) serialize instead of
    // racing a read against another's write.
    let queue: Promise<unknown> = Promise.resolve();
    const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
        const result = queue.then(fn);
        queue = result.catch(() => { });
        return result;
    };

    const getSpent = async (): Promise<number> => {
        const stored = await storage.getItem(SPENT_KEY);
        if (!stored) return 0;
        const parsed = JSON.parse(stored);
        return typeof parsed === 'number' && !isNaN(parsed) ? parsed : 0;
    };

    const trySpend = (cost: number, earnedNow: number): Promise<{ ok: boolean; spent: number }> => serialize(async () => {
        const currentSpent = await getSpent();
        const available = Math.max(0, earnedNow - currentSpent);
        if (available < cost) {
            return { ok: false, spent: currentSpent };
        }
        const nextSpent = currentSpent + cost;
        await storage.setItem(SPENT_KEY, JSON.stringify(nextSpent));
        return { ok: true, spent: nextSpent };
    });

    return { getSpent, trySpend };
}

const defaultApi = createCoinsApi(AsyncStorage);

export const getSpent = defaultApi.getSpent;
export const trySpend = defaultApi.trySpend;
