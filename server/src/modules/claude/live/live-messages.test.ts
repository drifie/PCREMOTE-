import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sdk, SID1 } from './fake-query.ts';
import { lastMessagePreview, liveMessages, promptMessages, resultErrorText, resultText } from './live-messages.ts';

const AT = '2026-12-18T10:00:00.000Z';

describe('live message normalization', () => {
  it('normalizes the pushed prompt like a history user line', () => {
    const [c] = promptMessages('u-1', '  fix the bug  ', AT);
    assert.equal(c.kind, 'prompt');
    assert.deepEqual(c.message, { id: 'u-1', role: 'user', text: 'fix the bug', at: AT });
  });

  it('assistant text and tool calls become assistant/tool messages with the SDK uuid as id', () => {
    const t = sdk.text(SID1, 'Hello');
    const [m] = liveMessages(t, 'fallback', AT);
    assert.equal(m.role, 'assistant');
    assert.equal(m.text, 'Hello');
    assert.equal(m.id, (t as unknown as { uuid: string }).uuid);
    assert.equal(m.at, AT);

    const [tool] = liveMessages(sdk.tool(SID1, 'Bash', { command: 'npm test' }), 'f', AT);
    assert.equal(tool.role, 'tool');
    assert.equal(tool.toolName, 'Bash');
    assert.equal(tool.toolInput, 'npm test');
  });

  it('skips tool results, user echoes, subagent output, init and other system messages', () => {
    assert.deepEqual(liveMessages(sdk.toolResult(SID1), 'f', AT), []);
    assert.deepEqual(liveMessages(sdk.text(SID1, 'sub', { parent_tool_use_id: 'toolu_1' }), 'f', AT), []);
    assert.deepEqual(liveMessages(sdk.init(SID1), 'f', AT), []);
    assert.deepEqual(liveMessages(sdk.success(SID1, 'done'), 'f', AT), []);
  });

  it('compact boundaries and failed turns become system messages', () => {
    assert.equal(liveMessages(sdk.compact(SID1), 'f', AT)[0].text, 'Conversation compacted');
    const [e] = liveMessages(sdk.error(SID1, 'error_during_execution', ['API down']), 'f', AT);
    assert.equal(e.role, 'system');
    assert.equal(e.text, 'API down');
  });

  it('API error assistant messages become system messages', () => {
    const [m] = liveMessages(sdk.text(SID1, 'Overloaded', { error: 'server_error' }), 'f', AT);
    assert.equal(m.role, 'system');
  });

  it('resultText / resultErrorText', () => {
    assert.equal(resultText(sdk.success(SID1, '  All done  ')), 'All done');
    assert.equal(resultErrorText(sdk.success(SID1, 'ok')), '');
    assert.equal(resultErrorText(sdk.success(SID1, 'rate limited', { is_error: true })), 'rate limited');
    assert.equal(resultErrorText(sdk.error(SID1, 'error_max_turns')), 'Stopped: too many turns');
    assert.equal(resultErrorText(sdk.error(SID1, 'error_max_budget_usd')), 'Stopped: budget limit reached');
    assert.equal(resultErrorText(sdk.error(SID1, 'error_during_execution', ['', 'a', 'b'])), 'a\nb');
    assert.equal(resultText(sdk.text(SID1, 'x')), '');
    assert.ok(resultText(sdk.success(SID1, 'x'.repeat(30_000))).length <= 20_000);
  });

  it('lastMessagePreview keeps only user/assistant text, one line, ≤200 chars', () => {
    assert.equal(lastMessagePreview({ id: 'a', role: 'assistant', text: 'a\n\nb', at: AT }), 'a b');
    assert.equal(lastMessagePreview({ id: 'a', role: 'tool', text: 'Bash: dir', at: AT }), undefined);
    assert.equal(lastMessagePreview({ id: 'a', role: 'user', text: 'y'.repeat(500), at: AT })?.length, 200);
  });
});
