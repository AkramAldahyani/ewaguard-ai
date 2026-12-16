import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { Button, Select } from '../../components/ui/index.jsx';
import { Modal } from '../../components/ui/Dialog.jsx';
import { MonthPicker } from '../../components/ui/MonthPicker.jsx';
import { label, topics } from '../training/training-model.js';
import { aiDraftRequest, monthlyError } from './monthly-model.js';

const AI_DRAFT_TOPICS = topics.filter((topic) => topic !== 'OTHER');
const MAX_TOPICS = 3;

export function AiDraftDialog({ open, onClose, onCreated, api }) {
  const [period, setPeriod] = useState('');
  const [selected, setSelected] = useState([]);
  const [questionCount, setQuestionCount] = useState(5);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const toggle = (topic) =>
    setSelected((current) =>
      current.includes(topic)
        ? current.filter((item) => item !== topic)
        : current.length < MAX_TOPICS
          ? [...current, topic]
          : current,
    );
  const ready = /^\d{4}-\d\d$/.test(period) && selected.length > 0 && !busy;
  async function generate() {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      const response = await api.aiDraft(aiDraftRequest({ period, selected, questionCount }));
      onCreated(response.monthlyQuiz);
    } catch (failure) {
      setError(monthlyError(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open={open}
      onClose={busy ? () => {} : onClose}
      title="Draft a monthly quiz with AI"
      description="The AI prepares a draft only. You review and edit every question before approving and publishing it."
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready} onClick={generate}>
            <Sparkles className="size-4" aria-hidden="true" />
            {busy ? 'Drafting…' : 'Create AI draft'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <MonthPicker
          className="w-full"
          label="Quiz month"
          inlineLabel={false}
          clearable={false}
          emptyLabel="Select a month"
          min={new Date().toISOString().slice(0, 7)}
          value={period}
          onChange={setPeriod}
          disabled={busy}
        />
        <fieldset>
          <legend className="text-sm font-semibold text-slate-700">Topics (up to {MAX_TOPICS})</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {AI_DRAFT_TOPICS.map((topic) => (
              <label
                key={topic}
                className="flex cursor-pointer items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700 hover:border-brand-300"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(topic)}
                  disabled={busy || (!selected.includes(topic) && selected.length >= MAX_TOPICS)}
                  onChange={() => toggle(topic)}
                  className="size-4 accent-brand-600"
                />
                {label(topic)}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="block text-sm font-semibold text-slate-700">
          Number of questions
          <Select
            className="mt-2"
            value={String(questionCount)}
            disabled={busy}
            onChange={(event) => setQuestionCount(Number(event.target.value))}
          >
            {[3, 4, 5, 6, 7, 8, 9, 10].map((count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
          </Select>
        </label>
        <p className="rounded-xl bg-slate-50 p-3 text-sm leading-6 text-slate-600">
          Only the month, the selected topics and the question count are sent to the AI provider. No employee, incident
          or company data is included.
        </p>
        {error && (
          <p role="alert" className="rounded-xl border border-danger-200 bg-danger-50 p-4 text-sm text-danger-800">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
