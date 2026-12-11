#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execSync } = require('child_process');

// Parse command line arguments
const args = process.argv.slice(2);
const options = {
  files: [],
  hosts: [],
  pattern: null,
  timezone: 'UTC',
  help: false
};

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--help' || arg === '-h') {
    options.help = true;
  } else if (arg === '--pattern' || arg === '-p') {
    options.pattern = args[++i];
  } else if (arg === '--timezone' || arg === '-t') {
    options.timezone = args[++i];
  } else if (arg.startsWith('ssh://')) {
    options.hosts.push(arg.replace('ssh://', ''));
  } else {
    options.files.push(arg);
  }
}

if (options.help || !options.pattern || (options.files.length === 0 && options.hosts.length === 0)) {
  console.log(`
Usage: log-trace [options] <files...>

Trace a request ID across multiple server logs.

Options:
  -p, --pattern <id>     Request ID or pattern to search for (required)
  -t, --timezone <tz>    Timezone for timestamps (default: UTC)
  -h, --help             Show this help

Arguments:
  files...               Local log files (supports .gz)
  ssh://host:/path       Remote log files via SSH

Examples:
  log-trace -p "req-123" /var/log/app.log /var/log/nginx.log
  log-trace -p "user-456" ssh://server1:/var/log/app.log ssh://server2:/var/log/app.log
  log-trace -p "abc" -t "Europe/Paris" /var/log/app.log.gz
`);
  process.exit(0);
}

// Timezone helpers (no external dependency)
function tzOffsetMinutes(date, tz) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const parts = {};
  for (const p of dtf.formatToParts(date)) parts[p.type] = p.value;
  const asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, (+parts.hour) % 24, +parts.minute, +parts.second);
  return (asUTC - date.getTime()) / 60000;
}

// Build a UTC Date from wall-clock fields known to be in timezone `tz`
function wallClockToUtc(year, month, day, hour, min, sec, tz) {
  const naive = Date.UTC(year, month - 1, day, hour, min, sec);
  let guess = naive;
  for (let i = 0; i < 2; i++) {
    guess = naive - tzOffsetMinutes(new Date(guess), tz) * 60000;
  }
  return new Date(guess);
}

// Render a timestamp in the requested timezone, with explicit offset
function formatTs(date, tz) {
  const dtf = new Intl.DateTimeFormat('sv-SE', {
    timeZone: tz, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const local = dtf.format(date).replace(' ', 'T');
  const off = tzOffsetMinutes(date, tz);
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(Math.abs(abs % 60)).padStart(2, '0')}`;
}

// Extract timestamp from log line (common formats)
function extractTimestamp(line, tz) {
  // ISO 8601: 2026-12-11T15:19:00.000Z
  const isoMatch = line.match(/(\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/);
  if (isoMatch) {
    return new Date(isoMatch[1]);
  }
  // Common log format: 11/Dec/2026:15:19:00 +0000
  const clfMatch = line.match(/(\d{2}\/\w{3}\/\d{4}:\d{2}:\d{2}:\d{2}\s[+-]\d{4})/);
  if (clfMatch) {
    const clfStr = clfMatch[1];
    const months = {Jan:'01',Feb:'02',Mar:'03',Apr:'04',May:'05',Jun:'06',Jul:'07',Aug:'08',Sep:'09',Oct:'10',Nov:'11',Dec:'12'};
    const parts = clfStr.match(/(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})\s([+-]\d{4})/);
    if (parts) {
      const [_, day, mon, year, hour, min, sec, tzStr] = parts;
      const month = months[mon];
      if (month) {
        // CLF includes timezone offset, parse it directly
        const sign = tzStr[0];
        const tzHour = parseInt(tzStr.slice(1,3), 10);
        const tzMin = parseInt(tzStr.slice(3), 10);
        const tzOffset = (sign === '+' ? 1 : -1) * (tzHour * 60 + tzMin);
        const utcMs = Date.UTC(+year, +month - 1, +day, +hour, +min, +sec) - tzOffset * 60000;
        return new Date(utcMs);
      }
    }
    return new Date(clfStr);
  }
  // Syslog: Dec 11 15:19:00 (no year, no timezone - assume local to target tz)
  const syslogMatch = line.match(/(\w{3}\s+\d{1,2}\s\d{2}:\d{2}:\d{2})/);
  if (syslogMatch) {
    const syslogStr = syslogMatch[1];
    const months = {Jan:'01',Feb:'02',Mar:'03',Apr:'04',May:'05',Jun:'06',Jul:'07',Aug:'08',Sep:'09',Oct:'10',Nov:'11',Dec:'12'};
    const parts = syslogStr.match(/(\w{3})\s+(\d{1,2})\s(\d{2}):(\d{2}):(\d{2})/);
    if (parts) {
      const [_, mon, day, hour, min, sec] = parts;
      const month = months[mon];
      if (month) {
        const year = new Date().getFullYear();
        // Syslog has no timezone - treat as wall-clock in target timezone
        return wallClockToUtc(year, +month, +day, +hour, +min, +sec, tz);
      }
    }
    return new Date(syslogStr + ' ' + new Date().getFullYear());
  }
  return null;
}

// Read file (supports .gz)
function readFile(filePath) {
  if (!fs.existsSync(filePath)) {
    console.error(`File not found: ${filePath}`);
    return '';
  }
  const buffer = fs.readFileSync(filePath);
  if (filePath.endsWith('.gz')) {
    return zlib.gunzipSync(buffer).toString('utf-8');
  }
  return buffer.toString('utf-8');
}

// Read remote file via SSH
function readRemoteFile(hostSpec) {
  const [host, ...pathParts] = hostSpec.split(':');
  const remotePath = pathParts.join(':');
  try {
    const cmd = remotePath.endsWith('.gz')
      ? `ssh ${host} "zcat ${remotePath}"`
      : `ssh ${host} "cat ${remotePath}"`;
    return execSync(cmd, { encoding: 'utf-8', timeout: 30000 });
  } catch (err) {
    console.error(`SSH error for ${hostSpec}: ${err.message}`);
    return '';
  }
}

// Process logs
const results = [];

for (const file of options.files) {
  const content = readFile(file);
  const lines = content.split('\n');
  for (const line of lines) {
    if (line.includes(options.pattern)) {
      const ts = extractTimestamp(line, options.timezone);
      results.push({
        source: file,
        timestamp: ts,
        line: line.trim()
      });
    }
  }
}

for (const hostSpec of options.hosts) {
  const content = readRemoteFile(hostSpec);
  const lines = content.split('\n');
  for (const line of lines) {
    if (line.includes(options.pattern)) {
      const ts = extractTimestamp(line, options.timezone);
      results.push({
        source: hostSpec,
        timestamp: ts,
        line: line.trim()
      });
    }
  }
}

// Sort by timestamp
results.sort((a, b) => {
  if (!a.timestamp && !b.timestamp) return 0;
  if (!a.timestamp) return 1;
  if (!b.timestamp) return -1;
  return a.timestamp - b.timestamp;
});

// Output
for (const result of results) {
  const ts = result.timestamp ? formatTs(result.timestamp, options.timezone) : '???';
  console.log(`[${ts}] [${result.source}] ${result.line}`);
}

console.error(`\nFound ${results.length} matching lines.`);
