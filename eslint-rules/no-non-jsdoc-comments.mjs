/**
 * Reports every comment that is not JSDoc.
 *
 * Explanations a caller or maintainer needs belong in the JSDoc of the symbol they describe,
 * and everything else should be expressed through names and small helpers. The only other
 * comments allowed are the TypeScript and runtime directives that change how the code is
 * compiled or run:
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
      description: 'Disallow comments other than JSDoc and TypeScript directives',
    },
    messages: {
      noComment:
        'Only JSDoc comments are allowed. Move the explanation into the JSDoc of the enclosing symbol, or express it through names and helpers.',
    },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (!isAllowedComment(comment)) context.report({ loc: comment.loc, messageId: 'noComment' });
        }
      },
    };
  },
};

const TS_EXPECT_ERROR = /^\s*@ts-expect-error(?:\s|$)/;
const TRIPLE_SLASH_REFERENCE = /^\/\s*<reference\s/;

/**
 * @param {{ type: string, value: string }} comment A comment from `sourceCode.getAllComments()`.
 * @returns {boolean} Whether the comment is JSDoc or an allowed directive.
 */
function isAllowedComment(comment) {
  if (comment.type === 'Shebang') return true;
  if (comment.type === 'Block') return comment.value.startsWith('*');
  return TS_EXPECT_ERROR.test(comment.value) || TRIPLE_SLASH_REFERENCE.test(comment.value);
}

export default rule;
