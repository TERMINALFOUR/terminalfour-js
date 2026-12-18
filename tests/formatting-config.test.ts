import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { formattingConfig } from '../eslint-rules/formatting-config.mjs';

const linter = new Linter({ configType: 'flat' });

const config = [{ files: ['**/*.ts'], languageOptions: { parser: tseslint.parser }, ...formattingConfig }];

/** The rule IDs reported for `code`, in report order. */
const reportedRules = (code: string): (string | null)[] => linter.verify(code, config, 'example.test.ts').map((message) => message.ruleId);

/** `code` after every auto-fix has been applied. */
const fixed = (code: string): string => linter.verifyAndFix(code, config, 'example.test.ts').output;

const lines = (...parts: string[]): string => `${parts.join('\n')}\n`;

/** A nested object in a call argument whose property sits two spaces short, as one did in `content-type-resource.ts`. */
const SHORT_INDENTED_ARGUMENT = lines('define(target, \'layouts\', {', '  value: {', '  list: () => 1,', '  },', '});');

describe('formatting lint rules', () => {
  describe('blank lines in a row', () => {
    it('reports two blank lines in a row', () => {
      expect(reportedRules(lines('const a = 1;', '', '', 'const b = 2;'))).toEqual(['@stylistic/no-multiple-empty-lines']);
    });

    it('accepts one blank line', () => {
      expect(reportedRules(lines('const a = 1;', '', 'const b = 2;'))).toEqual([]);
    });

    it('reports a blank line at the end of the file', () => {
      expect(reportedRules(lines('const a = 1;', ''))).toEqual(['@stylistic/no-multiple-empty-lines']);
    });
  });

  describe('blank lines inside braces', () => {
    it('reports a blank line before a closing brace', () => {
      expect(reportedRules(lines('describe(\'x\', () => {', '  run();', '', '});'))).toEqual(['@stylistic/padded-blocks']);
    });
  });

  describe('top-level statements', () => {
    it('reports a multi-line constant directly followed by another constant', () => {
      expect(reportedRules(lines('const ESCAPES = {', '  a: 1,', '};', 'const ENTITY = /&/;'))).toEqual(['@stylistic/padding-line-between-statements']);
    });

    it('reports a function directly followed by a JSDoc block and the next function', () => {
      const code = lines('function a() {', '  return 1;', '}', '/** B. */', 'function b() {', '  return 2;', '}');
      expect(reportedRules(code)).toEqual(['@stylistic/padding-line-between-statements']);
    });

    it('reports an interface directly followed by a function', () => {
      const code = lines('interface Owner {', '  id: number;', '}', 'function owner(): Owner {', '  return { id: 1 };', '}');
      expect(reportedRules(code)).toEqual(['@stylistic/padding-line-between-statements']);
    });

    it('accepts a group of single-line constants and imports', () => {
      const code = lines('import { a } from \'./a.js\';', 'import { b } from \'./b.js\';', '', 'const RETRIES = 3;', 'const DELAY = 10;', '', 'run(a, b, RETRIES, DELAY);');
      expect(reportedRules(code)).toEqual([]);
    });

    it('accepts a multi-line import directly after another import', () => {
      expect(reportedRules(lines('import { a } from \'./a.js\';', 'import {', '  b,', '} from \'./b.js\';'))).toEqual([]);
    });
  });

  describe('statements inside a describe callback', () => {
    it('reports two multi-line fixtures next to each other', () => {
      const code = lines('describe(\'x\', () => {', '  const user = {', '    id: 1,', '  };', '  const group = {', '    id: 2,', '  };', '', '  it(\'a\', () => [user, group]);', '});');
      expect(reportedRules(code)).toEqual(['@stylistic/padding-line-between-statements']);
    });

    it('reports a single-line declaration directly after a multi-line fixture in describe.each', () => {
      const code = lines('describe.each([1])(\'x %s\', () => {', '  const user = {', '    id: 1,', '  };', '  let request = 0;', '', '  it(\'a\', () => [user, request]);', '});');
      expect(reportedRules(code)).toEqual(['@stylistic/padding-line-between-statements']);
    });

    it('accepts single-line constants together', () => {
      expect(reportedRules(lines('describe(\'x\', () => {', '  const A = 1;', '  const B = 2;', '', '  it(\'a\', () => A + B);', '});'))).toEqual([]);
    });

    it('accepts multi-line statements together inside a test', () => {
      const code = lines('it(\'a\', () => {', '  const user = {', '    id: 1,', '  };', '  expect(user).toEqual({', '    id: 1,', '  });', '});');
      expect(reportedRules(code)).toEqual([]);
    });
  });

  describe('class members', () => {
    it('reports a method directly followed by the next method', () => {
      const code = lines('class Item {', '  save() {', '    return 1;', '  }', '  /** Load. */', '  load() {', '    return 2;', '  }', '}');
      expect(reportedRules(code)).toEqual(['@stylistic/lines-between-class-members']);
    });

    it('accepts single-line fields together', () => {
      expect(reportedRules(lines('class Item {', '  id = 1;', '  name = \'x\';', '}'))).toEqual([]);
    });
  });

  describe('test blocks', () => {
    it.each([
      ['it', 'it(\'b\', () => {});'],
      ['it.each', 'it.each([1])(\'b %s\', () => {});'],
      ['it.skip', 'it.skip(\'b\', () => {});'],
      ['describe', 'describe(\'b\', () => {});'],
      ['beforeEach', 'beforeEach(() => {});'],
    ])('reports %s directly after the previous test', (_name, nextBlock) => {
      expect(reportedRules(lines('describe(\'x\', () => {', '  it(\'a\', () => {});', `  ${nextBlock}`, '});'))).toEqual(['@stylistic/padding-line-between-statements']);
    });

    it('reports a constant directly before a test', () => {
      expect(reportedRules(lines('describe(\'x\', () => {', '  const LEVEL = 9;', '  it(\'a\', () => LEVEL);', '});'))).toEqual(['@stylistic/padding-line-between-statements']);
    });

    it('accepts statements inside a test without blank lines', () => {
      expect(reportedRules(lines('it(\'a\', () => {', '  const value = run();', '  expect(value).toBe(1);', '  expect(run()).toBe(1);', '});'))).toEqual([]);
    });
  });

  describe('indentation', () => {
    it('reports a JSDoc block that lost its indentation', () => {
      expect(reportedRules(lines('class Item {', '  id = 1;', '/** Archive section. */', '  archiveSection = 0;', '}'))).toEqual(['@stylistic/indent']);
    });

    it('reports an object literal in a call argument that is indented two spaces short', () => {
      expect(reportedRules(SHORT_INDENTED_ARGUMENT)).toEqual(['@stylistic/indent']);
    });

    it('accepts typed, nested object literals in call arguments', () => {
      const code = lines('const result = request<Layout>({', '  method: \'PUT\',', '  body: {', '    elements: items.map((item: Item) => ({', '      id: item.id,', '    })),', '  } as LayoutBody,', '});');
      expect(reportedRules(code)).toEqual([]);
    });

    it('re-indents an object literal in a call argument', () => {
      expect(fixed(SHORT_INDENTED_ARGUMENT)).toBe(lines('define(target, \'layouts\', {', '  value: {', '    list: () => 1,', '  },', '});'));
    });
  });

  describe('auto-fix', () => {
    it('adds the missing blank lines between tests', () => {
      expect(fixed(lines('describe(\'x\', () => {', '  it(\'a\', () => {});', '  it(\'b\', () => {});', '});'))).toBe(lines('describe(\'x\', () => {', '  it(\'a\', () => {});', '', '  it(\'b\', () => {});', '});'));
    });

    it('removes the extra blank lines', () => {
      expect(fixed(lines('const a = 1;', '', '', 'const b = 2;'))).toBe(lines('const a = 1;', '', 'const b = 2;'));
    });
  });
});
