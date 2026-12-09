import { RawChannelLanguage } from './channel-lookups.js';

const DEFAULT_PATH_CASE_MODIFIER = 10;
const DEFAULT_FILE_PART_SEPARATOR = '-';
const FULL_TEXT_FILTER_TYPE = 10;
const FULL_TEXT_DATE_TYPE = 10;
const FULL_TEXT_PERIOD_UNIT = 10;
const NEW_RECORD_ID = 0;

/** Settings every new channel or microsite carries. */
export interface NewChannelSettings {
  name: string;
  description: string;
  fileOutputPath: string;
  indexFileName: string;
  baseHref: string;
  siteRoot: string;
  publishUrl: string;
  fullTextType: string;
  fullTextExtension: string;
  rootSectionId: number;
  pageLayoutId: number;
}

/** Settings only a top-level channel carries. A microsite inherits them from its parent. */
export interface NewTopLevelChannelSettings extends NewChannelSettings {
  defaultLayout: string;
  defaultLanguage: string;
  secondaryPublishLanguage: string;
  languages: RawChannelLanguage[];
}

/** Builds the display-period block that mirrors a channel's fulltext layout. */
export function buildFullTextDisplayPeriod(fullTextType: string): Record<string, unknown> {
  return {
    id: NEW_RECORD_ID,
    channelID: NEW_RECORD_ID,
    enabled: true,
    filterType: FULL_TEXT_FILTER_TYPE,
    dateType: FULL_TEXT_DATE_TYPE,
    filter: fullTextType,
    period: 0,
    periodUnit: FULL_TEXT_PERIOD_UNIT,
  };
}

function buildSharedBody(settings: NewChannelSettings): Record<string, unknown> {
  return {
    name: settings.name,
    description: settings.description,
    fileOutputPath: settings.fileOutputPath,
    indexFileName: settings.indexFileName,
    baseHref: settings.baseHref,
    siteRoot: settings.siteRoot,
    channelPublishURL: settings.publishUrl,
    fullTextType: settings.fullTextType,
    fullTextExtension: settings.fullTextExtension,
    rootSectionID: settings.rootSectionId,
    appliedPageLayout: {
      sectionID: settings.rootSectionId,
      pageLayoutID: settings.pageLayoutId,
      inheritablePageLayoutID: '',
    },
    channelFullTextDisplayPeriod: buildFullTextDisplayPeriod(settings.fullTextType),
    publishSectionsWithoutContent: true,
    publishReportLevel: 0,
    pendingVersionOutputPath: '',
    pendingVersionBaseHref: '',
    pendingVersionSiteRoot: '',
    mediaPublishRules: [],
    prePublishProcessorID: 0,
    translationDisclaimers: [],
    enableOverrideExtension: false,
    permittedFileExtensions: [],
  };
}

/** Builds the full request body for creating a top-level channel. */
export function buildChannelBody(settings: NewTopLevelChannelSettings): Record<string, unknown> {
  return {
    ...buildSharedBody(settings),
    type: settings.defaultLayout,
    defaultLanguage: settings.defaultLanguage,
    secondaryPublishLanguage: settings.secondaryPublishLanguage,
    languages: settings.languages,
    pathCaseModifier: DEFAULT_PATH_CASE_MODIFIER,
    allowScriptsInDirectEdit: 0,
    enableConvertSpacesInOutputURI: true,
    enableConvertSpacesInSectionName: true,
    enableConvertSpacesInRetainedFilename: true,
    filePartSeparator: DEFAULT_FILE_PART_SEPARATOR,
    enableChannelCleanup: true,
    enableAccessControl: false,
    accessControlConfigurationID: null,
    enablePersonalisation: false,
    personalisationConfigurationID: null,
  };
}

/** Builds the full request body for creating a microsite under `parentChannelId`. */
export function buildMicrositeBody(settings: NewChannelSettings, parentChannelId: number): Record<string, unknown> {
  return {
    ...buildSharedBody(settings),
    parentChannelID: String(parentChannelId),
    languages: [],
  };
}
