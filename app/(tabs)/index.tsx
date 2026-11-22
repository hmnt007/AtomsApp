import { ONBOARDING_KEY } from '@/utils/onboarding';
import { CalendarSnapshot } from '@/components/CalendarSnapshot';
import { ProgressRing } from '@/components/ProgressRing';
import { Colors } from '@/constants/Colors';
import { Fonts } from '@/constants/fonts';
import { Layout } from '@/constants/layout';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { getLocalDateString } from '@/utils/date';
import { cancelMissTwiceWarning, migrateLegacyReminder, registerForPushNotificationsAsync, scheduleMissTwiceWarning, syncHabitReminders } from '@/utils/notifications';
import { calculateStreak, missedPreviousScheduledDay } from '@/utils/streak';
import { coinsEarnedToday, getSpent, STREAK_FREEZE_COST, trySpend } from '@/utils/coins';
import { useBottomTabBarHeight } from '@react-navigation/bottom-tabs';
import Ionicons from '@expo/vector-icons/Ionicons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAudioPlayer } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import * as MailComposer from 'expo-mail-composer';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, DeviceEventEmitter, FlatList, Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { captureRef } from 'react-native-view-shot';

const successChime = require('../../assets/sounds/success_chime.mp3');

export interface Habit {
  id: string;
  title: string;
  identity: string;
  completed: boolean;
  streak: number;
  history: string[]; // Array of YYYY-MM-DD
  repeatDays: number[]; // 0-6 (Mon-Sun)
  color: string;
  partner?: string;
  partnerEmail?: string;
  autoShareEnabled?: boolean;
  reminderHour?: number;
  reminderMinute?: number;
  createdAt?: string; // YYYY-MM-DD; used to avoid flagging a habit as "missed" before it existed
  frozenDates?: string[]; // YYYY-MM-DD dates manually protected by a streak freeze
}

export const INITIAL_HABITS: Habit[] = [
  { id: '1', title: 'Meditate', identity: 'I want to be a calm person', completed: false, streak: 0, history: [], repeatDays: [0, 1, 2, 3, 4, 5, 6], color: '#5856D6', partner: '', partnerEmail: '', autoShareEnabled: false },
];

