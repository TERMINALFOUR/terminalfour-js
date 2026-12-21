import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LanguageResource, Language } from '../src/resources/language-resource.js';
import { HttpClient } from '../src/http-client.js';
import { invalidateAllCaches } from '../src/utils.js';
import { RecordedCall, RequestMock, rejectionOf } from './helpers.js';

const RULES_PATH = '/validationrule/language';
const LANGUAGE_RULES = {
  charset: [{ msgTemplate: 'notBlank', required: true }, { msgTemplate: 'maxLength', maxLength: 30 }],
  code: [{ msgTemplate: 'notBlank', required: true }, { msgTemplate: 'maxLength', maxLength: 7 }],
  name: [{ msgTemplate: 'notBlank', required: true }, { msgTemplate: 'maxLength', maxLength: 30 }],
  disclaimer: [{ msgTemplate: 'maxLength', maxLength: 1000, required: false }],
};
const ENGLISH = { code: 'en', name: 'English', charset: 'ISO-8859-15', disclaimer: '' };
const SPANISH = { code: 'es', name: 'Spanish', charset: 'UTF-8', disclaimer: 'Sin traducir' };
const FRENCH = { code: 'fr', name: 'French', charset: 'UTF-8', disclaimer: '' };
const MAX_NAME_LENGTH = 30;
const MAX_CODE_LENGTH = 7;
const INVALID_CODES = ['en/../x', 'e n', 'en?x=1', 'fr#'];

