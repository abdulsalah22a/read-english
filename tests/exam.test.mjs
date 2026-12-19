// Unit tests for the assessment engine: scoring, weighting, the adaptive steps,
// the level thresholds, the weakness rule, and the validation that keeps a bad
// question out of a test. Run with: node tests/exam.test.mjs
import { exam } from './load-exam.mjs';

let passed = 0;
const failures = [];
const check = (name, run) => {
    try {
        run();
        passed += 1;
    } catch (error) {
        failures.push(`${name}: ${error.message}`);
    }
};
const eq = (actual, expected, what = '') => {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) throw new Error(`${what} expected ${b}, got ${a}`);
};
const ok = (value, what = '') => { if (!value) throw new Error(`${what} expected truthy, got ${value}`); };

// A tiny fixed bank so every number below is checkable by hand.
const question = (id, over) => ({
    id, type: 'mcq-meaning', skill: 'vocabulary', difficulty: 1, prompt: 'word', promptAr: 'كلمة',
    options: ['right', 'wrong'], answer: 'right', why: 'because', weight: 1, source: 'vocabulary', ...over,
});
const bank = [
    question('q1', { weight: 1 }),
    question('q2', { weight: 2, difficulty: 2 }),
    question('q3', { weight: 1, skill: 'reading', difficulty: 1 }),
    question('q4', { weight: 2, skill: 'reading', difficulty: 2 }),
];
const attempt = (answers, over = {}) => ({
    id: 'a1', kind: 'practice', title: 'test', startedAt: 1000, finishedAt: 2000,
    answers, questionIds: bank.map((q) => q.id), submitted: true, ...over,
});

check('empty attempt scores zero without dividing by zero', () => {
    const result = exam.scoreAttempt(attempt([]), bank);
    eq(result.percent, 0);
    eq(result.correct, 0);
    eq(result.unanswered, 4);
    eq(result.max, 6);
});

check('weights, not question count, decide the score', () => {
    const result = exam.scoreAttempt(attempt([
        { questionId: 'q2', value: 'right', at: 1 },
        { questionId: 'q4', value: 'right', at: 2 },
    ]), bank);
    eq(result.score, 4);
    eq(result.max, 6);
    eq(result.percent, 67);
    eq(result.correct, 2);
    eq(result.unanswered, 2);
});

check('a wrong answer is counted apart from an unanswered one', () => {
    const result = exam.scoreAttempt(attempt([
        { questionId: 'q1', value: 'wrong', at: 1 },
        { questionId: 'q2', value: '', at: 2 },
        { questionId: 'q3', value: 'right', at: 3 },
    ]), bank);
    eq(result.correct, 1);
    eq(result.wrong, 1);
    eq(result.unanswered, 2);
});

check('skill and difficulty breakdowns add up to the attempt', () => {
    const result = exam.scoreAttempt(attempt([
        { questionId: 'q1', value: 'right', at: 1 },
        { questionId: 'q3', value: 'wrong', at: 2 },
        { questionId: 'q4', value: 'right', at: 3 },
    ]), bank);
    const vocabulary = result.bySkill.find((row) => row.skill === 'vocabulary');
    const reading = result.bySkill.find((row) => row.skill === 'reading');
    eq(vocabulary.right, 1, 'vocabulary right');
    eq(vocabulary.total, 2, 'vocabulary total');
    eq(reading.right, 1, 'reading right');
    eq(reading.total, 2, 'reading total');
    const easy = result.byDifficulty.find((row) => row.difficulty === 1);
    eq(easy.right, 1, 'easy right');
    eq(easy.total, 2, 'easy total');
});

check('duration comes from the attempt timestamps', () => {
    eq(exam.scoreAttempt(attempt([], { startedAt: 1000, finishedAt: 61000 }), bank).durationMs, 60000);
});

check('validation rejects a question whose answer is not an option', () => {
    const bad = question('bad', { options: ['a', 'b'], answer: 'c' });
    ok(exam.problems(bad).length > 0, 'problems');
    ok(!exam.isUsable(bad), 'isUsable');
});

check('validation accepts a spelling question, whose answer is built from letters', () => {
    const spell = question('spell', { type: 'spell', options: ['c', 'a', 't'], answer: 'cat', skill: 'spelling' });
    eq(exam.problems(spell), []);
    ok(exam.isUsable(spell), 'isUsable');
});

