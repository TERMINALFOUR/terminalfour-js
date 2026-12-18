import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NavigationResource } from '../src/resources/navigation-resource.js';
import { HttpClient } from '../src/http-client.js';

type RawPropertyValues = Record<string, string | undefined>;
type ContentTypeElement = { name: string; alias?: string };
type SentProperty = { value: string; attribute: string; navigationPropertyID: number };
type RequestOptions = { method: string; path: string; body?: unknown };

const TOP_STORIES_ID = 980;
const SITE_MAP_ID = 990;
const SECTION_DETAILS_ID = 1000;
const RELATED_CONTENT_ID = 1100;
const LINK_MENU_ID = 1200;
const PUBLISH_ONE_FILE_ID = 1300;
const TOP_CONTENT_ID = 1400;
const KEYWORD_SEARCH_ID = 1500;
const UNTYPED_ID = 1600;

const KEYWORD_CONTENT_TYPE_ID = 343;
const SEARCH_CONTENT_TYPE_ID = 67;
const PUBLISH_CONTENT_TYPE_ID = 38;

const TOP_STORIES_VALUES: RawPropertyValues = {
  'section': '237',
  'numtoshow': '10',
  'link-to-fulltext': 'yes',
  'title': 'Latest',
  'before-menu-html': '<ul>',
  'after-menu-html': '</ul>',
  'before-html': '<li>',
  'after-html': '</li>',
};

const SITE_MAP_VALUES: RawPropertyValues = {
  'section': '0',
  'levels': '5',
  'show_relative_child_sections': 'yes',
  'enable_content_count': 'yes',
  'template_type': '67',
  'max_levels_to_count': '10',
  'count_recursively': 'yes',
  'html_before_content_count': '(',
  'html_after_content_count': ')',
};

const SECTION_DETAILS_VALUES: RawPropertyValues = {
  'details-method': 'details-method-current',
  'level': '0',
  'section': '0',
  'display-type': 'display-type-id',
};

const RELATED_CONTENT_VALUES: RawPropertyValues = {
  'fetch-method': 'fetch-method-current',
  'relatedcontent-type': 'rc',
  'title': 'Related',
  'before-html': '',
  'after-html': '',
  'use-alt-formatter': 'no',
  'alt-formatter-type': '',
  'section': '0',
  'fetch-child': undefined,
  'template-ids': '',
  'number-of-pieces': '0',
  'recurse-child-section': 'no',
  'search-upwards': 'no',
  'more-link': 'no',
  'more-link-text': undefined,
  'levels-to-recurse': undefined,
  'show-name-when-hidden': 'no',
};

const LINK_MENU_VALUES: RawPropertyValues = {
  'menutype': 'branch',
  'menu-display-type': 'menu-display-normal',
  'level': '2',
  'numtorecurse': '3',
  'link-display-type': 'link-display-ul',
  'show-non-current-children': 'yes',
  'class_current_branch': 'yes',
  'make-section-link': 'no',
  'title-prepend-sect': 'no',
  'display-specific-branch': 'no',
  'specific-branch-id': '0',
  'sib-if-no-children': 'no',
  'anc-if-no-children': 'no',
  'title': 'Nav',
  'before-menu-html': '<ul>',
  'after-menu-html': '</ul>',
  'before-html': '<li>',
  'after-html': '</li>',
  'between-link': '',
};

const PUBLISH_ONE_FILE_VALUES: RawPropertyValues = {
  'template-list': '38',
  'content-type-section': 'no',
  'start-section-element': '',
  'show-hidden-sections': 'yes',
  'levels-to-recurse': '10',
  'before-html': '<div>',
  'after-html': '</div>',
  'show-section-name': 'yes',
  'show-name-for-hidden': 'yes',
  'before-section-name': '<h3>',
  'after-section-name': '</h3>',
  'surrounding-style': '344',
  'use-alt-formatter': 'yes',
  'alt-formatter-type': 'text/foo',
  'enable-caching': 'yes',
  'pagination-across-pages': 'yes',
  'content-per-page': '10',
  'before-pagination-html': '<nav>',
  'between-pagination-html': '|',
  'after-pagination-html': '</nav>',
  'start-section': '7725',
};

const TOP_CONTENT_VALUES: RawPropertyValues = {
  'fetch-method': 'fetch-method-section',
  'section': '237',
  'template-ids': '67,151',
  'channel-id': '5',
  'upcoming-content': 'yes',
  'pub-element': 'Date released',
  'date_ordered_content': 'no',
  'number-of-pieces': '5',
  'starting-content': '10',
  'use-alt-formatter': 'yes',
  'alt-formatter-type': 'text/foo',
  'title': 'Title',
  'before-html': '<ul>',
  'after-html': '</ul>',
};

const KEYWORD_SEARCH_VALUES: RawPropertyValues = {
  'fetch-method': 'fetch-method-section',
  'narrow-on-fulltext': 'yes',
  'template-list-get': '343',
  'template-element-get': 'Cascading List,Keyword Selector',
  'search-fetch-method': 'fetch-method-section',
  'section': '233',
  'search-section': '7805',
  'template-element-for-search-section': '',
  'level': '0',
  'num-to-recurse': '0',
  'template-list-search': '67',
  'template-element-search': 'Finditems',
  'number-of-pieces': '10',
  'order-by': 'order-name',
  'order-by-date-element': 'no',
  'order-by-date-element-name': '',
  'show-upcoming-content': 'no',
  'show-hidden-sections': 'yes',
  'match-composite-keywords': 'yes',
  'match-sub-items': 'yes',
  'cross-language-searching-enabled': 'yes',
  'cross-language-searching-languages': 'en,es',
  'use-alt-formatter': 'yes',
  'alt-formatter-type': 'text/bar',
  'before-html': '<div>',
  'after-html': '</div>',
  'pagination-enabled': 'yes',
  'content-per-page': '20',
  'before-pagination-html': '<nav>',
  'between-pagination-html': '|',
  'after-pagination-html': '</nav>',
};

