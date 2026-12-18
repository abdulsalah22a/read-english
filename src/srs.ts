// Spaced repetition for READ ENGLISH.
//
// The schedule is an adapted SM-2: four answers (again / hard / good / easy),
// one ease factor per card, and an interval in whole days. It is deliberately
// explainable in one line per answer, because a beginner has to understand what
// pressing "صعب" actually did to the word.
//
//   again  -> tomorrow, ease -0.20, lapse +1
//   hard   -> max(1, interval * 1.2) days, ease -0.15
//   good   -> first time 1 day, second 3 days, then interval * ease
//   easy   -> max(2, interval * ease * 1.3) days, ease +0.15
//
// Dates are local calendar days ("YYYY-MM-DD") built from the local date parts,
// so a review done at 23:50 in Cairo is still today, and the next due date does
// not drift by a timezone offset. Nothing here reads the clock implicitly: every
// function takes the day it should work from.
//
// A word is never "mastered" after one correct answer: it needs three graded
// reviews, an interval of at least 21 days, an ease of at least 2.0, and the last
// answer must have been good or easy.

export type Grade = 'again' | 'hard' | 'good' | 'easy';
export type ReviewMode = 'flash' | 'choice' | 'typing' | 'listen' | 'image' | 'spell' | 'sentence' | 'match';

export type Card = {
    word: string;
    addedAt: number;
    /** local calendar day the card comes up next */
    due: string;
    interval: number;
    ease: number;
    reps: number;
    lapses: number;
    right: number;
    wrong: number;
    lastAt?: number;
    lastGrade?: Grade;
    masteredAt?: number;
};

export type ReviewEvent = { at: number; word: string; grade: Grade; mode: ReviewMode };

export type ReviewState = { schema: 1; cards: Record<string, Card>; log: ReviewEvent[] };

export const MASTERY = { reps: 3, interval: 21, ease: 2.0 };
const EASE_MIN = 1.3;
const EASE_MAX = 2.8;
const LOG_LIMIT = 4000;

const KEY = 'read-english.srs.v1';

const pad = (value: number) => String(value).padStart(2, '0');

