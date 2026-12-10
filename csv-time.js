// Preserve the original JST text; other zones include an offset for DST overlaps.
export function createCsvTime(timeZone = 'Asia/Tokyo') {
  // Require a named zone rather than accepting a numeric offset as a zone ID.
  if (typeof timeZone !== 'string' || !timeZone || timeZone.length > 100 || /^[+-]/.test(timeZone)) {
    throw new RangeError('Unsupported CSV timezone');
  }
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone, dateStyle: 'short', timeStyle: 'medium'
  });
  const canonicalZone = formatter.resolvedOptions().timeZone;
  const isJst = canonicalZone === 'Asia/Tokyo';
  const offset = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' });
  return {
    label: isJst ? 'JST' : canonicalZone,
    format(timestamp) {
      const value = formatter.format(timestamp);
      if (isJst) return value;
      const zoneOffset = offset.formatToParts(timestamp).find(part => part.type === 'timeZoneName').value;
      const utcOffset = zoneOffset.replace('GMT', 'UTC');
      return `${value} ${utcOffset === 'UTC' ? 'UTC+00:00' : utcOffset}`;
    }
  };
}