describe('LanguageResource', () => {
  let request: RequestMock;
  let resource: LanguageResource;
  let stored: Record<string, Record<string, unknown>>;

  beforeEach(() => {
    request = vi.fn() as RequestMock;
    resource = new LanguageResource({ request } as unknown as HttpClient);
    stored = { en: { ...ENGLISH }, es: { ...SPANISH } };
    invalidateAllCaches();
    serveInstance();
  });

  /** The stored code that `code` matches. Terminalfour matches codes without case. */
  function storedCodeOf(code: string): string | undefined {
    return Object.keys(stored).find((storedCode) => storedCode.toLowerCase() === code.toLowerCase());
  }

  /** Serves the language endpoints as Terminalfour does: a read echoes the code in the path, and a write keeps the stored code. */
  function serveInstance(rules: () => unknown = () => LANGUAGE_RULES) {
    request.mockImplementation(async (options: RecordedCall) => {
      const code = options.path.split('/')[2];
      const storedCode = code === undefined ? undefined : storedCodeOf(code);
      if (options.method === 'GET' && options.path === RULES_PATH) return rules();
      if (options.method === 'GET' && options.path === '/language') return Object.values(stored).map((language) => ({ ...language }));
      if (options.method === 'GET' && options.path.startsWith('/language/')) {
        if (!storedCode) throw new Error('No such language exists on the system');
        return { ...stored[storedCode], code, modified: false };
      }
      if (options.method === 'PUT' && options.path.startsWith('/language/')) {
        const { modified, ...language } = options.body as Record<string, unknown>;
        stored[storedCode ?? code] = { ...language, code: storedCode ?? code };
        return { ...language, modified };
      }
      if (options.method === 'DELETE' && options.path.startsWith('/language/')) {
        if (!storedCode) throw new Error('No such language exists on the system');
        const deleted = stored[storedCode];
        delete stored[storedCode];
        return deleted;
      }
      throw new Error(`Unexpected: ${options.method} ${options.path}`);
    });
  }

  function calls(method: string) {
    return request.mock.calls.map(([call]) => call).filter((call) => call.method === method);
  }

  function writes() {
    return calls('PUT');
  }

  describe('list()', () => {
    it('returns every language with its code, name, charset and disclaimer', async () => {
      expect(await resource.list()).toEqual([ENGLISH, SPANISH]);
    });

    it('reads a missing disclaimer as an empty string', async () => {
      stored = { fr: { code: 'fr', name: 'French', charset: 'UTF-8' } };
      expect(await resource.list()).toEqual([FRENCH]);
    });
  });

  describe('get()', () => {
    it('returns a Language with the stored values', async () => {
      const language = await resource.get('es');
      expect(language).toBeInstanceOf(Language);
      expect({ ...language }).toEqual(SPANISH);
      expect(request).toHaveBeenCalledWith(expect.objectContaining({ method: 'GET', path: '/language/es' }));
    });

    it('trims the code', async () => {
      await resource.get('  es ');
      expect(request).toHaveBeenCalledWith(expect.objectContaining({ path: '/language/es' }));
    });

    it('matches the code without case and returns the code as stored', async () => {
      const language = await resource.get('ES');
      expect({ ...language }).toEqual(SPANISH);
    });

    it('keeps only the language values in JSON output', async () => {
      const language = await resource.get('es');
      expect(JSON.parse(JSON.stringify(language))).toEqual(SPANISH);
    });

    it.each(INVALID_CODES)('rejects the code %j without a request', async (code) => {
      await expect(resource.get(code)).rejects.toThrow(
        `Language code "${code}" can only contain letters, digits, "-" and "_".`,
      );
      expect(request).not.toHaveBeenCalled();
    });

    it('requires a code', async () => {
      await expect(resource.get('  ')).rejects.toThrow('Language code is required');
      expect(request).not.toHaveBeenCalled();
    });
  });

  describe('create()', () => {
    it('defaults the charset to UTF-8 and the disclaimer to empty', async () => {
      const language = await resource.create({ code: 'fr', name: 'French' });
      expect(writes()).toEqual([{ method: 'PUT', path: '/language/fr', body: FRENCH }]);
      expect({ ...language }).toEqual(FRENCH);
    });

    it('sends the given charset and disclaimer', async () => {
      await resource.create({ code: 'ja', name: 'Japanese', charset: 'Shift_JIS', disclaimer: 'Not yet translated' });
      expect(writes()[0].body).toEqual({ code: 'ja', name: 'Japanese', charset: 'Shift_JIS', disclaimer: 'Not yet translated' });
    });

    it('trims the code, name and charset', async () => {
      await resource.create({ code: ' fr ', name: ' French ', charset: ' utf-8 ' });
      expect(writes()[0]).toMatchObject({ path: '/language/fr', body: { code: 'fr', name: 'French', charset: 'utf-8' } });
    });

    it.each(['fr', 'FR', ' Fr '])('throws for the existing code %j and sends nothing', async (code) => {
      stored.fr = { ...FRENCH };
      await expect(resource.create({ code, name: 'Another French' })).rejects.toThrow(`Language "${code.trim()}" already exists`);
      expect(writes()).toHaveLength(0);
    });

    it.each([
      ['code', { code: '  ', name: 'French' }, 'Language code is required'],
      ['name', { code: 'fr', name: '  ' }, 'Language name is required'],
      ['charset', { code: 'fr', name: 'French', charset: '  ' }, 'Language charset cannot be empty'],
    ])('throws for a blank %s before any request', async (_field, data, message) => {
      await expect(resource.create(data)).rejects.toThrow(message);
      expect(request).not.toHaveBeenCalled();
    });

    it.each(INVALID_CODES)('rejects the code %j before any request', async (code) => {
      await expect(resource.create({ code, name: 'Bad' })).rejects.toThrow('can only contain letters, digits, "-" and "_".');
      expect(request).not.toHaveBeenCalled();
    });

    it.each([
      ['name', { code: 'fr', name: 'N'.repeat(MAX_NAME_LENGTH + 1) }, `Language name is too long (${MAX_NAME_LENGTH + 1} characters). The maximum is ${MAX_NAME_LENGTH}.`],
      ['code', { code: 'c'.repeat(MAX_CODE_LENGTH + 1), name: 'Long' }, `Language code is too long (${MAX_CODE_LENGTH + 1} characters). The maximum is ${MAX_CODE_LENGTH}.`],
    ])('throws for an over-length %s and sends nothing', async (_field, data, message) => {
      await expect(resource.create(data)).rejects.toThrow(message);
      expect(writes()).toHaveLength(0);
    });

    it('skips the length check and still creates when the rules cannot be read', async () => {
      serveInstance(() => { throw new Error('rules unavailable'); });
      await resource.create({ code: 'fr', name: 'N'.repeat(MAX_NAME_LENGTH + 1) });
      expect(writes()).toHaveLength(1);
    });

    it('skips the length check when the rules response has no body', async () => {
      serveInstance(() => undefined);
      await resource.create({ code: 'fr', name: 'N'.repeat(MAX_NAME_LENGTH + 1) });
      expect(writes()).toHaveLength(1);
    });

    it('reads the rules again when they resolve after invalidateAllCaches()', async () => {
      const serve = request.getMockImplementation()!;
      let releaseRules: () => void = () => undefined;
      request.mockImplementation(async (options: RecordedCall) => {
        if (options.path === RULES_PATH && calls('GET').filter((call) => call.path === RULES_PATH).length === 1) {
          await new Promise<void>((resolve) => { releaseRules = resolve; });
        }
        return serve(options);
      });
      const firstCreate = resource.create({ code: 'fr', name: 'French' });
      await vi.waitFor(() => expect(calls('GET').filter((call) => call.path === RULES_PATH)).toHaveLength(1));
      invalidateAllCaches();
      releaseRules();
      await firstCreate;
      await resource.create({ code: 'de', name: 'German' });
      expect(calls('GET').filter((call) => call.path === RULES_PATH)).toHaveLength(2);
    });

    it('keeps the sent values when the response has no body', async () => {
      const serve = request.getMockImplementation()!;
      request.mockImplementation(async (options: RecordedCall) => (options.method === 'PUT' ? undefined : serve(options)));
      const language = await resource.create({ code: 'fr', name: 'French' });
      expect({ ...language }).toEqual(FRENCH);
    });

    it('reads the length rules once per resource', async () => {
      await resource.create({ code: 'fr', name: 'French' });
      await resource.create({ code: 'de', name: 'German' });
      expect(calls('GET').filter((call) => call.path === RULES_PATH)).toHaveLength(1);
    });

    it('shares one length rules request between concurrent creates', async () => {
      await Promise.all([resource.create({ code: 'fr', name: 'French' }), resource.create({ code: 'de', name: 'German' })]);
      expect(calls('GET').filter((call) => call.path === RULES_PATH)).toHaveLength(1);
    });
  });

  describe('update()', () => {
    it('sends every value with modified: true and returns the saved language', async () => {
      const language = await resource.update('es', { disclaimer: 'No traducido' });
      expect(writes()).toEqual([{
        method: 'PUT', path: '/language/es', body: { ...SPANISH, disclaimer: 'No traducido', modified: true },
      }]);
      expect(language.disclaimer).toBe('No traducido');
    });

    it('matches the code without case and saves the language under its stored code', async () => {
      const language = await resource.update('ES', { name: 'Español' });
      expect(writes()).toEqual([{
        method: 'PUT', path: '/language/es', body: { ...SPANISH, name: 'Español', modified: true },
      }]);
      expect(language.code).toBe('es');
    });

    it('trims the new name and charset', async () => {
      await resource.update('es', { name: ' Español ', charset: ' ISO-8859-1 ' });
      expect(writes()[0].body).toMatchObject({ name: 'Español', charset: 'ISO-8859-1' });
    });

    it.each([
      ['name', { name: ' ' }, 'Language name cannot be empty'],
      ['charset', { charset: '' }, 'Language charset cannot be empty'],
    ])('throws for a blank %s and sends nothing', async (_field, data, message) => {
      await expect(resource.update('es', data)).rejects.toThrow(message);
      expect(writes()).toHaveLength(0);
    });

    it('throws for an over-length disclaimer and sends nothing', async () => {
      const MAX_DISCLAIMER_LENGTH = 1000;
      await expect(resource.update('es', { disclaimer: 'd'.repeat(MAX_DISCLAIMER_LENGTH + 1) })).rejects.toThrow(
        `Language disclaimer is too long (${MAX_DISCLAIMER_LENGTH + 1} characters). The maximum is ${MAX_DISCLAIMER_LENGTH}.`,
      );
      expect(writes()).toHaveLength(0);
    });

    it('surfaces the error for a language that does not exist', async () => {
      const error = await rejectionOf(resource.update('fr', { name: 'French' }));
      expect(error.message).toBe('No such language exists on the system');
      expect(writes()).toHaveLength(0);
    });
  });

  describe('Language.save()', () => {
    it('sends the changed values and keeps the code', async () => {
      const language = await resource.get('es');
      language.name = 'Español';
      await language.save();
      expect(writes()).toEqual([{
        method: 'PUT', path: '/language/es', body: { ...SPANISH, name: 'Español', modified: true },
      }]);
    });

    it('reads the saved values back from the response', async () => {
      const language = await resource.get('es');
      language.name = '  Español  ';
      await language.save();
      expect(language.name).toBe('Español');
    });

    it('keeps the saved values when the response has no body', async () => {
      const language = await resource.get('es');
      const serve = request.getMockImplementation()!;
      request.mockImplementation(async (options: RecordedCall) => (options.method === 'PUT' ? undefined : serve(options)));
      language.disclaimer = 'No traducido';
      await language.save();
      expect(language.disclaimer).toBe('No traducido');
    });

    it('throws for a blank name before any request', async () => {
      const language = await resource.get('es');
      request.mockClear();
      language.name = '';
      await expect(language.save()).rejects.toThrow('Language name cannot be empty');
      expect(request).not.toHaveBeenCalled();
    });
  });

  describe('delete()', () => {
    it('deletes the language by code', async () => {
      await resource.delete(' es ');
      expect(calls('DELETE')).toEqual([{ method: 'DELETE', path: '/language/es' }]);
      expect(stored.es).toBeUndefined();
    });

    it.each(INVALID_CODES)('rejects the code %j without a request', async (code) => {
      await expect(resource.delete(code)).rejects.toThrow('can only contain letters, digits, "-" and "_".');
      expect(request).not.toHaveBeenCalled();
    });
  });
});
