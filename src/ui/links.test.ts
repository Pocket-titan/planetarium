import { describe, expect, it } from 'vitest';
import { bodyLink, cometDesignation, minorMoonLink } from './links';

describe('info links', () => {
  it('disambiguates body articles', () => {
    expect(bodyLink('mercury', 'Mercury').url).toBe('https://en.wikipedia.org/wiki/Mercury_(planet)');
    expect(bodyLink('saturn', 'Saturn').url).toBe('https://en.wikipedia.org/wiki/Saturn');
  });

  it('searches moon articles by their usual title', () => {
    expect(minorMoonLink('Nereid').url).toContain('search=Nereid%20(moon)');
    expect(minorMoonLink('S/2019 S 1').url).toContain('search=S%2F2019%20S%201');
  });

  it('reduces comet names to designations', () => {
    expect(cometDesignation('1P/Halley')).toBe('1P');
    expect(cometDesignation('73P-B/Schwassmann-Wachmann')).toBe('73P');
    expect(cometDesignation('C/2020 F3 (NEOWISE)')).toBe('C/2020 F3');
    expect(cometDesignation('P/2020 G1 (Pimentel)')).toBe('P/2020 G1');
  });
});