check('validation rejects duplicate options and an empty prompt', () => {
    ok(exam.problems(question('dup', { options: ['a', 'a'], answer: 'a' })).length > 0, 'duplicate');
    ok(exam.problems(question('blank', { prompt: '  ' })).length > 0, 'blank prompt');
});

check('option building always contains the answer and never repeats one', () => {
    for (let seed = 1; seed < 40; seed += 1) {
        const options = exam.buildOptions('right', ['a', 'b', 'c', 'd', 'e'], seed);
        ok(options.includes('right'), 'answer present');
        eq(new Set(options).size, options.length, 'unique');
        eq(options.length, 4, 'four options');
    }
});

check('the same seed shuffles the same way', () => {
    eq(exam.shuffleWithSeed([1, 2, 3, 4, 5], 99), exam.shuffleWithSeed([1, 2, 3, 4, 5], 99));
});

check('level thresholds sit where they are written', () => {
    eq(exam.suggestedLevel(95).level, 'متقدم');
    eq(exam.suggestedLevel(90).level, 'متقدم');
    eq(exam.suggestedLevel(89).level, 'متوسط عالي');
    eq(exam.suggestedLevel(75).level, 'متوسط عالي');
    eq(exam.suggestedLevel(74).level, 'متوسط');
    eq(exam.suggestedLevel(55).level, 'متوسط');
    eq(exam.suggestedLevel(54).level, 'مبتدئ متقدم');
    eq(exam.suggestedLevel(35).level, 'مبتدئ متقدم');
    eq(exam.suggestedLevel(34).level, 'مبتدئ');
});

check('a skill with fewer than six answers is called thin data, not weak', () => {
    const rows = exam.analyse([attempt([
        { questionId: 'q1', value: 'wrong', at: 1 },
        { questionId: 'q2', value: 'wrong', at: 2 },
    ])], bank);
    const vocabulary = rows.find((row) => row.skill === 'vocabulary');
    eq(vocabulary.verdict, 'insufficient');
    ok(vocabulary.percent !== null, 'percent still reported');
});

check('six or more answers can be called weak', () => {
    const wide = Array.from({ length: 8 }, (_, index) => question(`w${index}`, { skill: 'spelling' }));
    const answers = wide.slice(0, 8).map((item, index) => ({ questionId: item.id, value: index < 2 ? 'right' : 'wrong', at: index }));
    const rows = exam.analyse([attempt(answers, { questionIds: wide.map((item) => item.id) })], wide);
    const spelling = rows.find((row) => row.skill === 'spelling');
    eq(spelling.verdict, 'weak');
    eq(spelling.right, 2);
    eq(spelling.total, 8);
});

check('unsubmitted attempts never feed the weakness report', () => {
    const rows = exam.analyse([attempt([{ questionId: 'q1', value: 'wrong', at: 1 }], { submitted: false })], bank);
    eq(rows.length, 0);
});

check('the adaptive start asks an easy question and climbs after a right answer', () => {
    let state = exam.startAdaptive(1);
    const first = exam.pickNext(bank, state);
    ok(first, 'first question');
    eq(first.difficulty, 1);
    state = exam.applyAdaptive(state, first, true);
    const second = exam.pickNext(bank, state);
    ok(second, 'second question');
    ok(second.difficulty >= first.difficulty, 'difficulty did not drop after a right answer');
});

check('the adaptive walk never repeats a question', () => {
    let state = exam.startAdaptive(2);
    const seen = new Set();
    for (let step = 0; step < 6; step += 1) {
        const next = exam.pickNext(bank, state);
        if (!next) break;
        ok(!seen.has(next.id), `repeated ${next.id}`);
        seen.add(next.id);
        state = exam.applyAdaptive(state, next, step % 2 === 0);
    }
});

check('a saved attempt is not stored twice', () => {
    const store = new Map();
    const local = {
        getItem: (key) => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => { store.set(key, String(value)); },
        removeItem: (key) => { store.delete(key); },
    };
    globalThis.localStorage = local;
    globalThis.window = { localStorage: local };
    const finished = attempt([{ questionId: 'q1', value: 'right', at: 1 }]);
    exam.saveAttempt(finished);
    exam.saveAttempt(finished);
    eq(exam.readExams().attempts.length, 1, 'stored attempts');
    eq(exam.submittedAttempts().length, 1, 'submitted attempts');
});

console.log(`${passed} passed, ${failures.length} failed`);
for (const failure of failures) console.log('  FAIL ' + failure);
process.exit(failures.length ? 1 : 0);
