import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NavigationResource } from '../src/resources/navigation-resource.js';
import type { CreateNavigationData, NavigationType } from '../src/resources/navigation-resource.js';
import { HttpClient } from '../src/http-client.js';
import { ELEMENT_TYPES } from './helpers.js';
import type { RecordedCall } from './helpers.js';

const NAV_ID = 1600;
const PLAIN_TEXT_TYPE_ID = 1;
const SECTION_LINK_TYPE_ID = 14;
const NOT_FOUND = new Error('Not found');

const API_TYPE_CODES: Record<NavigationType, string> = {
  'a-to-z': 'a2z',
  'breadcrumbs': 'breadcrumbs',
  'css-selector': 'css-selector',
  'generate-file': 'Generate File',
  'keyword-search': 'keyword',
  'language-switcher': 'languageswitcher',
  'link-menu': 'linkmenu',
  'pagination': 'pagination',
  'previous-next-fulltext': 'previousNextFulltext',
  'publish-to-one-file': 'publishonefile',
  'related-content': 'relatedcontent',
  'related-section-branch': 'relatedSectionBranch',
  'return-to-index': 'return-to-index',
  'section-details': 'sectiondetails',
  'section-iterator': 'sectioniterator',
  'section-meta-info': 'meta',
  'site-map': 'sitemap',
  'top-content': 'topcontent',
  'top-stories': 'topstories',
};

const CONTENT_TYPE_ELEMENTS = [
  { name: 'find_items', alias: 'FindItems', type: SECTION_LINK_TYPE_ID },
  { name: 'related', type: SECTION_LINK_TYPE_ID },
  { name: 'Title', alias: 'Title', type: PLAIN_TEXT_TYPE_ID },
];
const PLAIN_TEXT_ONLY_ELEMENTS = [{ name: 'Title', alias: 'Title', type: PLAIN_TEXT_TYPE_ID }];

const META_DATA_ELEMENTS = [
  { name: 'page_title', alias: 'Page Title', type: PLAIN_TEXT_TYPE_ID },
  { name: 'summary', type: PLAIN_TEXT_TYPE_ID },
  { name: 'link', alias: 'Link', type: SECTION_LINK_TYPE_ID },
];
const META_DATA_CONFIG = { name: 'hierarchy.metaDataContentType', type: 'contentType', value: '75' };
const NO_META_DATA_CONFIG = { name: 'hierarchy.metaDataContentType', type: 'contentType', value: '' };
const NESTED_MICROSITE_CHANNELS = [
  { id: 1, microSites: [
    { id: 6, name: 'Micro', microSites: [
      { id: 60, name: 'Nested micro', microSites: [{ id: 600, name: 'Deeply nested micro' }] },
    ] },
  ] },
  { id: 2, microSites: [{ id: 7, name: 'Alumni', microSites: [] }] },
];

type Routes = Record<string, unknown>;
type PostedProperties = Record<string, { value?: string }>;

function rawProperties(values: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, { value, attribute: key, navigationPropertyID: NAV_ID }]),
  );
}

/** A GET /navigation/{id} or POST /navigation response for the given API type code. */
function rawDetail(navigationType: string, values: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
  return {
    id: NAV_ID, name: 'Nav', navigationType,
    isEnabled: true, isPreviewModeEnabled: true, isCachingEnabled: false,
    isXHTMLCompliant: false, fullAccess: true, editable: true,
    sharedGroupCount: 0, sharedGroups: [], primaryGroup: { id: 0, name: '' },
    properties: rawProperties(values),
    ...extra,
  };
}

