// The assessment engine: question types, validation, adaptive selection,
// scoring, weakness analysis and the attempt store.
//
// Everything here is pure except the store at the bottom, so the maths can be
// tested in Node without a browser (tests/exam.test.mjs). A question that fails
// validation never reaches a learner: buildQuestion() returns null instead.
//
// Scoring is transparent and printed on the results screen: every question has a
// weight (1 for most, 2 for reading comprehension), a correct answer scores its
// full weight, a wrong or unanswered answer scores zero. The percentage is
// earned weight over available weight, never an estimate.

export type Skill = 'alphabet' | 'sounds' | 'vocabulary' | 'spelling' | 'listening' | 'reading';

export type QType =
    | 'mcq-meaning'
    | 'mcq-word'
    | 'spell'
    | 'missing-letter'
    | 'letter-sound'
    | 'sound-word'
    | 'reading-mcq'
    | 'reading-tf'
    | 'listen-word';

export type Difficulty = 1 | 2 | 3 | 4 | 5;

export type Question = {
    id: string;
    type: QType;
    skill: Skill;
    difficulty: Difficulty;
    /** what the learner reads, already in the right script */
    prompt: string;
    /** an Arabic line under the prompt, when the prompt itself is English */
    promptAr?: string;
    options: string[];
    answer: string;
    /** shown after answering, in both practice and the results review */
    why: string;
    /** the word whose audio the question plays, when it has one */
    audioWord?: string;
    /** the word whose picture the question shows, when the project has one */
    imageWord?: string;
    weight: number;
    /** where the question came from, so a wrong answer can send the learner there */
    source: string;
    href?: string;
};

export const SKILL_LABEL: Record<Skill, string> = {
    alphabet: 'الحروف',
    sounds: 'الأصوات',
    vocabulary: 'الكلمات',
    spelling: 'التهجئة',
    listening: 'السماع',
    reading: 'القراءة',
};

export const TYPE_LABEL: Record<QType, string> = {
    'mcq-meaning': 'اختار المعنى',
    'mcq-word': 'اختار الكلمة',
    spell: 'تهجّى الكلمة',
    'missing-letter': 'الحرف الناقص',
    'letter-sound': 'صوت الحرف',
    'sound-word': 'الصوت والكلمة',
    'reading-mcq': 'سؤال قراءة',
    'reading-tf': 'صح ولا غلط',
    'listen-word': 'اسمع واختار',
};

export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
    1: 'مبتدئ',
    2: 'سهل',
    3: 'متوسط',
    4: 'متقدم',
    5: 'صعب',
};

/* --------------------------------------------------------------- validation */

/** Every reason a question cannot be shown, in plain words. Empty means valid. */
export function problems(q: Partial<Question>): string[] {
    const out: string[] = [];
    if (!q || typeof q !== 'object') return ['السؤال مش موجود.'];
    if (!q.id || typeof q.id !== 'string') out.push('مفيش معرّف للسؤال.');
    if (!q.type || !(q.type in TYPE_LABEL)) out.push('نوع السؤال مش معروف.');
    if (!q.skill || !(q.skill in SKILL_LABEL)) out.push('المهارة مش معروفة.');
    if (!q.prompt || !String(q.prompt).trim()) out.push('السؤال فاضي.');
    if (!Number.isInteger(q.difficulty) || (q.difficulty as number) < 1 || (q.difficulty as number) > 5) out.push('الصعوبة لازم تكون من ١ لـ٥.');
    if (!Number.isFinite(q.weight) || (q.weight as number) <= 0) out.push('الوزن لازم يكون أكبر من صفر.');
    const options = Array.isArray(q.options) ? q.options : [];
    if (options.length < 2) out.push('لازم اختيارين على الأقل.');
    if (new Set(options).size !== options.length) out.push('فيه اختيار مكرر.');
    // A spelling question's answer is the whole word and its options are the
    // letters, so the answer is deliberately not one of the options there.
    if (q.type !== 'spell' && (!q.answer || !options.includes(q.answer))) out.push('الإجابة الصح مش من ضمن الاختيارات.');
    if (!q.why || !String(q.why).trim()) out.push('مفيش تفسير للإجابة.');
    if (q.type === 'listen-word' && !q.audioWord) out.push('سؤال السماع مالوش كلمة صوت.');
    return out;
}

