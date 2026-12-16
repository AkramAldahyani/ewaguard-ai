import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createDatabaseClient } from '../src/config/database.js';
import { parseConfig, databaseUrl } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { authCookie, issueAccessToken } from '../src/auth/auth-token.js';
import { ChatError } from '../src/ai/chat-policy.js';
import { QUIZ_DRAFT_FORMAT, QUIZ_DRAFT_INSTRUCTIONS } from '../src/training/monthly-quiz-ai-draft.js';

const pricing = { inputMicrosPerToken: 0.125, outputMicrosPerToken: 0.5, reasoning: 'low', version: 'test-pricing' };
const multiple = (topic, n) => ({
  text: `Synthetic question ${n} about a suspicious request?`,
  type: 'MULTIPLE_CHOICE',
  topic,
  explanation: 'Verify through an approved channel and report it.',
  options: [
    { text: 'Report it to IT/Security', isCorrect: true },
    { text: 'Reply with the requested details', isCorrect: false },
    { text: 'Forward it to colleagues', isCorrect: false },
    { text: 'Ignore all future email', isCorrect: false },
  ],
});
const trueFalse = (topic, n) => ({
  text: `Synthetic statement ${n}: an MFA code may be shared with a caller from IT.`,
  type: 'TRUE_FALSE',
  topic,
  explanation: 'IT never asks for an MFA code.',
  options: [
    { text: 'True', isCorrect: false },
    { text: 'False', isCorrect: true },
  ],
});
const reply = (draft, model = 'gpt-6-luna') => ({
  status: 'completed',
  model,
  usage: { input_tokens: 900, output_tokens: 1200 },
  output: [
    { type: 'reasoning' },
    {
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: JSON.stringify(draft) }],
    },
  ],
});

