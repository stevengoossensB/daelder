import { describe, expect, it } from 'vitest';
import { appPassword, senderErrors } from './mail-settings';

describe('an app password of Google', () => {
  it('is sixteen letters, with or without the spaces Google shows', () => {
    expect(appPassword(' abcd efgh ijkl mnop ')).toBe('abcdefghijklmnop');
    expect(appPassword('abcd\u00a0efgh\u00a0ijkl\u00a0mnop')).toBe('abcdefghijklmnop');
    expect(appPassword('ABCDEFGHIJKLMNOP')).toBe('ABCDEFGHIJKLMNOP');
  });
  it('is not the normal password of the account', () => {
    for (const typed of ['', 'geheim', 'abcdefghijklmno1', 'abcdefghijklmnopq']) expect(appPassword(typed), typed).toBeNull();
  });
});

describe('a sender', () => {
  it('has one plain address, and an optional name and reply address', () => {
    expect(senderErrors({ fromAddress: 'facturen@example.test', fromName: null, replyTo: null })).toEqual([]);
    expect(senderErrors({ fromAddress: 'facturen@example.test', fromName: 'Mijn Bedrijf', replyTo: 'info@example.test' })).toEqual([]);
  });
  it('refuses lists, names in an address, and line breaks', () => {
    expect(senderErrors({ fromAddress: 'a@example.test, b@example.test', fromName: null, replyTo: null })).toHaveLength(1);
    expect(senderErrors({ fromAddress: 'Mijn Bedrijf <a@example.test>', fromName: null, replyTo: 'geen adres' })).toHaveLength(2);
    expect(senderErrors({ fromAddress: 'a@example.test', fromName: 'X\r\nBcc: b@example.test', replyTo: null })).toHaveLength(1);
    expect(senderErrors({ fromAddress: 'a@example.test', fromName: 'x'.repeat(101), replyTo: null })).toHaveLength(1);
  });
});
