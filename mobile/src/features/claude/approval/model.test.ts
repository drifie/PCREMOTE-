import { ApiError } from '@/shared/api';
import { samplePermissions } from '../mocks';
import type { PendingPermission } from '../types';
import { alwaysLabel, answerBody, approvalDetail, approvalTitle, isGone, toolLabel } from './model';

const base = samplePermissions(Date.parse('2026-12-18T12:00:00Z'))[0];
const perm = (p: Partial<PendingPermission>): PendingPermission => ({ ...base, ...p });

test('the design question: "Allow this command?" with npm test in mono, "Always allow npm test"', () => {
  expect(approvalTitle(base)).toBe('Allow this command?');
  expect(approvalDetail(base)).toBe('npm test');
  expect(alwaysLabel(base)).toBe('Always allow npm test');
});

test('titles per tool', () => {
  expect(approvalTitle(perm({ toolName: 'PowerShell' }))).toBe('Allow this command?');
  expect(approvalTitle(perm({ toolName: 'Edit' }))).toBe('Allow this edit?');
  expect(approvalTitle(perm({ toolName: 'MultiEdit' }))).toBe('Allow this edit?');
  expect(approvalTitle(perm({ toolName: 'Write' }))).toBe('Allow writing this file?');
  expect(approvalTitle(perm({ toolName: 'Read' }))).toBe('Allow reading this file?');
  expect(approvalTitle(perm({ toolName: 'WebFetch' }))).toBe('Allow opening this page?');
  expect(approvalTitle(perm({ toolName: 'WebSearch' }))).toBe('Allow this web search?');
  expect(approvalTitle(perm({ toolName: 'mcp__github__create_issue' }))).toBe('Allow github · create_issue?');
  expect(approvalTitle(perm({ toolName: 'Task' }))).toBe('Allow Task?');
});

test('MCP tool names read as "server · tool"; others stay', () => {
  expect(toolLabel('mcp__my_server__do_thing')).toBe('my_server · do_thing');
  expect(toolLabel('Bash')).toBe('Bash');
  expect(toolLabel('')).toBe('a tool');
});

test('detail falls back to the summary, then the tool', () => {
  expect(approvalDetail(perm({ toolName: 'Task', input: {}, toolInput: '  ', summary: 'Claude wants to use Task' }))).toBe('Claude wants to use Task');
  expect(approvalDetail(perm({ toolInput: '', summary: '', toolName: 'Task', input: {} }))).toBe('Task');
});

test('a long multi-line command shows in full from `input` (toolInput is the server’s cut one-line preview)', () => {
  const command = ['cd D:\\Projects\\invoice-tool', `npm test -- ${'--flag '.repeat(50)}`.trimEnd(), "cat <<'EOF' > notes.txt", 'rm -rf build', 'EOF'].join('\n');
  expect(command.length).toBeGreaterThan(400);
  const p = perm({ toolName: 'Bash', input: { command }, toolInput: `${command.replace(/\s+/g, ' ').slice(0, 299)}…` });
  expect(approvalDetail(p)).toBe(command);
  expect(approvalDetail(p)).toContain('rm -rf build');
  expect(approvalDetail(perm({ toolName: 'PowerShell', input: { command: 'Get-ChildItem\r\n  | Remove-Item\r\n' } }))).toBe('Get-ChildItem\n  | Remove-Item');
});

test('edits show the file and the change; new files their first lines', () => {
  const file = 'D:\\Projects\\invoice-tool\\src\\invoice.ts';
  expect(approvalDetail(perm({ toolName: 'Edit', toolInput: file, input: { file_path: file, old_string: 'const a = 1;\n  b();', new_string: 'const a = 2;' } }))).toBe(
    `${file}\n− const a = 1;\n−   b();\n+ const a = 2;`,
  );
  expect(approvalDetail(perm({ toolName: 'Edit', input: { file_path: file, old_string: 'x', new_string: '' } }))).toBe(`${file}\n− x\n+ (removed)`);
  const edits = Array.from({ length: 5 }, (_, i) => ({ old_string: `a${i}`, new_string: `b${i}` }));
  expect(approvalDetail(perm({ toolName: 'MultiEdit', input: { file_path: file, edits } }))).toBe(`${file}\n− a0\n+ b0\n− a1\n+ b1\n− a2\n+ b2\n… 2 more edits`);
  const content = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join('\n');
  const write = approvalDetail(perm({ toolName: 'Write', input: { file_path: 'C:\\a.txt', content } }));
  expect(write.split('\n')).toEqual(['C:\\a.txt', ...Array.from({ length: 12 }, (_, i) => `+ line ${i + 1}`), '… 3 more lines']);
  expect(approvalDetail(perm({ toolName: 'Write', input: { file_path: 'C:\\empty.txt', content: '' } }))).toBe('C:\\empty.txt');
});

test('odd or trimmed inputs fall back to the one-line toolInput', () => {
  expect(approvalDetail(perm({ toolName: 'Bash', input: { truncated: true, preview: '{"command":"…' }, toolInput: 'npm test' }))).toBe('npm test');
  expect(approvalDetail(perm({ toolName: 'Bash', input: 'npm test', toolInput: 'npm test' }))).toBe('npm test');
  expect(approvalDetail(perm({ toolName: 'WebFetch', input: { url: 'https://x' }, toolInput: 'https://x' }))).toBe('https://x');
  expect(approvalDetail(perm({ toolName: 'Edit', input: {}, toolInput: 'a.ts' }))).toBe('a.ts');
});

test('"Always allow" wording: long commands are shortened, edits / reads / other tools', () => {
  expect(alwaysLabel(perm({ toolInput: 'npm run test -- --coverage --watchAll=false --runInBand' }))).toBe('Always allow npm run test -- --coverage…');
  expect(alwaysLabel(perm({ toolInput: 'git\n  status' }))).toBe('Always allow git status');
  expect(alwaysLabel(perm({ toolName: 'Edit', toolInput: 'a.ts' }))).toBe('Always allow edits');
  expect(alwaysLabel(perm({ toolName: 'Write', toolInput: 'a.ts' }))).toBe('Always allow edits');
  expect(alwaysLabel(perm({ toolName: 'Read', toolInput: 'a.ts' }))).toBe('Always allow reading files');
  expect(alwaysLabel(perm({ toolName: 'WebFetch', toolInput: 'https://x' }))).toBe('Always allow WebFetch');
  expect(alwaysLabel(perm({ toolName: 'Bash', toolInput: '' }))).toBe('Always allow Bash');
});

test('answer bodies', () => {
  expect(answerBody('allow')).toEqual({ decision: 'allow' });
  expect(answerBody('deny')).toEqual({ decision: 'deny' });
  expect(answerBody('always')).toEqual({ decision: 'allow', always: true });
});

test('isGone only for the server’s permission_not_found', () => {
  expect(isGone(new ApiError(404, 'permission_not_found', 'x'))).toBe(true);
  expect(isGone(new ApiError(404, 'not_found', 'x'))).toBe(false);
  expect(isGone(new ApiError(0, 'network', 'x'))).toBe(false);
  expect(isGone(new Error('x'))).toBe(false);
});
