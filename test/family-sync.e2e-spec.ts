import { familySyncCutoffs } from '../src/domains/family/family-sync';

describe('Family sync cutoff (unit)', () => {
  it('uses the previous KST evening until the configured hour', () => {
    expect(
      familySyncCutoffs(new Date('2026-12-03T10:59:59.000Z'), '20'),
    ).toEqual({
      hourly: new Date('2026-12-03T10:00:00.000Z'),
      daily: new Date('2026-12-02T11:00:00.000Z'),
      dailyStart: new Date('2026-12-01T11:00:00.000Z'),
    });
  });

  it('advances on the hour and the daily evening boundary', () => {
    expect(
      familySyncCutoffs(new Date('2026-12-03T11:00:00.000Z'), '20'),
    ).toEqual({
      hourly: new Date('2026-12-03T11:00:00.000Z'),
      daily: new Date('2026-12-03T11:00:00.000Z'),
      dailyStart: new Date('2026-12-02T11:00:00.000Z'),
    });
  });

  it('leaves daily publication disabled when no valid evening hour is configured', () => {
    for (const hour of [undefined, '', '12', '24', '20.5']) {
      expect(
        familySyncCutoffs(new Date('2026-12-03T11:00:00.000Z'), hour),
      ).toMatchObject({
        daily: null,
        dailyStart: null,
      });
    }
  });
});