/** The local calendar day of a timestamp, as YYYY-MM-DD. */
export function dayKey(at: number = Date.now()): string {
    const date = new Date(at);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Calendar-day arithmetic on a YYYY-MM-DD string, in local time. */
export function addDays(day: string, days: number): string {
    const [year, month, date] = day.split('-').map(Number);
    const stamp = new Date(year, month - 1, date + days);
    return dayKey(stamp.getTime());
}

export function daysBetween(from: string, to: string): number {
    const a = from.split('-').map(Number);
    const b = to.split('-').map(Number);
    const start = Date.UTC(a[0], a[1] - 1, a[2]);
    const end = Date.UTC(b[0], b[1] - 1, b[2]);
    return Math.round((end - start) / 86400000);
}

export function emptyCard(word: string, today: string, at: number = Date.now()): Card {
    return { word, addedAt: at, due: today, interval: 0, ease: 2.5, reps: 0, lapses: 0, right: 0, wrong: 0 };
}

/** True when the card meets the published mastery bar. */
export function isMastered(card: Card): boolean {
    return card.reps >= MASTERY.reps
        && card.interval >= MASTERY.interval
        && card.ease >= MASTERY.ease
        && (card.lastGrade === 'good' || card.lastGrade === 'easy');
}

/** The scheduling step. Pure: same card, grade and day always give the same card. */
export function schedule(card: Card, grade: Grade, today: string, at: number = Date.now()): Card {
    const next: Card = { ...card, reps: card.reps + 1, lastAt: at, lastGrade: grade };
    const base = Math.max(card.interval, 0);
    switch (grade) {
        case 'again': {
            next.interval = 1;
            next.ease = Math.max(EASE_MIN, card.ease - 0.2);
            next.lapses = card.lapses + 1;
            next.wrong = card.wrong + 1;
            break;
        }
        case 'hard': {
            next.interval = Math.max(1, Math.round(base * 1.2) || 1);
            next.ease = Math.max(EASE_MIN, card.ease - 0.15);
            next.wrong = card.wrong + 1;
            break;
        }
        case 'good': {
            next.interval = base === 0 ? 1 : base === 1 ? 3 : Math.round(base * card.ease);
            next.right = card.right + 1;
            break;
        }
        case 'easy': {
            next.interval = Math.max(2, Math.round(base * card.ease * 1.3));
            next.ease = Math.min(EASE_MAX, card.ease + 0.15);
            next.right = card.right + 1;
            break;
        }
    }
    next.due = addDays(today, next.interval);
    const nowMastered = isMastered(next);
    if (nowMastered && !card.masteredAt) next.masteredAt = at;
    if (!nowMastered) next.masteredAt = undefined;
    return next;
}

/** One plain sentence explaining what each answer does, shown in the session. */
export const GRADE_NOTE: Record<Grade, { label: string; hint: string }> = {
    again: { label: 'تاني', hint: 'هترجع بكرة وتنزل درجة' },
    hard: { label: 'صعب', hint: 'بعد يوم أو أكتر بشوية' },
    good: { label: 'تمام', hint: 'الميعاد الجاي بيبعد' },
    easy: { label: 'سهل', hint: 'بيبعد أكتر ودرجته تطلع' },
};

/* ------------------------------------------------------------------ store */

let cache: ReviewState | null = null;
const listeners = new Set<() => void>();

function blank(): ReviewState {
    return { schema: 1, cards: {}, log: [] };
}

function validCard(word: string, value: unknown): Card | null {
    if (!value || typeof value !== 'object') return null;
    const raw = value as Partial<Card>;
    if (typeof raw.due !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.due)) return null;
    const interval = Number(raw.interval);
    const ease = Number(raw.ease);
    const reps = Number(raw.reps);
    if (!Number.isFinite(interval) || !Number.isFinite(ease) || !Number.isFinite(reps)) return null;
    return {
        word,
        addedAt: Number.isFinite(Number(raw.addedAt)) ? Number(raw.addedAt) : Date.now(),
        due: raw.due,
        interval: Math.max(0, interval),
        ease: Math.min(EASE_MAX, Math.max(EASE_MIN, ease)),
        reps: Math.max(0, reps),
        lapses: Math.max(0, Number(raw.lapses) || 0),
        right: Math.max(0, Number(raw.right) || 0),
        wrong: Math.max(0, Number(raw.wrong) || 0),
        lastAt: Number.isFinite(Number(raw.lastAt)) ? Number(raw.lastAt) : undefined,
        lastGrade: raw.lastGrade === 'again' || raw.lastGrade === 'hard' || raw.lastGrade === 'good' || raw.lastGrade === 'easy' ? raw.lastGrade : undefined,
        masteredAt: Number.isFinite(Number(raw.masteredAt)) ? Number(raw.masteredAt) : undefined,
    };
}

