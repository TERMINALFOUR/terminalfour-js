import { describe, expectTypeOf, it } from 'vitest';
import type { InstanceConfig, RawConfigOption, ValueMapEntry } from '../src/instance-config.js';

describe('InstanceConfig types', () => {
  it('types nested Advanced settings', () => {
    const config = {} as InstanceConfig;
    expectTypeOf(config.advanced.sso?.saml?.maxAuthenticationAge).toEqualTypeOf<number | undefined>();
  });

  it('types the upload limit as optional', () => {
    const config = {} as InstanceConfig;
    expectTypeOf(config.advanced.fileManagement?.maximumUploadSize).toEqualTypeOf<number | undefined>();
  });

  it('types a valueMap as an array of records with text, number and boolean values', () => {
    const entry: ValueMapEntry = { code: 'en', position: 1, isDefault: true };
    const option: RawConfigOption = { name: 'x', valueMap: [entry] };
    expectTypeOf(option.valueMap).toEqualTypeOf<ValueMapEntry[] | undefined>();
  });
});
