import { describe, it, expect } from 'vitest';
import { mapSectionTreeNode, ApiSectionTreeNode } from '../src/utils.js';

const ROOT_ID = 233;
const CHILD_ID = 99;

const apiNode = (overrides: Partial<ApiSectionTreeNode> = {}): ApiSectionTreeNode => ({
  id: ROOT_ID,
  name: 'Home',
  status: 0,
  hasChildren: false,
  subsections: [],
  ...overrides,
});

describe('mapSectionTreeNode', () => {
  it('maps show, link, mirrorType and archive on the root and nested children', () => {
    const tree = mapSectionTreeNode(
      apiNode({
        visible: true,
        link: false,
        'mirror-type': 'none',
        archive: false,
        subsections: [
          apiNode({ id: CHILD_ID, name: 'Child', visible: false, link: true, 'mirror-type': 'source', archive: true }),
        ],
      }),
    );

    expect(tree).toMatchObject({ show: true, link: false, mirrorType: 'none', archive: false });
    expect(tree.children![0]).toMatchObject({ show: false, link: true, mirrorType: 'source', archive: true });
  });

  it.each(['none', 'source', 'mirror'] as const)('maps mirror-type "%s" to mirrorType', (mirrorType) => {
    expect(mapSectionTreeNode(apiNode({ 'mirror-type': mirrorType })).mirrorType).toBe(mirrorType);
  });

  it('leaves out properties the API did not return', () => {
    expect(mapSectionTreeNode(apiNode())).toEqual({ id: ROOT_ID, name: 'Home', status: 'approved' });
  });

  it('leaves out mirrorType for an unrecognised mirror-type', () => {
    expect('mirrorType' in mapSectionTreeNode(apiNode({ 'mirror-type': 'something-else' }))).toBe(false);
  });

  it('leaves out non-boolean show, link and archive values', () => {
    const tree = mapSectionTreeNode(
      apiNode({ visible: 'yes' as unknown as boolean, link: 1 as unknown as boolean, archive: null as unknown as boolean }),
    );

    expect(tree).toEqual({ id: ROOT_ID, name: 'Home', status: 'approved' });
  });
});
