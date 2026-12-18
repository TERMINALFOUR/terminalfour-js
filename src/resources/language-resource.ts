import { HttpClient } from '../http-client.js';
import {
  assertKnownKeys,
  assertMaxLength,
  assertNotEmptyIfPresent,
  assertRequired,
  declareUpdateOptions,
  extractMaxLength,
  ValidationRuleLoader,
} from '../utils.js';

/** Charset sent by `languages.create()` when none is given. */
const DEFAULT_CHARSET = 'UTF-8';
/** Codes go into the request path, so only these characters are accepted. */
const LANGUAGE_CODE_PATTERN = /^[A-Za-z0-9_-]+$/;

/** A language configured on the instance. */
export interface LanguageData {
  /** Language code, such as `'en'`. It identifies the language and can't be changed. */
  code: string;
  /** Name shown in Terminalfour, such as `'English'`. */
  name: string;
  /** Character encoding used when publishing the language, such as `'UTF-8'`. */
  charset: string;
  /** Default disclaimer shown where content isn't translated, or `''`. */
  disclaimer: string;
}

/** @internal A language as `GET /language` and `GET /language/{code}` return it. */
export interface RawLanguage {
  code: string;
  name: string;
  charset: string;
  disclaimer?: string;
  modified?: boolean;
}

/** Options for `languages.create()`. */
export interface CreateLanguageData {
  code: string;
  name: string;
  /** Defaults to `'UTF-8'`. */
  charset?: string;
  /** Defaults to `''`. */
  disclaimer?: string;
}

/** Options for `languages.update()`. The code can't be changed. */
export interface UpdateLanguageData {
  name?: string;
  charset?: string;
  disclaimer?: string;
}

export const LANGUAGE_UPDATE_OPTIONS = declareUpdateOptions<UpdateLanguageData>({
  name: true, charset: true, disclaimer: true,
});

/** The SDK label for each language field the length rules cover. */
const LENGTH_LABELS: Record<keyof LanguageData, string> = {
  code: 'Language code',
  name: 'Language name',
  charset: 'Language charset',
  disclaimer: 'Language disclaimer',
};

function toLanguageData(raw: RawLanguage): LanguageData {
  return { code: raw.code, name: raw.name, charset: raw.charset, disclaimer: raw.disclaimer ?? '' };
}

/** Trims a code and throws unless it is non-blank and safe to put in the request path. */
function normaliseLanguageCode(code: string): string {
  assertRequired(code, LENGTH_LABELS.code);
  const trimmed = code.trim();
  if (!LANGUAGE_CODE_PATTERN.test(trimmed)) {
    throw new Error(`Language code "${code}" can only contain letters, digits, "-" and "_".`);
  }
  return trimmed;
}

function languagePath(code: string): string {
  return `/language/${code}`;
}

