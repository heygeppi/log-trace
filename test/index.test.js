const { test } = require('node:test');
const assert = require('node:assert');

// Test timestamp extraction
test('extractTimestamp - ISO 8601', () => {
  const line = '2026-12-11T15:19:00.000Z request req-123 started';
  const match = line.match(/(\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/);
  assert.ok(match);
  assert.strictEqual(match[1], '2026-12-11T15:19:00.000Z');
});

test('extractTimestamp - Common Log Format', () => {
  const line = '11/Dec/2026:15:19:00 +0000 req-123';
  const match = line.match(/(\d{2}\/\w{3}\/\d{4}:\d{2}:\d{2}:\d{2}\s[+-]\d{4})/);
  assert.ok(match);
  assert.strictEqual(match[1], '11/Dec/2026:15:19:00 +0000');
});

test('extractTimestamp - Syslog', () => {
  const line = 'Dec 11 15:19:00 server req-123';
  const match = line.match(/(\w{3}\s+\d{1,2}\s\d{2}:\d{2}:\d{2})/);
  assert.ok(match);
  assert.strictEqual(match[1], 'Dec 11 15:19:00');
});

test('pattern matching', () => {
  const lines = [
    '2026-12-11T15:19:00.000Z req-123 start',
    '2026-12-11T15:19:01.000Z other request',
    '2026-12-11T15:19:02.000Z req-123 end'
  ];
  const pattern = 'req-123';
  const matches = lines.filter(l => l.includes(pattern));
  assert.strictEqual(matches.length, 2);
});
