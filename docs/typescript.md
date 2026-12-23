# TypeScript Reference

The package exports its public classes, interfaces, and type aliases. Import runtime values normally and use `import type` for type-only imports.

## Runtime exports

```typescript
import {
  T4Client,
  T4ApiError,
  ContentItem,
  SectionItem,
  SectionRef,
  SiteStructure,
  MediaCategoryRef,
  MediaCategoryItem,
  MediaItem,
  MediaLibrary,
  ContentType,
  Layout,
  List,
  Group,
  User,
  PageLayout,
  MediaType,
  MediaTypeResource,
  NavigationResource,
  NavigationObject,
  Channel,
  ChannelResource,
  Handlebars,
  HandlebarsItem,
  HandlebarsContentResource,
  PxlFilter,
  PxlFilterResource,
  OrderedList,      // base class of ContentList and SubsectionList
  ContentList,      // returned by section(id).content.list()
  SubsectionList,   // returned by section(id).subsections()
  NAVIGATION_TYPE_NAMES,
  CONDITIONAL_USER_LEVELS,
} from '@terminalfour/terminalfour-js';
```

## Type-only exports

```typescript
import type {
  // Client configuration
  T4ClientConfig,
  RetryConfig,
  LanguageOption,
  WaitOption,       // { wait?, waitTimeout? } for content type writes
  // Instance configuration (t4.config())
  InstanceConfig,
  InstantPublishConfig,
  FileManagementConfig,
  AdvancedConfig,
  AdvancedGroup,
  ConfigValue,
  RawConfigValue,
  // Ordering
  ReorderOptions,
  SubsectionSummary,

  // Content
  ContentDTO,
  CreateContentData,
  UpdateContentData,
  DateInput,

  // Content types
  ContentTypeData,
  ContentTypeSummary,
  ContentTypeFieldDef,
  RepeaterConfig,
  ContentTypeConditional,
  ConditionalTrigger,
  ElementTrigger,
  UserGroupTrigger,
  UserLevelTrigger,
  ConditionalUserLevel,

  // Content layouts and page layouts
  LayoutOptions,
  LayoutProcessor,  // 't4-tags' | 'handlebars' | 'programmable-layouts'

  // Sections
  AddSectionData,
  HierarchyNode,
  GetTreeOptions,
  SectionTreeNode,
  SectionMirrorType,
  DuplicateOptions,
  Owner,

  // Media
  FileInput,
  MediaFileInput,
  MediaListItem,
  MediaCategoryNode,
  MediaElementUpload,
  SectionContentLinkInput,

  // Media types
  MediaTypeLayout,
  MediaTypeData,

  // Navigation
  NavigationType,
  NavigationSummary,
  CreateNavigationData,
  UpdateNavigationData,

  // Channels
  ChannelSummary,
  ChannelLanguage,
  ChannelLanguageInput,
  CreateChannelData,
  CreateMicrositeData,
  UpdateChannelData,
  Microsite,

  // Lists
  ListSummary,
  ListItemData,

  // Groups
  GroupData,
  GroupMember,

  // Users
  UserData,
  AuthMethods,
  AuthMethodValue,

  // Page layouts
  PageLayoutSummary,
  PageLayoutProcessor, // 't4-tags' | 'handlebars' | 'programmable-layouts'

  // PXL filters
  PxlFilterSummary,
  CreatePxlFilterData,
  UpdatePxlFilterData,

  // Handlebars
  HandlebarsItemSummary,
  HelperSummary,
  PartialSummary,
  Helper,
  Partial,
} from '@terminalfour/terminalfour-js';
```

## Module formats

The package supports `import` with ESM and `require` with CommonJS. TypeScript declaration files (`.d.ts`) are included for both output formats.

The shared `tsconfig.json` uses the ES2020 module mode so editors can check source files that use dynamic imports. `tsconfig.cjs.json` overrides that setting with CommonJS for the CJS build.

## Build and test

```bash
npm run build # writes dual ESM/CJS output to dist/
npm test      # runs Vitest
npm run lint  # runs ESLint on src/, tests/ and eslint-rules/
npm run test:coverage # runs Vitest and checks the coverage thresholds
```

---

**Previous:** [Error Handling](./error-handling.md)
