import { describe, it, expect } from 'vitest';
import {
  resolveColumns, optionId, formatTimeRange, weekdayOf, todayIn, itemFields,
} from './eventsListFields.js';

// The real Events List's columns (trimmed), as Slack returned them. A test copy
// has the same keys and option IDs but different column IDs.
const SCHEMA = [
  { id: 'ColName', key: 'name', name: 'Name', type: 'text' },
  { id: 'ColPeople', key: 'people', name: 'People', type: 'user' },
  { id: 'ColLeads', key: 'Col09B9EH8S1E', name: 'Admins/Leads', type: 'user' },
  { id: 'ColDate', key: 'date', name: 'Date', type: 'date' },
  { id: 'ColTime', key: 'Col085RGGHD34', name: 'Time', type: 'text' },
  { id: 'ColDetails', key: 'Col085U3750VA', name: 'Details', type: 'text' },
  { id: 'ColStatus', key: 'Col085RHRPUQ2', name: 'Status', type: 'select', options: { choices: [
    { value: 'OptPR8NRCXM', label: 'Upcoming' }, { value: 'OptCV6PPYCX', label: 'Completed' },
  ] } },
  { id: 'ColAlert', key: 'Col0880MKU2SJ', name: 'Alert Scheduling Channel?', type: 'select', options: { choices: [
    { value: 'OptX5MHMV06', label: 'Yes' }, { value: 'OptLEB4VMDK', label: 'No' },
  ] } },
  { id: 'ColAttendees', key: 'Col0880MX67U6', name: 'Number/Type of Attendee', type: 'text' },
  { id: 'ColWeekday', key: 'Col0889RXDF9A', name: 'Day of the Week', type: 'text' },
  { id: 'ColWorkers', key: 'Col089BJLUQ0Y', name: 'Number of Workers Needed', type: 'number' },
];

const event = {
  name: 'TRIO Tour & Buttons', start: 13, end: 14.5, staffNeeded: 2,
  notes: 'Tour, then buttons', attendees: '20 high schoolers', days: ['2026-12-15'],
};

const cell = (fields, columnId) => fields.find(f => f.column_id === columnId);
const textOf = c => c.rich_text[0].elements[0].elements[0].text;

describe('resolveColumns', () => {
  it('finds columns by key, so a duplicated List with new column IDs still works', () => {
    const cols = resolveColumns(SCHEMA);
    expect(cols.time.id).toBe('ColTime');
    expect(cols.workers.id).toBe('ColWorkers');
  });

  it('falls back to the column name when the key differs', () => {
    const cols = resolveColumns([{ id: 'X', key: 'Col999', name: 'day of the week', type: 'text' }]);
    expect(cols.weekday.id).toBe('X');
  });

  it('leaves out columns the List does not have', () => {
    expect(resolveColumns([{ id: 'ColName', key: 'name', name: 'Name' }])).toEqual({
      name: { id: 'ColName', key: 'name', name: 'Name' },
    });
  });
});

describe('formatting', () => {
  it('writes times in the List\'s style', () => {
    expect(formatTimeRange(14, 16)).toBe('2pm-4pm');
    expect(formatTimeRange(12.5, 13.5)).toBe('12:30pm-1:30pm');
    expect(formatTimeRange(9.25, 12)).toBe('9:15am-12pm');
    expect(formatTimeRange(0, 0.75)).toBe('12am-12:45am');
  });

  it('names the weekday from the date alone', () => {
    expect(weekdayOf('2026-12-15')).toBe('Tuesday');
    expect(weekdayOf('2027-01-27')).toBe('Wednesday');
  });

  it('reads today in the studio\'s time zone, not UTC', () => {
    // 2026-12-21 03:00 UTC is still the evening of the 20th in Arizona.
    const now = new Date(Date.UTC(2026, 11, 21, 3, 0));
    expect(todayIn('America/Phoenix', now)).toBe('2026-12-20');
    expect(todayIn('UTC', now)).toBe('2026-12-21');
  });

  it('looks select options up by label', () => {
    const cols = resolveColumns(SCHEMA);
    expect(optionId(cols.status, 'completed')).toBe('OptCV6PPYCX');
    expect(optionId(cols.status, 'Archived')).toBeNull();
    expect(optionId(undefined, 'No')).toBeNull();
  });
});

describe('itemFields', () => {
  const cols = resolveColumns(SCHEMA);

  it('fills each column for an upcoming date', () => {
    const fields = itemFields(event, '2026-12-15', cols, '2026-12-01');
    expect(textOf(cell(fields, 'ColName'))).toBe('TRIO Tour & Buttons');
    expect(cell(fields, 'ColDate').date).toEqual(['2026-12-15']);
    expect(textOf(cell(fields, 'ColTime'))).toBe('1pm-2:30pm');
    expect(textOf(cell(fields, 'ColDetails'))).toBe('Tour, then buttons');
    expect(cell(fields, 'ColStatus').select).toEqual(['OptPR8NRCXM']);
    expect(cell(fields, 'ColAlert').select).toEqual(['OptLEB4VMDK']);
    expect(textOf(cell(fields, 'ColAttendees'))).toBe('20 high schoolers');
    expect(textOf(cell(fields, 'ColWeekday'))).toBe('Tuesday');
    expect(cell(fields, 'ColWorkers').number).toEqual([2]);
  });

  it('marks a date that has already passed Completed', () => {
    const fields = itemFields(event, '2026-12-15', cols, '2026-12-16');
    expect(cell(fields, 'ColStatus').select).toEqual(['OptCV6PPYCX']);
  });

  it('counts today as upcoming', () => {
    const fields = itemFields(event, '2026-12-15', cols, '2026-12-15');
    expect(cell(fields, 'ColStatus').select).toEqual(['OptPR8NRCXM']);
  });

  it('leaves empty notes and attendees blank instead of writing empty text', () => {
    const fields = itemFields({ ...event, notes: '  ', attendees: '' }, '2026-12-15', cols, '2026-12-01');
    expect(cell(fields, 'ColDetails')).toBeUndefined();
    expect(cell(fields, 'ColAttendees')).toBeUndefined();
  });

  it("fills People with the assigned staff's Slack accounts, once each", () => {
    const fields = itemFields(event, '2026-12-15', cols, '2026-12-01', { people: ['U1', 'U2', 'U1'] });
    expect(cell(fields, 'ColPeople')).toEqual({ column_id: 'ColPeople', user: ['U1', 'U2'] });
  });

  it('leaves People blank when nobody assigned is linked to Slack', () => {
    expect(cell(itemFields(event, '2026-12-15', cols, '2026-12-01'), 'ColPeople')).toBeUndefined();
    expect(cell(itemFields(event, '2026-12-15', cols, '2026-12-01', { people: [] }), 'ColPeople')).toBeUndefined();
  });

  it('fills Admins/Leads with the creating manager', () => {
    const fields = itemFields(event, '2026-12-15', cols, '2026-12-01', { leads: ['UBOSS'] });
    expect(cell(fields, 'ColLeads')).toEqual({ column_id: 'ColLeads', user: ['UBOSS'] });
  });

  it("leaves Admins/Leads out when there's no linked creator, so Slack's value stays", () => {
    expect(cell(itemFields(event, '2026-12-15', cols, '2026-12-01', { people: ['U1'] }), 'ColLeads')).toBeUndefined();
  });

  it('only sends cells as rich text, the one text format Slack accepts', () => {
    const fields = itemFields(event, '2026-12-15', cols, '2026-12-01');
    expect(fields.every(f => !('text' in f))).toBe(true);
  });
});
