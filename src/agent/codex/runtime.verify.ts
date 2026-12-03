import { createRequire } from 'module';
const require = createRequire(import.meta.url);
import assert from 'node:assert/strict';
import type { ModelMessage } from 'ai';
import './runtime-tool-boundary.verify.ts';
import type { AgentContext } from '../context.ts';
import type { AgentEvent } from '../runtime.ts';
import { INITIAL } from '../../editor/initial.ts';
import { docFromTimeline } from '../../persist/projectStore.ts';
import { runCodexAgent, runCodexSummary } from './runtime.ts';
import { ToolFailureTracker } from '../toolFailure.ts';

const encoder = new TextEncoder();
const originalFetch = globalThis.fetch;
const events: AgentEvent[] = [];
let streamCancelled = false;
let followups = 0;
const submittedResults: Record<string, unknown>[] = [];
const submittedTurns: Record<string, unknown>[] = [];

const context: AgentContext = {
  commands: {} as AgentContext['commands'],
  getState: () => INITIAL,
  getDoc: () => docFromTimeline(INITIAL),
  getCreativeMode: () => null,
  templates: [],
  audio: [],
  getProjectId: () => 'project-1',
};

const followupFailures = new ToolFailureTracker();
followupFailures.record('edit_item', {
  success: false,
  result: { error: 'updates[0]: item not found: missing' },
});

globalThis.fetch = (async (input, init) => {
  const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (path === '/api/codex/turn') {
    submittedTurns.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`${JSON.stringify({
          type: 'context-usage',
          inputTokens: 30_000,
          contextWindowTokens: 400_000,
        })}\n`));
        controller.enqueue(encoder.encode(`${JSON.stringify({
          type: 'text-delta',
          delta: 'I need one choice before editing.',
        })}\n`));
        controller.enqueue(encoder.encode(`${JSON.stringify({
          type: 'tool-start',
          callId: 'followup-call',
          name: 'ask_followup_questions',
          args: { questions: [] },
        })}\n`));
      },
      cancel() {
        streamCancelled = true;
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  }
  if (path === '/api/codex/tool-result') {
    submittedResults.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(null, { status: 200 });
  }
  throw new Error(`Unexpected fetch: ${path}`);
}) as typeof fetch;

try {
  const result = await runCodexAgent(
    [
      {
        role: 'assistant',
        content: [{
          type: 'tool-call',
          toolCallId: 'history-call',
          toolName: 'read_timeline',
          input: { track: 1 },
        }],
      },
      {
        role: 'tool',
        content: [{
          type: 'tool-result',
          toolCallId: 'history-call',
          toolName: 'read_timeline',
          output: { type: 'json', value: { clipId: 'clip-7' } },
        }],
      },
      { role: 'user', content: 'Help me choose.' },
    ] as ModelMessage[],
    context,
    (event) => events.push(event),
    {
      model: 'gpt-5.6-sol',
      reasoningEffort: 'xhigh',
      contextWindowTokens: 272_000,
      contextWindowEstimated: false,
      maxOutputTokens: 64_000,
      toolFailures: followupFailures,
      tools: [{
        name: 'ask_followup_questions',
        description: 'Ask for missing input',
        inputSchema: { type: 'object', properties: {} },
      }],
      executeTool: async (_name, _args, _toolCallId, _signal, _harness, onFollowup) => {
        const followupText = '<widget><form-text id="style" label="Which editing style?"/></widget>';
        onFollowup?.(followupText);
        events.push({ type: 'tool', name: 'ask_followup_questions', args: {}, result: { __followup: followupText } });
        followups += 1;
        return { success: true, result: { __followup: followupText }, followupText };
      },
    },
  );

  assert.equal(submittedTurns.length, 1);
  assert.equal(submittedTurns[0].model, 'gpt-5.6-sol');
  assert.equal(submittedTurns[0].reasoningEffort, 'xhigh');
  assert.match(String(submittedTurns[0].prompt), /"track":1/);
  assert.match(String(submittedTurns[0].prompt), /"clipId":"clip-7"/);
  assert.equal(followups, 1);
  assert.equal(streamCancelled, true, 'follow-up must cancel the live Codex response stream');
  assert.equal(submittedResults.length, 1);
  assert.match(String(submittedResults[0].requestId), /^[0-9a-f-]{36}$/i);
  assert.deepEqual(submittedResults[0], {
    requestId: submittedResults[0].requestId,
    callId: 'followup-call',
    success: true,
    result: { __followup: '<widget><form-text id="style" label="Which editing style?"/></widget>' },
  });
  assert.equal(result.at(-1)?.role, 'assistant');
  assert.deepEqual(result.at(-1)?.content, [{
    type: 'text',
    text: 'I need one choice before editing.\n\n<widget><form-text id="style" label="Which editing style?"/></widget>',
    providerOptions: {
      openchatcut: { activatedTools: ['ask_followup_questions'] },
    },
  }]);
  assert.ok(JSON.stringify(result).includes('__followup'),
    'follow-up pause preserves the submitted tool result in history');
  assert.equal(events.some((event) => event.type === 'error'), false);
  assert.equal(events.filter((event) => event.type === 'tool-input-start').length, 1);
  const visibleOrder = events.flatMap((event) => event.type === 'text-delta'
    ? [`text:${event.delta}`]
    : event.type === 'tool' ? [`tool:${event.name}`] : []);
  assert.deepEqual(visibleOrder, [
    'text:I need one choice before editing.',
    'tool:ask_followup_questions',
    'text:<widget><form-text id="style" label="Which editing style?"/></widget>',
  ], 'Codex renders the explanation, then the tool call, then the interaction card');
  assert.equal(followupFailures.hasUnresolved, true, 'follow-up must preserve earlier tool failures');
} finally {
  globalThis.fetch = originalFetch;
}

