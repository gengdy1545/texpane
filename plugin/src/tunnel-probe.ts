import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { tunnelProof } from '@texpane/core';

// Use a dedicated loopback socket. Never send credentials, follow redirects or reuse a
// pooled connection that might predate this SSH process.
function probe(port: number, token: string, signal: AbortSignal): Promise<boolean> {
  const challenge = randomBytes(32).toString('hex');
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'HEAD',
        path: '/api/health',
        agent: false,
        signal,
        headers: { 'X-TeXPane-Challenge': challenge }
      },
      response => {
        const proof = response.headers['x-texpane-proof'];
        response.destroy();
        if (
          response.statusCode !== 200 ||
          typeof proof !== 'string' ||
          !/^[a-f0-9]{64}$/.test(proof) ||
          !timingSafeEqual(Buffer.from(proof), Buffer.from(tunnelProof(token, challenge)))
        ) {
          reject(new Error('Unverified tunnel endpoint'));
          return;
        }
        resolve(true);
      }
    );
    request.on('error', (error: NodeJS.ErrnoException) => {
      // The SSH child may still be authenticating or waiting to bind its listener.
      if (error.code === 'ECONNREFUSED') resolve(false);
      else reject(error);
    });
    request.end();
  });
}

export async function verifyTunnel(port: number, token: string, signal: AbortSignal): Promise<void> {
  let backoff = 25;
  while (!(await probe(port, token, signal))) {
    await delay(backoff, undefined, { signal });
    backoff = Math.min(250, backoff * 2);
  }
}
