// Unit tests for the review scheduler (src/srs.ts).
//
// Run:  node tests/srs.test.mjs
// The module is plain TypeScript with no imports, so esbuild strips the types and
// the result runs in Node with no DOM. Nothing here touches localStorage.
import { srs } from './load-srs.mjs';

let passed = 0;
const failures = [];
const eq = (name, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) passed += 1;
    else failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
};
const ok = (name, value) => eq(name, Boolean(value), true);

const DAY = '2026-12-18';
const card = () => srs.emptyCard('cat', DAY, Date.UTC(2026, 11, 18, 9));

// --- calendar days -----------------------------------------------------------
eq('dayKey is local', srs.dayKey(new Date(2026, 11, 18, 23, 50).getTime()), '2026-12-18');
eq('addDays crosses a month', srs.addDays('2026-12-31', 1), '2027-01-01');
eq('addDays crosses a year backwards', srs.addDays('2027-01-01', -1), '2026-12-31');
eq('addDays over a leap day', srs.addDays('2028-02-28', 1), '2028-02-29');
eq('daysBetween forward', srs.daysBetween('2026-12-18', '2026-12-25'), 7);
eq('daysBetween backward', srs.daysBetween('2026-12-25', '2026-12-18'), -7);

// --- the four answers --------------------------------------------------------
const first = srs.schedule(card(), 'good', DAY);
eq('good on a new card waits one day', first.interval, 1);
eq('good on a new card is due tomorrow', first.due, '2026-12-19');
eq('reps goes up', first.reps, 1);
eq('ease does not move on good', first.ease, 2.5);

const second = srs.schedule(first, 'good', '2026-12-19');
eq('second good is three days', second.interval, 3);
eq('second good is due three days out', second.due, '2026-12-22');

const third = srs.schedule(second, 'good', '2026-12-22');
eq('third good multiplies by ease', third.interval, 8); // 3 * 2.5 = 7.5 -> 8
eq('third good is due eight days out', third.due, '2026-12-30');

const again = srs.schedule(third, 'again', '2026-12-30');
eq('again comes back tomorrow', again.interval, 1);
eq('again is due tomorrow', again.due, '2026-12-31');
eq('again lowers ease by 0.2', again.ease, 2.3);
eq('again counts a lapse', again.lapses, 1);
eq('again counts a wrong answer', again.wrong, 1);

const hard = srs.schedule(third, 'hard', '2026-12-30');
eq('hard grows slowly', hard.interval, 10); // round(8 * 1.2) = 10
eq('hard lowers ease by 0.15', hard.ease, 2.35);

const easy = srs.schedule(second, 'easy', '2026-12-22');
eq('easy jumps ahead', easy.interval, 10); // round(3 * 2.5 * 1.3) = 10
eq('easy raises ease', easy.ease, 2.65);

eq('ease has a floor', srs.schedule({ ...card(), ease: 1.3 }, 'again', DAY).ease, 1.3);
eq('ease has a ceiling', srs.schedule({ ...card(), ease: 2.8 }, 'easy', DAY).ease, 2.8);

// --- purity ------------------------------------------------------------------
const before = card();
const copy = { ...before };
srs.schedule(before, 'good', DAY);
eq('schedule does not mutate its input', before, copy);

// --- mastery -----------------------------------------------------------------
ok('a new card is not mastered', !srs.isMastered(card()));
ok('one correct answer is not mastery', !srs.isMastered(first));
ok('three quick answers are not mastery either', !srs.isMastered(third));
const longCard = { ...card(), reps: 3, interval: 21, ease: 2.5, lastGrade: 'good' };
ok('three reviews with a 21 day interval is mastery', srs.isMastered(longCard));
ok('a low ease blocks mastery', !srs.isMastered({ ...longCard, ease: 1.9 }));
ok('a last "again" blocks mastery', !srs.isMastered({ ...longCard, lastGrade: 'again' }));
ok('a short interval blocks mastery', !srs.isMastered({ ...longCard, interval: 20 }));

// --- the card that reaches mastery gets a stamp, and loses it when it slips ---
const mastered = srs.schedule({ ...longCard, lastGrade: 'good' }, 'good', DAY, Date.UTC(2026, 11, 18));
ok('mastery stamps the card', Boolean(mastered.masteredAt));
const slipped = srs.schedule(mastered, 'again', '2026-12-19', Date.UTC(2026, 11, 19));
ok('a lapse removes the stamp', !slipped.masteredAt);

// --- queue order -------------------------------------------------------------
const store = {
    schema: 1,
    log: [],
    cards: {
        old: { ...card(), word: 'old', due: '2026-12-10' },
        today: { ...card(), word: 'today', due: DAY },
        later: { ...card(), word: 'later', due: '2027-01-05' },
        done: { ...longCard, word: 'done' },
    },
};
const queue = srs.queueOf(store, DAY);
eq('overdue bucket', queue.overdue.map((item) => item.word), ['old']);
eq('today bucket', queue.today.map((item) => item.word), ['today']);
eq('upcoming bucket', queue.upcoming.map((item) => item.word), ['later']);
eq('mastered bucket', queue.mastered.map((item) => item.word), ['done']);
const session = srs.sessionQueue(20, store, DAY);
eq('a session runs overdue before due today', session.map((item) => item.word), ['old', 'today']);

// --- stats read only what happened -------------------------------------------
const at = (day, hour = 12) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00`).getTime();
const stats = srs.statsOf({
    schema: 1,
    cards: store.cards,
    log: [
        { at: at('2026-12-17'), word: 'old', grade: 'good', mode: 'flash' },
        { at: at('2026-12-18'), word: 'today', grade: 'again', mode: 'choice' },
    ],
}, DAY);
eq('reviewed today counts today only', stats.reviewedToday, 1);
eq('accuracy over seven days is a real percentage', stats.accuracy7, 50);
eq('streak counts consecutive days with a review', stats.streak, 2);
eq('fourteen day chart has fourteen days', stats.days.length, 14);
eq('the last chart day is today', stats.days[13].day, DAY);
eq('no activity means no accuracy, not zero', srs.statsOf({ schema: 1, cards: {}, log: [] }, DAY).accuracy7, null);

// --- report ------------------------------------------------------------------
console.log(`${passed} passed, ${failures.length} failed`);
failures.forEach((line) => console.log('FAIL ' + line));
process.exit(failures.length ? 1 : 0);
