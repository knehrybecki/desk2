import { describe, expect, it } from 'vitest';
import { approvalBlock, describePermission } from './permissionView';

const base = { id: 'a', slug: 's', message: null, ts: 1000 };

describe('permission view', () => {
  it('shows the tool and its arguments the desktop sent', () => {
    const v = describePermission({ ...base, tool: 'Write', input: 'file_path: a.txt\ncontent: hi' });
    expect(v.tool).toBe('Write');
    expect(v.inputLines).toEqual(['file_path: a.txt', 'content: hi']);
    expect(v.headline).toBe('Write · file_path: a.txt');
  });

  it('falls back to the message of an older desktop', () => {
    const v = describePermission({ ...base, message: 'Run rm?' });
    expect(v.headline).toBe('Run rm?');
    expect(approvalBlock({ ...base, message: 'Run rm?' }, 1001)).toBeNull();
  });

  it('refuses to approve what says nothing, or is out of date; never blocks declining', () => {
    expect(approvalBlock(base, 1001)).toBe('missing');
    expect(approvalBlock({ ...base, message: '  ' }, 1001)).toBe('missing');
    expect(approvalBlock({ ...base, tool: 'Bash', input: 'command: ls' }, 1000 + 181)).toBe('stale');
    expect(approvalBlock({ ...base, tool: 'Bash', input: 'command: ls' }, 1000 + 180)).toBeNull();
  });

  it('refuses to approve a request whose arguments the desktop had to shorten', () => {
    const long = { ...base, tool: 'Write', input: 'content: xxx…', inputTruncated: true };
    expect(approvalBlock(long, 1001)).toBe('truncated');
    expect(approvalBlock({ ...long, inputTruncated: false }, 1001)).toBeNull();
  });
});
