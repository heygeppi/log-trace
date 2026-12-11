# log-trace

Trace a request ID across multiple server logs (SSH + local), handle timezones and .gz files.

## Installation

```bash
npm install -g @heygeppi/log-trace
```

## Usage

```bash
log-trace -p "req-123" /var/log/app.log /var/log/nginx.log
log-trace -p "user-456" ssh://server1:/var/log/app.log ssh://server2:/var/log/app.log
log-trace -p "abc" -t "Europe/Paris" /var/log/app.log.gz
```

## Features

- Search for a request ID or pattern across multiple log files
- Support for local files and remote files via SSH
- Automatic timestamp extraction (ISO 8601, Common Log Format, Syslog)
- Timezone handling
- Gzip file support (.gz)
- Results sorted by timestamp
- Source file prefix for each line

## License

MIT