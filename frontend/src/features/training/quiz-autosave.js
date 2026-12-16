import { useCallback, useEffect, useRef, useState } from 'react';

// Shared resume support for course and monthly quiz attempts. Selections are saved to the open attempt on the
// server (never graded there) so an employee can leave the page and continue later, on any device.

const SAVE_DELAY_MS = 800;
const RETRY_DELAY_MS = 5000;
// The attempt is closed, submitted or no longer ours: retrying cannot succeed.
const FINAL_STATUSES = [400, 401, 403, 404, 409];

export const answerList = (questions, answers) =>
  questions.filter((q) => answers[q.id]).map((q) => ({ questionId: q.id, selectedOptionId: answers[q.id] }));

export const answerMap = (saved = []) => Object.fromEntries(saved.map((a) => [a.questionId, a.selectedOptionId]));

// Where to reopen a resumed attempt: the first unanswered question, or the review screen once all are answered.
export function resumePoint(questions, answers) {
  const index = questions.findIndex((q) => !answers[q.id]);
  return index === -1
    ? { mode: 'review', position: Math.max(0, questions.length - 1) }
    : { mode: 'taking', position: index };
}

export function resumeNotice(saved, total) {
  return saved > 0
    ? `Welcome back. ${saved} of ${total} saved ${saved === 1 ? 'answer was' : 'answers were'} restored, so you can continue where you left off.`
    : 'Attempt open. Your answers are saved as you go, so you can leave and continue later.';
}

// Saves the newest selections unless they are already stored. Module-level so the retry can call it again.
async function saveLatest(context, { keepalive = false } = {}) {
  const { latest, savedKey, timer, setStatus } = context;
  clearTimeout(timer.current);
  timer.current = null;
  const { attemptId: id, questions: list, answers: chosen, save: persist } = latest.current;
  if (!id || !list.length) return;
  const body = answerList(list, chosen);
  const key = `${id}:${JSON.stringify(body)}`;
  if (key === savedKey.current) return;
  if (!keepalive) setStatus('saving');
  try {
    await persist(id, body, { keepalive });
    savedKey.current = key;
    if (!keepalive) setStatus('saved');
  } catch (failure) {
    if (keepalive) return;
    if (FINAL_STATUSES.includes(failure?.status)) return setStatus('stopped');
    setStatus('error');
    timer.current = setTimeout(() => void saveLatest(context), RETRY_DELAY_MS);
  }
}

/**
 * Debounced autosave for one open attempt.
 * save(attemptId, answers, { keepalive }) must persist the selections; it is also flushed when the
 * component unmounts or the tab is hidden/closed, so leaving the page does not lose the latest choice.
 */
export function useQuizAutosave({ attemptId, questions, answers, save }) {
  const [status, setStatus] = useState('idle');
  const latest = useRef({ attemptId, questions, answers, save });
  const savedKey = useRef(null);
  const timer = useRef(null);
  useEffect(() => {
    latest.current = { attemptId, questions, answers, save };
  });
  const flush = useCallback((options) => saveLatest({ latest, savedKey, timer, setStatus }, options), []);
  // Marks the given selections as already stored (after a resume) and stops any pending save.
  const reset = useCallback((id, list = [], chosen = {}) => {
    clearTimeout(timer.current);
    timer.current = null;
    savedKey.current = id ? `${id}:${JSON.stringify(answerList(list, chosen))}` : null;
    setStatus('idle');
  }, []);
  useEffect(() => {
    if (!attemptId || !questions.length) {
      clearTimeout(timer.current);
      timer.current = null;
      return;
    }
    if (`${attemptId}:${JSON.stringify(answerList(questions, answers))}` === savedKey.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_DELAY_MS);
  }, [attemptId, questions, answers, flush]);
  useEffect(() => {
    const leave = () => {
      if (timer.current) void flush({ keepalive: true });
    };
    const hidden = () => {
      if (document.visibilityState === 'hidden') leave();
    };
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', hidden);
      leave();
    };
  }, [flush]);
  // Stops a pending save without marking anything as stored (used just before submission).
  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = null;
  }, []);
  return { status, flush, reset, cancel };
}

export const autosaveText = {
  saving: 'Saving…',
  saved: 'Answers saved',
  error: 'Could not save yet. Your answers are kept here and saving will be retried.',
  stopped: 'Answers could not be saved. Refresh the assessment to check this attempt.',
};
