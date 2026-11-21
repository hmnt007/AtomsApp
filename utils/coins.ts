import AsyncStorage from '@react-native-async-storage/async-storage';

export const COIN_REWARD = 100;
export const STREAK_FREEZE_COST = 300;

const COINS_KEY = 'coins';

interface CoinStorage {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
}

export function createCoinsApi(storage: CoinStorage) {
    const getCoins = async (): Promise<number> => {
        const stored = await storage.getItem(COINS_KEY);
        if (!stored) return 0;
        const parsed = JSON.parse(stored);
        return typeof parsed === 'number' && !isNaN(parsed) ? parsed : 0;
    };

    const addCoins = async (delta: number): Promise<number> => {
        const current = await getCoins();
        const next = Math.max(0, current + delta);
        await storage.setItem(COINS_KEY, JSON.stringify(next));
        return next;
    };

    return { getCoins, addCoins };
}

const defaultApi = createCoinsApi(AsyncStorage);

export const getCoins = defaultApi.getCoins;
export const addCoins = defaultApi.addCoins;
