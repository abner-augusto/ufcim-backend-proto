import { describe, it, expect } from 'vitest';
import { redactForLog } from '@/lib/log-redaction';

describe('redactForLog', () => {
  it('removes the invitation token and keeps the rest of the line', () => {
    expect(redactForLog('<-- GET /auth/invitations/abc_DEF-123')).toBe('<-- GET /auth/invitations/[token]');
    expect(redactForLog('--> POST /auth/invitations/abc_DEF-123/accept 201 35ms')).toBe(
      '--> POST /auth/invitations/[token]/accept 201 35ms'
    );
  });

  it('removes the query string, which carries searched names', () => {
    expect(redactForLog('--> GET /api/v1/users/search?q=Maria%20Silva 200 4ms')).toBe(
      '--> GET /api/v1/users/search 200 4ms'
    );
  });
});
