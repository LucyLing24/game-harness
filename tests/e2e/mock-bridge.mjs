import { createServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';

// Deterministic in-process replacement for apps/bridge. Playwright
// starts this so the web app talks to a fixed backend without hitting
// OpenClaw / the Judge daemon.
//
// Reacts to plan.send by emitting a hard-coded plan graph, then walks
// through each step: running → judging → done (or blocked, when the
// user's text contains the word "review").

const PORT = Number(process.env.PORT ?? 7173);

// Bumped on reset / new plan submission so in-flight runPlan loops can
// tell whether they're stale and should stop mutating state.
let runId = 0;

const state = {
  agents: [{ id: 'plan', station: 'plan', status: 'idle' }],
  stations: [{ id: 'plan', label: 'PLAN', x: 0, y: 0 }],
  edges: [],
  tasks: [],
  chats: {},
  evaluations: [],
  steps: [],
  planTitle: '',
};

const clients = new Set();

function broadcast(event) {
  const str = JSON.stringify(event);
  for (const c of clients) if (c.readyState === WebSocket.OPEN) c.send(str);
}

function snapshot() {
  return {
    type: 'snapshot',
    state: JSON.parse(JSON.stringify(state)),
  };
}

function pushChat(agentId, role, text) {
  const at = Date.now();
  const arr = state.chats[agentId] || (state.chats[agentId] = []);
  arr.push({ role, text, at });
  broadcast({ type: 'chat.message', agentId, sessionId: 'main', role, text, at });
}

function upsertStep(step) {
  const idx = state.steps.findIndex((s) => s.id === step.id);
  if (idx === -1) state.steps.push(step);
  else state.steps[idx] = step;
  broadcast({ type: 'step.updated', step });
}

function upsertEval(ev) {
  const idx = state.evaluations.findIndex((x) => x.id === ev.id);
  if (idx === -1) state.evaluations.push(ev);
  else state.evaluations[idx] = ev;
  broadcast({ type: 'evaluation.updated', evaluation: ev });
}

function replacePlan(title, rawSteps) {
  const now = Date.now();
  state.planTitle = title;
  state.steps = rawSteps.map((r, i) => ({
    ...r,
    dependsOn: r.dependsOn ?? [],
    status: 'pending',
    createdAt: now + i,
    updatedAt: now + i,
    attempt: 0,
  }));
  // Ensure agents/stations exist for every owner.
  const owners = new Set(state.steps.map((s) => s.owner));
  for (const o of owners) {
    if (!state.agents.find((a) => a.id === o))
      state.agents.push({ id: o, station: o, status: 'idle' });
    if (!state.stations.find((s) => s.id === o))
      state.stations.push({ id: o, label: o.toUpperCase(), x: 0, y: 0 });
  }
  broadcast({ type: 'plan.updated', title, steps: state.steps });
}

async function driveStep(step, blockedByText, myRun) {
  const alive = () => myRun === runId;
  if (!alive()) return { blocked: false };
  upsertStep({
    ...step,
    status: 'running',
    startedAt: Date.now(),
    attempt: 1,
    bubbleText: `working on ${step.title}`,
    bubbleUpdatedAt: Date.now(),
  });
  await new Promise((r) => setTimeout(r, 120));
  if (!alive()) return { blocked: false };
  pushChat(step.owner, 'agent', `finished ${step.title}`);
  upsertStep({
    ...state.steps.find((s) => s.id === step.id),
    status: 'judging',
    bubbleText: 'judge is reviewing…',
  });
  await new Promise((r) => setTimeout(r, 120));
  if (!alive()) return { blocked: false };

  const wantsReview = blockedByText.toLowerCase().includes('review');
  const evId = `ev-${randomUUID()}`;
  const requestedAt = Date.now();
  if (wantsReview && step.owner === 'scout') {
    upsertEval({
      id: evId,
      agentId: step.owner,
      taskId: step.id,
      taskTitle: step.title,
      requestedAt,
      completedAt: Date.now(),
      outcome: 'succeeded',
      verdict: 'REVIEW',
      nextAction: 'HUMAN_REVIEW',
      confidence: 0.4,
      progressScore: 0.4,
      reasonCode: 'EVIDENCE_CONFLICT',
      instruction: 'pause',
      advancePlan: false,
      requiresHumanReview: true,
      evidence: ['mock: conflict'],
      attempt: 1,
      reviewDecision: 'pending',
    });
    upsertStep({
      ...state.steps.find((s) => s.id === step.id),
      status: 'blocked',
      evaluationId: evId,
      bubbleText: 'REVIEW · needs your call',
    });
    return { blocked: true, stepId: step.id };
  }
  upsertEval({
    id: evId,
    agentId: step.owner,
    taskId: step.id,
    taskTitle: step.title,
    requestedAt,
    completedAt: Date.now(),
    outcome: 'succeeded',
    verdict: 'PASS',
    nextAction: 'CONTINUE',
    confidence: 0.9,
    progressScore: 1,
    reasonCode: 'NONE',
    instruction: 'advance',
    advancePlan: true,
    requiresHumanReview: false,
    evidence: ['mock pass'],
    attempt: 1,
  });
  upsertStep({
    ...state.steps.find((s) => s.id === step.id),
    status: 'done',
    completedAt: Date.now(),
    evaluationId: evId,
    bubbleText: 'PASS · 90%',
  });
  return { blocked: false };
}

async function runPlan(text) {
  const myRun = ++runId;
  // A denser DAG so the honeycomb layout is visible (design 1). Two
  // parallel scout branches feed a writer, plus a critic sibling row.
  replacePlan('Mock plan', [
    { id: 's1', title: 'Recon A', owner: 'scout' },
    { id: 's2', title: 'Recon B', owner: 'scout' },
    { id: 's3', title: 'Draft', owner: 'writer', dependsOn: ['s1', 's2'] },
    { id: 's4', title: 'Critique', owner: 'critic', dependsOn: ['s3'] },
    { id: 's5', title: 'Polish', owner: 'writer', dependsOn: ['s4'] },
  ]);
  // Walk steps in dep order.
  for (const s of state.steps) {
    if (myRun !== runId) return; // reset happened; abort this walker
    // Wait for parents to be done.
    while (
      s.dependsOn.some(
        (d) => state.steps.find((x) => x.id === d)?.status !== 'done',
      )
    ) {
      if (myRun !== runId) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    const outcome = await driveStep(s, text, myRun);
    if (outcome.blocked) return; // scheduler pauses until user resolves
  }
}

const server = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, mock: true }));
    return;
  }
  if ((req.url === '/reset' || req.url === '/api/reset') && req.method === 'POST') {
    // Wipe state so a smoke test starts from a clean canvas regardless
    // of what earlier tests in the same Playwright run did. Bumping
    // runId also aborts any in-flight runPlan/driveStep walker so its
    // delayed upserts can't repopulate what we just cleared.
    runId++;
    state.agents = [{ id: 'plan', station: 'plan', status: 'idle' }];
    state.stations = [{ id: 'plan', label: 'PLAN', x: 0, y: 0 }];
    state.edges = [];
    state.tasks = [];
    state.chats = {};
    state.evaluations = [];
    state.steps = [];
    state.planTitle = '';
    broadcast(snapshot());
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (req.url === '/api/emit' && req.method === 'POST') {
    // Test hook: forward any ServerEvent-shaped body straight to
    // connected web clients. Playwright uses this to exercise system
    // banners, toasts, and other wire events the mock's canned flow
    // wouldn't otherwise emit.
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body);
        broadcast(parsed);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(400);
        res.end(String(err));
      }
    });
    return;
  }
  if (req.url === '/api/inject-bad' && req.method === 'POST') {
    // Sends an unknown-type frame so we can verify the web-side type
    // guard rejects it AND surfaces a toast.
    const str = JSON.stringify({ type: 'evil.injection', payload: 'x' });
    for (const c of clients) if (c.readyState === WebSocket.OPEN) c.send(str);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  res.writeHead(404);
  res.end();
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  clients.add(ws);
  ws.send(JSON.stringify(snapshot()));

  ws.on('message', (raw) => {
    let cmd;
    try {
      cmd = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (cmd.type === 'plan.send' && typeof cmd.text === 'string') {
      pushChat('plan', 'user', cmd.text);
      // Fire and forget — the plan walker awaits itself.
      runPlan(cmd.text).catch(() => undefined);
    } else if (cmd.type === 'step.review.decide') {
      const step = state.steps.find((s) => s.id === cmd.stepId);
      if (!step) return;
      if (step.evaluationId) {
        const ev = state.evaluations.find((e) => e.id === step.evaluationId);
        if (ev) upsertEval({ ...ev, reviewDecision: cmd.decision });
      }
      if (cmd.decision === 'approved') {
        upsertStep({
          ...step,
          status: 'done',
          completedAt: Date.now(),
          bubbleText: 'approved by you',
        });
        // Resume the plan from the next runnable step.
        (async () => {
          const myRun = runId;
          for (const s of state.steps.filter((x) => x.status !== 'done')) {
            if (myRun !== runId) return;
            while (
              s.dependsOn.some(
                (d) => state.steps.find((x) => x.id === d)?.status !== 'done',
              )
            ) {
              if (myRun !== runId) return;
              await new Promise((r) => setTimeout(r, 50));
            }
            const o = await driveStep(s, '', myRun);
            if (o.blocked) return;
          }
        })();
      } else {
        upsertStep({
          ...step,
          status: 'pending',
          bubbleText: 'rejected — will retry',
        });
      }
    } else if (cmd.type === 'agent.reply') {
      pushChat(cmd.agentId, 'user', cmd.text);
      // Fake a follow-up so the ChatPanel has round-trip evidence.
      setTimeout(
        () => pushChat(cmd.agentId, 'agent', `noted: ${cmd.text}`),
        80,
      );
    }
  });

  ws.on('close', () => clients.delete(ws));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[mock-bridge] :${PORT}`);
});

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
