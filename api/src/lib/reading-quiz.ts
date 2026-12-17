import { normalizeText, type LanguageConfig } from './languages';
import { completeJson, type LLMProvider } from './llm';

export const QUIZ_MIN_QUESTIONS = 3;
export const QUIZ_MAX_QUESTIONS = 5;
export const QUIZ_MAX_ANSWER_CHARS = 1000;

export interface QuizQuestion {
  question: string;
  /** The model answer, in the text's language. Hidden from the client until graded. */
  answer: string;
}

export interface QuizResult {
  response: string;
  correct: boolean;
  /** One short English sentence. */
  feedback: string;
}

/** 3 questions for 100 words, one more per 150 words, at most 5. */
export function quizQuestionCount(wordCount: number): number {
  const count = QUIZ_MIN_QUESTIONS + Math.floor(Math.max(0, wordCount - 100) / 150);
  return Math.min(QUIZ_MAX_QUESTIONS, count);
}

export function buildQuizPrompt(opts: {
  languageName: string;
  title: string;
  text: string;
  count: number;
}): string {
  return `You write reading comprehension questions for an English speaker learning ${opts.languageName}.

Write ${opts.count} questions in ${opts.languageName} about the text below. Use simple words, preferably words from the text. Each question must have one clear answer that the text states or clearly implies. Cover the whole text, from start to end, and ask about events, people, reasons and details, not about grammar or single words.

For each question, give a short model answer in ${opts.languageName}: one sentence or less.

Title: ${opts.title}

Text:
${opts.text}

Respond with ONLY a JSON object in this exact format (no markdown, no code blocks):
{"questions": [{"question": "...", "answer": "..."}]}`;
}

export async function writeReadingQuiz(
  provider: LLMProvider,
  opts: { pack: LanguageConfig; title: string; text: string; wordCount: number },
): Promise<QuizQuestion[] | null> {
  const count = quizQuestionCount(opts.wordCount);
  const result = await completeJson<{ questions?: unknown }>(provider, {
    messages: [
      {
        role: 'user',
        content: buildQuizPrompt({
          languageName: opts.pack.name,
          title: opts.title,
          text: opts.text,
          count,
        }),
      },
    ],
    maxTokens: 2048,
  });
  const questions = (Array.isArray(result.questions) ? result.questions : [])
    .flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const { question, answer } = item as Record<string, unknown>;
      if (typeof question !== 'string' || typeof answer !== 'string') return [];
      const q = normalizeText(question).trim();
      const a = normalizeText(answer).trim();
      return q && a ? [{ question: q, answer: a }] : [];
    })
    .slice(0, QUIZ_MAX_QUESTIONS);
  return questions.length > 0 ? questions : null;
}

export function buildQuizGradingPrompt(opts: {
  languageName: string;
  text: string;
  items: ReadonlyArray<QuizQuestion & { response: string }>;
}): string {
  const items = opts.items
    .map(
      (item, i) =>
        `${i + 1}. Question: ${item.question}\n   Model answer: ${item.answer}\n   Student's answer: ${item.response}`,
    )
    .join('\n');
  return `You check the answers of an English speaker learning ${opts.languageName} to reading comprehension questions about the text below.

Judge only whether each answer shows the student understood the text. The student may answer in ${opts.languageName} or in English. Accept any wording that matches the meaning of the model answer or is otherwise supported by the text. Ignore spelling, grammar and punctuation. An answer that is vague, incomplete in an important way, or contradicts the text is incorrect.

For each answer, write "feedback": one short English sentence. When the answer is incorrect, say what the text says instead.

Text:
${opts.text}

Answers:
${items}

Respond with ONLY a JSON object in this exact format (no markdown, no code blocks), with one result per answer, in order:
{"results": [{"correct": true, "feedback": "..."}]}`;
}

const NO_ANSWER_FEEDBACK = 'No answer given.';

/** Grades every answer. Blank answers are incorrect and never reach the provider, which may be null when all are blank. */
export async function gradeReadingQuiz(
  provider: LLMProvider | null,
  opts: {
    pack: LanguageConfig;
    text: string;
    questions: readonly QuizQuestion[];
    responses: readonly string[];
  },
): Promise<QuizResult[]> {
  const answered = opts.questions
    .map((q, index) => ({ ...q, index, response: opts.responses[index]?.trim() ?? '' }))
    .filter((item) => item.response !== '');
  const graded = new Map<number, { correct: boolean; feedback: string }>();
  if (answered.length > 0) {
    if (!provider) throw new Error('gradeReadingQuiz needs a provider for non-blank answers');
    const result = await completeJson<{ results?: unknown }>(provider, {
      messages: [
        {
          role: 'user',
          content: buildQuizGradingPrompt({
            languageName: opts.pack.name,
            text: opts.text,
            items: answered,
          }),
        },
      ],
      maxTokens: 1024,
    });
    const results = Array.isArray(result.results) ? result.results : [];
    answered.forEach((item, i) => {
      const r = results[i] as Record<string, unknown> | undefined;
      graded.set(item.index, {
        correct: r?.correct === true,
        feedback: typeof r?.feedback === 'string' ? r.feedback.trim() : '',
      });
    });
  }
  return opts.questions.map((_, index) => {
    const response = opts.responses[index]?.trim() ?? '';
    return {
      response,
      ...(graded.get(index) ?? { correct: false, feedback: NO_ANSWER_FEEDBACK }),
    };
  });
}

/** Holds no English labels: the reader treats the whole lesson as target-language text. */
export function formatQuizLesson(
  questions: readonly QuizQuestion[],
  results: readonly QuizResult[],
): string {
  const score = results.filter((r) => r.correct).length;
  const blocks = questions.map((q, i) => {
    const r = results[i];
    const mark = r?.correct ? '✓' : '✗';
    const response = r?.response ? `${mark} ${r.response}` : mark;
    return `${i + 1}. ${q.question}\n\n${response}\n\n→ ${q.answer}`;
  });
  return [`${score}/${questions.length}`, ...blocks].join('\n\n');
}