const KEYWORD_CONTENT_TYPE_ELEMENTS: ContentTypeElement[] = [
  { name: 'Cascading List', alias: 'Cascading List' },
  { name: 'Keyword Selector', alias: 'Keyword Selector' },
  { name: 'FindItems_1', alias: 'FindItems' },
];

const SEARCH_CONTENT_TYPE_ELEMENTS: ContentTypeElement[] = [
  { name: 'Finditems', alias: 'Finditems' },
];

const KEYWORD_CONTENT_TYPES: Record<number, ContentTypeElement[]> = {
  [KEYWORD_CONTENT_TYPE_ID]: KEYWORD_CONTENT_TYPE_ELEMENTS,
  [SEARCH_CONTENT_TYPE_ID]: SEARCH_CONTENT_TYPE_ELEMENTS,
};

function mockHttpClient() {
  return { request: vi.fn() } as unknown as HttpClient;
}

/** Builds a `GET /navigation/{id}` response. An `undefined` value models a property the API returns without a `value`. */
function rawNavigation(id: number, navigationType: string, values: RawPropertyValues) {
  const properties = Object.fromEntries(
    Object.entries(values).map(([attribute, value]) => [
      attribute,
      value === undefined
        ? { attribute, navigationPropertyID: id }
        : { value, attribute, navigationPropertyID: id },
    ]),
  );
  return {
    id, name: `Navigation ${id}`, description: '',
    navigationType, isEnabled: true, isPreviewModeEnabled: true, isCachingEnabled: false,
    isXHTMLCompliant: false, fullAccess: true, editable: true,
    sharedGroupCount: 0, sharedGroups: [], primaryGroup: { id: 1, name: 'Sample Site' },
    properties,
  };
}

/** The values the API would hand back for each property, with valueless properties read as ''. */
function valuesAsSaved(values: RawPropertyValues): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value ?? '']));
}

type RawNavigation = ReturnType<typeof rawNavigation>;

const topStories = (overrides: RawPropertyValues = {}) =>
  rawNavigation(TOP_STORIES_ID, 'topstories', { ...TOP_STORIES_VALUES, ...overrides });
const siteMap = (overrides: RawPropertyValues = {}) =>
  rawNavigation(SITE_MAP_ID, 'sitemap', { ...SITE_MAP_VALUES, ...overrides });
const sectionDetails = (overrides: RawPropertyValues = {}) =>
  rawNavigation(SECTION_DETAILS_ID, 'sectiondetails', { ...SECTION_DETAILS_VALUES, ...overrides });
const relatedContent = (overrides: RawPropertyValues = {}) =>
  rawNavigation(RELATED_CONTENT_ID, 'relatedcontent', { ...RELATED_CONTENT_VALUES, ...overrides });
const linkMenu = (overrides: RawPropertyValues = {}) =>
  rawNavigation(LINK_MENU_ID, 'linkmenu', { ...LINK_MENU_VALUES, ...overrides });
const publishOneFile = (overrides: RawPropertyValues = {}) =>
  rawNavigation(PUBLISH_ONE_FILE_ID, 'publishonefile', { ...PUBLISH_ONE_FILE_VALUES, ...overrides });
const topContent = (overrides: RawPropertyValues = {}) =>
  rawNavigation(TOP_CONTENT_ID, 'topcontent', { ...TOP_CONTENT_VALUES, ...overrides });
const keywordSearch = (overrides: RawPropertyValues = {}) =>
  rawNavigation(KEYWORD_SEARCH_ID, 'keyword', { ...KEYWORD_SEARCH_VALUES, ...overrides });

