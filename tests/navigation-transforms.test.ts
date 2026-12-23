import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NavigationResource } from '../src/resources/navigation-resource.js';
import { HttpClient } from '../src/http-client.js';
import type { RecordedCall } from './helpers.js';

type RawProperty = { value?: string; attribute?: string; navigationPropertyID?: number };

interface RawNavigationFixture {
  id: number;
  navigationType: string;
  navigationTypeName: string;
  values: Record<string, string>;
}

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

/** Builds a GET /navigation/{id} response whose properties carry the given values. */
function rawNavigation({ id, navigationType, navigationTypeName, values }: RawNavigationFixture) {
  const properties: Record<string, RawProperty> = {};
  for (const [key, value] of Object.entries(values)) {
    properties[key] = { value, attribute: key, navigationPropertyID: id };
  }
  return {
    id, name: `${navigationTypeName} ${id}`, description: '',
    navigationType, navigationTypeName,
    isEnabled: true, isPreviewModeEnabled: true, isCachingEnabled: false,
    date: '2024-05-01T10:00:00Z', editable: true, fullAccess: true,
    sharedGroupCount: 0, sharedGroups: [],
    primaryGroup: { id: 1, name: 'Sample Site' },
    properties,
  };
}

/** Serves the navigation object and any lookups, accepts every PUT, and records each request. */
function serve(http: HttpClient, raw: ReturnType<typeof rawNavigation>, lookups: Record<string, unknown> = {}): RecordedCall[] {
  const calls: RecordedCall[] = [];
  (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
    calls.push(opts);
    if (opts.method === 'PUT') return undefined;
    if (opts.path === `/navigation/${raw.id}`) return raw;
    if (opts.path in lookups) return lookups[opts.path];
    throw new Error(`Unexpected request ${opts.method} ${opts.path}`);
  });
  return calls;
}

function sentPut(calls: RecordedCall[]): RecordedCall {
  const put = calls.find((c) => c.method === 'PUT');
  if (!put) throw new Error('No PUT was sent');
  return put;
}

/** The `value` of every property in the PUT body, keyed by the API property key. */
function sentPropertyValues(calls: RecordedCall[]): Record<string, string> {
  const properties = (sentPut(calls).body?.properties ?? {}) as Record<string, { value: string }>;
  return Object.fromEntries(Object.entries(properties).map(([key, property]) => [key, property.value]));
}

const A2Z: RawNavigationFixture = {
  id: 181, navigationType: 'a2z', navigationTypeName: 'A to Z Navigation',
  values: {
    'start_level': '1', 'end_level': '3',
    'use_section_meta_data_element': 'no', 'section_meta_data_template': '',
    'sel_micro_site': '12',
    'before_menu': '<ul>', 'after_menu': '</ul>', 'before_item': '<li>', 'after_item': '</li>',
  },
};

const BREADCRUMBS: RawNavigationFixture = {
  id: 300, navigationType: 'breadcrumbs', navigationTypeName: 'Breadcrumbs',
  values: {
    'start-level': '0', 'end-level': '0',
    'use-links': 'no', 'link-current': 'no', 'hide-home': 'no', 'no-space': 'no',
    'over_spill_length': '0', 'over_spill_flag': 'no', 'breadcrumb-type': '10',
    'append-content-element': 'no', 'element-to-append': '',
    'separator-html': ' > ', 'before-html': '<nav>', 'after-html': '</nav>',
  },
};

const CSS_SELECTOR: RawNavigationFixture = {
  id: 400, navigationType: 'css-selector', navigationTypeName: 'CSS Selector',
  values: {
    'default-style-sheet': '11299', 'language': 'en',
    'style-sheet-1': '4767', 'branch-1-name': '', 'branch-1-root': '233',
    'style-sheet-2': '4768', 'branch-2-name': 'Homepage', 'branch-2-root': '',
  },
};

