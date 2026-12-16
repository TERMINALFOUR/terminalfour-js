import fc from 'fast-check';
/**
 * The seed every property uses in CI, so a run checks the same cases each time and a
 * failure there is reproducible. Local runs use a random seed and so keep finding new cases.
 * Either way, fast-check prints the seed and path of a failing case: pass them to
 * `fc.assert(..., { seed, path })` to replay it.
 */
const CI_SEED = 116;
if (process.env.CI) fc.configureGlobal({ seed: CI_SEED });
