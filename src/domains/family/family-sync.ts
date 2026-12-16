const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const KST_OFFSET_MS = 9 * HOUR_MS;

export function familySyncCutoffs(now: Date, dailyHourKst?: string) {
  const time = now.getTime();
  const hourly = new Date(Math.floor(time / HOUR_MS) * HOUR_MS);
  if (!dailyHourKst || !/^(1[89]|2[0-3])$/.test(dailyHourKst))
    return { hourly, daily: null, dailyStart: null };

  const dayStartKst = Math.floor((time + KST_OFFSET_MS) / DAY_MS) * DAY_MS;
  const today = dayStartKst - KST_OFFSET_MS + Number(dailyHourKst) * HOUR_MS;
  const cutoff = today <= time ? today : today - DAY_MS;
  return {
    hourly,
    daily: new Date(cutoff),
    dailyStart: new Date(cutoff - DAY_MS),
  };
}
