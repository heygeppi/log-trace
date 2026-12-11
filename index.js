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
    // Parse: 11/Dec/2026:15:19:00 +0000
    const months = {Jan:'01',Feb:'02',Mar:'03',Apr:'04',May:'05',Jun:'06',Jul:'07',Aug:'08',Sep:'09',Oct:'10',Nov:'11',Dec:'12'};
    const parts = clfStr.match(/(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})\s([+-]\d{4})/);
    if (parts) {
      const [_, day, mon, year, hour, min, sec, tz] = parts;
      const month = months[mon];
      if (month) {
        const isoStr = `${year}-${month}-${day}T${hour}:${min}:${sec}${tz.slice(0,3)}:${tz.slice(3)}`;
        return new Date(isoStr);
      }
    }
    return new Date(clfStr);
  }
  // Syslog: Dec 11 15:19:00
  const syslogMatch = line.match(/(\w{3}\s+\d{1,2}\s\d{2}:\d{2}:\d{2})/);
  if (syslogMatch) {
    return new Date(syslogMatch[1] + ' ' + new Date().getFullYear());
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
  const ts = result.timestamp ? result.timestamp.toISOString() : '???';
  console.log(`[${ts}] [${result.source}] ${result.line}`);
}

console.error(`\nFound ${results.length} matching lines.`);