const GENERATE_FILE: RawNavigationFixture = {
  id: 500, navigationType: 'Generate File', navigationTypeName: 'Generate File',
  values: {
    'File Name': 'feed', 'Append Content ID': 'no', 'File Extension': '.json',
    'Base Directory': '/feeds', 'Formatter': 'json', 'Append Directory': 'yes', 'Media File': '4767',
  },
};

const LANGUAGE_SWITCHER: RawNavigationFixture = {
  id: 600, navigationType: 'languageswitcher', navigationTypeName: 'Language Switcher',
  values: {
    'lang-code': 'fr', 'always-output': 'no', 'image-link': 'no',
    'url': '', 'image-ext': '', 'image-properties': '',
    'before': '<li>', 'after': '</li>',
  },
};

const PAGINATION: RawNavigationFixture = {
  id: 700, navigationType: 'pagination', navigationTypeName: 'Pagination',
  values: {
    'template-list': '68', 'fetch-method': 'fetch-method-branch',
    'section': '233', 'level': '0', 'num-to-recurse': '2',
    'number-of-pieces': '10', 'max-number-of-pieces': '100', 'num-links-to-show': '5',
    'use-alt-formatter': 'yes', 'alt-formatter-type': 'text/summary', 'show-hidden-sections': 'no',
    'before-html': '<ul>', 'after-html': '</ul>',
    'before-pagination-html': '<nav>', 'after-pagination-html': '</nav>', 'between-pagination-html': ' | ',
  },
};

const PREVIOUS_NEXT: RawNavigationFixture = {
  id: 800, navigationType: 'previousNextFulltext', navigationTypeName: 'Previous/Next Fulltext Content',
  values: {
    'id_previous': 'false', 'id_next': 'false', 'id_previous_and_next': 'true',
    'id_custom_formatter': 'yes', 'id_custom_formatter_textarea': 'text/link',
    'id_skip_non_fulltext_content': 'no', 'id_next_navigation_with_previous_next_navigation': 'no',
    'id_same_template_restriction': 'yes', 'id_display_on_boundary': 'no', 'id_display_content_name_as_title': 'yes',
    'id_previous_html': '&laquo;', 'id_between_html': ' | ', 'id_next_html': '&raquo;',
  },
};

const SECTION_ITERATOR: RawNavigationFixture = {
  id: 900, navigationType: 'sectioniterator', navigationTypeName: 'Section Iterator',
  values: { 'before-html': '<ul>', 'between-html': '', 'after-html': '</ul>' },
};

const RELATED_SECTION_BRANCH: RawNavigationFixture = {
  id: 910, navigationType: 'relatedSectionBranch', navigationTypeName: 'Related Section Branch',
  values: { 'Name of child section': 'Related', 'Link Text': 'See also' },
};

const RETURN_TO_INDEX: RawNavigationFixture = {
  id: 920, navigationType: 'return-to-index', navigationTypeName: 'Return to Index',
  values: { 'link-text': 'Back', 'append-section-name': 'no', 'scroll-to-content': 'yes', 'link-target': '_self' },
};

const UNMATCHED_META_TYPE_ID = '14';
const META_LEVELS = [{ id: 3, name: 'description' }, { id: 7, name: 'og:title' }];
const META_LOOKUPS = { '/meta/level': META_LEVELS };

const SECTION_META_INFO: RawNavigationFixture = {
  id: 930, navigationType: 'meta', navigationTypeName: 'Section Meta Info',
  values: { 'meta-type': UNMATCHED_META_TYPE_ID, 'date-format': '', 'before-html': '<meta content="', 'after-html': '">' },
};

function withValues(fixture: RawNavigationFixture, values: Record<string, string>): RawNavigationFixture {
  return { ...fixture, values: { ...fixture.values, ...values } };
}