describe('navigation content transforms', () => {
  let http: HttpClient;
  let resource: NavigationResource;

  beforeEach(() => {
    http = mockHttpClient();
    resource = new NavigationResource(http);
  });

  function requestMock() {
    return http.request as ReturnType<typeof vi.fn>;
  }

  function mockApi(raw: RawNavigation, contentTypes: Record<number, ContentTypeElement[]> = {}) {
    requestMock().mockImplementation(async (opts: RequestOptions) => {
      if (opts.method === 'GET' && opts.path === `/navigation/${raw.id}`) return raw;
      if (opts.method === 'PUT' && opts.path === `/navigation/${raw.id}`) return undefined;
      const contentTypeMatch = /^\/contenttype\/(\d+)$/.exec(opts.path);
      const elements = contentTypeMatch ? contentTypes[Number(contentTypeMatch[1])] : undefined;
      if (opts.method === 'GET' && elements) return { id: Number(contentTypeMatch![1]), contentTypeElements: elements };
      throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
    });
  }

  function putRequest(): RequestOptions {
    const putCall = requestMock().mock.calls.find((c: unknown[]) => (c[0] as RequestOptions).method === 'PUT');
    expect(putCall).toBeDefined();
    return putCall![0] as RequestOptions;
  }

  function sentProperties(): Record<string, SentProperty> {
    return (putRequest().body as { properties: Record<string, SentProperty> }).properties;
  }

  function sentPropertyValues(): Record<string, string> {
    return Object.fromEntries(Object.entries(sentProperties()).map(([key, prop]) => [key, prop.value]));
  }

  async function getProperties(raw: RawNavigation, contentTypes?: Record<number, ContentTypeElement[]>) {
    mockApi(raw, contentTypes);
    const nav = await resource.get(raw.id);
    return nav.properties;
  }

  async function saveWithChanges(
    raw: RawNavigation,
    changes: Record<string, unknown>,
    contentTypes?: Record<number, ContentTypeElement[]>,
  ): Promise<Record<string, string>> {
    mockApi(raw, contentTypes);
    const nav = await resource.get(raw.id);
    Object.assign(nav.properties, changes);
    await nav.save();
    return sentPropertyValues();
  }

  async function saveWithPropertiesRemoved(
    raw: RawNavigation,
    contentTypes?: Record<number, ContentTypeElement[]>,
  ): Promise<Record<string, string>> {
    mockApi(raw, contentTypes);
    const nav = await resource.get(raw.id);
    nav.properties = {};
    await nav.save();
    return sentPropertyValues();
  }

  describe('saving unchanged objects', () => {
    it.each([
      ['top-stories', topStories, TOP_STORIES_VALUES, undefined],
      ['site-map', siteMap, SITE_MAP_VALUES, undefined],
      ['section-details', sectionDetails, SECTION_DETAILS_VALUES, undefined],
      ['related-content', relatedContent, RELATED_CONTENT_VALUES, undefined],
      ['publish-to-one-file', publishOneFile, PUBLISH_ONE_FILE_VALUES, undefined],
      ['top-content', topContent, TOP_CONTENT_VALUES, undefined],
      ['keyword-search', keywordSearch, KEYWORD_SEARCH_VALUES, KEYWORD_CONTENT_TYPES],
    ])('%s sends back the values it was read with', async (_type, build, values, contentTypes) => {
      const sent = await saveWithChanges(build(), {}, contentTypes);
      expect(sent).toEqual(valuesAsSaved(values));
    });

    it('link-menu sends back the values it was read with, except link-display-type (known bug #136)', async () => {
      const sent = await saveWithChanges(linkMenu(), {});
      const { 'link-display-type': _linkDisplayType, ...comparableValues } = valuesAsSaved(LINK_MENU_VALUES);
      expect(sent).toMatchObject(comparableValues);
    });

    it('sends each property under its original key with attribute and navigation id', async () => {
      await saveWithChanges(topStories(), {});

      expect(putRequest().path).toBe(`/navigation/${TOP_STORIES_ID}`);
      expect(sentProperties()['link-to-fulltext']).toEqual({
        value: 'yes', attribute: 'link-to-fulltext', navigationPropertyID: TOP_STORIES_ID,
      });
    });
  });

  describe('saving with every property removed sends the documented defaults', () => {
    it.each([
      ['top-stories', topStories, {
        'section': '0', 'numtoshow': '0', 'link-to-fulltext': 'no', 'title': '',
        'before-menu-html': '', 'after-menu-html': '', 'before-html': '', 'after-html': '',
      }],
      ['site-map', siteMap, {
        'section': '0', 'levels': '0', 'show_relative_child_sections': 'no', 'enable_content_count': 'no',
        'template_type': '0', 'max_levels_to_count': '', 'count_recursively': 'no',
        'html_before_content_count': '', 'html_after_content_count': '',
      }],
      ['section-details', sectionDetails, {
        'details-method': 'details-method-current', 'level': '0', 'section': '0', 'display-type': 'display-type-id',
      }],
      ['related-content', relatedContent, {
        'fetch-method': 'fetch-method-current', 'relatedcontent-type': 'rc', 'section': '0', 'fetch-child': '',
        'template-ids': '', 'number-of-pieces': '0', 'recurse-child-section': 'no', 'use-alt-formatter': 'no',
        'alt-formatter-type': '', 'title': '', 'before-html': '', 'after-html': '', 'search-upwards': 'no',
        'more-link': 'no', 'more-link-text': '', 'levels-to-recurse': '', 'show-name-when-hidden': 'no',
      }],
      ['publish-to-one-file', publishOneFile, {
        'template-list': '0', 'content-type-section': 'no', 'start-section': '0', 'start-section-element': '',
        'show-hidden-sections': 'no', 'levels-to-recurse': '1', 'before-html': '', 'after-html': '',
        'show-section-name': 'no', 'show-name-for-hidden': 'no', 'before-section-name': '', 'after-section-name': '',
        'surrounding-style': '', 'use-alt-formatter': 'no', 'alt-formatter-type': '', 'enable-caching': 'yes',
        'pagination-across-pages': 'no', 'content-per-page': '0', 'before-pagination-html': '',
        'between-pagination-html': '', 'after-pagination-html': '',
      }],
      ['top-content', topContent, {
        'fetch-method': 'fetch-method-current', 'section': '0', 'template-ids': '', 'channel-id': '0',
        'upcoming-content': 'no', 'pub-element': '', 'date_ordered_content': 'no', 'number-of-pieces': '0',
        'starting-content': '0', 'use-alt-formatter': 'no', 'alt-formatter-type': '', 'title': '',
        'before-html': '', 'after-html': '',
      }],
    ])('%s', async (_type, build, expected) => {
      const sent = await saveWithPropertiesRemoved(build());
      expect(sent).toEqual(expected);
    });

    it("keyword-search, with number-of-pieces sent as '' (known bug #126)", async () => {
      const sent = await saveWithPropertiesRemoved(keywordSearch(), KEYWORD_CONTENT_TYPES);
      expect(sent).toEqual({
        'fetch-method': 'fetch-method-current', 'narrow-on-fulltext': 'no', 'template-list-get': '-1',
        'template-element-get': '', 'search-fetch-method': 'fetch-method-section', 'section': '0',
        'search-section': '0', 'template-element-for-search-section': '', 'level': '0', 'num-to-recurse': '0',
        'template-list-search': '-1', 'template-element-search': '', 'number-of-pieces': '',
        'order-by': 'order-name', 'order-by-date-element': 'no', 'order-by-date-element-name': '',
        'show-upcoming-content': 'no', 'show-hidden-sections': 'no', 'match-composite-keywords': 'no',
        'match-sub-items': 'no', 'cross-language-searching-enabled': 'no', 'cross-language-searching-languages': '',
        'use-alt-formatter': 'no', 'alt-formatter-type': '', 'before-html': '', 'after-html': '',
        'pagination-enabled': 'no', 'content-per-page': '0', 'before-pagination-html': '',
        'between-pagination-html': '', 'after-pagination-html': '',
      });
    });

    it('link-menu', async () => {
      const sent = await saveWithPropertiesRemoved(linkMenu());
      expect(sent).toMatchObject({
        'menutype': 'branch', 'menu-display-type': 'menu-display-normal', 'level': '0', 'numtorecurse': '1',
        'show-non-current-children': 'no', 'class_current_branch': 'no', 'make-section-link': 'no',
        'title-prepend-sect': 'no', 'display-specific-branch': 'no', 'specific-branch-id': '0',
        'sib-if-no-children': 'no', 'anc-if-no-children': 'no', 'title': '', 'before-menu-html': '',
        'after-menu-html': '', 'before-html': '', 'after-html': '', 'between-link': '',
      });
    });
  });

  describe('top-stories save', () => {
    it('writes changed values as API strings', async () => {
      const sent = await saveWithChanges(topStories(), {
        section: 500, numToShow: 3, linkToFulltext: false, title: 'News',
        beforeMenuHtml: '<ol>', afterMenuHtml: '</ol>', beforeHtml: '<p>', afterHtml: '</p>',
      });

      expect(sent).toEqual({
        'section': '500', 'numtoshow': '3', 'link-to-fulltext': 'no', 'title': 'News',
        'before-menu-html': '<ol>', 'after-menu-html': '</ol>', 'before-html': '<p>', 'after-html': '</p>',
      });
    });

    it('update() merges the changed property with the existing ones', async () => {
      mockApi(topStories());

      await resource.update(TOP_STORIES_ID, { properties: { numToShow: 4 } });

      expect(sentPropertyValues()).toEqual(valuesAsSaved({ ...TOP_STORIES_VALUES, 'numtoshow': '4' }));
    });
  });

  describe('site-map save', () => {
    it('blanks the content count fields when content counting is turned off', async () => {
      const sent = await saveWithChanges(siteMap(), { enableContentCount: false });

      expect(sent).toEqual({
        'section': '0', 'levels': '5', 'show_relative_child_sections': 'yes', 'enable_content_count': 'no',
        'template_type': '0', 'max_levels_to_count': '', 'count_recursively': 'no',
        'html_before_content_count': '', 'html_after_content_count': '',
      });
    });

    it.each([
      [[], '0'],
      [undefined, '0'],
      [[67, 151], '67,151'],
    ])('sends template type %j as "%s" when content counting is on', async (contentTypeIds, expected) => {
      const sent = await saveWithChanges(siteMap(), { contentTypeIds });
      expect(sent['template_type']).toBe(expected);
    });

    it('writes start section, levels and switched-off flags', async () => {
      const sent = await saveWithChanges(siteMap(), {
        startSection: 233, levels: 2, childSectionLinks: false, countRecursively: false, maxLevelsToCount: 3,
      });

      expect(sent).toMatchObject({
        'section': '233', 'levels': '2', 'show_relative_child_sections': 'no',
        'count_recursively': 'no', 'max_levels_to_count': '3', 'enable_content_count': 'yes',
      });
    });
  });

  describe('section-details save', () => {
    it.each([
      [{ detailMethod: 'level', level: 4, displayType: 'name' },
        { 'details-method': 'details-method-level', 'level': '4', 'section': '0', 'display-type': 'display-type-name' }],
      [{ detailMethod: 'section', section: 233, displayType: 'path' },
        { 'details-method': 'details-method-section', 'level': '0', 'section': '233', 'display-type': 'display-type-path' }],
      [{ displayType: 'link' },
        { 'details-method': 'details-method-current', 'level': '0', 'section': '0', 'display-type': 'display-type-link' }],
    ])('writes %j as API values', async (changes, expected) => {
      const sent = await saveWithChanges(sectionDetails(), changes);
      expect(sent).toEqual(expected);
    });
  });

  describe('related-content save', () => {
    it('writes the section and derived type for the section fetch method', async () => {
      const sent = await saveWithChanges(relatedContent(), { fetchMethod: 'section', section: 235 });

      expect(sent).toMatchObject({
        'fetch-method': 'fetch-method-section', 'relatedcontent-type': 'rcb', 'section': '235',
        'fetch-child': '', 'template-ids': '', 'number-of-pieces': '0', 'recurse-child-section': 'no',
      });
    });

    it('writes the child fields and derived type for the child fetch method', async () => {
      const sent = await saveWithChanges(relatedContent(), {
        fetchMethod: 'child', childSectionName: 'News', contentTypeIds: [67, 363], display: 5, recurseChildSection: true,
      });

      expect(sent).toMatchObject({
        'fetch-method': 'fetch-method-child', 'relatedcontent-type': 'rcbl', 'section': '0',
        'fetch-child': 'News', 'template-ids': '67,363', 'number-of-pieces': '5', 'recurse-child-section': 'yes',
      });
    });

    it('writes empty child fields for the child fetch method when none are set', async () => {
      const sent = await saveWithChanges(relatedContent(), { fetchMethod: 'child' });

      expect(sent).toMatchObject({
        'fetch-child': '', 'template-ids': '', 'number-of-pieces': '0', 'recurse-child-section': 'no',
      });
    });

    it('ignores section and child values for the current fetch method', async () => {
      const sent = await saveWithChanges(relatedContent(), {
        section: 99, childSectionName: 'News', contentTypeIds: [67], display: 7, recurseChildSection: true,
      });

      expect(sent).toMatchObject({
        'relatedcontent-type': 'rc', 'section': '0', 'fetch-child': '', 'template-ids': '',
        'number-of-pieces': '0', 'recurse-child-section': 'no',
      });
    });

    it('turns on the alternative formatter when altLayoutName is set', async () => {
      const sent = await saveWithChanges(relatedContent(), {
        altLayoutName: 'text/brief', title: 'See also', beforeHtml: '<aside>', afterHtml: '</aside>',
      });

      expect(sent).toMatchObject({
        'use-alt-formatter': 'yes', 'alt-formatter-type': 'text/brief',
        'title': 'See also', 'before-html': '<aside>', 'after-html': '</aside>',
      });
    });
  });

  describe('link-menu save', () => {
    it('writes level and a recursion depth of 1 for branch-at-level', async () => {
      const sent = await saveWithChanges(linkMenu(), { level: 1, numToRecurse: 1 });
      expect(sent).toMatchObject({ 'menutype': 'branch', 'level': '1', 'numtorecurse': '1' });
    });

    it('writes the children-only fields for the children menu type', async () => {
      const sent = await saveWithChanges(linkMenu(), {
        menuType: 'children', displaySpecificBranch: true, specificBranchId: 233,
        showSiblingsIfNoChildren: true, showAncestorsIfNoChildren: true,
      });

      expect(sent).toMatchObject({
        'menutype': 'children', 'level': '0', 'numtorecurse': '1',
        'display-specific-branch': 'yes', 'specific-branch-id': '233',
        'sib-if-no-children': 'yes', 'anc-if-no-children': 'yes',
      });
    });

    it('sends specific branch 0 for children when displaySpecificBranch is off', async () => {
      const sent = await saveWithChanges(linkMenu(), { menuType: 'children', specificBranchId: 233 });
      expect(sent).toMatchObject({ 'display-specific-branch': 'no', 'specific-branch-id': '0' });
    });

    it.each(['siblings', 'siblings-and-children'])('ignores children-only and branch values for %s', async (menuType) => {
      const sent = await saveWithChanges(linkMenu(), {
        menuType, displaySpecificBranch: true, specificBranchId: 5,
        showSiblingsIfNoChildren: true, showAncestorsIfNoChildren: true,
      });

      expect(sent).toMatchObject({
        'menutype': menuType, 'level': '0', 'numtorecurse': '1',
        'display-specific-branch': 'no', 'specific-branch-id': '0',
        'sib-if-no-children': 'no', 'anc-if-no-children': 'no',
      });
    });

    it('writes display type, flags and link HTML', async () => {
      const sent = await saveWithChanges(linkMenu(), {
        menuDisplayType: 'dropdown', showNonCurrentChildren: false, useCurrentBranchClass: false,
        currentSectionLink: true, addSectionName: true, beforeLinkHtml: '<p>', afterLinkHtml: '</p>', betweenLink: ' | ',
      });

      expect(sent).toMatchObject({
        'menu-display-type': 'menu-display-dropdown', 'show-non-current-children': 'no',
        'class_current_branch': 'no', 'make-section-link': 'yes', 'title-prepend-sect': 'yes',
        'before-html': '<p>', 'after-html': '</p>', 'between-link': ' | ',
      });
    });
  });

  describe('publish-to-one-file save', () => {
    it('writes the element mode fields, sending the element as given, and drops the specific section (known bug #142)', async () => {
      const sent = await saveWithChanges(publishOneFile(), { startSection: 'element', startSectionElement: 'Find Section' });

      expect(sent).toMatchObject({
        'content-type-section': 'yes', 'start-section': '0', 'start-section-element': 'Find Section',
      });
    });

    it('writes neither section nor element for the current mode', async () => {
      const sent = await saveWithChanges(publishOneFile(), { startSection: 'current', startSectionElement: 'Find Section' });

      expect(sent).toMatchObject({
        'content-type-section': 'no', 'start-section': '0', 'start-section-element': '',
      });
    });

    it('sends content type 0 when contentTypeId is null', async () => {
      const sent = await saveWithChanges(publishOneFile(), { contentTypeId: null });
      expect(sent['template-list']).toBe('0');
    });

    it('blanks the section name fields when showSectionName is off', async () => {
      const sent = await saveWithChanges(publishOneFile(), { showSectionName: false });

      expect(sent).toMatchObject({
        'show-section-name': 'no', 'show-name-for-hidden': 'no', 'before-section-name': '', 'after-section-name': '',
      });
    });

    it('blanks the pagination fields when pagination is off', async () => {
      const sent = await saveWithChanges(publishOneFile(), { pagination: false });

      expect(sent).toMatchObject({
        'pagination-across-pages': 'no', 'content-per-page': '0',
        'before-pagination-html': '', 'between-pagination-html': '', 'after-pagination-html': '',
      });
    });

    it('turns off the surrounding layout, alt formatter and caching when cleared', async () => {
      const sent = await saveWithChanges(publishOneFile(), {
        surroundingPageLayout: undefined, altLayoutName: undefined, enableCaching: false, showHiddenSections: false,
      });

      expect(sent).toMatchObject({
        'surrounding-style': '', 'use-alt-formatter': 'no', 'alt-formatter-type': '',
        'enable-caching': 'no', 'show-hidden-sections': 'no',
      });
    });
  });

  describe('top-content save', () => {
    it.each([
      ['current', 'fetch-method-current', '0'],
      ['current-branch', 'fetch-method-current-branch', '0'],
      ['branch', 'fetch-method-branch', '237'],
      ['section', 'fetch-method-section', '237'],
    ])('writes fetch method %s with section %s', async (fetchMethod, apiFetchMethod, expectedSection) => {
      const sent = await saveWithChanges(topContent(), { fetchMethod, section: 237 });
      expect(sent).toMatchObject({ 'fetch-method': apiFetchMethod, 'section': expectedSection });
    });

    it('sends empty template ids and no alt formatter when they are cleared', async () => {
      const sent = await saveWithChanges(topContent(), { contentTypeIds: [], altLayoutName: '' });

      expect(sent).toMatchObject({ 'template-ids': '', 'use-alt-formatter': 'no', 'alt-formatter-type': '' });
    });

    it('update() writes changed filters and flags', async () => {
      mockApi(topContent());

      await resource.update(TOP_CONTENT_ID, {
        properties: {
          contentTypeIds: [151], channelId: 0, upcomingContent: false, ignoreDateOrdering: true,
          dateElement: 'Publish date', numToDisplay: 3, startAt: 0,
        },
      });

      expect(sentPropertyValues()).toEqual(valuesAsSaved({
        ...TOP_CONTENT_VALUES,
        'template-ids': '151', 'channel-id': '0', 'upcoming-content': 'no', 'date_ordered_content': 'yes',
        'pub-element': 'Publish date', 'number-of-pieces': '3', 'starting-content': '0',
      }));
    });
  });

  describe('saving an option value that is not one of the valid options', () => {
    it.each([
      ['link-menu', 'menuType', 'sideways', linkMenu],
      ['link-menu', 'menuDisplayType', 'sideways', linkMenu],
      ['link-menu', 'subNavigationType', 'ol', linkMenu],
      ['link-menu', 'menuDisplayType', 'constructor', linkMenu],
      ['keyword-search', 'sortType', 'random', keywordSearch],
      ['keyword-search', 'keywordFetchMethod', 'everywhere', keywordSearch],
      ['keyword-search', 'contentFetchMethod', 'everywhere', keywordSearch],
      ['section-details', 'detailMethod', 'everywhere', sectionDetails],
      ['section-details', 'displayType', 'everything', sectionDetails],
      ['related-content', 'fetchMethod', 'everywhere', relatedContent],
      ['top-content', 'fetchMethod', 'everywhere', topContent],
    ])('%s rejects %s "%s" and sends nothing', async (_type, property, value, fixture) => {
      mockApi(fixture(), KEYWORD_CONTENT_TYPES);
      const nav = await resource.get(fixture().id);
      Object.assign(nav.properties, { [property]: value });
      await expect(nav.save()).rejects.toThrow(`Invalid ${property} "${value}". Valid options:`);
      expect(requestMock().mock.calls.some((c: unknown[]) => (c[0] as RequestOptions).method === 'PUT')).toBe(false);
    });
  });

  describe('keyword-search save', () => {
    async function saveKeywordSearch(changes: Record<string, unknown>) {
      return saveWithChanges(keywordSearch(), changes, KEYWORD_CONTENT_TYPES);
    }

    it.each([
      ['current', 'fetch-method-current'],
      ['parent', 'fetch-method-parent'],
    ])('sends keyword section 0 for keyword fetch method %s', async (keywordFetchMethod, apiFetchMethod) => {
      const sent = await saveKeywordSearch({ keywordFetchMethod });
      expect(sent).toMatchObject({ 'fetch-method': apiFetchMethod, 'section': '0' });
    });

    it('sends the search section element, as its alias, instead of the search section when set (known bug #142)', async () => {
      const sent = await saveKeywordSearch({ searchSectionElement: 'FindItems' });

      expect(sent).toMatchObject({ 'search-section': '0', 'template-element-for-search-section': 'FindItems' });
    });

    it('keeps the search section for the branch content fetch method', async () => {
      const sent = await saveKeywordSearch({ contentFetchMethod: 'branch' });
      expect(sent).toMatchObject({ 'search-fetch-method': 'fetch-method-branch', 'search-section': '7805' });
    });

    it('writes start and end levels and drops the search section for branch-at-level', async () => {
      const sent = await saveKeywordSearch({ contentFetchMethod: 'branch-at-level', startLevel: 2, endLevel: 4 });

      expect(sent).toMatchObject({
        'search-fetch-method': 'fetch-method-branch-at-level', 'level': '2', 'num-to-recurse': '4', 'search-section': '0',
      });
    });

    it('sends -1 and empty element lists when content types and elements are cleared', async () => {
      const sent = await saveKeywordSearch({
        keywordContentTypeId: null, searchContentTypeId: null, keywordElements: undefined, searchElements: undefined,
      });

      expect(sent).toMatchObject({
        'template-list-get': '-1', 'template-list-search': '-1', 'template-element-get': '', 'template-element-search': '',
      });
    });

    it('writes the date element name when sorting by a date element', async () => {
      const sent = await saveKeywordSearch({ sortType: 'last-modified', sortByDateElement: true, dateElementName: 'Publish Date' });

      expect(sent).toMatchObject({
        'order-by': 'order-last-modified', 'order-by-date-element': 'yes', 'order-by-date-element-name': 'Publish Date',
      });
    });

    it('drops the date element name when not sorting by a date element', async () => {
      const sent = await saveKeywordSearch({ dateElementName: 'Publish Date' });
      expect(sent).toMatchObject({ 'order-by-date-element': 'no', 'order-by-date-element-name': '' });
    });

    it('sends no languages when cross-language searching is off and the list is empty', async () => {
      const sent = await saveKeywordSearch({ crossLanguageSearch: false, crossLanguageLanguages: [] });

      expect(sent).toMatchObject({
        'cross-language-searching-enabled': 'no', 'cross-language-searching-languages': '',
      });
    });

    it('blanks the pagination fields when pagination is off', async () => {
      const sent = await saveKeywordSearch({ pagination: false });

      expect(sent).toMatchObject({
        'pagination-enabled': 'no', 'content-per-page': '0',
        'before-pagination-html': '', 'between-pagination-html': '', 'after-pagination-html': '',
      });
    });

    it('writes switched-off flags and cleared alt layout', async () => {
      const sent = await saveKeywordSearch({
        narrowToSingleContentItem: false, showUpcomingContent: true, showHiddenSections: false,
        matchCompositeKeywords: false, matchSubItems: false, altLayoutName: '',
      });

      expect(sent).toMatchObject({
        'narrow-on-fulltext': 'no', 'show-upcoming-content': 'yes', 'show-hidden-sections': 'no',
        'match-composite-keywords': 'no', 'match-sub-items': 'no', 'use-alt-formatter': 'no', 'alt-formatter-type': '',
      });
    });

    it('update() merges the changed property with the existing ones', async () => {
      mockApi(keywordSearch(), KEYWORD_CONTENT_TYPES);

      await resource.update(KEYWORD_SEARCH_ID, { properties: { numToDisplay: 25 } });

      expect(sentPropertyValues()).toEqual(valuesAsSaved({ ...KEYWORD_SEARCH_VALUES, 'number-of-pieces': '25' }));
    });
  });

  describe('turning on a mode whose fields were hidden on read sends their defaults', () => {
    it('site-map content counting', async () => {
      const sent = await saveWithChanges(siteMap({ 'enable_content_count': 'no' }), { enableContentCount: true });

      expect(sent).toMatchObject({
        'enable_content_count': 'yes', 'template_type': '0', 'max_levels_to_count': '',
        'count_recursively': 'no', 'html_before_content_count': '', 'html_after_content_count': '',
      });
    });

    it('related-content section fetch method', async () => {
      const sent = await saveWithChanges(relatedContent(), { fetchMethod: 'section' });
      expect(sent).toMatchObject({ 'fetch-method': 'fetch-method-section', 'section': '0' });
    });

    it('link-menu specific branch', async () => {
      const sent = await saveWithChanges(linkMenu(), { menuType: 'children', displaySpecificBranch: true });
      expect(sent).toMatchObject({ 'display-specific-branch': 'yes', 'specific-branch-id': '0' });
    });

    it('publish-to-one-file section names and pagination', async () => {
      const raw = publishOneFile({ 'show-section-name': 'no', 'pagination-across-pages': 'no' });
      const sent = await saveWithChanges(raw, { showSectionName: true, pagination: true });

      expect(sent).toMatchObject({
        'show-section-name': 'yes', 'show-name-for-hidden': 'no', 'before-section-name': '', 'after-section-name': '',
        'pagination-across-pages': 'yes', 'content-per-page': '0',
        'before-pagination-html': '', 'between-pagination-html': '', 'after-pagination-html': '',
      });
    });

    it.each([
      ['specific', { 'start-section': '0' }],
      ['element', { 'start-section-element': '' }],
    ])('publish-to-one-file %s start section', async (startSection, expected) => {
      const sent = await saveWithChanges(publishOneFile({ 'start-section': '0' }), { startSection });
      expect(sent).toMatchObject(expected);
    });

    it('top-content branch fetch method', async () => {
      const raw = topContent({ 'fetch-method': 'fetch-method-current', 'section': '0' });
      const sent = await saveWithChanges(raw, { fetchMethod: 'branch' });

      expect(sent).toMatchObject({ 'fetch-method': 'fetch-method-branch', 'section': '0' });
    });

    it('keyword-search section, levels, date sorting and pagination', async () => {
      const raw = keywordSearch({ 'fetch-method': 'fetch-method-current', 'pagination-enabled': 'no' });
      const sent = await saveWithChanges(raw, {
        keywordFetchMethod: 'section', contentFetchMethod: 'branch-at-level', sortByDateElement: true, pagination: true,
      }, KEYWORD_CONTENT_TYPES);

      expect(sent).toMatchObject({
        'fetch-method': 'fetch-method-section', 'section': '0', 'level': '0', 'num-to-recurse': '0',
        'order-by-date-element': 'yes', 'order-by-date-element-name': '',
        'pagination-enabled': 'yes', 'content-per-page': '0',
        'before-pagination-html': '', 'between-pagination-html': '', 'after-pagination-html': '',
      });
    });
  });

  describe('untyped navigation save', () => {
    it('sends each property as a string under its original key', async () => {
      mockApi(rawNavigation(UNTYPED_ID, 'customnav', { 'some-field': 'a', 'other_field': 'b' }));

      const nav = await resource.get(UNTYPED_ID);
      nav.properties.someField = 5;
      nav.properties.otherField = null;
      await nav.save();

      expect(sentPropertyValues()).toEqual({ 'some-field': '5', 'other_field': '' });
    });
  });

  describe('site-map read', () => {
    it('returns no content type ids and a blank max level when content counting has none set', async () => {
      const properties = await getProperties(siteMap({ 'template_type': '0', 'max_levels_to_count': '' }));

      expect(properties.contentTypeIds).toEqual([]);
      expect(properties.maxLevelsToCount).toBe('');
    });

    it('returns every selected content type id', async () => {
      const properties = await getProperties(siteMap({ 'template_type': '67,151' }));
      expect(properties.contentTypeIds).toEqual([67, 151]);
    });
  });

  describe('related-content read', () => {
    it('returns the section and hides child fields for the section fetch method', async () => {
      const properties = await getProperties(relatedContent({ 'fetch-method': 'fetch-method-section', 'section': '235' }));

      expect(properties.fetchMethod).toBe('section');
      expect(properties.section).toBe(235);
      expect(properties).not.toHaveProperty('childSectionName');
      expect(properties).not.toHaveProperty('contentTypeIds');
      expect(properties).not.toHaveProperty('display');
      expect(properties).not.toHaveProperty('recurseChildSection');
    });

    it('returns altLayoutName only when an alternative layout is set', async () => {
      const withLayout = await getProperties(relatedContent({ 'use-alt-formatter': 'yes', 'alt-formatter-type': 'text/brief' }));
      const withoutLayout = await getProperties(relatedContent());

      expect(withLayout.altLayoutName).toBe('text/brief');
      expect(withoutLayout).not.toHaveProperty('altLayoutName');
    });

    it('omits the child section name and returns no content types when the child fields are empty', async () => {
      const properties = await getProperties(relatedContent({ 'fetch-method': 'fetch-method-child' }));

      expect(properties.fetchMethod).toBe('child');
      expect(properties).not.toHaveProperty('childSectionName');
      expect(properties.contentTypeIds).toEqual([]);
      expect(properties.display).toBe(0);
      expect(properties.recurseChildSection).toBe(false);
    });
  });

  describe('link-menu read', () => {
    it('hides the sub navigation type for branch-at-level with a recursion depth of 1', async () => {
      const properties = await getProperties(linkMenu({ 'numtorecurse': '1' }));

      expect(properties.numToRecurse).toBe(1);
      expect(properties).not.toHaveProperty('subNavigationType');
    });

    it('returns only the sub navigation type for siblings-and-children', async () => {
      const properties = await getProperties(linkMenu({ 'menutype': 'siblings-and-children' }));

      expect(properties.menuType).toBe('siblings-and-children');
      expect(properties.subNavigationType).toBe('ul');
      expect(properties).not.toHaveProperty('level');
      expect(properties).not.toHaveProperty('numToRecurse');
      expect(properties).not.toHaveProperty('displaySpecificBranch');
    });

    it('returns none of the menu-type-specific fields for siblings', async () => {
      const properties = await getProperties(linkMenu({ 'menutype': 'siblings', 'menu-display-type': 'menu-display-dropdown' }));

      expect(properties.menuType).toBe('siblings');
      expect(properties.menuDisplayType).toBe('dropdown');
      expect(properties).not.toHaveProperty('level');
      expect(properties).not.toHaveProperty('subNavigationType');
      expect(properties).not.toHaveProperty('showSiblingsIfNoChildren');
    });

    it('hides the specific branch id for children when no specific branch is displayed', async () => {
      const properties = await getProperties(linkMenu({ 'menutype': 'children', 'anc-if-no-children': 'yes' }));

      expect(properties.displaySpecificBranch).toBe(false);
      expect(properties).not.toHaveProperty('specificBranchId');
      expect(properties.showAncestorsIfNoChildren).toBe(true);
    });
  });

  describe('publish-to-one-file read', () => {
    it('returns the element mode with the element alias and no section', async () => {
      const properties = await getProperties(
        publishOneFile({ 'content-type-section': 'yes', 'start-section': '0', 'start-section-element': 'Find_Section_1' }),
        { [PUBLISH_CONTENT_TYPE_ID]: [{ name: 'Find_Section_1', alias: 'Find Section' }] },
      );

      expect(properties.startSection).toBe('element');
      expect(properties.startSectionElement).toBe('Find Section');
      expect(properties).not.toHaveProperty('section');
    });

    it('returns the current mode with no content type, layout or alt layout when none are set', async () => {
      const properties = await getProperties(publishOneFile({
        'start-section': '0', 'template-list': '0', 'surrounding-style': '0',
        'use-alt-formatter': 'no', 'alt-formatter-type': '',
      }));

      expect(properties.startSection).toBe('current');
      expect(properties.contentTypeId).toBeNull();
      expect(properties).not.toHaveProperty('section');
      expect(properties).not.toHaveProperty('startSectionElement');
      expect(properties).not.toHaveProperty('surroundingPageLayout');
      expect(properties).not.toHaveProperty('altLayoutName');
    });
  });

  describe('top-content read', () => {
    it('returns the section for the branch fetch method', async () => {
      const properties = await getProperties(topContent({ 'fetch-method': 'fetch-method-branch', 'section': '300' }));

      expect(properties.fetchMethod).toBe('branch');
      expect(properties.section).toBe(300);
    });

    it('returns no content types and no alt layout when none are set', async () => {
      const properties = await getProperties(topContent({
        'template-ids': '', 'use-alt-formatter': 'no', 'alt-formatter-type': '',
      }));

      expect(properties.contentTypeIds).toEqual([]);
      expect(properties).not.toHaveProperty('altLayoutName');
    });
  });

  describe('keyword-search read', () => {
    async function readKeywordSearch(overrides: RawPropertyValues) {
      return getProperties(keywordSearch(overrides), KEYWORD_CONTENT_TYPES);
    }

    it('returns the search section element alias when no search section is set', async () => {
      const properties = await readKeywordSearch({
        'search-section': '0', 'template-element-for-search-section': 'FindItems_1',
      });

      expect(properties.searchSectionElement).toBe('FindItems');
      expect(properties).not.toHaveProperty('searchSection');
    });

    it('returns neither search section field when both are empty', async () => {
      const properties = await readKeywordSearch({ 'search-section': '0' });

      expect(properties).not.toHaveProperty('searchSection');
      expect(properties).not.toHaveProperty('searchSectionElement');
    });

    it('returns the search section for the branch content fetch method', async () => {
      const properties = await readKeywordSearch({ 'search-fetch-method': 'fetch-method-branch' });

      expect(properties.contentFetchMethod).toBe('branch');
      expect(properties.searchSection).toBe(7805);
    });

    it('returns start and end levels instead of a search section for branch-at-level', async () => {
      const properties = await readKeywordSearch({
        'search-fetch-method': 'fetch-method-branch-at-level', 'level': '2', 'num-to-recurse': '4',
      });

      expect(properties.contentFetchMethod).toBe('branch-at-level');
      expect(properties.startLevel).toBe(2);
      expect(properties.endLevel).toBe(4);
      expect(properties).not.toHaveProperty('searchSection');
    });

    it('hides the keyword section for the current keyword fetch method', async () => {
      const properties = await readKeywordSearch({ 'fetch-method': 'fetch-method-current' });

      expect(properties.keywordFetchMethod).toBe('current');
      expect(properties).not.toHaveProperty('keywordSection');
    });

    it('returns the date element name when sorting by a date element', async () => {
      const properties = await readKeywordSearch({
        'order-by': 'order-last-modified', 'order-by-date-element': 'yes', 'order-by-date-element-name': 'Publish Date',
      });

      expect(properties.sortType).toBe('last-modified');
      expect(properties.sortByDateElement).toBe(true);
      expect(properties.dateElementName).toBe('Publish Date');
    });

    it('returns null search content type and hides optional fields when they are off', async () => {
      const properties = await readKeywordSearch({
        'template-list-search': '-1', 'template-element-search': '',
        'cross-language-searching-languages': '', 'alt-formatter-type': '', 'pagination-enabled': 'no',
      });

      expect(properties.searchContentTypeId).toBeNull();
      expect(properties.searchElements).toEqual([]);
      expect(properties).not.toHaveProperty('crossLanguageLanguages');
      expect(properties).not.toHaveProperty('altLayoutName');
      expect(properties).not.toHaveProperty('contentPerPage');
      expect(properties).not.toHaveProperty('dateElementName');
    });
  });
});