describe('NavigationResource validation and lookups', () => {
  let http: HttpClient;
  let resource: NavigationResource;
  let calls: RecordedCall[];

  beforeEach(() => {
    http = { request: vi.fn() } as unknown as HttpClient;
    resource = new NavigationResource(http);
    calls = [];
  });

  /** Answers each GET from `routes` (an Error value is thrown) and every POST with `postResponse`. */
  function route(routes: Routes, postResponse: unknown = undefined) {
    (http.request as ReturnType<typeof vi.fn>).mockImplementation(async (opts: RecordedCall) => {
      calls.push(opts);
      if (opts.method === 'POST') return postResponse;
      if (!(opts.path in routes)) throw new Error(`Unexpected: ${opts.method} ${opts.path}`);
      const response = routes[opts.path];
      if (response instanceof Error) throw response;
      return response;
    });
  }

  function createNav(type: NavigationType, properties: CreateNavigationData['properties'], routes: Routes = {}) {
    route(routes, rawDetail(API_TYPE_CODES[type]));
    return resource.create({ type, name: 'Nav', properties });
  }

  function postedProperties(): PostedProperties {
    const post = calls.find((c) => c.method === 'POST');
    return post!.body!.properties as PostedProperties;
  }

  function postedValues(): Record<string, string | undefined> {
    return Object.fromEntries(Object.entries(postedProperties()).map(([key, prop]) => [key, prop.value]));
  }

  function requestedPaths(): string[] {
    return calls.map((c) => c.path);
  }

  async function expectCreateRejects(
    type: NavigationType,
    properties: CreateNavigationData['properties'],
    message: string,
    routes: Routes = {},
  ) {
    await expect(createNav(type, properties, routes)).rejects.toThrow(new Error(message));
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  }

  function getNav(raw: unknown, routes: Routes = {}) {
    route({ [`/navigation/${NAV_ID}`]: raw, ...routes });
    return resource.get(NAV_ID);
  }

  describe('NavigationObject construction', () => {
    it('defaults description to an empty string when the response has none', async () => {
      const nav = await getNav(rawDetail('sectioniterator', { 'before-html': '<ul>' }));

      expect(nav.description).toBe('');
    });

    it('keeps an unmapped navigation type and uses the API type name', async () => {
      const nav = await getNav(rawDetail('contentgetter', { 'max-items': '5' }, { navigationTypeName: 'Content Getter' }));

      expect(nav.type).toBe('contentgetter');
      expect(nav.typeName).toBe('Content Getter');
      expect(nav.properties).toEqual({ maxItems: '5' });
    });

    it('uses the raw type code as the type name for an unmapped type with no type name', async () => {
      const nav = await getNav(rawDetail('contentgetter'));

      expect(nav.typeName).toBe('contentgetter');
    });
  });

  describe('list()', () => {
    it('keeps an unmapped navigation type code as the type', async () => {
      route({
        '/navigation': [{
          id: 2, name: 'Getter', description: '', navigationType: 'contentgetter', navigationTypeName: 'Content Getter',
          navigationEnabled: true, sharedGroups: [], primaryGroup: { id: 0, name: '' },
        }],
      });

      const [summary] = await resource.list();

      expect(summary.type).toBe('contentgetter');
      expect(summary.typeName).toBe('Content Getter');
    });
  });

  describe('create()', () => {
    it('throws when the type is missing and sends nothing', async () => {
      route({});

      await expect(resource.create({ name: 'Nav' } as unknown as CreateNavigationData))
        .rejects.toThrow(new Error('Navigation object type is required'));
      expect(calls).toEqual([]);
    });
  });

  describe('get() — element and meta type resolution', () => {
    it('leaves a Section Meta Info metaType ID as is when no meta level matches it', async () => {
      const nav = await getNav(rawDetail('meta', { 'meta-type': '99' }), {
        '/meta/level': [{ id: 12, name: 'description' }],
      });

      expect(nav.properties.metaType).toBe('99');
    });

    it.each([
      { rawName: 'page_title', shown: 'Page Title' },
      { rawName: 'summary', shown: 'summary' },
      { rawName: 'retired_element', shown: 'retired_element' },
    ])('shows A to Z meta data element "$rawName" as "$shown"', async ({ rawName, shown }) => {
      const nav = await getNav(
        rawDetail('a2z', { 'use_section_meta_data_element': 'yes', 'section_meta_data_template': rawName }),
        { '/config/hierarchy.metaDataContentType': META_DATA_CONFIG, '/contenttype/75': { contentTypeElements: META_DATA_ELEMENTS } },
      );

      expect(nav.properties.sectionMetaContentTypeElement).toBe(shown);
    });

    const elementModePublishOneFile = (rawName: string, contentTypeId = '38') => rawDetail('publishonefile', {
      'template-list': contentTypeId, 'content-type-section': 'yes', 'start-section-element': rawName,
    });

    it.each([
      { rawName: 'find_items', shown: 'FindItems' },
      { rawName: 'related', shown: 'related' },
      { rawName: 'retired_element', shown: 'retired_element' },
    ])('shows Publish to One File startSectionElement "$rawName" as "$shown"', async ({ rawName, shown }) => {
      const nav = await getNav(elementModePublishOneFile(rawName), {
        '/contenttype/38': { contentTypeElements: CONTENT_TYPE_ELEMENTS },
      });

      expect(nav.properties.startSectionElement).toBe(shown);
    });

    it('keeps the raw startSectionElement when the content type lookup fails', async () => {
      const nav = await getNav(elementModePublishOneFile('find_items'), { '/contenttype/38': NOT_FOUND });

      expect(nav.properties.startSectionElement).toBe('find_items');
    });

    it('does not look up startSectionElement when no content type is set', async () => {
      const nav = await getNav(elementModePublishOneFile('find_items', '0'));

      expect(nav.properties.startSectionElement).toBe('find_items');
      expect(requestedPaths()).toEqual([`/navigation/${NAV_ID}`]);
    });

    it('shows Keyword Search searchSectionElement and keywordElements by alias', async () => {
      const nav = await getNav(rawDetail('keyword', {
        'template-list-get': '343',
        'template-element-get': 'related,find_items',
        'search-fetch-method': 'fetch-method-section',
        'search-section': '0',
        'template-element-for-search-section': 'find_items',
      }), { '/contenttype/343': { contentTypeElements: CONTENT_TYPE_ELEMENTS } });

      expect(nav.properties.searchSectionElement).toBe('FindItems');
      expect(nav.properties.keywordElements).toEqual(['related', 'FindItems']);
    });

    it('keeps raw Keyword Search element names when the content type lookup fails', async () => {
      const nav = await getNav(rawDetail('keyword', {
        'template-list-get': '343',
        'template-element-get': 'related,find_items',
        'search-fetch-method': 'fetch-method-section',
        'search-section': '0',
        'template-element-for-search-section': 'find_items',
      }), { '/contenttype/343': NOT_FOUND });

      expect(nav.properties.searchSectionElement).toBe('find_items');
      expect(nav.properties.keywordElements).toEqual(['related', 'find_items']);
    });
  });

  describe('a-to-z', () => {
    const metaDataRoutes = {
      '/config/hierarchy.metaDataContentType': META_DATA_CONFIG,
      '/contenttype/75': { contentTypeElements: META_DATA_ELEMENTS },
      '/type/': ELEMENT_TYPES,
    };

    it.each([
      { given: 'page title', sent: 'page_title' },
      { given: 'SUMMARY', sent: 'summary' },
    ])('sends meta data element "$given" as raw name "$sent"', async ({ given, sent }) => {
      await createNav('a-to-z', { useSectionMetaData: true, sectionMetaContentTypeElement: given }, metaDataRoutes);

      expect(postedValues()['section_meta_data_template']).toBe(sent);
    });

    it('throws listing only Plain Text elements when the meta data element is not one', async () => {
      await expectCreateRejects(
        'a-to-z',
        { useSectionMetaData: true, sectionMetaContentTypeElement: 'Link' },
        'Invalid sectionMetaContentTypeElement "Link". Valid Plain Text elements are: "Page Title", "summary"',
        metaDataRoutes,
      );
    });

    it('passes the meta data element through when no meta data content type is configured', async () => {
      await createNav(
        'a-to-z',
        { useSectionMetaData: true, sectionMetaContentTypeElement: 'Page Title' },
        { '/config/hierarchy.metaDataContentType': NO_META_DATA_CONFIG },
      );

      expect(postedValues()['section_meta_data_template']).toBe('Page Title');
      expect(requestedPaths()).toEqual(['/config/hierarchy.metaDataContentType', '/navigation']);
    });

    it('lists every microsite ID when the microSite is not one of them', async () => {
      await expectCreateRejects(
        'a-to-z',
        { microSite: 8 },
        'Invalid microSite ID 8. Valid microsite IDs are: 6, 7',
        { '/channel': [{ id: 1 }, { id: 2, microSites: [{ id: 6, name: 'Events' }, { id: 7, name: 'Alumni', microSites: [] }] }] },
      );
    });

    it.each([
      ['a microsite of a microsite', 60],
      ['a microsite three levels down', 600],
    ])('accepts %s', async (_label, microSite) => {
      await createNav('a-to-z', { microSite }, { '/channel': NESTED_MICROSITE_CHANNELS });

      expect(postedValues()['sel_micro_site']).toBe(String(microSite));
    });

    it('lists the microsite IDs at every depth when the microSite is not one of them', async () => {
      await expectCreateRejects(
        'a-to-z',
        { microSite: 8 },
        'Invalid microSite ID 8. Valid microsite IDs are: 6, 60, 600, 7',
        { '/channel': NESTED_MICROSITE_CHANNELS },
      );
    });

    it('says no microsites are configured when no channel has any', async () => {
      await expectCreateRejects(
        'a-to-z',
        { microSite: 6 },
        'Invalid microSite ID 6. Valid microsite IDs are: none (no microsites configured)',
        { '/channel': [{ id: 1 }] },
      );
    });
  });

  describe('section-meta-info', () => {
    it('sends the meta level ID and empty defaults', async () => {
      await createNav('section-meta-info', { metaType: 'Description' }, { '/meta/level': [{ id: 12, name: 'description' }] });

      expect(postedValues()).toEqual({ 'meta-type': '12', 'date-format': '', 'before-html': '', 'after-html': '' });
    });
  });

  describe('section-details', () => {
    it.each([
      { name: 'detailMethod is unknown', properties: { detailMethod: 'parent' }, message: 'Invalid detailMethod "parent". Valid options: current, level, section' },
      { name: 'displayType is unknown', properties: { displayType: 'title' }, message: 'Invalid displayType "title". Valid options: id, name, path, link' },
    ])('throws when $name', async ({ properties, message }) => {
      await expectCreateRejects('section-details', properties, message);
    });

    it('sends level 0 when detailMethod is level and no level is given', async () => {
      await createNav('section-details', { detailMethod: 'level' });

      expect(postedValues()).toEqual({
        'details-method': 'details-method-level', 'level': '0', 'section': '0', 'display-type': 'display-type-id',
      });
    });
  });

  describe('link-menu', () => {
    it.each([
      { name: 'menuType is missing', properties: {}, message: 'menuType is required for Link Menu navigation' },
      { name: 'menuType is unknown', properties: { menuType: 'tree' }, message: 'Invalid menuType "tree". Valid options: branch-at-level, children, siblings, siblings-and-children' },
      { name: 'numToRecurse is above 1 without branch-at-level', properties: { menuType: 'children', numToRecurse: 2 }, message: 'numToRecurse can only be set when menuType is "branch-at-level"' },
      { name: 'showSiblingsIfNoChildren is set without children', properties: { menuType: 'siblings', showSiblingsIfNoChildren: true }, message: 'showSiblingsIfNoChildren can only be set when menuType is "children"' },
      { name: 'showAncestorsIfNoChildren is set without children', properties: { menuType: 'siblings', showAncestorsIfNoChildren: true }, message: 'showAncestorsIfNoChildren can only be set when menuType is "children"' },
      { name: 'specificBranchId is set without displaySpecificBranch', properties: { menuType: 'children', specificBranchId: 233 }, message: 'specificBranchId can only be set when displaySpecificBranch is true' },
    ])('throws when $name', async ({ properties, message }) => {
      await expectCreateRejects('link-menu', properties, message);
    });

    it('sends defaults for a branch-at-level menu', async () => {
      await createNav('link-menu', { menuType: 'branch-at-level' });

      expect(postedValues()).toEqual({
        'menutype': 'branch',
        'menu-display-type': 'menu-display-normal',
        'level': '0',
        'numtorecurse': '1',
        'link-display-type': 'link-display-ul',
        'show-non-current-children': 'no',
        'class_current_branch': 'no',
        'make-section-link': 'no',
        'title-prepend-sect': 'no',
        'display-specific-branch': 'no',
        'specific-branch-id': '0',
        'sib-if-no-children': 'no',
        'anc-if-no-children': 'no',
        'title': '',
        'before-menu-html': '',
        'after-menu-html': '',
        'before-html': '',
        'after-html': '',
        'between-link': '',
      });
    });

    it('sends every option of a children menu', async () => {
      await createNav('link-menu', {
        menuType: 'children',
        menuDisplayType: 'dropdown',
        showNonCurrentChildren: true,
        useCurrentBranchClass: true,
        currentSectionLink: true,
        addSectionName: true,
        showSiblingsIfNoChildren: true,
        showAncestorsIfNoChildren: true,
        title: 'Menu',
        beforeMenuHtml: '<ul>',
        afterMenuHtml: '</ul>',
        beforeLinkHtml: '<li>',
        afterLinkHtml: '</li>',
        betweenLink: '|',
      });

      expect(postedValues()).toEqual({
        'menutype': 'children',
        'menu-display-type': 'menu-display-dropdown',
        'level': '0',
        'numtorecurse': '1',
        'link-display-type': 'link-display-ul',
        'show-non-current-children': 'yes',
        'class_current_branch': 'yes',
        'make-section-link': 'yes',
        'title-prepend-sect': 'yes',
        'display-specific-branch': 'no',
        'specific-branch-id': '0',
        'sib-if-no-children': 'yes',
        'anc-if-no-children': 'yes',
        'title': 'Menu',
        'before-menu-html': '<ul>',
        'after-menu-html': '</ul>',
        'before-html': '<li>',
        'after-html': '</li>',
        'between-link': '|',
      });
    });

    it.each([
      { subNavigationType: undefined, sent: 'link-display-ul' },
      { subNavigationType: 'table', sent: 'link-display-table' },
    ])('sends link display $sent for siblings-and-children with subNavigationType $subNavigationType', async ({ subNavigationType, sent }) => {
      await createNav('link-menu', { menuType: 'siblings-and-children', subNavigationType });

      expect(postedValues()['link-display-type']).toBe(sent);
    });

    it('accepts numToRecurse of 1 for a menu type other than branch-at-level', async () => {
      await createNav('link-menu', { menuType: 'siblings', numToRecurse: 1 });

      expect(postedValues()['numtorecurse']).toBe('1');
    });
  });

  describe('publish-to-one-file', () => {
    const elementRoutes = { '/contenttype/38': { contentTypeElements: CONTENT_TYPE_ELEMENTS }, '/type/': ELEMENT_TYPES };

    it.each([
      { name: 'startSection is unknown', properties: { startSection: 'parent' }, message: 'Invalid startSection "parent". Valid options: current, specific, element' },
      { name: 'startSectionElement is set without element mode', properties: { startSection: 'current', startSectionElement: 'FindItems' }, message: 'startSectionElement can only be set when startSection is "element"' },
      { name: 'beforeSectionName is set without showSectionName', properties: { beforeSectionName: '<h3>' }, message: 'beforeSectionName can only be set when showSectionName is true' },
      { name: 'afterSectionName is set without showSectionName', properties: { afterSectionName: '</h3>' }, message: 'afterSectionName can only be set when showSectionName is true' },
      { name: 'beforePaginationHtml is set without pagination', properties: { beforePaginationHtml: '<nav>' }, message: 'beforePaginationHtml can only be set when pagination is true' },
      { name: 'betweenPaginationHtml is set without pagination', properties: { betweenPaginationHtml: '|' }, message: 'betweenPaginationHtml can only be set when pagination is true' },
      { name: 'afterPaginationHtml is set without pagination', properties: { afterPaginationHtml: '</nav>' }, message: 'afterPaginationHtml can only be set when pagination is true' },
    ])('throws when $name', async ({ properties, message }) => {
      await expectCreateRejects('publish-to-one-file', properties, message);
    });

    it('throws when surroundingPageLayout does not exist', async () => {
      await expectCreateRejects(
        'publish-to-one-file',
        { surroundingPageLayout: 999 },
        'Invalid surroundingPageLayout: page layout 999 not found',
        { '/pageLayout/999': NOT_FOUND },
      );
    });

    it.each([
      { given: 'finditems', sent: 'find_items' },
      { given: 'RELATED', sent: 'related' },
    ])('sends startSectionElement "$given" as raw name "$sent"', async ({ given, sent }) => {
      await createNav('publish-to-one-file', { contentTypeId: 38, startSection: 'element', startSectionElement: given }, elementRoutes);

      expect(postedValues()).toMatchObject({
        'template-list': '38', 'content-type-section': 'yes', 'start-section': '0', 'start-section-element': sent,
      });
    });

    it('throws listing the Section/Content Link elements when startSectionElement matches none', async () => {
      await expectCreateRejects(
        'publish-to-one-file',
        { contentTypeId: 38, startSection: 'element', startSectionElement: 'Title' },
        'Invalid startSectionElement "Title". Valid Section/Content Link elements on content type 38: "FindItems", "related"',
        elementRoutes,
      );
    });

    it('says none when the content type has no Section/Content Link elements', async () => {
      await expectCreateRejects(
        'publish-to-one-file',
        { contentTypeId: 38, startSection: 'element', startSectionElement: 'Title' },
        'Invalid startSectionElement "Title". Valid Section/Content Link elements on content type 38: none',
        { '/contenttype/38': { contentTypeElements: PLAIN_TEXT_ONLY_ELEMENTS }, '/type/': ELEMENT_TYPES },
      );
    });

    it('throws when the instance has no Section/Content Link element type', async () => {
      await expectCreateRejects(
        'publish-to-one-file',
        { contentTypeId: 38, startSection: 'element', startSectionElement: 'FindItems' },
        'Unknown element type "Section/Content Link"',
        { '/contenttype/38': { contentTypeElements: CONTENT_TYPE_ELEMENTS }, '/type/': ELEMENT_TYPES.filter((t) => t.id !== SECTION_LINK_TYPE_ID) },
      );
    });

    it('sends empty section name and pagination defaults and caching off', async () => {
      await createNav('publish-to-one-file', { showSectionName: true, pagination: true, enableCaching: false });

      expect(postedValues()).toEqual({
        'template-list': '0',
        'content-type-section': 'no',
        'start-section': '0',
        'start-section-element': '',
        'show-hidden-sections': 'no',
        'levels-to-recurse': '1',
        'before-html': '',
        'after-html': '',
        'show-section-name': 'yes',
        'show-name-for-hidden': 'no',
        'before-section-name': '',
        'after-section-name': '',
        'surrounding-style': '',
        'use-alt-formatter': 'no',
        'alt-formatter-type': '',
        'enable-caching': 'no',
        'pagination-across-pages': 'yes',
        'content-per-page': '0',
        'before-pagination-html': '',
        'between-pagination-html': '',
        'after-pagination-html': '',
      });
    });
  });

  describe('top-content', () => {
    it('throws when fetchMethod is unknown', async () => {
      await expectCreateRejects('top-content', { fetchMethod: 'all' }, 'Invalid fetchMethod "all". Valid options: current, current-branch, branch, section');
    });

    it('throws when channelId does not exist', async () => {
      await expectCreateRejects('top-content', { channelId: 99 }, 'Invalid channelId: channel 99 not found', { '/channel/99': NOT_FOUND });
    });

    it('sends defaults when no properties are given', async () => {
      await createNav('top-content', {});

      expect(postedValues()).toEqual({
        'fetch-method': 'fetch-method-current',
        'section': '0',
        'template-ids': '',
        'channel-id': '0',
        'upcoming-content': 'no',
        'pub-element': '',
        'date_ordered_content': 'no',
        'number-of-pieces': '0',
        'starting-content': '0',
        'use-alt-formatter': 'no',
        'alt-formatter-type': '',
        'title': '',
        'before-html': '',
        'after-html': '',
      });
    });

    it('sends date_ordered_content yes when ignoreDateOrdering is true', async () => {
      await createNav('top-content', { ignoreDateOrdering: true });

      expect(postedValues()['date_ordered_content']).toBe('yes');
    });
  });

  describe('keyword-search', () => {
    const SEARCH_SECTION = 7805;
    const searchSectionRoute = { [`/hierarchy/${SEARCH_SECTION}/en`]: { id: SEARCH_SECTION } };
    const elementRoutes = {
      ...searchSectionRoute,
      '/contenttype/343': { contentTypeElements: CONTENT_TYPE_ELEMENTS },
      '/contenttype/67': { contentTypeElements: CONTENT_TYPE_ELEMENTS },
      '/type/': ELEMENT_TYPES,
    };

    it.each([
      { name: 'keywordSection is set without section keyword fetch', properties: { keywordFetchMethod: 'current', keywordSection: 233, searchSection: SEARCH_SECTION }, message: 'keywordSection can only be set when keywordFetchMethod is "section"' },
      { name: 'startLevel is set without branch-at-level', properties: { searchSection: SEARCH_SECTION, startLevel: 2 }, message: 'startLevel can only be set when contentFetchMethod is "branch-at-level"' },
      { name: 'endLevel is set without branch-at-level', properties: { searchSection: SEARCH_SECTION, endLevel: 2 }, message: 'endLevel can only be set when contentFetchMethod is "branch-at-level"' },
      { name: 'dateElementName is set without sortByDateElement', properties: { searchSection: SEARCH_SECTION, dateElementName: 'Publish Date' }, message: 'dateElementName can only be set when sortByDateElement is true' },
      { name: 'contentPerPage is set without pagination', properties: { searchSection: SEARCH_SECTION, contentPerPage: 10 }, message: 'contentPerPage can only be set when pagination is true' },
      { name: 'beforePaginationHtml is set without pagination', properties: { searchSection: SEARCH_SECTION, beforePaginationHtml: '<nav>' }, message: 'beforePaginationHtml can only be set when pagination is true' },
      { name: 'betweenPaginationHtml is set without pagination', properties: { searchSection: SEARCH_SECTION, betweenPaginationHtml: '|' }, message: 'betweenPaginationHtml can only be set when pagination is true' },
      { name: 'afterPaginationHtml is set without pagination', properties: { searchSection: SEARCH_SECTION, afterPaginationHtml: '</nav>' }, message: 'afterPaginationHtml can only be set when pagination is true' },
      { name: 'searchSectionElement is not a Section/Content Link element', properties: { keywordContentTypeId: 343, searchSectionElement: 'Title' }, message: 'Invalid searchSectionElement "Title". Valid Section/Content Link elements on content type 343: "FindItems", "related"' },
      { name: 'a keywordElements alias does not exist', properties: { searchSection: SEARCH_SECTION, keywordContentTypeId: 343, keywordElements: ['Missing'] }, message: 'Invalid keywordElements "Missing". Valid elements on content type 343: "FindItems", "related", "Title"' },
      { name: 'a searchElements alias does not exist', properties: { searchSection: SEARCH_SECTION, searchContentTypeId: 67, searchElements: ['Missing'] }, message: 'Invalid searchElements "Missing". Valid elements on content type 67: "FindItems", "related", "Title"' },
    ])('throws when $name', async ({ properties, message }) => {
      await expectCreateRejects('keyword-search', properties, message, elementRoutes);
    });

    it('says none when the keyword content type has no Section/Content Link elements', async () => {
      await expectCreateRejects(
        'keyword-search',
        { keywordContentTypeId: 343, searchSectionElement: 'Title' },
        'Invalid searchSectionElement "Title". Valid Section/Content Link elements on content type 343: none',
        { '/contenttype/343': { contentTypeElements: PLAIN_TEXT_ONLY_ELEMENTS }, '/type/': ELEMENT_TYPES },
      );
    });

    it('sends defaults when only searchSection is given', async () => {
      await createNav('keyword-search', { searchSection: SEARCH_SECTION }, searchSectionRoute);

      expect(postedValues()).toMatchObject({
        'fetch-method': 'fetch-method-current',
        'narrow-on-fulltext': 'no',
        'template-list-get': '-1',
        'template-element-get': '',
        'search-fetch-method': 'fetch-method-section',
        'section': '0',
        'search-section': String(SEARCH_SECTION),
        'template-element-for-search-section': '',
        'level': '0',
        'num-to-recurse': '0',
        'template-list-search': '-1',
        'template-element-search': '',
        'order-by': 'order-name',
        'order-by-date-element': 'no',
        'order-by-date-element-name': '',
        'show-upcoming-content': 'no',
        'show-hidden-sections': 'no',
        'match-composite-keywords': 'no',
        'match-sub-items': 'no',
        'cross-language-searching-enabled': 'no',
        'cross-language-searching-languages': '',
        'use-alt-formatter': 'no',
        'alt-formatter-type': '',
        'before-html': '',
        'after-html': '',
        'pagination-enabled': 'no',
        'content-per-page': '0',
        'before-pagination-html': '',
        'between-pagination-html': '',
        'after-pagination-html': '',
      });
    });

    it.each([
      { properties: { contentFetchMethod: 'branch-at-level', startLevel: 2, endLevel: 3 }, level: '2', numToRecurse: '3' },
      { properties: { contentFetchMethod: 'branch-at-level' }, level: '0', numToRecurse: '0' },
    ])('sends level $level and num-to-recurse $numToRecurse for branch-at-level without a search section', async ({ properties, level, numToRecurse }) => {
      await createNav('keyword-search', properties);

      expect(postedValues()).toMatchObject({
        'search-fetch-method': 'fetch-method-branch-at-level',
        'search-section': '0',
        'level': level,
        'num-to-recurse': numToRecurse,
      });
      expect(requestedPaths()).toEqual(['/navigation']);
    });

    it.each([
      { given: 'finditems', sent: 'find_items' },
      { given: 'RELATED', sent: 'related' },
    ])('sends searchSectionElement "$given" as raw name "$sent"', async ({ given, sent }) => {
      await createNav('keyword-search', { keywordContentTypeId: 343, searchSectionElement: given }, elementRoutes);

      expect(postedValues()).toMatchObject({
        'template-list-get': '343',
        'search-section': '0',
        'template-element-for-search-section': sent,
      });
    });

    it('sends keywordElements as raw names, matching an element without an alias by name', async () => {
      await createNav(
        'keyword-search',
        { searchSection: SEARCH_SECTION, keywordContentTypeId: 343, keywordElements: ['related', 'FindItems'] },
        elementRoutes,
      );

      expect(postedValues()['template-element-get']).toBe('related,find_items');
    });

    it('sends date element sorting and upcoming content options', async () => {
      await createNav('keyword-search', {
        searchSection: SEARCH_SECTION,
        sortType: 'last-modified',
        sortByDateElement: true,
        dateElementName: 'Publish Date',
        showUpcomingContent: true,
      }, searchSectionRoute);

      expect(postedValues()).toMatchObject({
        'order-by': 'order-last-modified',
        'order-by-date-element': 'yes',
        'order-by-date-element-name': 'Publish Date',
        'show-upcoming-content': 'yes',
      });
    });

    it('sends an empty date element name when sortByDateElement is true without one', async () => {
      await createNav('keyword-search', { searchSection: SEARCH_SECTION, sortByDateElement: true }, searchSectionRoute);

      expect(postedValues()['order-by-date-element-name']).toBe('');
    });

    it('sends content-per-page 0 when pagination is on without contentPerPage', async () => {
      await createNav('keyword-search', { searchSection: SEARCH_SECTION, pagination: true }, searchSectionRoute);

      expect(postedValues()).toMatchObject({ 'pagination-enabled': 'yes', 'content-per-page': '0' });
    });
  });

  describe('related-content', () => {
    it('throws when fetchMethod is unknown', async () => {
      await expectCreateRejects('related-content', { fetchMethod: 'parent' }, 'Invalid fetchMethod "parent". Valid options: current, section, child');
    });

    it('defaults fetchMethod to current', async () => {
      await createNav('related-content', {});

      expect(postedValues()).toMatchObject({
        'fetch-method': 'fetch-method-current', 'relatedcontent-type': 'rc', 'section': '0', 'template-ids': '',
      });
    });

    it('sends child defaults, recursion and the alt layout', async () => {
      await createNav(
        'related-content',
        { fetchMethod: 'child', contentTypeIds: [67], recurseChildSection: true, altLayoutName: 'text/brief' },
        { '/contenttype/67': { id: 67 } },
      );

      const props = postedProperties();
      expect(props['fetch-child']).toEqual({});
      expect(postedValues()).toMatchObject({
        'template-ids': '67',
        'number-of-pieces': '0',
        'recurse-child-section': 'yes',
        'use-alt-formatter': 'yes',
        'alt-formatter-type': 'text/brief',
      });
    });
  });

  describe('top-stories', () => {
    it('sends defaults when only section is given', async () => {
      await createNav('top-stories', { section: 237 }, { '/hierarchy/237/en': { id: 237 } });

      expect(postedValues()).toEqual({
        'section': '237',
        'numtoshow': '0',
        'link-to-fulltext': 'no',
        'title': '',
        'before-menu-html': '',
        'after-menu-html': '',
        'before-html': '',
        'after-html': '',
      });
    });
  });

  describe('previous-next-fulltext', () => {
    it('throws when type is unknown', async () => {
      await expectCreateRejects('previous-next-fulltext', { type: 'up' }, 'Invalid type "up". Valid options: previous, next, both');
    });

    it('sends yes for every enabled link restriction', async () => {
      await createNav('previous-next-fulltext', {
        type: 'both',
        skipNonFulltextContent: true,
        onlyLinkToContentWithNav: true,
        sameContentTypeRestriction: true,
        displayOnBoundary: true,
        displayContentNameAsTitle: true,
      });

      expect(postedValues()).toMatchObject({
        'id_previous': 'false',
        'id_next': 'false',
        'id_previous_and_next': 'true',
        'id_skip_non_fulltext_content': 'yes',
        'id_next_navigation_with_previous_next_navigation': 'yes',
        'id_same_template_restriction': 'yes',
        'id_display_on_boundary': 'yes',
        'id_display_content_name_as_title': 'yes',
      });
    });
  });

  describe('pagination', () => {
    const CONTENT_TYPE_ID = 67;
    const SECTION = 233;
    const paginationRoutes = {
      [`/contenttype/${CONTENT_TYPE_ID}`]: { id: CONTENT_TYPE_ID },
      [`/hierarchy/${SECTION}/en`]: { id: SECTION },
    };

    it('throws when fetchMethod is unknown', async () => {
      await expectCreateRejects(
        'pagination',
        { contentTypeId: CONTENT_TYPE_ID, fetchMethod: 'all' },
        'Invalid fetchMethod "all". Valid options: current, current-branch, branch, branch-at-level, section',
      );
    });

    it('throws when section is missing for branch-at-level', async () => {
      await expectCreateRejects(
        'pagination',
        { contentTypeId: CONTENT_TYPE_ID, fetchMethod: 'branch-at-level' },
        'section is required when fetchMethod is "branch-at-level"',
        paginationRoutes,
      );
    });

    it('says none when the content type has no layouts for altLayoutName', async () => {
      await expectCreateRejects(
        'pagination',
        { contentTypeId: CONTENT_TYPE_ID, altLayoutName: 'text/brief' },
        'Invalid altLayoutName "text/brief". Valid layouts for content type 67: none',
        { ...paginationRoutes, [`/layout/contenttype/${CONTENT_TYPE_ID}/en`]: [] },
      );
    });

    it('throws when the layouts for altLayoutName cannot be fetched', async () => {
      await expectCreateRejects(
        'pagination',
        { contentTypeId: CONTENT_TYPE_ID, altLayoutName: 'text/brief' },
        'Invalid altLayoutName "text/brief": could not verify layouts for content type 67',
        { ...paginationRoutes, [`/layout/contenttype/${CONTENT_TYPE_ID}/en`]: NOT_FOUND },
      );
    });

    it.each([
      { properties: { fetchMethod: 'current-branch', numToRecurse: 2 }, section: '0', level: '0', numToRecurse: '2' },
      { properties: { fetchMethod: 'current-branch' }, section: '0', level: '0', numToRecurse: '0' },
      { properties: { fetchMethod: 'branch', section: SECTION }, section: '233', level: '0', numToRecurse: '0' },
      { properties: { fetchMethod: 'branch', section: SECTION, numToRecurse: 4 }, section: '233', level: '0', numToRecurse: '4' },
      { properties: { fetchMethod: 'branch-at-level', section: SECTION }, section: '233', level: '0', numToRecurse: '0' },
      { properties: { fetchMethod: 'section', section: SECTION, level: 2, numToRecurse: 3 }, section: '233', level: '0', numToRecurse: '0' },
    ])('sends section $section, level $level, num-to-recurse $numToRecurse for $properties.fetchMethod', async ({ properties, section, level, numToRecurse }) => {
      await createNav('pagination', { contentTypeId: CONTENT_TYPE_ID, ...properties }, paginationRoutes);

      expect(postedValues()).toMatchObject({ 'section': section, 'level': level, 'num-to-recurse': numToRecurse });
    });

    it('sends show-hidden-sections yes when searchHiddenSections is true', async () => {
      await createNav('pagination', { contentTypeId: CONTENT_TYPE_ID, searchHiddenSections: true }, paginationRoutes);

      expect(postedValues()['show-hidden-sections']).toBe('yes');
    });
  });

  describe('site-map', () => {
    it.each([
      { name: 'maxLevelsToCount', properties: { maxLevelsToCount: 2 } },
      { name: 'htmlBeforeContentCount', properties: { htmlBeforeContentCount: '(' } },
      { name: 'htmlAfterContentCount', properties: { htmlAfterContentCount: ')' } },
    ])('throws when $name is set without enableContentCount', async ({ name, properties }) => {
      await expectCreateRejects('site-map', properties, `${name} can only be set when enableContentCount is true`);
    });

    it('sends child section links and content count defaults', async () => {
      await createNav('site-map', { childSectionLinks: true, enableContentCount: true });

      expect(postedValues()).toEqual({
        'section': '0',
        'levels': '0',
        'show_relative_child_sections': 'yes',
        'enable_content_count': 'yes',
        'template_type': '0',
        'max_levels_to_count': '',
        'count_recursively': 'no',
        'html_before_content_count': '',
        'html_after_content_count': '',
      });
    });
  });

  describe('generate-file', () => {
    it('sends Append Directory yes when appendDirectory is true', async () => {
      await createNav('generate-file', { appendDirectory: true });

      expect(postedValues()['Append Directory']).toBe('yes');
    });
  });

  describe('css-selector', () => {
    const mediaRoutes = { '/media/11299/smxx': { id: 11299 }, '/media/4767/smxx': { id: 4767 } };

    it('throws when a branch has no stylesheet', async () => {
      await expectCreateRejects(
        'css-selector',
        { defaultStylesheet: 11299, branches: [{ name: 'News' }] },
        'branches[0].stylesheet is required',
        mediaRoutes,
      );
    });

    it('sends an empty root for a branch matched by name, without a section lookup', async () => {
      await createNav('css-selector', { defaultStylesheet: 11299, branches: [{ stylesheet: 4767, name: 'News' }] }, mediaRoutes);

      expect(postedValues()).toEqual({
        'default-style-sheet': '11299',
        'language': '',
        'style-sheet-1': '4767',
        'branch-1-name': 'News',
        'branch-1-root': '',
      });
      expect(requestedPaths().some((path) => path.startsWith('/hierarchy/'))).toBe(false);
    });
  });
});