export default function HomeScreen() {
  const colorScheme = useColorScheme() ?? 'light';
  const theme = Colors[colorScheme];
  const insets = useSafeAreaInsets();
  const tabBarHeight = useBottomTabBarHeight();
  const [habits, setHabits] = useState<Habit[]>([]);
  const [captureHabit, setCaptureHabit] = useState<Habit | null>(null);
  const [missedBannerDismissed, setMissedBannerDismissed] = useState(false);
  const [spent, setSpent] = useState<number>(0);
  const coins = Math.max(0, coinsEarnedToday(habits) - spent);
  const [freezingId, setFreezingId] = useState<string | null>(null);
  const [celebratingId, setCelebratingId] = useState<string | null>(null);
  const snapshotRef = useRef<View>(null);
  const successPlayer = useAudioPlayer(successChime);

  const loadHabits = async () => {
    try {
      const stored = await AsyncStorage.getItem('habits');
      const today = getLocalDateString();
      let loadedHabits: Habit[] = stored ? JSON.parse(stored) : INITIAL_HABITS;

      // A habit saved before `createdAt` existed (or the seeded example habit)
      // gets "today" so it's never treated as missed for days before it was
      // ever visible to the user.
      let neededMigration = false;
      loadedHabits = loadedHabits.map(h => {
        if (h.createdAt) return h;
        neededMigration = true;
        return { ...h, createdAt: today };
      });

      // Reset completed status based on history for today
      loadedHabits = loadedHabits.map(h => ({
        ...h,
        completed: h.history ? h.history.includes(today) : false,
        streak: calculateStreak(h.history || [], h.repeatDays || [0, 1, 2, 3, 4, 5, 6], h.frozenDates)
      }));

      setHabits(loadedHabits);
      setSpent(await getSpent());

      if (neededMigration) {
        await AsyncStorage.setItem('habits', JSON.stringify(loadedHabits));
      }

      // Notification side-effects are isolated in their own try/catch so a
      // failure here (e.g. unsupported notification APIs on web) can never
      // abort auto-share or first-launch seeding below.
      try {
        await syncHabitReminders(loadedHabits);

        for (const h of loadedHabits) {
          if (missedPreviousScheduledDay(h.history, h.repeatDays, new Date(), h.frozenDates)) {
            await scheduleMissTwiceWarning(h.id, h.title);
          } else {
            await cancelMissTwiceWarning(h.id);
          }
        }
      } catch (notificationError) {
        console.error('Failed to sync habit notifications', notificationError);
      }

      // Automated Sharing Logic with Snapshots
      const lastShareDate = await AsyncStorage.getItem('last_auto_share_date');
      if (lastShareDate !== today) {
        const habitsToShare = loadedHabits.filter(h => h.autoShareEnabled && h.partnerEmail);
        if (habitsToShare.length > 0) {
          await processAutoShareWithSnapshots(habitsToShare);
        }
      }

      if (!stored) {
        await AsyncStorage.setItem('habits', JSON.stringify(INITIAL_HABITS));
      }
    } catch (e) {
      console.error('Failed to load habits', e);
    }
  };

  const processAutoShareWithSnapshots = async (habitsToShare: Habit[]) => {
    try {
      const partnersMap = new Map();
      habitsToShare.forEach(h => {
        if (!partnersMap.has(h.partnerEmail)) {
          partnersMap.set(h.partnerEmail, { partner: h.partner, habits: [], attachments: [] });
        }
        partnersMap.get(h.partnerEmail).habits.push(h);
      });

      const today = getLocalDateString();

      for (const [email, data] of partnersMap.entries()) {
        for (const h of data.habits) {
          setCaptureHabit(h);
          await new Promise(resolve => setTimeout(resolve, 600)); // slightly more time to be safe

          if (snapshotRef.current) {
            const uri = await captureRef(snapshotRef.current, {
              format: 'png',
              quality: 0.8,
            });
            data.attachments.push(uri);
          }
        }

        const habitReports = data.habits.map((h: any) =>
          `- ${h.title}: ${h.completed ? '✅ Completed' : '❌ Still pending'} (Current Streak: ${h.streak} days)`
        ).join('\n');

        const body = `Hi${data.partner ? ' ' + data.partner : ''},\n\n` +
          `Attached is my habit progress calendar for today (${today}):\n\n` +
          `${habitReports}\n\n` +
          `Thanks for keeping me accountable!\n` +
          `Sent from Habits`;

        const isAvailable = await MailComposer.isAvailableAsync();
        if (isAvailable) {
          await MailComposer.composeAsync({
            recipients: [email],
            subject: `Daily Habit Report - ${today}`,
            body: body,
            attachments: data.attachments,
          });
        }
      }

      await AsyncStorage.setItem('last_auto_share_date', today);
      setCaptureHabit(null);
    } catch (error) {
      console.error('Failed to capture snapshots and share', error);
      setCaptureHabit(null);
    }
  };

  useFocusEffect(
    useCallback(() => {
      loadHabits();
    }, [])
  );

  const saveHabits = async (newHabits: Habit[]) => {
    try {
      setHabits(newHabits);
      await AsyncStorage.setItem('habits', JSON.stringify(newHabits));
    } catch (e) {
      console.error('Failed to save habits', e);
    }
  };

  React.useEffect(() => {
    AsyncStorage.getItem(ONBOARDING_KEY).then(seen => {
      if (!seen) router.push('/onboarding');
    }).catch(() => { });
  }, []);

  useFocusEffect(
    useCallback(() => {
      const today = getLocalDateString();
      AsyncStorage.getItem(`missed_banner_dismissed_${today}`)
        .then(dismissed => setMissedBannerDismissed(!!dismissed))
        .catch(() => { });
    }, [])
  );

  const dismissMissedBanner = () => {
    setMissedBannerDismissed(true);
    AsyncStorage.setItem(`missed_banner_dismissed_${getLocalDateString()}`, 'true').catch(() => { });
  };

  React.useEffect(() => {
    async function setupNotifications() {
      await migrateLegacyReminder();
      await registerForPushNotificationsAsync();
    }
    setupNotifications();

    const sub = DeviceEventEmitter.addListener('habitsUpdated', () => {
      loadHabits();
    });
    return () => {
      sub.remove();
    };
  }, []);

  const toggleHabit = (id: string) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const today = getLocalDateString();
    let isCompleting = false;

    const updated = habits.map(habit => {
      if (String(habit.id) === String(id)) {
        isCompleting = !habit.completed;
        const currentHistory = habit.history || [];
        const newHistory = isCompleting
          ? (currentHistory.includes(today) ? currentHistory : [...currentHistory, today])
          : currentHistory.filter((d: string) => d !== today);

        const finalRepeatDays = habit.repeatDays || [0, 1, 2, 3, 4, 5, 6];
        return {
          ...habit,
          completed: isCompleting,
          history: newHistory,
          streak: calculateStreak(newHistory, finalRepeatDays, habit.frozenDates)
        };
      }
      return habit;
    });
    saveHabits(updated);
    DeviceEventEmitter.emit('habitsUpdated');

    if (isCompleting) {
      successPlayer.seekTo(0).then(() => successPlayer.play()).catch(() => { });
      setCelebratingId(id);
      setTimeout(() => {
        setCelebratingId(current => (current === id ? null : current));
      }, 900);
    }
  };

  const deleteHabit = (id: string, title: string) => {
    const confirmDelete = async () => {
      try {
        const stored = await AsyncStorage.getItem('habits');
        const currentList: Habit[] = stored ? JSON.parse(stored) : habits;
        const updated = currentList.filter(habit => String(habit.id) !== String(id));
        await saveHabits(updated);
        DeviceEventEmitter.emit('habitsUpdated');
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } catch (e) {
        console.error('Failed to delete habit', e);
      }
    };

    if (Platform.OS === 'web') {
      if (window.confirm(`Are you sure you want to delete "${title}"? This will also reset your streak.`)) {
        confirmDelete();
      }
      return;
    }

    Alert.alert(
      'Delete Habit',
      `Are you sure you want to delete "${title}"? This will also reset your streak.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: confirmDelete,
        },
      ]
    );
  };

  const renderHabit = ({ item }: { item: Habit }) => (
    <HabitCard
      habit={item}
      theme={theme}
      celebrate={celebratingId === item.id}
      onToggle={() => toggleHabit(item.id)}
      onDelete={() => deleteHabit(item.id, item.title)}
      onEdit={() => router.push({ pathname: '/add-habit', params: { id: item.id } })}
    />
  );

  const todayIdx = (new Date().getDay() + 6) % 7;
  const visibleHabits = habits.filter(h => !h.repeatDays || h.repeatDays.includes(todayIdx));
  const completedCount = visibleHabits.filter(h => h.completed).length;

  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = getLocalDateString(yesterday);
  const yesterdayIdx = (yesterday.getDay() + 6) % 7;
  const missedYesterday = habits.filter(h => {
    const repeatDays = h.repeatDays && h.repeatDays.length > 0 ? h.repeatDays : [0, 1, 2, 3, 4, 5, 6];
    const existedYesterday = !!h.createdAt && h.createdAt <= yesterdayStr;
    return existedYesterday && repeatDays.includes(yesterdayIdx) && !(h.history || []).includes(yesterdayStr) && !(h.frozenDates || []).includes(yesterdayStr);
  });
  const showMissedBanner = missedYesterday.length > 0 && !missedBannerDismissed;

  const applyStreakFreeze = async (habitId: string) => {
    if (freezingId !== null) return;
    setFreezingId(habitId);
    try {
      const result = await trySpend(STREAK_FREEZE_COST, coinsEarnedToday(habits));
      if (!result.ok) {
        setSpent(result.spent);
        return;
      }
      setSpent(result.spent);
      const updatedHabits = habits.map(h => {
        if (h.id !== habitId) return h;
        const frozenDates = [...(h.frozenDates || []), yesterdayStr];
        return { ...h, frozenDates, streak: calculateStreak(h.history || [], h.repeatDays || [0, 1, 2, 3, 4, 5, 6], frozenDates) };
      });
      saveHabits(updatedHabits);
      DeviceEventEmitter.emit('habitsUpdated');
    } finally {
      setFreezingId(null);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.background, paddingTop: insets.top + 20 }]}>
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <Text style={[styles.greeting, { color: theme.text, fontFamily: Fonts.display }]}>Today</Text>
          <Pressable
            onPress={() => router.push('/onboarding')}
            hitSlop={12}
            accessibilityLabel="Open app guide"
          >
            <Ionicons name="help-circle-outline" size={28} color={theme.icon} />
          </Pressable>
        </View>
        <View style={styles.dateRow}>
          <Text style={[styles.date, { color: theme.icon }]}>
            {new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}
          </Text>
          <Text style={[styles.coinBadge, { color: theme.text }]}>🪙 {coins}</Text>
        </View>
      </View>

      {showMissedBanner && (
        <View style={[styles.missedBanner, { backgroundColor: theme.card, borderColor: theme.border, marginHorizontal: Layout.screenPaddingH }]}>
          <View style={styles.missedBannerHeaderRow}>
            <Ionicons name="sad-outline" size={22} color={theme.streak} />
            <View style={styles.missedBannerCopy}>
              <Text style={[styles.missedBannerTitle, { color: theme.text, fontFamily: Fonts.display }]}>
                {missedYesterday.length === 1
                  ? `You missed "${missedYesterday[0].title}" yesterday`
                  : `You missed ${missedYesterday.length} habits yesterday`}
              </Text>
              <Text style={[styles.missedBannerBody, { color: theme.icon }]}>
                Yesterday doesn't define today — go turn it around.
              </Text>
            </View>
            <Pressable onPress={dismissMissedBanner} hitSlop={10} accessibilityLabel="Dismiss">
              <Ionicons name="close" size={18} color={theme.icon} />
            </Pressable>
          </View>
          {missedYesterday.map(h => (
            <View key={h.id} style={styles.missedHabitRow}>
              <Text style={[styles.missedHabitTitle, { color: theme.text }]} numberOfLines={1}>{h.title}</Text>
              <Pressable
                onPress={() => applyStreakFreeze(h.id)}
                disabled={coins < STREAK_FREEZE_COST || freezingId !== null}
                style={[
                  styles.freezeButton,
                  { backgroundColor: theme.tint, opacity: coins < STREAK_FREEZE_COST || freezingId !== null ? 0.4 : 1 },
                ]}
              >
                <Text style={styles.freezeButtonText}>Use Streak Freeze (300 🪙)</Text>
              </Pressable>
            </View>
          ))}
        </View>
      )}

      {visibleHabits.length > 0 && (
        <View style={[styles.summaryRow, { paddingHorizontal: Layout.screenPaddingH }]}>
          <ProgressRing
            progress={visibleHabits.length > 0 ? completedCount / visibleHabits.length : 0}
            color={theme.tint}
            trackColor={theme.border}
          />
          <View style={styles.summaryCopy}>
            <Text style={[styles.summaryNumber, { color: theme.text, fontFamily: Fonts.display }]}>
              {completedCount}
              <Text style={[styles.summaryNumberTotal, { color: theme.icon }]}>/{visibleHabits.length}</Text>
            </Text>
            <Text style={[styles.summaryLabel, { color: theme.icon }]}>habits done today</Text>
          </View>
        </View>
      )}

      <FlatList
        data={visibleHabits}
        renderItem={renderHabit}
        keyExtractor={item => item.id}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
      />

      <Pressable
        style={[
          styles.fab,
          {
            backgroundColor: theme.tint,
            bottom: Platform.OS === 'ios' ? tabBarHeight + 16 : 24,
            right: 30,
          },
        ]}
        onPress={() => router.push('/add-habit')}
      >
        <Ionicons name="add" size={30} color={colorScheme === 'dark' ? '#000' : '#fff'} />
      </Pressable>

      {/* Hidden view for capturing snapshots */}
      {captureHabit && (
        <View style={styles.hiddenContainer} pointerEvents="none">
          <CalendarSnapshot ref={snapshotRef} habit={captureHabit} theme={theme} />
        </View>
      )}
    </View>
  );
}

function HabitCard({ habit, theme, celebrate, onToggle, onDelete, onEdit }: { habit: Habit, theme: any, celebrate: boolean, onToggle: () => void, onDelete: () => void, onEdit: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const scale = useSharedValue(1);
  const checkScale = useSharedValue(1);
  const celebrationOpacity = useSharedValue(0);
  const celebrationScale = useSharedValue(0.4);

  const handleToggle = () => {
    if (!habit.completed) {
      // Only celebrate on completing, not un-completing.
      scale.value = withSequence(
        withTiming(1.015, { duration: 90, easing: Easing.out(Easing.quad) }),
        withTiming(1, { duration: 160 })
      );
      checkScale.value = withSequence(
        withTiming(1.3, { duration: 110, easing: Easing.out(Easing.quad) }),
        withSpring(1, { damping: 7, stiffness: 180 })
      );
    }
    onToggle();
  };

  useEffect(() => {
    if (celebrate) {
      // A quick flash: snap in oversized and bright, settle, then vanish fast.
      celebrationOpacity.value = withSequence(
        withTiming(1, { duration: 60 }),
        withTiming(1, { duration: 320 }),
        withTiming(0, { duration: 180 })
      );
      celebrationScale.value = withSequence(
        withTiming(1.6, { duration: 90, easing: Easing.out(Easing.quad) }),
        withSpring(1.1, { damping: 6, stiffness: 220 })
      );
    }
  }, [celebrate]);

  const checkAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: checkScale.value }],
  }));

  const celebrationStyle = useAnimatedStyle(() => ({
    opacity: celebrationOpacity.value,
    transform: [{ scale: celebrationScale.value }],
  }));

  const handleShare = async () => {
    try {
      const message = `Hey${habit.partner ? ' ' + habit.partner : ''}! I'm tracking my habit "${habit.title}" on Habits. My current streak is ${habit.streak} days! 🔥`;
      await Share.share({
        message,
        title: 'My Habit Progress',
      });
    } catch (error) {
      console.error(error);
    }
  };

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
    backgroundColor: withTiming(habit.completed ? theme.success + '20' : theme.card),
    borderColor: withTiming(habit.completed ? theme.success : theme.border),
  }));

  const DAYS_MAP = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const repeatText = habit.repeatDays && habit.repeatDays.length === 7
    ? 'Every day'
    : habit.repeatDays && habit.repeatDays.length > 0
      ? habit.repeatDays.map(d => DAYS_MAP[d]).join(', ')
      : 'No scheduled days';

  return (
    <Animated.View style={[styles.habitCard, animatedStyle]}>
      <View style={styles.habitPressable}>
        <Pressable
          onPress={() => setExpanded(prev => !prev)}
          onLongPress={onDelete}
          delayLongPress={500}
          style={styles.habitInfo}
        >
          <View style={styles.titleRow}>
            <Text
              style={[
                styles.habitTitle,
                { color: theme.text, fontFamily: Fonts.display },
                habit.completed && styles.habitTitleDone,
              ]}
            >
              {habit.title}
            </Text>
            <Ionicons
              name={expanded ? "chevron-up" : "chevron-down"}
              size={16}
              color={theme.icon}
              style={{ marginLeft: 6, marginTop: 3 }}
            />
          </View>
          <Text style={[styles.habitIdentity, { color: theme.icon }]}>{habit.identity}</Text>
          {habit.partner ? (
            <View style={styles.partnerInfo}>
              <Ionicons name="people-outline" size={12} color={theme.icon} />
              <Text style={[styles.partnerText, { color: theme.icon }]}>{habit.partner}</Text>
            </View>
          ) : null}
        </Pressable>

        <Pressable
          onPress={handleToggle}
          onLongPress={onDelete}
          delayLongPress={500}
          style={styles.rightContent}
        >
          <Pressable
            onPress={() => router.push({ pathname: '/modal', params: { habitId: habit.id } })}
            style={styles.streakBadge}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Text style={[styles.streakText, { color: habit.color || theme.streak }]}>{habit.streak}d</Text>
          </Pressable>
          <Animated.View style={[
            styles.checkbox,
            { borderColor: habit.completed ? theme.success : theme.border },
            habit.completed && { backgroundColor: theme.success },
            checkAnimatedStyle,
          ]}>
            {habit.completed && <Ionicons name="checkmark" size={18} color="#fff" />}
          </Animated.View>
          <Pressable
            onPress={handleShare}
            style={[styles.actionButton, { marginLeft: 12 }]}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="share-outline" size={20} color={theme.icon} />
          </Pressable>
        </Pressable>
      </View>

      <View style={styles.celebrationFlashContainer} pointerEvents="none">
        <Animated.Text style={[styles.celebrationFlash, celebrationStyle]}>
          🎉
        </Animated.Text>
      </View>

      {expanded && (
        <View style={[styles.expandedTileView, { borderTopColor: theme.border }]}>
          <View style={styles.expandedDetailRow}>
            <Ionicons name="calendar-outline" size={14} color={habit.color || theme.tint} />
            <Text style={[styles.expandedDetailText, { color: theme.icon }]}>
              Schedule: <Text style={{ color: theme.text, fontWeight: '600' }}>{repeatText}</Text>
            </Text>
          </View>

          {habit.partner ? (
            <View style={styles.expandedDetailRow}>
              <Ionicons name="mail-outline" size={14} color={theme.icon} />
              <Text style={[styles.expandedDetailText, { color: theme.icon }]}>
                Accountability: <Text style={{ color: theme.text, fontWeight: '600' }}>{habit.partner}</Text>
                {habit.partnerEmail ? ` (${habit.partnerEmail})` : ''}
              </Text>
            </View>
          ) : null}

          <View style={styles.expandedActionsContainer}>
            <Pressable
              onPress={onEdit}
              style={[styles.expandedActionBtn, { backgroundColor: theme.card, borderColor: theme.border }]}
            >
              <Ionicons name="pencil-outline" size={16} color={theme.text} />
              <Text style={[styles.expandedActionText, { color: theme.text }]}>Edit</Text>
            </Pressable>

            <Pressable
              onPress={() => router.push({ pathname: '/modal', params: { habitId: habit.id } })}
              style={[styles.expandedActionBtn, { backgroundColor: theme.card, borderColor: theme.border }]}
            >
              <Ionicons name="flame-outline" size={16} color={habit.color || theme.streak} />
              <Text style={[styles.expandedActionText, { color: theme.text }]}>Calendar</Text>
            </Pressable>

            <Pressable
              onPress={onDelete}
              style={[styles.expandedActionBtn, { backgroundColor: '#FF3B3015', borderColor: '#FF3B3040' }]}
            >
              <Ionicons name="trash-outline" size={16} color="#FF3B30" />
              <Text style={[styles.expandedActionText, { color: '#FF3B30', fontWeight: '700' }]}>Delete</Text>
            </Pressable>
          </View>
        </View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    paddingHorizontal: Layout.screenPaddingH,
    marginBottom: 30,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  greeting: {
    fontSize: 34,
    letterSpacing: -0.5,
  },
  date: {
    fontSize: 16,
    fontWeight: '500',
  },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  coinBadge: {
    fontSize: 15,
    fontWeight: '600',
  },
  missedBanner: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    marginBottom: 20,
  },
  missedBannerHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  missedBannerCopy: {
    flex: 1,
  },
  missedBannerTitle: {
    fontSize: 14,
  },
  missedBannerBody: {
    fontSize: 12.5,
    fontWeight: '500',
    marginTop: 2,
  },
  missedHabitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    gap: 10,
  },
  missedHabitTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  freezeButton: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  freezeButtonText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginBottom: 24,
  },
  summaryCopy: {
    flex: 1,
  },
  summaryNumber: {
    fontSize: 26,
    lineHeight: 30,
  },
  summaryNumberTotal: {
    fontSize: 16,
    fontWeight: '600',
  },
  summaryLabel: {
    fontSize: 13,
    fontWeight: '500',
    marginTop: 2,
  },
  listContent: {
    paddingHorizontal: Layout.screenPaddingH,
    paddingBottom: 100,
  },
  habitCard: {
    borderRadius: 18,
    marginBottom: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  habitPressable: {
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  habitInfo: {
    flex: 1,
    marginRight: 12,
  },
  habitTitle: {
    fontSize: 18,
    flexShrink: 1,
  },
  habitTitleDone: {
    textDecorationLine: 'line-through',
  },
  habitIdentity: {
    fontSize: 14,
    fontWeight: '500',
    marginBottom: 4,
  },
  partnerInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
  },
  partnerText: {
    fontSize: 12,
    fontWeight: '600',
    marginLeft: 4,
  },
  rightContent: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  streakBadge: {
    marginRight: 15,
  },
  streakText: {
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  checkbox: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  celebrationFlashContainer: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  celebrationFlash: {
    fontSize: 48,
  },
  actionButton: {
    padding: 4,
  },
  shareButton: {
    padding: 4,
  },
  fab: {
    position: 'absolute',
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 4,
  },
  hiddenContainer: {
    position: 'absolute',
    top: -2000,
    left: -1000,
    opacity: 0,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 4,
  },
  expandedTileView: {
    paddingHorizontal: 20,
    paddingBottom: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  expandedDetailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 6,
    gap: 6,
  },
  expandedDetailText: {
    fontSize: 13,
  },
  expandedActionsContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 10,
    gap: 8,
  },
  expandedActionBtn: {
    flex: 1,
    minHeight: 38,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  expandedActionText: {
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
});
