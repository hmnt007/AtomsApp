import AsyncStorage from '@react-native-async-storage/async-storage';

export const COIN_REWARD = 100;
export const STREAK_FREEZE_COST = 300;

const COINS_KEY = 'coins';

interface CoinStorage {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
}

export function createCoinsApi(storage: CoinStorage) {
    // Every read-modify-write against `storage` is chained onto this queue,
    // so concurrent callers (two quick habit taps, a double-tapped freeze
    // button) serialize instead of racing a read against another's write.
    let queue: Promise<unknown> = Promise.resolve();
    const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
        const result = queue.then(fn);
        queue = result.catch(() => { });
        return result;
    };

    const getCoins = async (): Promise<number> => {
        const stored = await storage.getItem(COINS_KEY);
        if (!stored) return 0;
        const parsed = JSON.parse(stored);
        return typeof parsed === 'number' && !isNaN(parsed) ? parsed : 0;
    };

    const addCoins = (delta: number): Promise<number> => serialize(async () => {
        const current = await getCoins();
        const next = Math.max(0, current + delta);
        await storage.setItem(COINS_KEY, JSON.stringify(next));
        return next;
    });

    const spendCoins = (cost: number): Promise<{ ok: boolean; balance: number }> => serialize(async () => {
        const current = await getCoins();
        if (current < cost) {
            return { ok: false, balance: current };
        }
        const next = current - cost;
        await storage.setItem(COINS_KEY, JSON.stringify(next));
        return { ok: true, balance: next };
    });

    return { getCoins, addCoins, spendCoins };
}

const defaultApi = createCoinsApi(AsyncStorage);

export const getCoins = defaultApi.getCoins;
export const addCoins = defaultApi.addCoins;
export const spendCoins = defaultApi.spendCoins;

/**
 * The per-habit, per-day coin award ledger. `dateStr` only moves coins when
 * it's `today` — editing a past date (e.g. in the calendar modal) is always
 * coin-neutral. A date can award its one-time +100 exactly once per day
 * (`coinClaimedDates` is append-only, never cleared by a clawback), which is
 * what stops completing -> un-completing -> re-completing the same habit
 * from farming coins off the wallet's clamp-to-zero floor.
 */
export function computeCoinAward(
    dateStr: string,
    today: string,
    isCompleting: boolean,
    coinClaimedDates: string[] = [],
    coinHeldDates: string[] = []
): { delta: number; coinClaimedDates: string[]; coinHeldDates: string[] } {
    if (dateStr !== today) {
        return { delta: 0, coinClaimedDates, coinHeldDates };
    }

    if (isCompleting) {
        if (coinClaimedDates.includes(dateStr)) {
            return { delta: 0, coinClaimedDates, coinHeldDates };
        }
        return {
            delta: COIN_REWARD,
            coinClaimedDates: [...coinClaimedDates, dateStr],
            coinHeldDates: [...coinHeldDates, dateStr],
        };
    }

    if (!coinHeldDates.includes(dateStr)) {
        return { delta: 0, coinClaimedDates, coinHeldDates };
    }
    return {
        delta: -COIN_REWARD,
        coinClaimedDates,
        coinHeldDates: coinHeldDates.filter(d => d !== dateStr),
    };
}
