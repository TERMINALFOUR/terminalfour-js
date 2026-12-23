import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { SECTION_UPDATE_OPTIONS } from '../src/section-ref.js';
import { CONTENT_UPDATE_OPTIONS } from '../src/resources/content-resource.js';
import { CONTENT_TYPE_UPDATE_OPTIONS, LAYOUT_UPDATE_OPTIONS } from '../src/resources/content-type-resource.js';
import { LIST_UPDATE_OPTIONS } from '../src/resources/list-resource.js';
import { GROUP_UPDATE_OPTIONS } from '../src/resources/group-resource.js';
import { USER_UPDATE_OPTIONS } from '../src/resources/user-resource.js';
import { PAGE_LAYOUT_UPDATE_OPTIONS } from '../src/resources/page-layout-resource.js';
import { MEDIA_UPDATE_OPTIONS } from '../src/resources/media-resource.js';
import { MEDIA_TYPE_UPDATE_OPTIONS } from '../src/resources/media-type-resource.js';
import { NAVIGATION_UPDATE_OPTIONS } from '../src/resources/navigation-resource.js';
import { MEDIA_CATEGORY_UPDATE_OPTIONS } from '../src/media-category-ref.js';
import { HANDLEBARS_UPDATE_OPTIONS } from '../src/handlebars.js';
import { CHANNEL_UPDATE_OPTIONS } from '../src/resources/channel-resource.js';
import { PXL_FILTER_UPDATE_OPTIONS } from '../src/resources/pxl-filter-resource.js';

interface ParitySpec {
  mutableClass: string;
  sourceFile: string;
  updateOptions: readonly string[];
  mutatorOptions?: Record<string, string>;
  notMutations?: string[];
  knownGaps?: Record<string, string>;
}

const COMMON_NON_MUTATIONS = ['save'];
const ISSUE_REFERENCE = /^#\d+$/;
const CLASS_MEMBER = /^ {2}(?!private|protected|static|constructor|readonly)((?:async |get |set )*)([a-zA-Z]\w*)[?!]?\s*[:(<]/;

const specs: ParitySpec[] = [
  {
    mutableClass: 'SectionItem',
    sourceFile: 'src/models/section-item.ts',
    updateOptions: SECTION_UPDATE_OPTIONS,
  },
  {
    mutableClass: 'ContentItem',
    sourceFile: 'src/models/content-item.ts',
    updateOptions: CONTENT_UPDATE_OPTIONS,
    notMutations: ['approve', 'duplicate', 'move', 'mirror', 'toJSON'],
  },
  {
    mutableClass: 'ContentType',
    sourceFile: 'src/resources/content-type-resource.ts',
    updateOptions: CONTENT_TYPE_UPDATE_OPTIONS,
    mutatorOptions: { fields: 'updateFields', addField: 'addFields', removeField: 'removeFields' },
  },
  {
    mutableClass: 'Layout',
    sourceFile: 'src/resources/content-type-resource.ts',
    updateOptions: LAYOUT_UPDATE_OPTIONS,
  },
  {
    mutableClass: 'List',
    sourceFile: 'src/resources/list-resource.ts',
    updateOptions: LIST_UPDATE_OPTIONS,
    mutatorOptions: { items: 'updateItems', addItem: 'addItems', removeItem: 'removeItems', updateItem: 'updateItems' },
  },
  {
    mutableClass: 'Group',
    sourceFile: 'src/resources/group-resource.ts',
    updateOptions: GROUP_UPDATE_OPTIONS,
  },
  {
    mutableClass: 'User',
    sourceFile: 'src/resources/user-resource.ts',
    updateOptions: USER_UPDATE_OPTIONS,
  },
  {
    mutableClass: 'PageLayout',
    sourceFile: 'src/resources/page-layout-resource.ts',
    updateOptions: PAGE_LAYOUT_UPDATE_OPTIONS,
  },
  {
    mutableClass: 'MediaItem',
    sourceFile: 'src/models/media-item.ts',
    updateOptions: MEDIA_UPDATE_OPTIONS,
  },
  {
    mutableClass: 'MediaType',
    sourceFile: 'src/resources/media-type-resource.ts',
    updateOptions: MEDIA_TYPE_UPDATE_OPTIONS,
  },
  {
    mutableClass: 'NavigationObject',
    sourceFile: 'src/resources/navigation-resource.ts',
    updateOptions: NAVIGATION_UPDATE_OPTIONS,
  },
  {
    mutableClass: 'MediaCategoryItem',
    sourceFile: 'src/models/media-category-item.ts',
    updateOptions: MEDIA_CATEGORY_UPDATE_OPTIONS,
  },
  {
    mutableClass: 'HandlebarsItem',
    sourceFile: 'src/handlebars.ts',
    updateOptions: HANDLEBARS_UPDATE_OPTIONS,
  },
  {
    mutableClass: 'Channel',
    sourceFile: 'src/resources/channel-resource.ts',
    updateOptions: CHANNEL_UPDATE_OPTIONS,
    mutatorOptions: { rootSectionId: 'rootSection' },
    notMutations: ['publish'],
  },
  {
    mutableClass: 'PxlFilter',
    sourceFile: 'src/resources/pxl-filter-resource.ts',
    updateOptions: PXL_FILTER_UPDATE_OPTIONS,
  },
];

function publicMembersOf(sourceFile: string, className: string): string[] {
  const source = readFileSync(sourceFile, 'utf8');
  const classStart = source.indexOf(`export class ${className} `);
  const classEnd = source.indexOf('\n}\n', classStart);
  const members = source
    .slice(classStart, classEnd)
    .split('\n')
    .map((line) => CLASS_MEMBER.exec(line)?.[2])
    .filter((name): name is string => name !== undefined && !name.startsWith('_'));
  return [...new Set(members)];
}

describe.each(specs)('update() parity for $mutableClass', (spec) => {
  const mutatorOptions = spec.mutatorOptions ?? {};
  const notMutations = [...COMMON_NON_MUTATIONS, ...(spec.notMutations ?? [])];
  const knownGaps = spec.knownGaps ?? {};
  const members = publicMembersOf(spec.sourceFile, spec.mutableClass);

  it('finds the class members in the source', () => {
    expect(members.length).toBeGreaterThan(1);
  });

  it('offers an update() option for every writable property and mutator', () => {
    const uncovered = members.filter((member) => {
      if (notMutations.includes(member)) return false;
      if (member in knownGaps) return false;
      return !spec.updateOptions.includes(mutatorOptions[member] ?? member);
    });
    expect(uncovered).toEqual([]);
  });

  it('maps each mutator to an existing update() option', () => {
    Object.entries(mutatorOptions).forEach(([mutator, option]) => {
      expect(members).toContain(mutator);
      expect(spec.updateOptions).toContain(option);
    });
  });

  it('lists a known gap only while it is still missing, and names its issue', () => {
    Object.entries(knownGaps).forEach(([member, issue]) => {
      expect(issue).toMatch(ISSUE_REFERENCE);
      expect(members).toContain(member);
      expect(spec.updateOptions).not.toContain(member);
    });
  });
});
