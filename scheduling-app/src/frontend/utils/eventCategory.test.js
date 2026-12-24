import { describe, it, expect } from 'vitest';
import { deleteEventMessage } from './eventCategory.js';

describe('deleteEventMessage', () => {
  it('says the event leaves the schedule and who is notified', () => {
    expect(deleteEventMessage({ name: 'Tour', days: ['2027-01-21'], assignedStaff: [3] }))
      .toBe('Delete "Tour"? It\'s removed from the schedule. The person on it will be taken off and notified. This can\'t be undone.');
  });

  it('names every date of a multi-day event', () => {
    expect(deleteEventMessage({ name: 'Camp', days: ['a', 'b', 'c'], assignedStaff: [1, 2] }))
      .toMatch(/all 3 of its dates\. The 2 people on it/);
  });

  it('mentions weekly repeats, and leaves out people when nobody is on it', () => {
    const msg = deleteEventMessage({ name: 'Standup', days: ['a'], repeating: true, assignedStaff: [] });
    expect(msg).toMatch(/every week it repeats\./);
    expect(msg).not.toMatch(/notified/);
  });
});
