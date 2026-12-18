# Contributing to terminalfour-js

Contributions are welcome from anyone.

This project is **open code, not open source**. It is licensed under the
[Elastic License 2.0](./LICENSE.md), which lets you use, copy, modify, and
distribute the SDK, but not offer it to third parties as a hosted or managed
service. Read the licence before you start.

All contributions require a signed [CLA](./CLA.md).

## Getting Set Up

Development needs Node.js 22.12 or later. The test suite and `npm run check:package` don't run on older versions, although the published SDK supports Node.js 18 and later.

```bash
npm ci          # install dependencies
npm run build   # compile ESM + CJS to dist/
npm run check:package   # check the packed package (run after build)
npm test        # run the vitest suite
npm run lint    # run ESLint on src/, tests/ and eslint-rules/, and markdownlint on the docs
npm run lint:fix        # fix blank lines, indentation and Markdown spacing
npm run test:coverage   # run the suite and check the coverage thresholds
npm run typecheck:tests # type-check everything under tests/
```

`npm run build`, `npm run check:package`, `npm run test:coverage`, `npm run lint` and `npm run typecheck:tests` must all pass before you open a merge request. CI runs the same commands. Coverage thresholds live in `vitest.config.ts`; a change that lowers coverage below them fails, so add tests rather than lowering the numbers. The HTML report is written to `coverage/index.html`.

`npm run check:package` checks what would be published rather than `src/`: `publint` checks `package.json` and the `exports` map, `attw` checks type resolution for each TypeScript module mode, and `scripts/smoke-test-package.mjs` installs the packed tarball in a temporary directory, loads it with `import` and `require()`, and type-checks a small consumer. It makes no network calls.

## Reporting a Bug or Proposing a Change

Search existing issues first. Then open an issue with:

- What you expected, and what actually happened.
- Steps to reproduce.
- SDK version, Node version, and Terminalfour version.

**Security vulnerabilities do not go in issues** — see [SECURITY.md](./SECURITY.md).

For anything non-trivial, open an issue before writing code so the approach can
be agreed first.

## Submitting Changes

1. Keep each merge request to a single logical change.
2. Add or update tests. Update the relevant file in `docs/` if behaviour changes.
3. Match the existing code style. No unrelated reformatting or refactoring.
   Comments in `src/` and `tests/` must be JSDoc (`/** ... */`). Put anything a
   caller or maintainer needs to know on the symbol it describes, and let names
   carry the rest. The linter rejects other comments, and `eslint-disable`
   comments have no effect, so any exception is made in `eslint.config.mjs`.
   Blank lines and indentation are checked by the linter too: one blank line
   at most; a blank line around every multi-line statement at the top level
   of a file or directly inside a `describe` callback; a blank line between
   class methods and around tests and hooks; and two-space indentation.
   Statements inside functions and tests aren't checked for blank lines.
   `npm run lint:fix` applies all of these, then run `npm run lint` to see
   anything it couldn't fix.
4. Explain what changed and why in the description.
5. Disclose any new dependency and any AI assistance (see below).

Maintainers may accept, request changes to, or decline any contribution. There
is no guaranteed review timeframe.

## Dependencies

This SDK ships with **zero runtime dependencies**. Keep it that way unless there
is a strong reason not to — a new runtime dependency needs maintainer approval
before it is merged, and must be disclosed in the merge request.

Do not paste third-party source into the repository, and do not remove or alter
third-party licence notices.

## AI-Assisted Contributions

Using AI tools is allowed. **Disclosing it is mandatory.** Add a trailer to your
commit message or merge request description:

```
AI-Assisted: yes
AI-Tools: <tool name>
```

Disclose when AI output lands in the contribution — generated code, a drafted
doc section, an AI-proposed change you applied. You do not need to disclose
operational use such as having a tool explain code or run tests. When in doubt,
disclose.

You are the author regardless of the tools used. You must have reviewed and
understood everything you submit, be able to answer questions about it in
review, and remain responsible for it — including that it does not infringe
third-party rights. "The AI generated it" is not a defence for a defect.

Non-disclosure may result in the contribution being rejected and, if repeated,
loss of access to project spaces (see [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)).

## Never Include

Do not put any of the following in an issue, merge request, commit, or comment:

- Customer or personal data.
- Credentials, API keys, tokens, private keys, or passwords.
- Production logs containing sensitive data.
- Confidential Terminalfour, client, or partner information.

If you are unsure whether something is confidential, ask before including it.

## Contributor Licence Agreement

Contributions can only be merged once you have signed the [CLA](./CLA.md). It
grants Terminalfour the rights needed to ship your contribution, including in
commercial products, while you keep full ownership of your own work. You sign
once per account.

## Questions

terminalfour-sdk@terminalfour.com