test('AI-drafted monthly quiz stays a draft until an administrator reviews and approves it', async (t) => {
  const url = new URL(databaseUrl());
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  assert.equal(url.pathname, '/ewaguard_ai');
  // Pin Date to an otherwise unused month so real monthly quizzes are never touched.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2094, 2, 10, 12) });
  const db = createDatabaseClient(),
    users = [];
  const calls = [];
  let nextResponse = null,
    verifyError = null;
  const provider = {
    model: 'gpt-6-luna',
    async verify() {
      if (verifyError) throw verifyError;
      return pricing;
    },
    async respond(input, options) {
      calls.push({ input, options });
      return nextResponse;
    },
  };
  const config = parseConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'synthetic-monthly-ai-draft-secret-at-least-32-characters',
    FRONTEND_URL: 'http://127.0.0.1:5173',
  });
  const server = createApp(config, { database: db, monthlyQuizzes: { provider } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    try {
      const monthly = await db.monthlyQuiz.findMany({
        where: { quiz: { createdById: { in: users } } },
        select: { id: true, quizId: true },
      });
      const quizIds = monthly.map((row) => row.quizId);
      await db.$transaction(
        async (tx) => {
          for (const [table, trigger] of [
            ['quiz_options', 'option_history'],
            ['quiz_questions', 'question_history'],
          ])
            await tx.$executeRawUnsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
          await tx.auditLog.deleteMany({ where: { actorId: { in: users } } });
          await tx.aiUsage.deleteMany({ where: { userId: { in: users } } });
          await tx.quizOption.deleteMany({ where: { question: { quizId: { in: quizIds } } } });
          await tx.quizQuestion.deleteMany({ where: { quizId: { in: quizIds } } });
          await tx.monthlyQuiz.deleteMany({ where: { id: { in: monthly.map((row) => row.id) } } });
          await tx.quiz.deleteMany({ where: { id: { in: quizIds } } });
          await tx.user.deleteMany({ where: { id: { in: users } } });
          for (const [table, trigger] of [
            ['quiz_questions', 'question_history'],
            ['quiz_options', 'option_history'],
          ])
            await tx.$executeRawUnsafe(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
        },
        { timeout: 20000 },
      );
    } finally {
      await db.$disconnect();
    }
  });
  async function user(role = 'EMPLOYEE') {
    const row = await db.user.create({
      data: {
        firstName: 'Synthetic',
        lastName: 'Drafter',
        email: `${randomUUID()}@example.invalid`,
        status: 'ACTIVE',
        passwordHash: 'synthetic-not-a-login-hash',
        role: { connect: { name: role } },
        ...(role === 'IT_SECURITY_ADMIN'
          ? { mfaEnabledAt: new Date(), mfaSecretEncrypted: 'synthetic', mfaLastCounter: 0n }
          : {}),
      },
    });
    users.push(row.id);
    return row;
  }
  // The drafting endpoint allows five requests per administrator per ten minutes, so sub-tests use separate admins.
  const admin = await user('IT_SECURITY_ADMIN'),
    checker = await user('IT_SECURITY_ADMIN'),
    reviewer = await user('IT_SECURITY_ADMIN'),
    outage = await user('IT_SECURITY_ADMIN'),
    employee = await user();
  async function request(path, { actor = admin, body } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Origin: config.frontendUrl,
        Cookie: `${authCookie(config).name}=${issueAccessToken(actor.id, config, actor.mfaEnabledAt)}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  }
  const draftPath = '/api/admin/monthly-quizzes/ai-drafts';
  const ask = (period, changes = {}) => ({
    period,
    topics: ['PHISHING', 'MFA'],
    questionCount: 3,
    opensAt: `${period}-01T00:00:00.000Z`,
    closesAt: `${period}-28T00:00:00.000Z`,
    ...changes,
  });
  const goodDraft = {
    title: 'Synthetic AI month',
    questions: [multiple('PHISHING', 1), multiple('MFA', 2), trueFalse('MFA', 3)],
  };

  await t.test('employees cannot request AI drafts', async () => {
    const result = await request(draftPath, { actor: employee, body: ask('2094-03') });
    assert.equal(result.status, 403);
    assert.equal(calls.length, 0);
  });

  await t.test('invalid requests are rejected before any provider call', async () => {
    for (const body of [
      ask('2094-03', { topics: ['OTHER'] }),
      ask('2094-03', { topics: [] }),
      ask('2094-03', { questionCount: 40 }),
      ask('2094-03', { closesAt: '2094-05-01T00:00:00.000Z' }),
      { ...ask('2094-03'), role: 'IT_SECURITY_ADMIN' },
    ])
      assert.equal((await request(draftPath, { actor: checker, body })).status, 400, JSON.stringify(body));
    assert.equal(calls.length, 0);
    const limited = await request(draftPath, { actor: checker, body: ask('2094-03', { topics: ['OTHER'] }) });
    assert.equal(limited.status, 429);
    assert.equal(limited.data.error.code, 'AI_DRAFT_RATE_LIMIT');
  });

  let created;
  await t.test('a valid draft is stored as DRAFT with AI origin and only topic data is sent', async () => {
    nextResponse = reply(goodDraft);
    const result = await request(draftPath, { body: ask('2094-03') });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    created = result.data.monthlyQuiz;
    assert.equal(created.status, 'DRAFT');
    assert.equal(created.origin, 'AI_DRAFT');
    assert.equal(created.publishedAt, null);
    assert.equal(created.quiz.questions.length, 3);
    assert.equal(calls.length, 1);
    const sent = JSON.stringify(calls[0].input);
    assert.ok(sent.includes('PHISHING') && sent.includes('2094-03'));
    for (const value of [admin.email, admin.id, employee.email, 'Synthetic', 'Drafter'])
      assert.ok(!sent.includes(value), `provider input must not contain ${value}`);
    assert.equal(calls[0].options.instructions, QUIZ_DRAFT_INSTRUCTIONS);
    assert.equal(calls[0].options.answerFormat, QUIZ_DRAFT_FORMAT);
    const audit = await db.auditLog.findFirst({ where: { actorId: admin.id, resourceId: created.id } });
    assert.equal(audit.action, 'MONTHLY_QUIZ_AI_DRAFTED');
    const usage = await db.aiUsage.findFirst({ where: { userId: admin.id }, orderBy: { createdAt: 'desc' } });
    assert.equal(usage.status, 'COMPLETED');
    assert.equal(usage.toolMetadata.purpose, 'MONTHLY_QUIZ_DRAFT');
    assert.equal(usage.chargedMicros, Math.ceil(900 * 0.125 + 1200 * 0.5));
  });

  await t.test('employees cannot see an unapproved AI draft', async () => {
    const list = await request('/api/monthly-quizzes', { actor: employee });
    assert.equal(list.status, 200);
    assert.ok(!list.data.items.some((item) => item.id === created.id));
    assert.equal((await request(`/api/monthly-quizzes/${created.id}`, { actor: employee })).status, 404);
  });

  await t.test('approval requires an explicit review confirmation and never publishes', async () => {
    const path = `/api/admin/monthly-quizzes/${created.id}/approve`;
    const unconfirmed = await request(path, { body: { expectedUpdatedAt: created.quiz.updatedAt } });
    assert.equal(unconfirmed.status, 400);
    assert.equal(unconfirmed.data.error.code, 'AI_DRAFT_REVIEW_REQUIRED');
    const refused = await request(path, {
      body: { expectedUpdatedAt: created.quiz.updatedAt, reviewedAiDraft: false },
    });
    assert.equal(refused.data.error.code, 'AI_DRAFT_REVIEW_REQUIRED');
    const approved = await request(path, {
      body: { expectedUpdatedAt: created.quiz.updatedAt, reviewedAiDraft: true },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.monthlyQuiz.status, 'APPROVED');
    assert.equal(approved.data.monthlyQuiz.publishedAt, null);
    const audit = await db.auditLog.findFirst({ where: { resourceId: created.id, action: 'MONTHLY_QUIZ_APPROVE' } });
    assert.equal(audit.metadata.origin, 'AI_DRAFT');
  });

  await t.test('a month that already has a quiz is refused without a provider call', async () => {
    const before = calls.length;
    const result = await request(draftPath, { body: ask('2094-03') });
    assert.equal(result.status, 409);
    assert.equal(calls.length, before);
  });

  await t.test('unusable model output is rejected and nothing is stored', async () => {
    const wrong = structuredClone(goodDraft);
    wrong.questions[0].options[1].isCorrect = true;
    for (const draft of [
      wrong,
      { ...goodDraft, questions: goodDraft.questions.slice(0, 2) },
      { ...goodDraft, questions: [multiple('MALWARE', 1), ...goodDraft.questions.slice(1)] },
      { ...goodDraft, title: '<script>x</script>' },
    ]) {
      nextResponse = reply(draft);
      const result = await request(draftPath, { actor: reviewer, body: ask('2094-04') });
      assert.equal(result.status, 502, JSON.stringify(result.data));
      assert.equal(result.data.error.code, 'AI_DRAFT_INVALID');
    }
    assert.equal(await db.monthlyQuiz.count({ where: { period: new Date('2094-04-01T00:00:00.000Z') } }), 0);
  });

  await t.test('provider outages and unverifiable usage fail closed', async () => {
    verifyError = new ChatError(503, 'AI_PRICING_UNAVAILABLE', 'AI pricing requires review before chat can be used.');
    const priced = await request(draftPath, { actor: outage, body: ask('2094-05') });
    assert.equal(priced.status, 503);
    assert.equal(priced.data.error.code, 'AI_PRICING_UNAVAILABLE');
    verifyError = null;
    nextResponse = reply(goodDraft, 'another-model');
    const unverified = await request(draftPath, { actor: outage, body: ask('2094-05') });
    assert.equal(unverified.status, 503);
    assert.equal(unverified.data.error.code, 'AI_USAGE_REVIEW_REQUIRED');
    assert.equal(await db.monthlyQuiz.count({ where: { period: new Date('2094-05-01T00:00:00.000Z') } }), 0);
  });
});
