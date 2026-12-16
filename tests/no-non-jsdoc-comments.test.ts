import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import rule from '../eslint-rules/no-non-jsdoc-comments.mjs';

const ruleTester = new RuleTester({
  languageOptions: { parser: tseslint.parser },
  linterOptions: { noInlineConfig: true },
});

const noComment = { messageId: 'noComment' };
const inlineConfigHasNoEffect = { message: /has no effect because you have 'noInlineConfig'/ };

ruleTester.run('no-non-jsdoc-comments', rule, {
  valid: [
    { name: 'single-line JSDoc', code: '/** Number of retries. */\nexport const retries = 3;' },
    {
      name: 'multi-line JSDoc with tags',
      code: '/**\n * Adds two numbers.\n * @param a First number.\n */\nexport function add(a: number) {\n  return a;\n}',
    },
    { name: 'inline JSDoc type cast', code: 'const value = /** @type {number} */ (input);' },
    { name: 'ts-expect-error directive', code: '// @ts-expect-error — only friendly keys are accepted\nconst count: number = "1";' },
    { name: 'bare ts-expect-error directive', code: '// @ts-expect-error\nconst count: number = "1";' },
    { name: 'triple-slash reference', code: '/// <reference types="node" />\nconst a = 1;' },
    { name: 'shebang', code: '#!/usr/bin/env node\nconst a = 1;' },
    { name: 'double slash inside a string', code: 'const url = "https://example.com/path";' },
    { name: 'comment syntax inside a template literal', code: 'const html = `<a href="//x">/* not a comment */</a>`;' },
    { name: 'comment syntax inside a regular expression', code: 'const pattern = /\\/\\/ marker/;' },
  ],
  invalid: [
    { name: 'full-line comment', code: '// Fetch the section first\nconst a = 1;', errors: [noComment] },
    { name: 'trailing comment', code: 'const a = 1; // the answer', errors: [noComment] },
    { name: 'single-line block comment', code: '/* section header */\nconst a = 1;', errors: [noComment] },
    { name: 'multi-line block comment', code: '/*\n * Not JSDoc.\n */\nconst a = 1;', errors: [noComment] },
    { name: 'preserved block comment', code: '/*! licence */\nconst a = 1;', errors: [noComment] },
    { name: 'commented-out code', code: '// const old = 2;\nconst a = 1;', errors: [noComment] },
    { name: 'TODO note', code: '// TODO: handle pagination\nconst a = 1;', errors: [noComment] },
    { name: 'ts-expect-error mentioned mid-sentence', code: '// see @ts-expect-error above\nconst a = 1;', errors: [noComment] },
    { name: 'ts-ignore directive', code: '// @ts-ignore\nconst count: number = "1";', errors: [noComment] },
    { name: 'ts-nocheck directive', code: '// @ts-nocheck\nconst a = 1;', errors: [noComment] },
    { name: 'eslint disable directive', code: '/* eslint-disable */\nconst a = 1;', errors: [inlineConfigHasNoEffect, noComment] },
    {
      name: 'eslint disable-next-line directive with a reason',
      code: '// eslint-disable-next-line -- the API needs a sync callback\nconst a = 1;',
      errors: [inlineConfigHasNoEffect, noComment],
    },
    { name: 'eslint inline rule configuration', code: '/* eslint no-console: "off" */\nconst a = 1;', errors: [inlineConfigHasNoEffect, noComment] },
    {
      name: 'every offending comment is reported',
      code: '// one\nconst a = 1; // two\n/* three */\nconst b = 2;',
      errors: [noComment, noComment, noComment],
    },
  ],
});
