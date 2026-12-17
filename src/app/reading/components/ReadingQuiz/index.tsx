'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, LoaderCircle, MessageCircleQuestion, X } from 'lucide-react';
import TargetText from '@/components/TargetText';
import { Button } from '@/components/ui/button';
import {
  loadQuizDraft,
  ReadingChallengeError,
  saveQuizDraft,
  startReadingQuiz,
  submitReadingQuiz,
  type ReadingChallenge,
} from '@/lib/reading-challenge';
import { useActiveLanguage } from '@/utils/hooks';

type Busy = 'idle' | 'writing' | 'grading';

export default function ReadingQuiz({
  challenge,
  onChange,
}: {
  challenge: ReadingChallenge;
  onChange: (challenge: ReadingChallenge) => void;
}) {
  const pack = useActiveLanguage();
  const quiz = challenge.quiz;
  const [busy, setBusy] = useState<Busy>('idle');
  const [error, setError] = useState<string | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<string[]>([]);
  const questionCount = quiz?.questions.length ?? 0;
  const graded = quiz?.results != null;

  useEffect(() => {
    if (questionCount > 0 && !graded) {
      setAnswers(loadQuizDraft(pack.code, challenge.day, questionCount));
    }
  }, [pack.code, challenge.day, questionCount, graded]);

  const run = async (kind: Busy, request: () => ReturnType<typeof startReadingQuiz>) => {
    setBusy(kind);
    setError(null);
    try {
      const today = await request();
      if (today.challenge) onChange(today.challenge);
      setArchiveError(today.archiveError ?? null);
      return true;
    } catch (err) {
      setError(err instanceof ReadingChallengeError ? err.message : String(err));
      return false;
    } finally {
      setBusy('idle');
    }
  };

  const updateAnswer = (index: number, value: string) => {
    const next = answers.map((a, i) => (i === index ? value : a));
    setAnswers(next);
    saveQuizDraft(pack.code, challenge.day, next);
  };

  const submit = async () => {
    if (await run('grading', () => submitReadingQuiz(answers))) {
      saveQuizDraft(pack.code, challenge.day, null);
    }
  };

  return (
    <section className="space-y-3 border-t border-border pt-4" data-testid="reading-quiz">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <MessageCircleQuestion size={16} className="text-primary" />
        Check your understanding
      </h3>

      {busy === 'writing' ? (
        <Pending testId="reading-quiz-writing">Writing questions about the text…</Pending>
      ) : !quiz ? (
        <>
          <p className="text-sm text-muted-foreground">
            Read the text first. Then answer a few questions about it, in {pack.name} or in English.
          </p>
          <Button
            variant="secondary"
            className="w-full"
            onClick={() => run('writing', startReadingQuiz)}
            data-testid="reading-quiz-start"
          >
            {error ? 'Try again' : 'Answer questions'}
          </Button>
        </>
      ) : quiz.results ? (
        <>
          <p className="text-sm font-medium text-foreground" data-testid="reading-quiz-score">
            {quiz.score} of {quiz.questions.length} correct
          </p>
          <ol className="space-y-3">
            {quiz.questions.map((question, i) => {
              const result = quiz.results![i];
              return (
                <li
                  key={i}
                  className="space-y-1 rounded-xl bg-muted/50 p-3 text-sm"
                  data-testid="reading-quiz-result"
                  data-correct={result.correct}
                >
                  <TargetText as="p" className="font-medium text-foreground">
                    {`${i + 1}. ${question}`}
                  </TargetText>
                  <p className="flex items-start gap-1.5">
                    {result.correct ? (
                      <Check
                        size={16}
                        className="mt-0.5 shrink-0 text-green-600"
                        aria-label="Correct"
                      />
                    ) : (
                      <X
                        size={16}
                        className="mt-0.5 shrink-0 text-destructive"
                        aria-label="Incorrect"
                      />
                    )}
                    <bdi
                      dir="auto"
                      className={result.response ? '' : 'text-muted-foreground italic'}
                    >
                      {result.response || 'No answer'}
                    </bdi>
                  </p>
                  {result.feedback && <p className="text-muted-foreground">{result.feedback}</p>}
                  <TargetText as="p" className="text-muted-foreground" testId="reading-quiz-answer">
                    {`→ ${result.answer}`}
                  </TargetText>
                </li>
              );
            })}
          </ol>
          {quiz.lessonId ? (
            <p className="text-xs text-muted-foreground">
              Saved in your library, in the Daily Reading collection.{' '}
              <Link
                href={`/read/${quiz.lessonId}`}
                className="text-primary hover:underline"
                data-testid="reading-quiz-lesson"
              >
                Open the questions
              </Link>
            </p>
          ) : (
            archiveError && (
              <p className="text-xs text-destructive" data-testid="reading-quiz-archive-error">
                {archiveError}
              </p>
            )
          )}
        </>
      ) : busy === 'grading' ? (
        <Pending testId="reading-quiz-grading">Checking your answers…</Pending>
      ) : (
        <>
          <ol className="space-y-3">
            {quiz.questions.map((question, i) => (
              <li key={i} className="space-y-1.5">
                <label htmlFor={`reading-quiz-${i}`} className="block text-sm text-foreground">
                  <TargetText testId="reading-quiz-question">{`${i + 1}. ${question}`}</TargetText>
                </label>
                <textarea
                  id={`reading-quiz-${i}`}
                  value={answers[i] ?? ''}
                  onChange={(e) => updateAnswer(i, e.target.value)}
                  rows={2}
                  dir="auto"
                  maxLength={1000}
                  data-testid="reading-quiz-input"
                  className="w-full resize-y rounded-md border border-input bg-transparent px-2.5 py-1.5 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
                />
              </li>
            ))}
          </ol>
          <Button
            className="w-full"
            onClick={submit}
            disabled={answers.every((a) => a.trim() === '')}
            data-testid="reading-quiz-submit"
          >
            Check answers
          </Button>
        </>
      )}

      {error && (
        <p className="text-sm text-destructive" data-testid="reading-quiz-error">
          {error}
        </p>
      )}
    </section>
  );
}

function Pending({ children, testId }: { children: string; testId: string }) {
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid={testId}>
      <LoaderCircle className="h-4 w-4 animate-spin text-primary" />
      {children}
    </div>
  );
}