export function isUsable(q: Partial<Question>): q is Question {
    return problems(q).length === 0;
}

/** Deterministic shuffle, so a question always lists its options the same way. */
export function shuffleWithSeed<T>(list: T[], seed: number): T[] {
    const out = [...list];
    let value = Math.abs(Math.floor(seed)) || 1;
    for (let index = out.length - 1; index > 0; index -= 1) {
        value = (value * 9301 + 49297) % 233280;
        const swap = Math.floor((value / 233280) * (index + 1));
        [out[index], out[swap]] = [out[swap], out[index]];
    }
    return out;
}

/** Options for a question: the right answer plus distractors, in a stable order. */
export function buildOptions(answer: string, distractors: string[], seed: number, count = 4): string[] {
    const unique: string[] = [];
    for (const item of distractors) {
        if (item && item !== answer && !unique.includes(item)) unique.push(item);
        if (unique.length >= count - 1) break;
    }
    if (unique.length < 1) return [];
    return shuffleWithSeed([answer, ...unique], seed);
}

/* ------------------------------------------------------------------ attempts */

export type Answer = { questionId: string; value: string | null; at: number; flagged?: boolean };

export type AttemptKind = 'placement' | 'practice' | 'timed' | 'skill';

export type Attempt = {
    id: string;
    kind: AttemptKind;
    title: string;
    startedAt: number;
    finishedAt?: number;
    /** wall clock the attempt was allowed, when it was timed */
    limitMs?: number;
    answers: Answer[];
    questionIds: string[];
    /** the exam was submitted by the learner, not just closed */
    submitted: boolean;
};

export type SkillScore = { skill: Skill; right: number; total: number; percent: number | null };

export type Result = {
    attempt: Attempt;
    score: number;
    max: number;
    percent: number;
    correct: number;
    wrong: number;
    unanswered: number;
    durationMs: number;
    bySkill: SkillScore[];
    byDifficulty: { difficulty: Difficulty; right: number; total: number }[];
};

export function scoreAttempt(attempt: Attempt, questions: Question[]): Result {
    const byId = new Map(questions.map((q) => [q.id, q]));
    const answered = new Map(attempt.answers.map((a) => [a.questionId, a.value]));
    let score = 0;
    let max = 0;
    let correct = 0;
    let wrong = 0;
    let unanswered = 0;
    const skills = new Map<Skill, { right: number; total: number }>();
    const difficulties = new Map<Difficulty, { right: number; total: number }>();

    for (const id of attempt.questionIds) {
        const question = byId.get(id);
        if (!question) continue;
        max += question.weight;
        const value = answered.get(id) ?? null;
        const isRight = value !== null && value === question.answer;
        const skill = skills.get(question.skill) || { right: 0, total: 0 };
        const diff = difficulties.get(question.difficulty) || { right: 0, total: 0 };
        skill.total += 1;
        diff.total += 1;
        if (value === null || value === '') {
            unanswered += 1;
        } else if (isRight) {
            correct += 1;
            score += question.weight;
            skill.right += 1;
            diff.right += 1;
        } else {
            wrong += 1;
        }
        skills.set(question.skill, skill);
        difficulties.set(question.difficulty, diff);
    }

    const durationMs = (attempt.finishedAt || Date.now()) - attempt.startedAt;
    return {
        attempt,
        score,
        max,
        percent: max ? Math.round((score / max) * 100) : 0,
        correct,
        wrong,
        unanswered,
        durationMs,
        bySkill: [...skills.entries()].map(([skill, value]) => ({
            skill,
            right: value.right,
            total: value.total,
            percent: value.total ? Math.round((value.right / value.total) * 100) : null,
        })),
        byDifficulty: [...difficulties.entries()]
            .map(([difficulty, value]) => ({ difficulty, ...value }))
            .sort((left, right) => left.difficulty - right.difficulty),
    };
}

/* -------------------------------------------------------------- adaptive pick */

export type AdaptiveState = { target: Difficulty; asked: number; right: number; used: Set<string> };

export function startAdaptive(target: Difficulty = 2): AdaptiveState {
    return { target, asked: 0, right: 0, used: new Set<string>() };
}

