import stylistic from '@stylistic/eslint-plugin';

/** Vitest calls that declare a suite, a test or a hook, including the `.each`, `.skip` and `.only` forms. */
const TEST_FUNCTION_NAMES = '/^(describe|it|test|beforeEach|afterEach|beforeAll|afterAll)$/';

/** A statement that is a Vitest suite, test or hook call, e.g. `it(...)`, `it.skip(...)` or `it.each([...])(...)`. */
export const TEST_BLOCK_SELECTOR = [
  'ExpressionStatement:matches(',
  `[expression.callee.name=${TEST_FUNCTION_NAMES}], `,
  `[expression.callee.object.name=${TEST_FUNCTION_NAMES}], `,
  `[expression.callee.callee.object.name=${TEST_FUNCTION_NAMES}]`,
  ')',
].join('');

/** A statement directly inside the file, outside any function, class or block. */
const TOP_LEVEL = { selector: 'Program > *' };

/** A top-level statement that fits on one line, e.g. `const RETRIES = 3;`. */
const SINGLE_LINE_TOP_LEVEL = { selector: 'Program > *', lineMode: 'singleline' };

/** A statement directly inside a `describe` callback, e.g. a test fixture or helper next to the tests. */
const DESCRIBE_BODY_STATEMENT = [
  ':matches(',
  'CallExpression[callee.name="describe"], ',
  'CallExpression[callee.object.name="describe"], ',
  'CallExpression[callee.callee.object.name="describe"]',
  ') > :function > BlockStatement > *',
].join('');

/** A statement in a `describe` callback that spans several lines. */
const MULTI_LINE_IN_DESCRIBE = { selector: DESCRIBE_BODY_STATEMENT, lineMode: 'multiline' };

/** Any statement in a `describe` callback. */
const IN_DESCRIBE = { selector: DESCRIBE_BODY_STATEMENT };

/**
 * Blank-line and indentation rules, all auto-fixable with `npm run lint:fix`.
 *
 * - At most one blank line in a row, none at the start or end of a file.
 * - No blank line just inside the braces of a block, class or switch.
 * - A blank line between class members, except between two single-line members (e.g. fields).
 * - A blank line around every statement that spans several lines, at the top level of a file
 *   and directly inside a `describe` callback. Single-line statements, such as a group of
 *   constants or imports, may sit together. Statements inside functions and tests aren't checked.
 * - A blank line around every `describe`, `it`, `test` and hook call.
 * - Two-space indentation, which also lines up JSDoc blocks with the code they describe.
 *
 * @type {import('eslint').Linter.Config}
 */
export const formattingConfig = {
  plugins: {
    '@stylistic': stylistic,
  },
  rules: {
    '@stylistic/no-multiple-empty-lines': ['error', { max: 1, maxBOF: 0, maxEOF: 0 }],
    '@stylistic/padded-blocks': ['error', 'never'],
    '@stylistic/lines-between-class-members': ['error', 'always', { exceptAfterSingleLine: true }],
    '@stylistic/padding-line-between-statements': [
      'error',
      { blankLine: 'always', prev: TOP_LEVEL, next: TOP_LEVEL },
      { blankLine: 'any', prev: SINGLE_LINE_TOP_LEVEL, next: SINGLE_LINE_TOP_LEVEL },
      { blankLine: 'any', prev: 'import', next: 'import' },
      { blankLine: 'always', prev: MULTI_LINE_IN_DESCRIBE, next: IN_DESCRIBE },
      { blankLine: 'always', prev: IN_DESCRIBE, next: MULTI_LINE_IN_DESCRIBE },
      { blankLine: 'always', prev: '*', next: { selector: TEST_BLOCK_SELECTOR } },
      { blankLine: 'always', prev: { selector: TEST_BLOCK_SELECTOR }, next: '*' },
    ],
    '@stylistic/indent': ['error', 2],
    '@stylistic/no-trailing-spaces': 'error',
    '@stylistic/eol-last': 'error',
  },
};
