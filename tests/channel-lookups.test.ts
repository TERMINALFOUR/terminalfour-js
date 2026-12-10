import { describe, it, expect, vi } from 'vitest';
import { ChannelLookups, assertLanguageSettingsConsistent, languageCodeOf } from '../src/channel-lookups.js';
import { HttpClient } from '../src/http-client.js';

const settings = { languages: ['en', 'es'], defaultLanguage: 'en', secondaryPublishLanguage: '' };

describe('languageCodeOf', () => {
  it('reads the code from a string or an object', () => {
    expect(languageCodeOf('en')).toBe('en');
    expect(languageCodeOf({ code: 'es', name: 'Spanish' })).toBe('es');
  });
});

describe('assertLanguageSettingsConsistent', () => {
  it('accepts a default and secondary language that are published', () => {
    expect(() => assertLanguageSettingsConsistent(['en', 'es'], { ...settings, secondaryPublishLanguage: 'es' })).not.toThrow();
  });

  it('rejects an empty language list', () => {
    expect(() => assertLanguageSettingsConsistent([], settings)).toThrow('At least one language is required');
  });
});

describe('ChannelLookups.resolveLanguages', () => {
  it('makes no request when every language is already on the channel', async () => {
    const request = vi.fn();
    const lookups = new ChannelLookups({ request } as unknown as HttpClient);
    const existing = [
      { code: 'en', name: 'English', charset: 'x', disclaimer: 'd' },
      { code: 'es', name: 'Spanish', charset: 'y', disclaimer: '' },
    ];
    const resolved = await lookups.resolveLanguages(settings, existing);
    expect(request).not.toHaveBeenCalled();
    expect(resolved.entries).toEqual(existing);
  });
});