/**
 * The next question: the closest unseen one to the current target difficulty.
 * A right answer moves the target up one step, a wrong one down one step, so the
 * difficulty never jumps and the result stays explainable.
 */
export function pickNext(pool: Question[], state: AdaptiveState): Question | null {
    const open = pool.filter((q) => !state.used.has(q.id));
    if (!open.length) return null;
    const scored = open.map((q) => ({ q, gap: Math.abs(q.difficulty - state.target) }));
    scored.sort((left, right) => left.gap - right.gap || left.q.id.localeCompare(right.q.id));
    return scored[0].q;
}

export function applyAdaptive(state: AdaptiveState, question: Question, right: boolean): AdaptiveState {
    const step = right ? 1 : -1;
    const target = Math.min(5, Math.max(1, state.target + step)) as Difficulty;
    const used = new Set(state.used);
    used.add(question.id);
    return { target, asked: state.asked + 1, right: state.right + (right ? 1 : 0), used };
}

/** The level a placement result suggests, with the rule that produced it. */
export function suggestedLevel(percent: number): { level: string; note: string } {
    if (percent >= 90) return { level: 'متقدم', note: '٩٠٪ أو أكتر: تقدر تقرا نصوص مستوى D و E.' };
    if (percent >= 75) return { level: 'متوسط عالي', note: 'من ٧٥٪ لـ٨٩٪: ابدأ من نصوص مستوى C.' };
    if (percent >= 55) return { level: 'متوسط', note: 'من ٥٥٪ لـ٧٤٪: ابدأ من نصوص مستوى B مع مراجعة الأصوات.' };
    if (percent >= 35) return { level: 'مبتدئ متقدم', note: 'من ٣٥٪ لـ٥٤٪: كمّل الوحدات الأولى وراجع الحروف.' };
    return { level: 'مبتدئ', note: 'أقل من ٣٥٪: ابدأ من الحروف وأصواتها، وبعدها الكلمات.' };
}

/* ------------------------------------------------------------ weaknesses */

export type Weakness = {
    skill: Skill;
    attempts: number;
    right: number;
    total: number;
    percent: number | null;
    verdict: 'insufficient' | 'weak' | 'fair' | 'solid';
    note: string;
    href: string;
};

const SKILL_HREF: Record<Skill, string> = {
    alphabet: '/letters',
    sounds: '/pronunciation',
    vocabulary: '/vocabulary',
    spelling: '/games',
    listening: '/games',
    reading: '/reading',
};

/**
 * Weakness is only claimed with evidence: fewer than six answered questions in a
 * skill is "insufficient data", never "weak".
 */
export function analyse(attempts: Attempt[], questions: Question[], minAnswers = 6): Weakness[] {
    const byId = new Map(questions.map((q) => [q.id, q]));
    const tally = new Map<Skill, { right: number; total: number }>();
    for (const attempt of attempts) {
        if (!attempt.submitted) continue;
        const answered = new Map(attempt.answers.map((a) => [a.questionId, a.value]));
        for (const id of attempt.questionIds) {
            const question = byId.get(id);
            if (!question) continue;
            const value = answered.get(id);
            if (value === null || value === undefined || value === '') continue;
            const entry = tally.get(question.skill) || { right: 0, total: 0 };
            entry.total += 1;
            if (value === question.answer) entry.right += 1;
            tally.set(question.skill, entry);
        }
    }
    return [...tally.entries()].map(([skill, value]) => {
        const percent = value.total ? Math.round((value.right / value.total) * 100) : null;
        let verdict: Weakness['verdict'] = 'insufficient';
        let note = `لسه محتاجين ${Math.max(0, minAnswers - value.total)} سؤال كمان في ${SKILL_LABEL[skill]} قبل ما نقول رأي.`;
        if (value.total >= minAnswers && percent !== null) {
            if (percent < 60) { verdict = 'weak'; note = `دقتك ${percent}% في ${SKILL_LABEL[skill]} من ${value.total} سؤال. ابدأ بالتدريب المرتبط.`; }
            else if (percent < 80) { verdict = 'fair'; note = `دقتك ${percent}% — كويس بس محتاج تثبيت.`; }
            else { verdict = 'solid'; note = `دقتك ${percent}% في ${SKILL_LABEL[skill]}. تمام.`; }
        }
        return { skill, attempts: value.total, right: value.right, total: value.total, percent, verdict, note, href: SKILL_HREF[skill] };
    }).sort((left, right) => (left.percent ?? 999) - (right.percent ?? 999));
}

