import { describe, it, expect } from 'vitest';
import { buildChannelBody, buildFullTextDisplayPeriod, buildMicrositeBody } from '../src/channel-requests.js';
import type { NewChannelSettings } from '../src/channel-requests.js';

const settings: NewChannelSettings = {
  name: 'Intranet',
  description: '',
  fileOutputPath: '/out/',
  indexFileName: 'index.html',
  baseHref: '',
  siteRoot: '/',
  publishUrl: '',
  fullTextType: 'text/fulltext',
  fullTextExtension: 'html',
  rootSectionId: 100,
  pageLayoutId: 5,
};

describe('buildFullTextDisplayPeriod', () => {
  it('describes a new enabled period filtered by the fulltext layout', () => {
    expect(buildFullTextDisplayPeriod('text/fulltext')).toEqual({
      id: 0, channelID: 0, enabled: true, filterType: 10, dateType: 10,
      filter: 'text/fulltext', period: 0, periodUnit: 10,
    });
  });
});

describe('buildChannelBody', () => {
  const body = buildChannelBody({
    ...settings,
    defaultLayout: 'text/html',
    defaultLanguage: 'en',
    secondaryPublishLanguage: '',
    languages: [{ code: 'en', name: 'English', charset: 'ISO-8859-15', disclaimer: '' }],
  });

  it('sets the page layout on the root section', () => {
    expect(body.appliedPageLayout).toEqual({ sectionID: 100, pageLayoutID: 5, inheritablePageLayoutID: '' });
  });

  it('includes the settings only a top-level channel carries', () => {
    expect(body).toMatchObject({ type: 'text/html', defaultLanguage: 'en', secondaryPublishLanguage: '' });
  });

  it('has no parent channel', () => {
    expect(body).not.toHaveProperty('parentChannelID');
  });
});

describe('buildMicrositeBody', () => {
  const body = buildMicrositeBody(settings, 8);

  it('names the parent channel as a string', () => {
    expect(body.parentChannelID).toBe('8');
  });

  it('sends no languages and none of the inherited settings', () => {
    expect(body.languages).toEqual([]);
    expect(body).not.toHaveProperty('type');
    expect(body).not.toHaveProperty('defaultLanguage');
  });
});