describe('navigation property transformers', () => {
  let http: HttpClient;
  let resource: NavigationResource;

  beforeEach(() => {
    http = mockHttpClient();
    resource = new NavigationResource(http);
  });

  describe('a-to-z', () => {
    it('reads a microsite ID as a number', async () => {
      serve(http, rawNavigation(A2Z));

      const nav = await resource.get(A2Z.id);

      expect(nav.properties.microSite).toBe(12);
    });

    it('sends section meta data and microsite flags set through update()', async () => {
      const calls = serve(http, rawNavigation(withValues(A2Z, { 'sel_micro_site': '' })));

      await resource.update(A2Z.id, { properties: { useSectionMetaData: true, microSite: 25 } });

      expect(sentPropertyValues(calls)).toEqual({
        'start_level': '1', 'end_level': '3',
        'use_section_meta_data_element': 'yes', 'section_meta_data_template': '',
        'sel_micro_site': '25',
        'before_menu': '<ul>', 'after_menu': '</ul>', 'before_item': '<li>', 'after_item': '</li>',
      });
    });
  });

  describe('breadcrumbs', () => {
    it('derives the overspill, breadcrumb type and append flags from maxLength and elementToAppend', async () => {
      const calls = serve(http, rawNavigation(BREADCRUMBS));

      await resource.update(BREADCRUMBS.id, {
        properties: {
          maxLength: 40, elementToAppend: 'Title', separator: ' / ',
          useLinks: true, linkCurrent: true, hideHome: true, noSpace: true,
        },
      });

      expect(sentPropertyValues(calls)).toEqual({
        'start-level': '0', 'end-level': '0',
        'use-links': 'yes', 'link-current': 'yes', 'hide-home': 'yes', 'no-space': 'yes',
        'over_spill_length': '40', 'over_spill_flag': 'yes', 'breadcrumb-type': '20',
        'append-content-element': 'yes', 'element-to-append': 'Title',
        'separator-html': ' / ', 'before-html': '<nav>', 'after-html': '</nav>',
      });
    });

    it('turns the derived flags off when maxLength and elementToAppend are cleared', async () => {
      const truncatingBreadcrumbs = withValues(BREADCRUMBS, {
        'use-links': 'yes', 'hide-home': 'yes',
        'over_spill_length': '50', 'over_spill_flag': 'yes', 'breadcrumb-type': '20',
        'append-content-element': 'yes', 'element-to-append': 'Title',
      });
      const calls = serve(http, rawNavigation(truncatingBreadcrumbs));

      await resource.update(BREADCRUMBS.id, {
        properties: { maxLength: 0, elementToAppend: '', useLinks: false, hideHome: false, startLevel: 2, endLevel: 4 },
      });

      expect(sentPropertyValues(calls)).toMatchObject({
        'start-level': '2', 'end-level': '4',
        'use-links': 'no', 'hide-home': 'no',
        'over_spill_length': '0', 'over_spill_flag': 'no', 'breadcrumb-type': '10',
        'append-content-element': 'no', 'element-to-append': '',
      });
    });
  });

  describe('css-selector', () => {
    it('reads numbered branch properties into a branches array', async () => {
      serve(http, rawNavigation(CSS_SELECTOR));

      const nav = await resource.get(CSS_SELECTOR.id);

      expect(nav.properties).toEqual({
        defaultStylesheet: 11299,
        language: 'en',
        branches: [
          { stylesheet: 4767, rootSection: 233 },
          { stylesheet: 4768, name: 'Homepage' },
        ],
      });
    });

    it('stops reading branches at the first empty stylesheet slot', async () => {
      const oneBranchWithEmptySlot = withValues(CSS_SELECTOR, {
        'style-sheet-1': '4767', 'branch-1-name': 'Homepage', 'branch-1-root': '',
        'style-sheet-2': '', 'branch-2-name': '', 'branch-2-root': '',
      });
      serve(http, rawNavigation(oneBranchWithEmptySlot));

      const nav = await resource.get(CSS_SELECTOR.id);

      expect(nav.properties.branches).toEqual([{ stylesheet: 4767, name: 'Homepage' }]);
    });

    it('omits branches when the object has no branch properties', async () => {
      serve(http, rawNavigation({ ...CSS_SELECTOR, values: { 'default-style-sheet': '11299', 'language': 'en' } }));

      const nav = await resource.get(CSS_SELECTOR.id);

      expect(nav.properties).toEqual({ defaultStylesheet: 11299, language: 'en' });
    });

    it('writes each branch back to its numbered stylesheet, name and root properties', async () => {
      const calls = serve(http, rawNavigation(CSS_SELECTOR));

      await resource.update(CSS_SELECTOR.id, {
        properties: { branches: [{ stylesheet: 5001, name: 'News' }, { stylesheet: 5002, rootSection: 310 }] },
      });

      expect(sentPropertyValues(calls)).toEqual({
        'default-style-sheet': '11299', 'language': 'en',
        'style-sheet-1': '5001', 'branch-1-name': 'News', 'branch-1-root': '',
        'style-sheet-2': '5002', 'branch-2-name': '', 'branch-2-root': '310',
      });
    });

    it('sends only the default stylesheet and language when branches is empty', async () => {
      const calls = serve(http, rawNavigation(CSS_SELECTOR));

      await resource.update(CSS_SELECTOR.id, { properties: { branches: [], defaultStylesheet: 11300 } });

      expect(sentPropertyValues(calls)).toEqual({ 'default-style-sheet': '11300', 'language': 'en' });
    });
  });

  describe('generate-file', () => {
    it('reads an unset media file, sent by the API as an empty object, as null', async () => {
      const raw = rawNavigation(GENERATE_FILE);
      raw.properties['Media File'] = {};
      serve(http, raw);

      const nav = await resource.get(GENERATE_FILE.id);

      expect(nav.properties.mediaFile).toBeNull();
    });

    it('writes every property back to its space-separated API key', async () => {
      const calls = serve(http, rawNavigation(GENERATE_FILE));

      await resource.update(GENERATE_FILE.id, {
        properties: { fileName: 'events', appendContentId: true, appendDirectory: false, layout: 'xml', mediaFile: 4800 },
      });

      expect(sentPropertyValues(calls)).toEqual({
        'File Name': 'events', 'Append Content ID': 'yes', 'File Extension': '.json',
        'Base Directory': '/feeds', 'Formatter': 'xml', 'Append Directory': 'no', 'Media File': '4800',
      });
    });

    it('leaves the media file out of the request when it is cleared to null', async () => {
      const calls = serve(http, rawNavigation(GENERATE_FILE));

      await resource.update(GENERATE_FILE.id, { properties: { mediaFile: null } });

      expect(sentPropertyValues(calls)).not.toHaveProperty('Media File');
      expect(sentPropertyValues(calls)['File Name']).toBe('feed');
    });
  });

  describe('language-switcher', () => {
    it('writes every property back to its API key with image-link off when no image field is set', async () => {
      const calls = serve(http, rawNavigation(LANGUAGE_SWITCHER));

      await resource.update(LANGUAGE_SWITCHER.id, { properties: { langCode: 'de', alwaysOutput: true } });

      expect(sentPropertyValues(calls)).toEqual({
        'lang-code': 'de', 'always-output': 'yes', 'image-link': 'no',
        'url': '', 'image-ext': '', 'image-properties': '',
        'before': '<li>', 'after': '</li>',
      });
    });

    it.each([
      ['imageUrl', '/flags/'],
      ['imageExtension', '.png'],
      ['imageProperties', 'width="16"'],
    ])('turns image-link on when only %s is set', async (field, value) => {
      const calls = serve(http, rawNavigation(LANGUAGE_SWITCHER));

      await resource.update(LANGUAGE_SWITCHER.id, { properties: { [field]: value } });

      expect(sentPropertyValues(calls)['image-link']).toBe('yes');
    });
  });

  describe('pagination', () => {
    it('writes every property back to its API key', async () => {
      const calls = serve(http, rawNavigation(PAGINATION));

      await resource.update(PAGINATION.id, { properties: { searchHiddenSections: true, contentItemsPerPage: 20 } });

      expect(sentPropertyValues(calls)).toEqual({
        'template-list': '68', 'fetch-method': 'fetch-method-branch',
        'section': '233', 'level': '0', 'num-to-recurse': '2',
        'number-of-pieces': '20', 'max-number-of-pieces': '100', 'num-links-to-show': '5',
        'use-alt-formatter': 'yes', 'alt-formatter-type': 'text/summary', 'show-hidden-sections': 'yes',
        'before-html': '<ul>', 'after-html': '</ul>',
        'before-pagination-html': '<nav>', 'after-pagination-html': '</nav>', 'between-pagination-html': ' | ',
      });
    });

    it.each([
      ['current', 'fetch-method-current'],
      ['current-branch', 'fetch-method-current-branch'],
      ['branch', 'fetch-method-branch'],
      ['branch-at-level', 'fetch-method-branch-at-level'],
      ['section', 'fetch-method-section'],
    ])('sends fetchMethod %s as %s', async (fetchMethod, apiValue) => {
      const calls = serve(http, rawNavigation(PAGINATION));

      await resource.update(PAGINATION.id, { properties: { fetchMethod } });

      expect(sentPropertyValues(calls)['fetch-method']).toBe(apiValue);
    });

    it('turns the alternative layout flag off when altLayoutName is cleared', async () => {
      const calls = serve(http, rawNavigation(PAGINATION));

      await resource.update(PAGINATION.id, { properties: { altLayoutName: '' } });

      expect(sentPropertyValues(calls)).toMatchObject({ 'use-alt-formatter': 'no', 'alt-formatter-type': '' });
    });
  });

  describe('previous-next-fulltext', () => {
    it.each([
      ['previous', { 'id_previous': 'true', 'id_next': 'false', 'id_previous_and_next': 'false' }],
      ['next', { 'id_previous': 'false', 'id_next': 'true', 'id_previous_and_next': 'false' }],
      ['both', { 'id_previous': 'false', 'id_next': 'false', 'id_previous_and_next': 'true' }],
    ])('reads type %s from the three API flags', async (expectedType, flags) => {
      serve(http, rawNavigation(withValues(PREVIOUS_NEXT, flags)));

      const nav = await resource.get(PREVIOUS_NEXT.id);

      expect(nav.properties.type).toBe(expectedType);
    });

    it.each([
      ['previous', { 'id_previous': 'true', 'id_next': 'false', 'id_previous_and_next': 'false' }],
      ['next', { 'id_previous': 'false', 'id_next': 'true', 'id_previous_and_next': 'false' }],
      ['both', { 'id_previous': 'false', 'id_next': 'false', 'id_previous_and_next': 'true' }],
    ])('expands type %s into the three API flags', async (type, flags) => {
      const calls = serve(http, rawNavigation(PREVIOUS_NEXT));

      await resource.update(PREVIOUS_NEXT.id, { properties: { type } });

      expect(sentPropertyValues(calls)).toMatchObject(flags);
    });

    it('writes every property back to its id_ prefixed API key', async () => {
      const calls = serve(http, rawNavigation(PREVIOUS_NEXT));

      await resource.update(PREVIOUS_NEXT.id, {
        properties: {
          type: 'next', altLayoutName: '',
          skipNonFulltextContent: true, onlyLinkToContentWithNav: true, sameContentTypeRestriction: false,
          displayOnBoundary: true, displayContentNameAsTitle: false, nextHtml: 'Next',
        },
      });

      expect(sentPropertyValues(calls)).toEqual({
        'id_previous': 'false', 'id_next': 'true', 'id_previous_and_next': 'false',
        'id_custom_formatter': 'no', 'id_custom_formatter_textarea': '',
        'id_skip_non_fulltext_content': 'yes', 'id_next_navigation_with_previous_next_navigation': 'yes',
        'id_same_template_restriction': 'no', 'id_display_on_boundary': 'yes', 'id_display_content_name_as_title': 'no',
        'id_previous_html': '&laquo;', 'id_between_html': ' | ', 'id_next_html': 'Next',
      });
    });

    it('keeps the custom formatter flag on while altLayoutName is set', async () => {
      const calls = serve(http, rawNavigation(PREVIOUS_NEXT));

      await resource.update(PREVIOUS_NEXT.id, { properties: { previousHtml: 'Previous' } });

      expect(sentPropertyValues(calls)).toMatchObject({
        'id_custom_formatter': 'yes', 'id_custom_formatter_textarea': 'text/link',
        'id_same_template_restriction': 'yes', 'id_display_content_name_as_title': 'yes',
      });
    });
  });

  describe('section-iterator, related-section-branch and return-to-index', () => {
    it('writes section iterator HTML back to its API keys', async () => {
      const calls = serve(http, rawNavigation(SECTION_ITERATOR));

      await resource.update(SECTION_ITERATOR.id, { properties: { betweenHtml: '<li class="sep"></li>' } });

      expect(sentPropertyValues(calls)).toEqual({
        'before-html': '<ul>', 'between-html': '<li class="sep"></li>', 'after-html': '</ul>',
      });
    });

    it('writes related section branch properties back to their space-separated API keys', async () => {
      const calls = serve(http, rawNavigation(RELATED_SECTION_BRANCH));

      await resource.update(RELATED_SECTION_BRANCH.id, { properties: { linkText: 'Related pages' } });

      expect(sentPropertyValues(calls)).toEqual({ 'Name of child section': 'Related', 'Link Text': 'Related pages' });
    });

    it('writes return to index booleans as yes and no', async () => {
      const calls = serve(http, rawNavigation(RETURN_TO_INDEX));

      await resource.update(RETURN_TO_INDEX.id, {
        properties: { appendSectionName: true, scrollToContent: false, linkTarget: '_blank' },
      });

      expect(sentPropertyValues(calls)).toEqual({
        'link-text': 'Back', 'append-section-name': 'yes', 'scroll-to-content': 'no', 'link-target': '_blank',
      });
    });

    it('sends each property with its original attribute name and the navigation ID', async () => {
      const calls = serve(http, rawNavigation(RETURN_TO_INDEX));

      await resource.update(RETURN_TO_INDEX.id, { properties: { linkText: 'Back to list' } });

      const put = sentPut(calls);
      expect(put.path).toBe(`/navigation/${RETURN_TO_INDEX.id}`);
      expect(put.body?.properties).toEqual({
        'link-text': { value: 'Back to list', attribute: 'link-text', navigationPropertyID: RETURN_TO_INDEX.id },
        'append-section-name': { value: 'no', attribute: 'append-section-name', navigationPropertyID: RETURN_TO_INDEX.id },
        'scroll-to-content': { value: 'yes', attribute: 'scroll-to-content', navigationPropertyID: RETURN_TO_INDEX.id },
        'link-target': { value: '_self', attribute: 'link-target', navigationPropertyID: RETURN_TO_INDEX.id },
      });
    });
  });

  describe('section-meta-info', () => {
    it('sends the stored meta type ID when it has no matching meta level', async () => {
      const calls = serve(http, rawNavigation(SECTION_META_INFO), META_LOOKUPS);

      await resource.update(SECTION_META_INFO.id, { properties: { dateFormat: 'dd.MM.yyyy' } });

      expect(sentPropertyValues(calls)).toEqual({
        'meta-type': UNMATCHED_META_TYPE_ID, 'date-format': 'dd.MM.yyyy',
        'before-html': '<meta content="', 'after-html': '">',
      });
    });

    it('sends the meta level ID when the object is saved unchanged after get()', async () => {
      const calls = serve(http, rawNavigation(withValues(SECTION_META_INFO, { 'meta-type': '7' })), META_LOOKUPS);
      const nav = await resource.get(SECTION_META_INFO.id);
      expect(nav.properties.metaType).toBe('og:title');

      await nav.save();

      expect(sentPropertyValues(calls)['meta-type']).toBe('7');
    });

    it('resolves a changed meta level name to its ID, in any letter case, through update()', async () => {
      const calls = serve(http, rawNavigation(withValues(SECTION_META_INFO, { 'meta-type': '7' })), META_LOOKUPS);

      await resource.update(SECTION_META_INFO.id, { properties: { metaType: 'Description' } });

      expect(sentPropertyValues(calls)['meta-type']).toBe('3');
    });

    it('throws on an unknown meta level name, listing the valid names, and sends no PUT', async () => {
      const calls = serve(http, rawNavigation(withValues(SECTION_META_INFO, { 'meta-type': '7' })), META_LOOKUPS);
      const nav = await resource.get(SECTION_META_INFO.id);
      nav.properties.metaType = 'og:titel';

      await expect(nav.save()).rejects.toThrow('Invalid metaType "og:titel". Valid options: "description", "og:title"');
      expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    });
  });

  describe('defaults on save()', () => {
    it.each([
      ['a-to-z', A2Z, {}, {
        'start_level': '0', 'end_level': '0',
        'use_section_meta_data_element': 'no', 'section_meta_data_template': '', 'sel_micro_site': '',
        'before_menu': '', 'after_menu': '', 'before_item': '', 'after_item': '',
      }],
      ['breadcrumbs', BREADCRUMBS, {}, {
        'start-level': '0', 'end-level': '0',
        'use-links': 'no', 'link-current': 'no', 'hide-home': 'no', 'no-space': 'no',
        'over_spill_length': '0', 'over_spill_flag': 'no', 'breadcrumb-type': '10',
        'append-content-element': 'no', 'element-to-append': '',
        'separator-html': '', 'before-html': '', 'after-html': '',
      }],
      ['css-selector', CSS_SELECTOR, {}, { 'default-style-sheet': '', 'language': '' }],
      ['generate-file', GENERATE_FILE, {}, {
        'File Name': '', 'Append Content ID': 'no', 'File Extension': '',
        'Base Directory': '', 'Formatter': '', 'Append Directory': 'no',
      }],
      ['language-switcher', LANGUAGE_SWITCHER, {}, {
        'lang-code': '', 'always-output': 'no', 'image-link': 'no',
        'url': '', 'image-ext': '', 'image-properties': '', 'before': '', 'after': '',
      }],
      ['pagination', PAGINATION, {}, {
        'template-list': '0', 'fetch-method': 'fetch-method-current',
        'section': '0', 'level': '0', 'num-to-recurse': '0',
        'number-of-pieces': '0', 'max-number-of-pieces': '0', 'num-links-to-show': '0',
        'use-alt-formatter': 'no', 'alt-formatter-type': '', 'show-hidden-sections': 'no',
        'before-html': '', 'after-html': '',
        'before-pagination-html': '', 'after-pagination-html': '', 'between-pagination-html': '',
      }],
      ['previous-next-fulltext', PREVIOUS_NEXT, {}, {
        'id_previous': 'true', 'id_next': 'false', 'id_previous_and_next': 'false',
        'id_custom_formatter': 'no', 'id_custom_formatter_textarea': '',
        'id_skip_non_fulltext_content': 'no', 'id_next_navigation_with_previous_next_navigation': 'no',
        'id_same_template_restriction': 'no', 'id_display_on_boundary': 'no', 'id_display_content_name_as_title': 'no',
        'id_previous_html': '', 'id_between_html': '', 'id_next_html': '',
      }],
      ['section-iterator', SECTION_ITERATOR, {}, { 'before-html': '', 'between-html': '', 'after-html': '' }],
      ['related-section-branch', RELATED_SECTION_BRANCH, {}, { 'Name of child section': '', 'Link Text': '' }],
      ['return-to-index', RETURN_TO_INDEX, {}, {
        'link-text': '', 'append-section-name': 'no', 'scroll-to-content': 'no', 'link-target': '',
      }],
      ['section-meta-info', SECTION_META_INFO, META_LOOKUPS, {
        'meta-type': '', 'date-format': '', 'before-html': '', 'after-html': '',
      }],
    ])('sends documented defaults for every property removed from a %s object', async (_type, fixture, lookups, expected) => {
      const calls = serve(http, rawNavigation(fixture), lookups);
      const nav = await resource.get(fixture.id);

      nav.properties = {};
      await nav.save();

      expect(sentPropertyValues(calls)).toEqual(expected);
    });
  });
});