/** Whether two language codes match. Terminalfour matches codes without case. */
function isSameCode(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/**
 * Checks language values against the length limits from `GET /validationrule/language`, read
 * through a {@link ValidationRuleLoader} (cached, skipped when the rules can't be read).
 *
 * @internal
 */
export class LanguageValidationRules {
  private readonly loader: ValidationRuleLoader;

  constructor(httpClient: HttpClient) {
    this.loader = new ValidationRuleLoader(httpClient, 'language');
  }

  /** Throws when a value is longer than the instance allows. */
  async assertLengths(language: LanguageData): Promise<void> {
    const rules = await this.loader.load();
    for (const field of Object.keys(LENGTH_LABELS) as Array<keyof LanguageData>) {
      assertMaxLength(language[field], extractMaxLength(rules, field), LENGTH_LABELS[field]);
    }
  }
}

/**
 * A language read with `languages.get()`. Change `name`, `charset` or `disclaimer` and call
 * `save()`, or use `languages.update()`.
 */
export class Language implements LanguageData {
  readonly code: string;
  name: string;
  charset: string;
  disclaimer: string;
  private readonly _httpClient!: HttpClient;
  private readonly _rules!: LanguageValidationRules;

  /** @internal Construct via `t4.languages.get()` / `create()`. */
  constructor(raw: RawLanguage, httpClient: HttpClient, rules: LanguageValidationRules) {
    Object.defineProperty(this, '_httpClient', { value: httpClient, enumerable: false });
    Object.defineProperty(this, '_rules', { value: rules, enumerable: false });
    const data = toLanguageData(raw);
    this.code = data.code;
    this.name = data.name;
    this.charset = data.charset;
    this.disclaimer = data.disclaimer;
  }

  /**
   * Saves the name, charset and disclaimer. Name and charset are trimmed and can't be blank, and
   * every value is checked against the instance's length limits before anything is sent.
   */
  async save(): Promise<void> {
    assertNotEmptyIfPresent(this.name, LENGTH_LABELS.name);
    assertNotEmptyIfPresent(this.charset, LENGTH_LABELS.charset);
    const language: LanguageData = {
      code: this.code,
      name: this.name.trim(),
      charset: this.charset.trim(),
      disclaimer: this.disclaimer,
    };
    await this._rules.assertLengths(language);
    const saved = await this._httpClient.request<RawLanguage>({
      method: 'PUT',
      path: languagePath(this.code),
      body: { ...language, modified: true },
    });
    const stored = toLanguageData(saved ?? language);
    this.name = stored.name;
    this.charset = stored.charset;
    this.disclaimer = stored.disclaimer;
  }
}

/**
 * The instance's languages (`t4.languages`): list, read, create, update and delete. Language
 * codes are trimmed and may contain only letters, digits, `-` and `_`. Every method matches codes
 * without case, as Terminalfour does, and a returned `Language` carries the code as stored.
 */
export class LanguageResource {
  private readonly rules: LanguageValidationRules;

  constructor(private readonly httpClient: HttpClient) {
    this.rules = new LanguageValidationRules(httpClient);
  }

  /** Lists every language on the instance. */
  async list(): Promise<LanguageData[]> {
    const raw = await this.httpClient.request<RawLanguage[]>({ method: 'GET', path: '/language' });
    return raw.map(toLanguageData);
  }

  /**
   * Reads one language by code, matched without case. Returns a mutable `Language` with the code as
   * stored. The code is read from the list, because reading one language echoes the code as given.
   */
  async get(code: string): Promise<Language> {
    const requested = normaliseLanguageCode(code);
    const [raw, languages] = await Promise.all([
      this.httpClient.request<RawLanguage>({ method: 'GET', path: languagePath(requested) }),
      this.list(),
    ]);
    const stored = languages.find((language) => isSameCode(language.code, requested));
    return new Language({ ...raw, code: stored?.code ?? raw.code }, this.httpClient, this.rules);
  }

  /**
   * Adds a language. `charset` defaults to `'UTF-8'` and `disclaimer` to `''`. Code, name and
   * charset are trimmed; the charset isn't checked against a list. Throws before anything is sent
   * when a value is blank or too long, or when a language with the same code (in any case) exists.
   */
  async create(data: CreateLanguageData): Promise<Language> {
    const code = normaliseLanguageCode(data.code);
    assertRequired(data.name, LENGTH_LABELS.name);
    assertNotEmptyIfPresent(data.charset, LENGTH_LABELS.charset);
    const language: LanguageData = {
      code,
      name: data.name.trim(),
      charset: data.charset?.trim() ?? DEFAULT_CHARSET,
      disclaimer: data.disclaimer ?? '',
    };
    await this.rules.assertLengths(language);
    await this.assertCodeIsFree(code);
    const created = await this.httpClient.request<RawLanguage>({
      method: 'PUT',
      path: languagePath(code),
      body: language,
    });
    return new Language(created ?? language, this.httpClient, this.rules);
  }

  /**
   * Updates a language's name, charset or disclaimer (immutable pattern). The code is matched
   * without case and the language is saved under its stored code. Returns the saved `Language`.
   */
  async update(code: string, data: UpdateLanguageData): Promise<Language> {
    assertKnownKeys(data, LANGUAGE_UPDATE_OPTIONS, 'languages.update()');
    const language = await this.get(code);
    if (data.name !== undefined) language.name = data.name;
    if (data.charset !== undefined) language.charset = data.charset;
    if (data.disclaimer !== undefined) language.disclaimer = data.disclaimer;
    await language.save();
    return language;
  }

  /**
   * Deletes a language; the code is matched without case. As in the Terminalfour UI, translated
   * versions of content are removed from published pages on the next publish. They stay in
   * Terminalfour but can't be edited until the language is added again. The language is also
   * removed from every channel that publishes it, and adding it back doesn't add it to those
   * channels again.
   */
  async delete(code: string): Promise<void> {
    await this.httpClient.request<unknown>({ method: 'DELETE', path: languagePath(normaliseLanguageCode(code)) });
  }

  /** Throws when the instance already has a language with this code. Codes are compared without case, as Terminalfour does. */
  private async assertCodeIsFree(code: string): Promise<void> {
    const existing = await this.list();
    if (existing.some((language) => isSameCode(language.code, code))) {
      throw new Error(`Language "${code}" already exists`);
    }
  }
}