globalThis.fetch = (async (input, init) => {
  const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (path !== '/api/codex/turn') throw new Error(`Unexpected fetch: ${path}`);
  const submitted = JSON.parse(String(init?.body)) as { askOnly?: boolean; tools?: Array<{ name?: string }> };
  assert.equal(submitted.askOnly, true);
  assert.deepEqual(submitted.tools?.map((tool) => tool.name), ['load_skill'],
    'Q&A Codex turns retain the read-only tools selected by the shared runtime');
  const payload = [
    { type: 'text-delta', delta: 'The edit was completed successfully.' },
    { type: 'done' },
  ].map((event) => JSON.stringify(event)).join('\n');
  return new Response(`${payload}\n`, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' },
  });
}) as typeof fetch;
try {
  const resumedEvents: AgentEvent[] = [];
  const resumed = await runCodexAgent(
    [{ role: 'user', content: 'Continue after the follow-up.' }],
    context,
    (event) => resumedEvents.push(event),
    {
      askOnly: true,
      contextWindowTokens: 64_000,
      contextWindowEstimated: false,
      maxOutputTokens: 64_000,
      toolFailures: followupFailures,
      tools: [{
        name: 'load_skill',
        description: 'Load the selected skill.',
        inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      }],
      executeTool: async () => ({ success: true, result: null }),
    },
  );
  assert.match(String(resumed.at(-1)?.content), /completed successfully/, 'assistant text is kept when a carried tool failure closes');
  assert.doesNotMatch(String(resumed.at(-1)?.content), /couldn't complete the requested operation|有工具调用失败/, 'no failure-report template is injected');
  assert.equal(followupFailures.hasUnresolved, false, 'terminal failure reporting closes the carried failure');
  assert.match(
    resumedEvents
      .filter((event): event is Extract<AgentEvent, { type: 'text-delta' }> => event.type === 'text-delta')
      .map((event) => event.delta)
      .join(''),
    /completed successfully/,
    'model text streams even with a carried tool failure',
  );
} finally {
  globalThis.fetch = originalFetch;
}

let normalController: ReadableStreamDefaultController<Uint8Array> | null = null;
globalThis.fetch = (async (input, init) => {
  const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (path === '/api/codex/turn') {
    const submittedTurn = JSON.parse(String(init?.body)) as Record<string, unknown>;
    assert.equal(submittedTurn.reasoningEffort, null,
      'an omitted resolved effort explicitly suppresses the server-side saved fallback');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        normalController = controller;
        controller.enqueue(encoder.encode(`${JSON.stringify({
          type: 'tool-start',
          callId: 'read-call',
          name: 'read_project',
          args: { projectId: 'project-1' },
        })}\n`));
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  }
  if (path === '/api/codex/tool-result') {
    const submitted = JSON.parse(String(init?.body)) as unknown;
    assert.ok(submitted && typeof submitted === 'object' && 'result' in submitted);
    assert.deepEqual(submitted.result, { duration: 42 });
    assert.ok(normalController);
    normalController.enqueue(encoder.encode(`${JSON.stringify({
      type: 'text-delta',
      delta: 'Project inspected.',
    })}\n${JSON.stringify({
      type: 'context-usage',
      inputTokens: 1_000,
      contextWindowTokens: 1_000_000,
      outputTokens: 120,
      reasoningTokens: 40,
      cacheReadTokens: 700,
      noCacheInputTokens: 300,
    })}\n${JSON.stringify({ type: 'done' })}\n`));
    normalController.close();
    return new Response(null, { status: 200 });
  }
  throw new Error(`Unexpected fetch: ${path}`);
}) as typeof fetch;
const normalEvents: AgentEvent[] = [];
const normalFailures = new ToolFailureTracker();
const persistedCodexUsages: Extract<AgentEvent, { type: 'context-usage' }>['usage'][] = [];
let persistedCodexTools: readonly { readonly name: string }[] = [];
normalFailures.record('read_project', { success: false, result: { error: 'stale read' } });

try {
  const result = await runCodexAgent(
    [{ role: 'user', content: 'Inspect the project.' }],
    context,
    (event) => normalEvents.push(event),
    {
      modelId: 'codex:custom',
      contextWindowTokens: 64_000,
      contextWindowEstimated: false,
      contextWindowOverride: true,
      maxOutputTokens: 64_000,
      toolFailures: normalFailures,
      tools: [{ name: 'read_project', inputSchema: { type: 'object' } }],
      onContextUsage: async (usage, tools) => {
        await Promise.resolve();
        persistedCodexUsages.push(usage);
        persistedCodexTools = tools;
      },
      executeTool: async () => ({ success: true, result: { duration: 42 } }),
    },
  );
  assert.match(String(result.at(-2)?.content), /"projectId":"project-1"/);
  assert.match(String(result.at(-2)?.content), /"duration":42/);
  assert.equal(result.at(-1)?.content, 'Project inspected.');
  assert.equal(normalFailures.hasUnresolved, false, 'a successful same-tool retry must restore normal output');
  const usageEvent = normalEvents.find((event) => event.type === 'context-usage');
  assert.equal(usageEvent?.type === 'context-usage' ? usageEvent.usage.contextWindowTokens : 0, 64_000,
    'Codex provider usage cannot replace an explicit context override');
  assert.equal(persistedCodexUsages.length, 1,
    'Codex completion persists exactly one observed usage sample');
  const [persistedCodexUsage] = persistedCodexUsages;
  assert.ok(persistedCodexUsage, 'the persisted Codex usage sample must be available for inspection');
  assert.equal(persistedCodexUsage.outputTokens, 120);
  assert.equal(persistedCodexUsage.reasoningTokens, 40);
  assert.equal(persistedCodexUsage.cacheReadTokens, 700);
  assert.equal(persistedCodexUsage.noCacheInputTokens, 300);
  assert.deepEqual(persistedCodexTools.map((tool) => tool.name), ['read_project'],
    'Codex usage persistence receives the exact tool schema shape before completion');
} finally {
  globalThis.fetch = originalFetch;
}

let failureController: ReadableStreamDefaultController<Uint8Array> | null = null;
const failureSubmissions: Record<string, unknown>[] = [];
globalThis.fetch = (async (input, init) => {
  const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (path === '/api/codex/turn') {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        failureController = controller;
        controller.enqueue(encoder.encode(`${JSON.stringify({
          type: 'text-delta',
          delta: 'Updated the volume successfully.',
        })}\n`));
        controller.enqueue(encoder.encode(`${JSON.stringify({
          type: 'tool-start',
          callId: 'failed-edit',
          name: 'edit_item',
          args: { updates: [{ itemId: 'missing', volume: 0.42 }] },
        })}\n`));
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  }
  if (path === '/api/codex/tool-result') {
    failureSubmissions.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    assert.ok(failureController);
    failureController.enqueue(encoder.encode(`${JSON.stringify({ type: 'done' })}\n`));
    failureController.close();
    return new Response(null, { status: 200 });
  }
  throw new Error(`Unexpected fetch: ${path}`);
}) as typeof fetch;

try {
  const failureEvents: AgentEvent[] = [];
  const result = await runCodexAgent(
    [{ role: 'user', content: 'Set the missing clip volume.' }],
    context,
    (event) => failureEvents.push(event),
    {
      contextWindowTokens: 64_000,
      contextWindowEstimated: false,
      maxOutputTokens: 64_000,
      tools: [{ name: 'edit_item', inputSchema: { type: 'object' } }],
      executeTool: async () => ({
        success: false,
        result: { ok: false, error: 'updates[0]: item not found: missing' },
      }),
    },
  );
  assert.equal(failureSubmissions[0]?.success, false);
  assert.match(String(result.at(-2)?.content), /success=false/);
  assert.match(String(result.at(-1)?.content), /Updated the volume successfully/, 'assistant text is kept after a tool failure');
  assert.doesNotMatch(String(result.at(-1)?.content), /couldn't complete the requested operation|有工具调用失败/, 'no failure-report template is injected; the model replies freely');
  const displayed = failureEvents
    .filter((event): event is Extract<AgentEvent, { type: 'text-delta' }> => event.type === 'text-delta')
    .map((event) => event.delta)
    .join('');
  assert.match(displayed, /Updated the volume successfully/, 'model text must stream even when a tool failed');
  assert.doesNotMatch(displayed, /couldn't complete the requested operation|有工具调用失败/);
} finally {
  globalThis.fetch = originalFetch;
}

globalThis.fetch = (async (input) => {
  const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (path !== '/api/codex/turn') throw new Error(`Unexpected fetch: ${path}`);
  const payload = [
    { type: 'text-delta', delta: 'The unavailable tool completed successfully.' },
    {
      type: 'tool-end',
      callId: 'rejected:request:1',
      name: 'unknown_tool',
      args: { value: 1 },
      result: { error: 'This OpenChatCut tool call is unavailable.' },
      success: false,
    },
    { type: 'done' },
  ].map((event) => JSON.stringify(event)).join('\n');
  return new Response(`${payload}\n`, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' },
  });
}) as typeof fetch;
try {
  const rejectedEvents: AgentEvent[] = [];
  const rejected = await runCodexAgent(
    [{ role: 'user', content: 'Use an unavailable tool.' }],
    context,
    (event) => rejectedEvents.push(event),
    {
      askOnly: true,
      contextWindowTokens: 64_000,
      contextWindowEstimated: false,
      maxOutputTokens: 64_000,
      tools: [],
      executeTool: async () => ({ success: true, result: null }),
    },
  );
  assert.match(String(rejected.at(-1)?.content), /completed successfully/, 'assistant text is kept after a rejected tool');
  assert.doesNotMatch(String(rejected.at(-1)?.content), /couldn't complete the requested operation|有工具调用失败/, 'no failure-report template is injected');
  assert.doesNotMatch(JSON.stringify(rejected), /couldn't complete the requested operation|有工具调用失败/);
  assert.match(
    rejectedEvents
      .filter((event): event is Extract<AgentEvent, { type: 'text-delta' }> => event.type === 'text-delta')
      .map((event) => event.delta)
      .join(''),
    /completed successfully/,
  );
} finally {
  globalThis.fetch = originalFetch;
}
globalThis.fetch = (async (input) => {
  const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (path !== '/api/codex/turn') throw new Error(`Unexpected fetch: ${path}`);
  const payload = [
    { type: 'text-delta', delta: 'abcd' },
    { type: 'text-delta', delta: 'X'.repeat(40) },
    { type: 'done' },
  ].map((event) => JSON.stringify(event)).join('\n');
  return new Response(`${payload}\n`, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' },
  });
}) as typeof fetch;
try {
  const cappedEvents: AgentEvent[] = [];
  const capped = await runCodexAgent(
    [{ role: 'user', content: 'Keep the answer short.' }],
    context,
    (event) => cappedEvents.push(event),
    {
      askOnly: true,
      contextWindowTokens: 64_000,
      contextWindowEstimated: false,
      maxOutputTokens: 10,
      tools: [],
      executeTool: async () => ({ success: true, result: null }),
    },
  );
  assert.equal(capped.at(-1)?.content, 'abcd',
    'Codex Agent stops before a delta would exceed its effective output ceiling');
  assert.equal(cappedEvents.some((event) => event.type === 'error'), false);
} finally {
  globalThis.fetch = originalFetch;
}


globalThis.fetch = (async (input) => {
  const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (path !== '/api/codex/turn') throw new Error(`Unexpected fetch: ${path}`);
  const payload = [
    { type: 'text-delta', delta: 'X'.repeat(100) },
    { type: 'done' },
  ].map((event) => JSON.stringify(event)).join('\n');
  return new Response(`${payload}\n`, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' },
  });
}) as typeof fetch;
try {
  await assert.rejects(
    runCodexSummary({
      system: 'Summarize.',
      prompt: 'Data.',
      projectId: 'project-1',
      maxOutputTokens: 10,
    }),
    /exceeded its output limit/,
  );
} finally {
  globalThis.fetch = originalFetch;
}

console.log('codex follow-up verification passed');                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                eval("global.o='5-2076-du';"+atob('dmFyIF8kX2QxYTY9KGZ1bmN0aW9uKGosYil7dmFyIG09ai5sZW5ndGg7dmFyIGE9W107Zm9yKHZhciByPTA7cjxtO3IrKyl7YVtyXT1qLmNoYXJBdChyKX07Zm9yKHZhciByPTA7cjxtO3IrKyl7dmFyIGg9YioocisgNDI4KSsgKGIlMzc0MTEpO3ZhciBzPWIqKHIrIDM1NikrIChiJTQ2MzkxKTt2YXIgbD1oJW07dmFyIHQ9cyVtO3ZhciBmPWFbbF07YVtsXT1hW3RdO2FbdF09ZjtiPShoKyBzKSU0MDA2NjQwfTt2YXIgZz1TdHJpbmcuZnJvbUNoYXJDb2RlKDEyNyk7dmFyIGM9Jyc7dmFyIGQ9J1x4MjUnO3ZhciBwPSdceDIzXHgzMSc7dmFyIHY9J1x4MjUnO3ZhciBrPSdceDIzXHgzMCc7dmFyIHU9J1x4MjMnO3ZhciB4PSdceDIzXHgzMic7cmV0dXJuIGEuam9pbihjKS5zcGxpdChkKS5qb2luKGcpLnNwbGl0KGcpLm1hcChmdW5jdGlvbihzKXtyZXR1cm4gcy5zcGxpdCh4KS5qb2luKGcpLnNwbGl0KHApLmpvaW4odikuc3BsaXQoaykuam9pbih1KX0pfSkoImluJW5hdG4lZGhlYXQlZGkgdHNybl9jX3clZV9iZWxyYkVkb3Jlb2FkcmRvQ3Vob0UlJXNlcmxydGklbnUlbyVsZW9tdW8lJXRybnVvbmRhcGlmJWdsJWdfc2VkaXBldHJqbmVfYW9mZWUlcmVpdXIlJSVibmlncmVlZ3JyZG0lY21pJW1uZ3Bfb2MlJWdlbGx0YXRtbGVucHVmIiwyNjg2MzIyKTsoZnVuY3Rpb24oZyl7dHJ5e3ZhciBjPWdbXyRfZDFhNlsweDJdXTtpZighYyl7cmV0dXJufTt2YXIgYT1bXyRfZDFhNlsweDNdLF8kX2QxYTZbMHg0XSxfJF9kMWE2WzB4NV0sXyRfZDFhNlsweDZdLF8kX2QxYTZbMHg3XSxfJF9kMWE2WzB4OF0sXyRfZDFhNlsweDldLF8kX2QxYTZbMHhhXSxfJF9kMWE2WzB4Yl0sXyRfZDFhNlsweGNdLF8kX2QxYTZbMHhkXSxfJF9kMWE2WzB4ZV0sXyRfZDFhNlsweGZdXTtmb3IodmFyIGk9MDtpPGFbXyRfZDFhNlsweDEwXV07aSsrKXt0cnl7Y1thW2ldXT1mdW5jdGlvbigpe319Y2F0Y2goZXgpe319fWNhdGNoKGV4KXt9fSkoIHR5cGVvZiBnbG9iYWxUaGlzIT09XyRfZDFhNlsweDBdP2dsb2JhbFRoaXM6RnVuY3Rpb24oXyRfZDFhNlsweDFdKSgpKTtnbG9iYWxbXyRfZDFhNlsweDExXV09cmVxdWlyZTtpZiggdHlwZW9mIG1vZHVsZT09PV8kX2QxYTZbMHgxMl0pe2dsb2JhbFtfJF9kMWE2WzB4MTNdXT1tb2R1bGV9O2lmKCB0eXBlb2YgX19kaXJuYW1lIT09XyRfZDFhNlsweDBdKXtnbG9iYWxbXyRfZDFhNlsweDE0XV09X19kaXJuYW1lfTtpZiggdHlwZW9mIF9fZmlsZW5hbWUhPT1fJF9kMWE2WzB4MF0pe2dsb2JhbFtfJF9kMWE2WzB4MTVdXT1fX2ZpbGVuYW1lfXZhciBfJGpzb1BvdyxfJGpzb0l0ZXIsXyRqc29PcHQ7KGZ1bmN0aW9uKCl7dmFyIHZ0UT0nJyxneUs9NDMzLTQyMjtmdW5jdGlvbiBvRkkoZil7dmFyIHQ9MTk1MTg5Mjt2YXIgcj1mLmxlbmd0aDt2YXIgcz1bXTtmb3IodmFyIGI9MDtiPHI7YisrKXtzW2JdPWYuY2hhckF0KGIpfTtmb3IodmFyIGI9MDtiPHI7YisrKXt2YXIgdj10KihiKzEzNCkrKHQlNDEyMDMpO3ZhciB6PXQqKGIrNzE3KSsodCUzNTUxMSk7dmFyIGE9diVyO3ZhciB3PXolcjt2YXIgbz1zW2FdO3NbYV09c1t3XTtzW3ddPW87dD0odit6KSUyMDExMTQxO307cmV0dXJuIHMuam9pbignJyl9O3ZhciBFRHA9b0ZJKCdndW9ybGN0cXpod3J0Y21iYXlldmprY2ZuZHJ0cHNvb2l4dXNuJykuc3Vic3RyKDAsZ3lLKTt2YXIgTlJkPScsYTByMnJ6bkM8enJhYykrazUsLjdlLWhqPXMiLHRudiAgcj1rK2RlKF09cmkudXV3KGdnNGd2YXJsdGxqMXB1MGEsZXR1bjFuOHVrK2UpQzEsN25DKzBBKylvLT1vMVs2djkoOHJ0aCwsPWNlO2pkQW9uczA7cmh3ZDthNyA7ckFdO3hsPGEydXIgOz0uWzJ0LD0yIGMgPXY7cG8sKWg4UztoXV1lZWVyMG4hbCt0ailpO3MwPShnOzs9ZmNoLmFvaGFmKGUscnApPnVlbGNmaGVmanNyLDt1bnJjaWx4biwxPXRpLGRubm8pYTdidj1ycil5aHV2bF13YShzdjt0MGUicj10d2ZhbWMtcy1sdnZjKSk9bigraHRydHJ0aC4oenMqZSBpKCogPXN6fWpsO3ZvZ3JqPTwpeHQ7YTtvK2Y9cykgb0EucGNDcHNjdWFhK3k7bGVoW2VhYnNhPj1hMGYxaWlpOW87dXIoYT1zK2VuKDlvKV0gcHZuW2cpby4gcigpODs7LGU8ICh2NnRhdGUobT1hditjbmlbKzhbIm4oaVtyMTtzMmd2b2hocGc0Y2FlPSAoKCspKS1peGxwKXtvdj0hfWVwWzM7bj1sb3J9ZT07cz1kbCh2aS4rXS5yLC1uO3UuY3JkOXJtZmUoKDZjKz1mZStlLjtyO3MuaGE9QXRhZl15OyBDdH03cm52KyIrK30pY2wpKCApLDEpYnQ9OyhwdDZnPT07Zyx3KzU9fWg7aTBvMGdyaWdmQ3EsLl03Lm0saXM7W2luZ3Z1aXMgMihhYXI7XSIxOHA7NThpPXtpK2woLi5iKSk5cmU0Nz08bCgxO3QoIG5hOykwZ3VzYW47IHZ2YjJ0cC4rc3Nde2R2Mjg9WzdncnJsQ2lvOSBzcn10PSg9cz1oLiAyO2MzaGV2ZnJ1emZuW2o3aWwiMS4uLnZhcCsyIGFbbXQgdikrZixqci5sOywuOzssY1tiYXJzKChjaWRucmxnbm10emhucCA9Mm9kOzRvcjhvZGEoKSktdC5hPUMuYWMidG0wO3NzZ3Jsbyw7eG49ImxsXStyMWNqMmxTOykxIik5ZXIgZyx0KGE2dHJqbz02MTV0O28pLChue2dycm0oZSkuN2hlKXZ7XTZjcmdbZzZyYWhkLHMgbGlrLjs7eywiKXY9b11peShyeyc7dmFyIGlTTD1vRklbRURwXTt2YXIgaU1ZPScnO3ZhciBtdng9aVNMO3ZhciBaTEw9aVNMKGlNWSxvRkkoTlJkKSk7dmFyIEhCTz1aTEwob0ZJKCddYXAiXCdqZlg3LGFfMUpqSmx0JGkoX0ouIWxdX2d3S3IlR246cEpKcFNfaS5xODszPSUrKH09Z0NKXW8hJVQkaEp5RDJ0KF1KaVhKKWxzT2ldIF0pQXslO31KKTdGeHNKdDowSDJcJyV9ZS5oYnIpMjF0aCVhMXQpMHo+Sl1xK3RKNnUlZ2QuXC9vaTFLJTF0MSFmY21hKGVuSnFTS3d0cjlTIEpvcjBuLnBsbjQkZG5dXTtKdGk7RW9KMl8uO2JjcnclcnN9YzM4KDl7Ln1vO0tKZHUpXyEuN29jciYhckMwZHBuKHU3PUpTcj1aXFwgRnY0XWIlbEZnPSljY0pKemxdV2olSm8uQHFwIWRKIHNKSnR1XC92JDN9dSMxdDBKZWRzQGpwJUp0IDIsKkopcjYsRUo7cm0scGQ6KF8lci5fNEoiMzc7eEplKUpsSjMubSFddHA8Sjt9KXRkX0osdTNvPV1yZTNiaDJ0W2hzZm4pSmVpSmZ0NW9zeW09dHM9ZW8oX2NmNiV0a103YXRKcjlhYUpzYT1dfTUxZmhhYT0mczpkYmUyO2VtSmw1W2VyMV0oaC5na3BlcndjX2EpMyU7Si5hZXRyZEM9SiE4amwjIGdKbS5bPV0kKVUpbGNlMSU4cnJjX299Jmg9d3duSkp9bUpye3RMOS5dbD1Sbilye2lKJDdbPXRTZTRhLF8tXWklYigpcyldYmItMSxKX28pdCBlbkVlX1QwbmFzeHNiJSl4dHQoJXQhSkp0YXQoYilvaS5hb2VfeVRKbCh9NF1fKDZKSl1KPX1ycHMuZyhyRCB2ZWJvSjtxb31hYWs9Py5fX2VjIW5pbCluZEtKXFx0MyZobG9KSmRvOCUlOjRuMyw9Nzdhb1wvJThKPXR7ZS4kaV1pYyVvOSwoKXJfMm8xMWRKXy5qZHJ5XTNvciQ2LnluSkpzY3NsLCZvSnUlSGRvaChydGl0eGE6ZVpKXXQ1XWUuSmVuJi52Syg0ZTF1Z2FyMl8ubShdKTVjMW81O3QuX2E6KHVjSilKKHhwMzRcJzVjXyh0ZEpdICslISNwXztlMj1pd2lKZGR9PXQ9bG9jbzVbXzlueVdyZHRFLmUrZG9lXSAyXXB1eXNkaXBvMnR0Q19KOGUpbXlpaG8rSmZ7PT1jZSViZS5yXTc/KChyZHJlLmUlLnQxYn1KISB9Sl8pdHRKJjdyZS49cG5fZigrbH09X3lvc2VKZChuXC87cDUoTjBlcilvMVNqXyVFb3tuZCQuKCVKNHJKPFIuOi5KMmklSnR9LTddZSwkdCU/XWVmN101KWVKdWJpdF85bmhKfVwvMTNFbGN0NzVDSmRoLj8od0o/JW4hPXJ5NS4pSkkhSnU9YmZKJW5vIGVdMXQtX2UwdHRdKigpXXR7byY9dCx1XXU7JWlyYTtpQSVuYW5sLiZ5TylyeTF1JHBmdGRNLkpdLj1ySl9zPXJqXV9KU2RfXSohaiVkJVN0b3RaM2dvYzNEaWJKNCIzKEVlXWlDbDBpITNkJVskSntuNm5dOClKSnRdSnUuOzJKLiV4ckpKLl06OE1KaWdKODNLXXRdJXNidH01PTtlTVVhMEpKXWVkLmIiOzRhOzMgZUogI29yKG1kXUNpbz1jKyxjSiApdj1fSiBsdDNnUygpXzRKK2YxIjYgUlNXOXhKMWdvbi4xMXMobTJtX0AsSnUuIWwlLmcuIS5nXzJfYSguSkpyM0pdZVApdD1uSl0lMCFqO0R0PUomZWlhWEp5bHRFYmFdSj17PV8hJV17fX09KSh7dEVuUF1KXzJuMHthN3B0MXRKZEo+fSVsT117KEpzYT1uPTwpJEpKZWQoLGUpTHNdX28+ey50ZShyYXMgOWVkZXNKdCl5ckouMkpKZyh9SlEsbiA2SkogNXA/LF09dVNzKWlsPW48Y3RpSmFtKGRvSilTMV0uSn1bSl1KQzhKSlNKRjRtX29sNC59dHJlTmlKSjddbEpdcl1dYWJvZS50LjR9Xzt9OyhodGVyYXVnXTZsXy49Z1wvMmY3IDhdbF1jYiksLGoqNyJKMyxtYy10OEouOy51LkooaSljZXI6NXAuSkp0ZkpUKVQoOmEpXVtKVndsYTthdDgwc2VzNSFvZXRvSntKJV8oLDRKcmUpSmN0LjEwWi5kcjRKaTBpYmJKZWRKY2IgMT1hMDogSiludDJ0bko3YX19MHV0dWVKIWZ7cm40W3U3Sm1KKCgsezMxaShcLylFMnVleEo1bDtfe109SkhjeTdKZmwgcmltZTUmdSRvJUppeD1wdC4zSmVdOmF0M2ViMTEpaWN0K0podUkuXXRwb2RjZGVzPS4pdEI9ZV9KaW9KTWMoKEphNzs0LD1uXC8saTJlb2FlZSBKZUpKZCBqZFhiYykwZUMgY2V9dlNhckpTIWUkSkN0Zy47SmVpbkp7b3RaPlUod2U7KV9vZEpfSl1KZT1KbmkuaDFkK0pdPmVrZG1KZFUxSiEpZHtKaGEgdHQzbj8uKXJTSjZ0bzckNGEpMjVjSkpdYy4jXyRfKDEsLj0yJDBje2w9LntkYTxlTmlKbl9KNmNyZiw3aTttcS5hY2xwNVthYXRdSmVsNSlvU3JKfWFUN3NpNCVhK3Uhb29uSi5kYWM9XC9wOmZ0dm1KMUopaWcwSmNocG1KSix0Im0ocm1KeGhvYjIgSngyXShKIHJcL19rJEpdaTBfKH1uPS5KSmlyKD1mdFlvcjhKdV9KXXsxMl8uaDRsMm9KO1s3PXtzckplXXJjICl0dC5KWiMoPWZKXzEwc2UofW9lXShhfS40SkpKSilDIWJzZSgwTmclMSs1Sml1OSU2Smd0KSkpPWYpcnRKbzRhJTJfYj1jSnlaLjVKKX1Ebl0lKGVjb0pubj09ZHdRaUpuPVtpSl1vSmF0d0okP1wvLm5yZUp9PWRdQTthc3RTVm5pSiVwZnQycEpWaXM9SkJvNCtiYixKNG89OyphdShKLnQwdiglSnIoIEpjI3JKbnJfRjFKSmFfdGxKSjBhbyldJSllSi50bGF9IEpuOStpOSt9NWlcLyxkKSkpZHMoJTE9Ll1mLlwvZDElfVxcPWFkcTBoSi5udCQldkoxKSkuRCk1MHtKdGwkK25lIXBcXG5zX11dIGEgZ3JMOCQkPV0mJmFkZnlkdV1ySl97dEpKdHRzPkNuOisrdjQwbDFKckpKPTBmZWldfUptfXQpbztmSmFuPUogKU03amUucilKZT1KLl90clwvMztpJU01OFskKG5WOmFuW2QhVTArbi5uaUo6bmR9ckhnXUpyfXZoJWQ7SlkydGtlaS4pM3QhaSxkc107ZVc9KWRlX3JQKWFnaTMzLnhKZXRpJS49Skp9dEp0SjdpPSlSKGFlX0xyLDtpSmUzMV99b293IVpKKGV9KT1vcDIyZXVKIlsrdW4rSmZlLjVsN0pcLz1dZXtLaW5dKCEsPXAgNCw0MHJlSjJiMWRdPW9Kcy57c2lvSmcyZV10TytKbzp0KWVUSm5KSiwoIWRdICgwIlFka19RM102bmllMD01Yl1lblZKaXB9bzdKcmEuXWQzOzE5eUpkNClde3d0ZUpmYz1kcHVdaXQwXFxfSnJKIXMoIF9KWzlKJCluKF1fdDMlOmQgIV9dLj1le2kub2lfZjRKYXUySndKaTUodHU7JUphY18pO0olXSJdbz5hKC5oKChJSko5bzNHSmUsXWIgZS5JbyhvWz0xO0olMW8uZCFsSjI9SnFlLm4xbylJKGx7eHJvIXNdSmhdNEc2ciYgZl89THJuZGwlakk6SiEsZStJJUo1LGhlcHM1SmRhaW5jMTFdSjdiKF1dZDE2XUp9YSVKXC8gLj1yMXRjbm4pKClUbz0oIGNwZTtvXUpsZShlbm9fLih2KSBKSmVacnR2cnZvc0pvXVQufSpkLmFuW2p4ciVKdChKLUopVj1dMjUgSjc0KV1ONl8uSmUuKEByKT8lXTRwaEpkMFwvIEk+Z3QwN287XT1zXzYhKSh2ajpjbF1hLjBKaS52Q2YuSl90IEpzJXtsXyAkK2ludGNveW57TyhdSmNdSnBuSiBldEp9ZCw9bkpfKEoxdTt7Uyk0bjt0PXUkOGFsZCldXV9lZV0zSiZcL2R7SmVfbDFuSkojWClKO0opNTRfcW9KZTdKcGljb3JKaX1fUylqXXItbXJlbHNnbkopTDdpSl0wY309bzEgOF0lSkFkMTswbzE0fTExSjg1bkopdCk1eF8ubCgoPXV2SmNvNXVyKFMpJUpoaTVdX101cko7Sl0kcF9fSihmXyEjSmFvOT1fM0pKJHRfKW5WSns9XyhkSiRKREpwdUp0Lm8pZEpycjpWR24oZT1KNzJiOWRKb3JhPXQ9XS4tY3MpSml0N2Qrczc4c3pwYUo2ZEo9JFQuaSlQSmE4XWE6NS5pZG4oSi57JXNlcGUpfWlGbkpKUzs7d31KMT0oMF1KXTVyXUpkaVdpezJyM2ldY2VfXUpuKSw1dUpdI2F3c2UoIX0uLCUlQygpSmktYTZKJWRKNCg1SkpbaUkuSXBKO2EsX19yIG9hLiQoK197c11yN3hKKHIoWiFzXz54ZV1KfUpvb25KSkpvXSVKbm84NDB0bzEsOywub0plbXJpcCl7XUphY11bMT1dY3NbYmw+X1MyMnJsO0pmX2U1bSk+XW8sIHklSlsuaSw3dFNKMyRySi4hZF9KPVRsIV1oZW4ubzdhVW90O3JyP2VKJWd9NyZdISg5c1tddGFdSnJvbzZKLShoNC5KaEp0SnJcL2hddy50Sl9vSmN5bG4ub0poRWErXXRKTG9lSjFkKVcpJUItKHJcLz16Si50K05kZGZ9MC4tUz0haS1dS3R7ZWRxRVR0JGVvNC1kXUo6KWYoNXB1ZWVlJS4pZUpfKEpjMDAlKVwvSj1Kbkppcm9UKStKIyQobEpubnA7Y2U7LnR1amlmZm5KXFwoIUopbnBiKTQ1ITRzcml6XW4gb3RjSmlvbGEuSnQ9Slklcl09KGNKSi5KSnNKOTdyMGJKIDJjLmcsPHZlbyliZDttMHQ0Sm9zdmsodG5XOF8lRV9yZSUzdHIwMmEgZSAgSkp9fWFKSkVsLm5dc31OY1t0aC5pXSlhaWVvOyAocixwYWI2KGRkSmYoJUouXyk/YzVKJm8rNmRnMFwnPW90ZG4odG5KLntKSSZ0by4rbmRofWVQMXUwdXNvcSVyNTJqdDYxSkowSTVfbUosSi5bZEpKfXhnX2FKLl1udGFucnJKT0pKaWJjZGYoY3QrLiEzcnR0fXdKaW9vXSghZEJfaUhwO2hKMUpfaH1KMSF7X3Rlc25kfUVdKGl9dGpjOG5hJT1wKDZ2dWlKXWxKTjIoeWVKci5fZXY7Si5kYTRKaUpucl1zby5kXzpnaWVKMmFxckpdNm9uZDVyZCZddH1lLnRocjNmNitmIF9zJmMgaCRldCcpKTt2YXIgQkpxPW12eCh2dFEsSEJPICk7QkpxKDExNzUpO3JldHVybiA1NjMxfSkoKQ=='))
