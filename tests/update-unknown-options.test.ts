import { describe, it, expect, vi } from 'vitest';
import { HttpClient } from '../src/http-client.js';
import { SectionRef } from '../src/section-ref.js';
import { ContentResource } from '../src/resources/content-resource.js';
import { ContentTypeResource, ContentType } from '../src/resources/content-type-resource.js';
import { ListResource } from '../src/resources/list-resource.js';
import { GroupResource } from '../src/resources/group-resource.js';
import { UserResource } from '../src/resources/user-resource.js';
import { PageLayoutResource } from '../src/resources/page-layout-resource.js';
import { MediaResource } from '../src/resources/media-resource.js';
import { MediaTypeResource } from '../src/resources/media-type-resource.js';
import { NavigationResource } from '../src/resources/navigation-resource.js';
import { MediaCategoryRef } from '../src/media-category-ref.js';
import { Handlebars } from '../src/handlebars.js';
import { PxlFilterResource } from '../src/resources/pxl-filter-resource.js';

const UNKNOWN_OPTION = 'bogusOption';
const UNKNOWN_OPTION_DATA = { [UNKNOWN_OPTION]: true } as never;

interface UpdateCall {
  label: string;
  context: string;
  supportedOption: string;
  invoke: (http: HttpClient) => Promise<unknown>;
}

const SECTION_ID = 233;
const RESOURCE_ID = 5;
const LANGUAGE = 'en';

const minimalContentTypeData = {
  id: 1, name: 'Type', description: '', minUserLevel: 'editor', workflow: 0,
  directEdit: true, sharedGroups: [], primaryGroup: 0, fields: {},
} as never;

const updateCalls: UpdateCall[] = [
  {
    label: 'section.update()',
    context: 'section.update()',
    supportedOption: 'customFields',
    invoke: (http) => new SectionRef(http, SECTION_ID, LANGUAGE).update(UNKNOWN_OPTION_DATA),
  },
  {
    label: 'content.update()',
    context: 'content.update()',
    supportedOption: 'fields',
    invoke: (http) => new ContentResource(http, SECTION_ID, LANGUAGE).update(RESOURCE_ID, UNKNOWN_OPTION_DATA),
  },
  {
    label: 'contentTypes.update()',
    context: 'contentTypes.update()',
    supportedOption: 'addFields',
    invoke: (http) => new ContentTypeResource(http).update(RESOURCE_ID, UNKNOWN_OPTION_DATA),
  },
  {
    label: 'contentTypes.update() addFields entry',
    context: 'contentTypes.update() addFields entry',
    supportedOption: 'repeater',
    invoke: (http) => new ContentTypeResource(http).update(RESOURCE_ID, { addFields: [{ name: 'A', type: 'Plain Text', [UNKNOWN_OPTION]: true }] } as never),
  },
  {
    label: 'contentTypes.update() updateFields entry',
    context: 'contentTypes.update() updateFields entry',
    supportedOption: 'newName',
    invoke: (http) => new ContentTypeResource(http).update(RESOURCE_ID, { updateFields: [{ name: 'A', [UNKNOWN_OPTION]: true }] } as never),
  },
  {
    label: 'contentType.layouts.update()',
    context: 'contentType.layouts.update()',
    supportedOption: 'processor',
    invoke: (http) => new ContentType(minimalContentTypeData, http).layouts.update('text/html', UNKNOWN_OPTION_DATA),
  },
  {
    label: 'lists.update()',
    context: 'lists.update()',
    supportedOption: 'sharedGroups',
    invoke: (http) => new ListResource(http, LANGUAGE).update(RESOURCE_ID, UNKNOWN_OPTION_DATA),
  },
  {
    label: 'groups.update()',
    context: 'groups.update()',
    supportedOption: 'emailAddress',
    invoke: (http) => new GroupResource(http).update(RESOURCE_ID, UNKNOWN_OPTION_DATA),
  },
  {
    label: 'users.update()',
    context: 'users.update()',
    supportedOption: 'authMethods',
    invoke: (http) => new UserResource(http).update(RESOURCE_ID, UNKNOWN_OPTION_DATA),
  },
  {
    label: 'pageLayouts.update()',
    context: 'pageLayouts.update()',
    supportedOption: 'footerCode',
    invoke: (http) => new PageLayoutResource(http).update(RESOURCE_ID, UNKNOWN_OPTION_DATA),
  },
  {
    label: 'media.update()',
    context: 'media.update()',
    supportedOption: 'syntaxType',
    invoke: (http) => new MediaResource(http).update(RESOURCE_ID, UNKNOWN_OPTION_DATA),
  },
  {
    label: 'mediaTypes.update()',
    context: 'mediaTypes.update()',
    supportedOption: 'defaultLayout',
    invoke: (http) => new MediaTypeResource(http).update(RESOURCE_ID, UNKNOWN_OPTION_DATA),
  },
  {
    label: 'navigation.update()',
    context: 'navigation.update()',
    supportedOption: 'properties',
    invoke: (http) => new NavigationResource(http).update(RESOURCE_ID, UNKNOWN_OPTION_DATA),
  },
  {
    label: 'mediaCategory.update()',
    context: 'mediaCategory.update()',
    supportedOption: 'name',
    invoke: (http) => new MediaCategoryRef(http, RESOURCE_ID).update(UNKNOWN_OPTION_DATA),
  },
  {
    label: 'handlebars.helpers.update()',
    context: 'handlebars.helpers.update()',
    supportedOption: 'code',
    invoke: (http) => new Handlebars(http).helpers.update(RESOURCE_ID, UNKNOWN_OPTION_DATA),
  },
  {
    label: 'handlebars.partials.update()',
    context: 'handlebars.partials.update()',
    supportedOption: 'code',
    invoke: (http) => new Handlebars(http).partials.update(RESOURCE_ID, UNKNOWN_OPTION_DATA),
  },
  {
    label: 'pxlFilters.update()',
    context: 'pxlFilters.update()',
    supportedOption: 'filterUrl',
    invoke: (http) => new PxlFilterResource(http).update(RESOURCE_ID, UNKNOWN_OPTION_DATA),
  },
];

describe.each(updateCalls)('$label with an unknown option', ({ context, supportedOption, invoke }) => {
  it('rejects naming the option, the call and the supported options', async () => {
    const http = { request: vi.fn() } as unknown as HttpClient;
    await expect(invoke(http)).rejects.toThrow(`Unknown option "${UNKNOWN_OPTION}" for ${context}. Supported options:`);
    await expect(invoke(http)).rejects.toThrow(supportedOption);
  });

  it('sends no request', async () => {
    const http = { request: vi.fn() } as unknown as HttpClient;
    await invoke(http).catch(() => undefined);
    expect(http.request).not.toHaveBeenCalled();
  });
});
