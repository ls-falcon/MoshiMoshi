#!/usr/bin/env node
/**
 * Verifies that a host accepts a TLS 1.3 handshake (Spec 003 RF-11).
 *
 * The API terminates TLS at the AWS ALB with the
 * ELBSecurityPolicy-TLS13-1-2-2021-06 policy (docs/deployment/tls-and-alb.md).
 * This probe forces minVersion=maxVersion=TLSv1.3, so it fails if the endpoint
 * negotiates anything below 1.3. It uses Node's bundled OpenSSL, which — unlike
 * Windows Schannel on Windows 10 — speaks TLS 1.3, and it runs unchanged in CI.
 *
 * Usage:
 *   node scripts/verify-tls13.mjs --host api.example.com [--port 443] [--timeout 10] [--insecure]
 *
 * Exit codes: 0 = TLS 1.3 negotiated; 1 = not negotiated; 2 = bad invocation.
 */

import process from 'node:process';
import tls from 'node:tls';

/**
 * @param {string[]} argv
 * @returns {{host?: string, port: number, timeoutMs: number, insecure: boolean, help: boolean}}
 */
function parseArgs(argv) {
  const options = { port: 443, timeoutMs: 10_000, insecure: false, help: false };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    switch (arg) {
      case '--host':
        options.host = argv[(index += 1)];
        break;
      case '--port':
        options.port = Number(argv[(index += 1)]);
        break;
      case '--timeout':
        options.timeoutMs = Number(argv[(index += 1)]) * 1000;
        break;
      case '--insecure':
        options.insecure = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        console.error(`Unknown argument: ${arg}`);
        process.exitCode = 2;
        options.help = true;
    }
  }

  return options;
}

function usage() {
  console.log(
    'Usage: node scripts/verify-tls13.mjs --host <name> [--port 443] [--timeout 10] [--insecure]',
  );
}

function report(code, symbol, message) {
  const stream = code === 0 ? process.stdout : process.stderr;
  stream.write(`[${symbol}] ${message}\n`);
  process.exit(code);
}

const options = parseArgs(process.argv.slice(2));

if (options.help) {
  usage();
  process.exit(2);
}

if (!options.host || Number.isNaN(options.port) || Number.isNaN(options.timeoutMs)) {
  usage();
  process.exit(2);
}

const { host, port, timeoutMs, insecure } = options;
console.log(`[info] Probing TLS 1.3 on ${host}:${port}`);

const socket = tls.connect({
  host,
  port,
  servername: host,
  minVersion: 'TLSv1.3',
  maxVersion: 'TLSv1.3',
  rejectUnauthorized: !insecure,
});

socket.setTimeout(timeoutMs);

socket.once('secureConnect', () => {
  const protocol = socket.getProtocol();
  const cipher = socket.getCipher()?.name ?? 'unknown';
  if (protocol === 'TLSv1.3') {
    socket.end();
    report(0, 'PASS', `TLS 1.3 negotiated at ${host}:${port} (cipher ${cipher})`);
  } else {
    socket.destroy();
    report(1, 'FAIL', `Negotiated ${protocol ?? 'unknown'}, not TLS 1.3`);
  }
});

socket.once('timeout', () => {
  socket.destroy();
  report(1, 'FAIL', `Timed out after ${timeoutMs} ms; TLS 1.3 not negotiated`);
});

socket.once('error', (error) => {
  socket.destroy();
  report(1, 'FAIL', `TLS 1.3 handshake failed: ${error.message}`);
});
