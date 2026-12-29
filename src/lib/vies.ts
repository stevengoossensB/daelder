import { type ViesAnswer, type ViesNumber, readViesAnswer } from '@/core/vies';

/** The European Commission's service, https://ec.europa.eu/taxation_customs/vies. VIES_URL is for the tests only: a stand-in on this computer. */
const url = () => process.env.VIES_URL || 'https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number';

const TIMEOUT_MS = 15_000;
const MAX_ANSWER_CHARS = 100_000;

/** Sends the VAT number and nothing else. Never throws: whatever goes wrong is an unavailable VIES. */
export async function askVies({ countryCode, vatNumber }: ViesNumber): Promise<ViesAnswer> {
  try {
    const response = await fetch(url(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ countryCode, vatNumber }),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const answer = readViesAnswer(JSON.parse((await response.text()).slice(0, MAX_ANSWER_CHARS)));
    return response.ok || answer.status === 'unavailable' ? answer : { status: 'unavailable', reason: 'service' };
  } catch {
    return { status: 'unavailable', reason: 'service' };
  }
}