/* ------------------------------------------------------------------- store */

export type ExamState = { schema: 1; attempts: Attempt[] };

const KEY = 'read-english.exams.v1';
const DRAFT_KEY = 'read-english.exams.draft.v1';
const LIMIT = 60;

let cache: ExamState | null = null;
const listeners = new Set<() => void>();

function blank(): ExamState {
    return { schema: 1, attempts: [] };
}

function cleanAttempt(value: unknown): Attempt | null {
    if (!value || typeof value !== 'object') return null;
    const raw = value as Partial<Attempt>;
    if (typeof raw.id !== 'string' || !Array.isArray(raw.questionIds) || !Array.isArray(raw.answers)) return null;
    if (!Number.isFinite(Number(raw.startedAt))) return null;
    return {
        id: raw.id,
        kind: raw.kind === 'placement' || raw.kind === 'practice' || raw.kind === 'timed' || raw.kind === 'skill' ? raw.kind : 'practice',
        title: typeof raw.title === 'string' ? raw.title : 'اختبار',
        startedAt: Number(raw.startedAt),
        finishedAt: Number.isFinite(Number(raw.finishedAt)) ? Number(raw.finishedAt) : undefined,
        limitMs: Number.isFinite(Number(raw.limitMs)) ? Number(raw.limitMs) : undefined,
        questionIds: raw.questionIds.filter((id): id is string => typeof id === 'string'),
        answers: raw.answers.filter((a) => a && typeof a.questionId === 'string').map((a) => ({
            questionId: a.questionId,
            value: typeof a.value === 'string' ? a.value : null,
            at: Number(a.at) || Date.now(),
            flagged: a.flagged === true,
        })),
        submitted: raw.submitted === true,
    };
}

export function readExams(): ExamState {
    if (cache) return cache;
    const state = blank();
    try {
        const raw = window.localStorage.getItem(KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        const list = Array.isArray((parsed as ExamState)?.attempts) ? (parsed as ExamState).attempts : [];
        state.attempts = list.map(cleanAttempt).filter((item): item is Attempt => Boolean(item)).slice(-LIMIT);
    } catch {
        /* corrupted store: start clean rather than crash the page */
    }
    cache = state;
    return state;
}

function persist(state: ExamState): void {
    cache = state;
    try { window.localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage blocked */ }
    listeners.forEach((listener) => listener());
}

export function onExamsChange(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** Saves a submitted attempt. The same id is never stored twice. */
export function saveAttempt(attempt: Attempt): boolean {
    const state = readExams();
    if (state.attempts.some((item) => item.id === attempt.id)) return false;
    persist({ ...state, attempts: [...state.attempts, attempt].slice(-LIMIT) });
    return true;
}

export function submittedAttempts(state: ExamState = readExams()): Attempt[] {
    return state.attempts.filter((item) => item.submitted);
}

export function attemptById(id: string, state: ExamState = readExams()): Attempt | undefined {
    return state.attempts.find((item) => item.id === id);
}

export function dropAttempt(id: string): void {
    const state = readExams();
    persist({ ...state, attempts: state.attempts.filter((item) => item.id !== id) });
}

/* draft: an interrupted exam comes back where it was left */

export type Draft = { attempt: Attempt; index: number; flagged: string[] };

export function saveDraft(draft: Draft): void {
    try { window.localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* storage blocked */ }
}

export function readDraft(): Draft | null {
    try {
        const raw = window.localStorage.getItem(DRAFT_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Draft;
        const attempt = cleanAttempt(parsed?.attempt);
        if (!attempt) return null;
        return { attempt, index: Number(parsed.index) || 0, flagged: Array.isArray(parsed.flagged) ? parsed.flagged : [] };
    } catch {
        return null;
    }
}

export function clearDraft(): void {
    try { window.localStorage.removeItem(DRAFT_KEY); } catch { /* storage blocked */ }
}

/** A stable id for one attempt: the start time plus a random tail. */
export function newAttemptId(): string {
    return `ex${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
