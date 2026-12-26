/** The date in the Netherlands, as YYYY-MM-DD. In UTC it is still yesterday until 1:00, or 2:00 in summer. */
export function today(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' }).format(now);
}
