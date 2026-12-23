import { describe, it, expect } from 'vitest';
import { validateAlert, toSlackText } from './eventAlertMessage.js';

describe('validateAlert', () => {
  const external = { category: 'external' };
  const ok = { message: 'Alex Rivera scheduled you for Science Night on Thu, Jan 21, 5:00 PM–8:00 PM.' };

  it('accepts no alert at all', () => {
    expect(validateAlert(undefined, external)).toBeNull();
    expect(validateAlert(null, external)).toBeNull();
  });

  it('accepts a message as written, braces and all', () => {
    expect(validateAlert(ok, external)).toBeNull();
    expect(validateAlert({ message: 'Bring your {badge}!' }, external)).toBeNull();
  });

  it('refuses an alert on an internal event', () => {
    expect(validateAlert(ok, { category: 'internal' })).toMatch(/external/);
  });

  it('refuses an empty, missing or overlong message', () => {
    expect(validateAlert({ message: '   ' }, external)).toMatch(/empty/);
    expect(validateAlert({}, external)).toMatch(/empty/);
    expect(validateAlert({ message: 'x'.repeat(1001) }, external)).toMatch(/at most 1000/);
  });

  it('refuses the wrong shape', () => {
    expect(validateAlert('yes', external)).toMatch(/object/);
    expect(validateAlert([ok], external)).toMatch(/object/);
  });
});

describe('toSlackText', () => {
  it('sends ordinary text unchanged, minus surrounding space', () => {
    expect(toSlackText('  See you there!  ')).toBe('See you there!');
  });

  it('stops Slack markup from doing anything', () => {
    expect(toSlackText('<!channel> Q&A <https://x.example|click>'))
      .toBe('&lt;!channel&gt; Q&amp;A &lt;https://x.example|click&gt;');
  });
});
