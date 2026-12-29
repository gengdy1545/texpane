import type http from 'node:http';
import { tunnelProof } from '@texpane/core';

export function answerChallenge(req: http.IncomingMessage, res: http.ServerResponse, token: string): boolean {
  if (req.method !== 'HEAD' || req.url !== '/api/health') return false;
  res.setHeader('X-TeXPane-Proof', tunnelProof(token, String(req.headers['x-texpane-challenge'])));
  res.end();
  return true;
}
