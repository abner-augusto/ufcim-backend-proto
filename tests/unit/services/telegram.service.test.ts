import { afterEach, describe, expect, it, vi } from 'vitest';
import { maskEmail, TelegramService } from '@/services/telegram.service';
import type { Env } from '@/types/env';

describe('maskEmail', () => {
  it.each([
    ['joana.prado@alu.ufc.br', 'jo***@alu.ufc.br'],
    ['ana@ufc.br', 'an***@ufc.br'],
    ['jo@ufc.br', 'j***@ufc.br'],
    ['j@ufc.br', 'j***@ufc.br'],
  ])('%s becomes %s', (email, masked) => {
    expect(maskEmail(email)).toBe(masked);
  });
});

describe('TelegramService.notifyInvitationRequest', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the masked e-mail and never the full address', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);

    await new TelegramService({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' } as Env).notifyInvitationRequest({
      email: 'joana.prado@alu.ufc.br',
    });

    const { text } = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(text).toContain('jo***@alu.ufc.br');
    expect(text).not.toContain('joana');
  });
});
