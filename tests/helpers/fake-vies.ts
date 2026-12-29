import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';

/** A stand-in for VIES. All companies are invented. */
export async function startFakeVies(port = 0) {
  const state = {
    /** Per number: the company, or null for a number that is not valid. */
    numbers: new Map<string, { name: string; address: string } | null>(),
    /** What it answers instead: an error of VIES, or something that is no JSON. */
    problem: null as null | string | 'html',
    /** Every body, exactly as it came in. */
    requests: [] as string[],
  };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      state.requests.push(body);
      if (state.problem === 'html') return void res.writeHead(502, { 'content-type': 'text/html' }).end('<html>Bad gateway</html>');
      const answer = (status: number, x: unknown) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(x));
      if (state.problem) return answer(500, { actionSucceed: false, errorWrappers: [{ error: state.problem }] });
      const { countryCode, vatNumber } = JSON.parse(body) as { countryCode: string; vatNumber: string };
      const found = state.numbers.get(countryCode + vatNumber);
      return answer(200, { countryCode, vatNumber, requestDate: new Date().toISOString(), valid: !!found, requestIdentifier: '', name: found?.name ?? '---', address: found?.address ?? '---' });
    });
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  return { state, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/check-vat-number`, close: () => new Promise<void>((r) => server.close(() => r())) };
}
