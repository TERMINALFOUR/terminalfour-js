/**
 * Reports every comment that is not JSDoc on a declaration.
 *
 * Explanations a caller or maintainer needs belong in the JSDoc of the symbol they describe,
 * and everything else should be expressed through names and small helpers. JSDoc is only
 * accepted directly before something it can document: a declaration, a class or interface
 * member, an enum member, an object literal property or a parameter property. JSDoc above a
 * statement or a call (for example `it(...)`) is reported, so step-by-step comments can't come
 * back as `/** ... *\/`. A JSDoc `@type` cast directly before a parenthesised expression is also
 * accepted, because that is how `.mjs` files declare types.
 *
 * The only other comments allowed are the TypeScript and runtime directives that change how the
 * code is compiled or run:
 *
 * - `@ts-expect-error` (`@ts-ignore` and `@ts-nocheck` are rejected because they hide errors without failing when the error goes away)
 * - triple-slash `/// <reference ... />` directives
 * - shebangs
 *
 * ESLint directive comments (`eslint-disable`, inline rule configuration) are reported too. The
 * config sets `noInlineConfig`, so they would have no effect; exceptions belong in `eslint.config.mjs`.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Disallow comments other than JSDoc on declarations and TypeScript directives',
    },
    messages: {
      noComment:
        'Only JSDoc comments are allowed. Move the explanation into the JSDoc of the enclosing symbol, or express it through names and helpers.',
      misplacedJsdoc:
        'JSDoc is only allowed directly before a declaration, member or property. Move the explanation into the JSDoc of the enclosing symbol, or express it through names and helpers.',
    },
    schema: [],
  },
  create(context) {
    const { sourceCode } = context;
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          const messageId = classifyComment(comment, sourceCode);
          if (messageId) context.report({ loc: comment.loc, messageId });
        }
      },
    };
  },
};

const TS_EXPECT_ERROR = /^\s*@ts-expect-error(?:\s|$)/;
const TRIPLE_SLASH_REFERENCE = /^\/\s*<reference\s/;
const TYPE_TAG = /@type\s*\{/;

/** AST node types that JSDoc can document. */
const DOCUMENTABLE_NODE_TYPES = new Set([
  'ClassDeclaration',
  'ExportDefaultDeclaration',
  'ExportNamedDeclaration',
  'FunctionDeclaration',
  'MethodDefinition',
  'Property',
  'PropertyDefinition',
  'TSAbstractMethodDefinition',
  'TSAbstractPropertyDefinition',
  'TSDeclareFunction',
  'TSEnumDeclaration',
  'TSEnumMember',
  'TSIndexSignature',
  'TSInterfaceDeclaration',
  'TSMethodSignature',
  'TSModuleDeclaration',
  'TSParameterProperty',
  'TSPropertySignature',
  'TSTypeAliasDeclaration',
  'VariableDeclaration',
]);

/**
 * @param {{ type: string, value: string, range: [number, number] }} comment A comment from `sourceCode.getAllComments()`.
 * @param {import('eslint').SourceCode} sourceCode
 * @returns {'noComment' | 'misplacedJsdoc' | undefined} The message to report, or `undefined` when the comment is allowed.
 */
function classifyComment(comment, sourceCode) {
  if (comment.type === 'Shebang') return undefined;
  if (comment.type === 'Block' && comment.value.startsWith('*')) {
    return documentsSomething(comment, sourceCode) ? undefined : 'misplacedJsdoc';
  }
  if (comment.type === 'Line' && (TS_EXPECT_ERROR.test(comment.value) || TRIPLE_SLASH_REFERENCE.test(comment.value))) {
    return undefined;
  }
  return 'noComment';
}

/**
 * True when the next token after a JSDoc comment starts a node it can document, or when the
 * comment is a `@type` cast directly before `(`.
 *
 * @param {{ value: string, range: [number, number] }} comment
 * @param {import('eslint').SourceCode} sourceCode
 * @returns {boolean}
 */
function documentsSomething(comment, sourceCode) {
  const next = sourceCode.getTokenAfter(comment, { includeComments: false });
  if (!next) return false;
  if (TYPE_TAG.test(comment.value) && next.value === '(') return true;
  return nodesStartingAt(next.range[0], sourceCode).some((node) => DOCUMENTABLE_NODE_TYPES.has(node.type));
}

/**
 * Lists the node that contains `index` and every ancestor that starts at the same position, so
 * `private readonly x` (token `private`) and `export const x` (token `export`) both resolve to
 * their declaration.
 *
 * @param {number} index
 * @param {import('eslint').SourceCode} sourceCode
 * @returns {Array<{ type: string, range: [number, number], parent?: unknown }>}
 */
function nodesStartingAt(index, sourceCode) {
  const nodes = [];
  for (let node = sourceCode.getNodeByRangeIndex(index); node && node.range[0] === index; node = node.parent) {
    nodes.push(node);
  }
  return nodes;
}

export default rule;
