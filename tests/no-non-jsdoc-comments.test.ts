import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import rule from '../eslint-rules/no-non-jsdoc-comments.mjs';

const ruleTester = new RuleTester({
  languageOptions: { parser: tseslint.parser },
  linterOptions: { noInlineConfig: true },
});

const noComment = { messageId: 'noComment' };
const misplacedJsdoc = { messageId: 'misplacedJsdoc' };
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
    { name: 'JSDoc on a variable inside a function', code: 'function f() {\n  /** Seconds to wait. */\n  const delay = 5;\n  return delay;\n}' },
    { name: 'JSDoc on an exported default function', code: '/** Entry point. */\nexport default function main() {}' },
    { name: 'JSDoc on a class, its property, getter and method', code: '/** A thing. */\nclass A {\n  /** Count. */\n  private count = 0;\n  /** Size. */\n  get size() { return 1; }\n  /** Runs it. */\n  async run() {}\n}' },
    { name: 'JSDoc on a constructor parameter property', code: 'class A {\n  constructor(\n    /** The client. */\n    private readonly client: object,\n  ) {}\n}' },
    { name: 'JSDoc on interface and type members', code: '/** Options. */\ninterface O {\n  /** Name. */\n  name: string;\n  /** Runs. */\n  run(): void;\n  /** Extra keys. */\n  [key: string]: unknown;\n}\n/** Alias. */\ntype T = string;' },
    { name: 'JSDoc on an enum and its member', code: '/** Colours. */\nenum C {\n  /** Red. */\n  Red,\n}' },
    { name: 'JSDoc on an object literal property', code: 'const map = {\n  /** First. */\n  a: 1,\n  /** Method. */\n  b() {},\n};' },
    { name: 'JSDoc on a namespace and a declare statement', code: '/** NS. */\nnamespace N {}\n/** Global. */\ndeclare const g: number;' },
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
    { name: 'JSDoc above a statement', code: 'function f() {\n  /** Fetch the section first */\n  load();\n}', errors: [misplacedJsdoc] },
    { name: 'JSDoc above a return', code: 'function f() {\n  /** Done */\n  return 1;\n}', errors: [misplacedJsdoc] },
    { name: 'JSDoc above an if', code: 'function f(a: boolean) {\n  /** Guard */\n  if (a) return;\n}', errors: [misplacedJsdoc] },
    { name: 'JSDoc above a test call', code: "/** Checks it. */\nit('works', () => {});", errors: [misplacedJsdoc] },
    { name: 'JSDoc trailing a statement', code: 'const a = 1; /** the answer */', errors: [misplacedJsdoc] },
    { name: 'JSDoc at the end of a file', code: 'const a = 1;\n/** Trailing. */', errors: [misplacedJsdoc] },
    { name: 'type tag that is not a cast', code: 'function f() {\n  /** @type {number} */\n  load();\n}', errors: [misplacedJsdoc] },
    {
      name: 'every offending comment is reported',
      code: '// one\nconst a = 1; // two\n/* three */\nconst b = 2;',
      errors: [noComment, noComment, noComment],
    },
  ],
});
