import { createHmac } from 'node:crypto';

/** A fresh challenge binds a readiness response to the launch token without sending it. */
export function tunnelProof(token: string, challenge: string): string {
  return createHmac('sha256', token)
    .update('texpane-tunnel-v1:' + challenge)
    .digest('hex');
}