export function readReview(): ReviewState {
    if (cache) return cache;
    try {
        const raw = window.localStorage.getItem(KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        const state = blank();
        if (parsed && typeof parsed === 'object') {
            const cards = (parsed as ReviewState).cards || {};
            Object.keys(cards).forEach((word) => {
                const card = validCard(word, (cards as Record<string, unknown>)[word]);
                if (card) state.cards[word] = card;
            });
            const log = Array.isArray((parsed as ReviewState).log) ? (parsed as ReviewState).log : [];
            state.log = log.filter((entry) => entry && typeof entry.word === 'string' && typeof entry.at === 'number' && ['again', 'hard', 'good', 'easy'].includes(entry.grade)).slice(-LOG_LIMIT);
        }
        cache = state;
    } catch {
        cache = blank();
    }
    return cache;
}

function persist(state: ReviewState): void {
    cache = state;
    try { window.localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage blocked: the session still works in memory */ }
    listeners.forEach((listener) => listener());
}

export function onReviewChange(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function ensureCard(word: string, today: string = dayKey()): Card {
    const state = readReview();
    const key = word.toLowerCase();
    if (state.cards[key]) return state.cards[key];
    const card = emptyCard(key, today);
    persist({ ...state, cards: { ...state.cards, [key]: card } });
    return card;
}

export function gradeCard(word: string, grade: Grade, mode: ReviewMode, at: number = Date.now()): Card {
    const state = readReview();
    const key = word.toLowerCase();
    const today = dayKey(at);
    const current = state.cards[key] || emptyCard(key, today, at);
    const next = schedule(current, grade, today, at);
    const log = [...state.log, { at, word: key, grade, mode }].slice(-LOG_LIMIT);
    persist({ ...state, cards: { ...state.cards, [key]: next }, log });
    return next;
}

export function dropCard(word: string): void {
    const state = readReview();
    const key = word.toLowerCase();
    if (!state.cards[key]) return;
    const cards = { ...state.cards };
    delete cards[key];
    persist({ ...state, cards });
}

export function resetCards(): void {
    persist(blank());
}

/* ------------------------------------------------------------- queue/stats */

export type Bucket = 'overdue' | 'today' | 'upcoming' | 'mastered';

export type Queue = {
    overdue: Card[];
    today: Card[];
    upcoming: Card[];
    mastered: Card[];
    difficult: Card[];
};

export function queueOf(state: ReviewState = readReview(), today: string = dayKey()): Queue {
    const cards = Object.values(state.cards);
    const overdue = cards.filter((card) => !isMastered(card) && daysBetween(card.due, today) > 0);
    const dueToday = cards.filter((card) => !isMastered(card) && card.due === today);
    const upcoming = cards.filter((card) => !isMastered(card) && daysBetween(today, card.due) > 0);
    const mastered = cards.filter((card) => isMastered(card));
    const difficult = cards.filter((card) => !isMastered(card) && (card.lapses >= 2 || (card.wrong > card.right && card.reps > 0)));
    const byDue = (left: Card, right: Card) => (left.due < right.due ? -1 : left.due > right.due ? 1 : 0);
    overdue.sort(byDue);
    dueToday.sort((left, right) => right.lapses - left.lapses);
    upcoming.sort(byDue);
    return { overdue, today: dueToday, upcoming, mastered, difficult };
}

/** The order a session runs in: overdue first, then due today, hardest first. */
export function sessionQueue(limit = 20, state: ReviewState = readReview(), today: string = dayKey()): Card[] {
    const queue = queueOf(state, today);
    const all = [...queue.overdue, ...queue.today];
    all.sort((left, right) => {
        const leftOver = daysBetween(left.due, today);
        const rightOver = daysBetween(right.due, today);
        if (leftOver !== rightOver) return rightOver - leftOver;
        if (right.lapses !== left.lapses) return right.lapses - left.lapses;
        return left.ease - right.ease;
    });
    return all.slice(0, limit);
}

export type Stats = {
    total: number;
    dueNow: number;
    overdue: number;
    upcoming: number;
    mastered: number;
    difficult: number;
    reviewedToday: number;
    correctToday: number;
    accuracy7: number | null;
    reviewed7: number;
    streak: number;
    days: { day: string; count: number }[];
    growth: { day: string; count: number }[];
};

export function statsOf(state: ReviewState = readReview(), today: string = dayKey()): Stats {
    const queue = queueOf(state, today);
    const cards = Object.values(state.cards);
    const log = state.log;
    const todayEvents = log.filter((entry) => dayKey(entry.at) === today);
    const since = addDays(today, -6);
    const week = log.filter((entry) => dayKey(entry.at) >= since);
    const correct = week.filter((entry) => entry.grade === 'good' || entry.grade === 'easy').length;
    const days: { day: string; count: number }[] = [];
    const growth: { day: string; count: number }[] = [];
    for (let back = 13; back >= 0; back -= 1) {
        const day = addDays(today, -back);
        days.push({ day, count: log.filter((entry) => dayKey(entry.at) === day).length });
        growth.push({ day, count: cards.filter((card) => dayKey(card.addedAt) <= day).length });
    }
    let streak = 0;
    for (let back = 0; back < 60; back += 1) {
        const day = addDays(today, -back);
        const count = log.filter((entry) => dayKey(entry.at) === day).length;
        if (count > 0) streak += 1;
        else if (back > 0) break;
    }
    return {
        total: cards.length,
        dueNow: queue.overdue.length + queue.today.length,
        overdue: queue.overdue.length,
        upcoming: queue.upcoming.length,
        mastered: queue.mastered.length,
        difficult: queue.difficult.length,
        reviewedToday: todayEvents.length,
        correctToday: todayEvents.filter((entry) => entry.grade === 'good' || entry.grade === 'easy').length,
        accuracy7: week.length ? Math.round((correct / week.length) * 100) : null,
        reviewed7: week.length,
        streak,
        days,
        growth,
    };
}
