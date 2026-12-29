const MOMENT = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' });

/** "3 januari 2027 om 14:05", in Dutch time. */
export const formatMoment = (iso: string): string => MOMENT.format(new Date(iso));
