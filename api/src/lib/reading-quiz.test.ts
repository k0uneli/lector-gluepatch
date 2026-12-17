import '../test-guard';
import { describe, expect, test } from 'bun:test';
import { getLanguageConfig } from './languages';
import type { LLMProvider } from './llm';
import {
  buildQuizGradingPrompt,
  formatQuizLesson,
  gradeReadingQuiz,
  quizQuestionCount,
  writeReadingQuiz,
} from './reading-quiz';

const ru = getLanguageConfig('ru');
const TEXT = 'Кот видит дом.\n\nБольшой кот и дом.';

function fakeProvider(...replies: unknown[]): LLMProvider & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    name: 'fake',
    prompts,
    async complete(options) {
      prompts.push(options.messages.map((m) => m.content).join('\n'));
      return JSON.stringify(replies[Math.min(prompts.length - 1, replies.length - 1)]);
    },
  } as LLMProvider & { prompts: string[] };
}

const QUESTIONS = [
  { question: 'Что видит кот?', answer: 'Дом.' },
  { question: 'Какой кот?', answer: 'Большой.' },
  { question: 'Где кот?', answer: 'У дома.' },
];

describe('quizQuestionCount', () => {
  test.each([
    [0, 3],
    [100, 3],
    [200, 3],
    [250, 4],
    [400, 5],
    [600, 5],
  ])('%p words get %p questions', (words, count) => {
    expect(quizQuestionCount(words)).toBe(count);
  });
});

describe('writeReadingQuiz', () => {
  test('asks for the counted questions about the text', async () => {
    const provider = fakeProvider({ questions: QUESTIONS });
    const questions = await writeReadingQuiz(provider, {
      pack: ru,
      title: 'Кот',
      text: TEXT,
      wordCount: 250,
    });
    expect(questions).toEqual(QUESTIONS);
    expect(provider.prompts[0]).toContain('Write 4 questions in Russian');
    expect(provider.prompts[0]).toContain(TEXT);
  });

  test('drops malformed items and caps the list at five', async () => {
    const provider = fakeProvider({
      questions: [
        { question: 'Q1?', answer: 'A1' },
        { question: '', answer: 'A' },
        { question: 'Q?' },
        'junk',
        ...Array.from({ length: 6 }, (_, i) => ({ question: `Q${i + 2}?`, answer: `A${i + 2}` })),
      ],
    });
    const questions = await writeReadingQuiz(provider, {
      pack: ru,
      title: 'T',
      text: TEXT,
      wordCount: 600,
    });
    expect(questions?.map((q) => q.question)).toEqual(['Q1?', 'Q2?', 'Q3?', 'Q4?', 'Q5?']);
  });

  test('returns null when the reply has no usable question', async () => {
    const provider = fakeProvider({ questions: [] });
    expect(
      await writeReadingQuiz(provider, { pack: ru, title: 'T', text: TEXT, wordCount: 100 }),
    ).toBeNull();
  });
});

describe('gradeReadingQuiz', () => {
  test('grades the answered questions in one call and fails blank ones locally', async () => {
    const provider = fakeProvider({
      results: [
        { correct: true, feedback: 'Right.' },
        { correct: false, feedback: 'The cat is near the house.' },
      ],
    });
    const results = await gradeReadingQuiz(provider, {
      pack: ru,
      text: TEXT,
      questions: QUESTIONS,
      responses: [' дом ', '', 'in the house'],
    });
    expect(results).toEqual([
      { response: 'дом', correct: true, feedback: 'Right.' },
      { response: '', correct: false, feedback: 'No answer given.' },
      { response: 'in the house', correct: false, feedback: 'The cat is near the house.' },
    ]);
    expect(provider.prompts).toHaveLength(1);
    expect(provider.prompts[0]).toContain('1. Question: Что видит кот?');
    expect(provider.prompts[0]).toContain('2. Question: Где кот?');
    expect(provider.prompts[0]).not.toContain('Какой кот?');
  });

  test('all blank answers make no provider call', async () => {
    const results = await gradeReadingQuiz(null, {
      pack: ru,
      text: TEXT,
      questions: QUESTIONS,
      responses: ['', ' ', ''],
    });
    expect(results.every((r) => !r.correct && r.feedback === 'No answer given.')).toBe(true);
  });

  test('a short reply marks the missing results incorrect', async () => {
    const provider = fakeProvider({ results: [{ correct: true, feedback: 'Yes.' }] });
    const results = await gradeReadingQuiz(provider, {
      pack: ru,
      text: TEXT,
      questions: QUESTIONS,
      responses: ['дом', 'большой', 'у дома'],
    });
    expect(results.map((r) => r.correct)).toEqual([true, false, false]);
  });

  test('the prompt accepts answers in English', () => {
    const prompt = buildQuizGradingPrompt({
      languageName: 'Russian',
      text: TEXT,
      items: [{ ...QUESTIONS[0], response: 'the house' }],
    });
    expect(prompt).toContain('in Russian or in English');
    expect(prompt).toContain("Student's answer: the house");
  });
});

describe('formatQuizLesson', () => {
  test('lists score, questions, marked answers and model answers', () => {
    const text = formatQuizLesson(QUESTIONS.slice(0, 2), [
      { response: 'дом', correct: true, feedback: 'Right.' },
      { response: '', correct: false, feedback: 'No answer given.' },
    ]);
    expect(text).toBe(
      '1/2\n\n1. Что видит кот?\n\n✓ дом\n\n→ Дом.\n\n2. Какой кот?\n\n✗\n\n→ Большой.',
    );
    expect(text).not.toContain('Right.');
  });
});
