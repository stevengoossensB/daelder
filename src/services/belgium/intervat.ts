import { type z } from 'zod';
import { type Declarant, IntervatError, clientListingXml, intraListingXml, vatReturnXml } from '@/core/belgium/intervat';
import { vatPeriod, vatPeriodCode, vatPeriodLabel } from '@/core/belgium/periods';
import { getAdministration } from '../administration';
import { type Ctx, ServiceError } from '../context';
import { getBookkeepingCountry } from '../country';
import { type requestExportInput } from '../export';
import { todayInNetherlands as today } from '../reports';
import { getVatPeriod } from './closing';
import { loadRepresentative } from './filing-contact';
import { getClientListing, getIntraListing } from './reports';

type IntervatRequest = Pick<z.output<typeof requestExportInput>, 'kind' | 'year' | 'quarter' | 'month' | 'askRefund' | 'noClientListing'>;

/**
 * A file for Intervat. The VAT return and the intra-Community listing need a closed period, so that
 * what is filed is what the books keep; the annual listing needs a year that has ended.
 */
export async function intervatFile(ctx: Ctx, q: IntervatRequest): Promise<{ filename: string; xml: string; notices?: string[] }> {
  if ((await getBookkeepingCountry(ctx)) !== 'BE') throw new ServiceError('validation', 'Een bestand voor Intervat is er alleen voor een Belgische administratie.');
  const adm = await getAdministration(ctx);
  const declarant: Declarant = { vatId: adm.vatId, name: adm.legalName ?? adm.name, addressLine1: adm.addressLine1, postalCode: adm.postalCode, city: adm.city, email: adm.email };
  const representative = await loadRepresentative(ctx);
  const year = q.year!;
  try {
    if (q.kind === 'intervat_client_listing') {
      if (today() <= `${year}-12-31`) throw new ServiceError('validation', `Het jaar ${year} is nog niet voorbij.`);
      return { filename: `klantenlisting-${year}.xml`, xml: clientListingXml({ declarant, representative, listing: await getClientListing(ctx, { year }) }) };
    }
    const period = q.quarter !== undefined ? vatPeriod('quarter', year, q.quarter) : vatPeriod('month', year, q.month!);
    const ref = { year, ...(q.quarter !== undefined ? { quarter: q.quarter } : { month: q.month }) };
    const v = await getVatPeriod(ctx, ref);
    if (!v.closed || !v.vatReturn) throw new ServiceError('validation', `Sluit eerst ${vatPeriodLabel(period)} af bij Periodes; daarna kun je het bestand voor Intervat maken.`);
    const code = vatPeriodCode(period);
    if (q.kind === 'intervat_intra_listing') {
      return { filename: `ic-opgave-${code}.xml`, xml: intraListingXml({ declarant, representative, period, listing: await getIntraListing(ctx, ref) }) };
    }
    const lastOfYear = period.end.endsWith('-12-31');
    if (q.noClientListing && !lastOfYear) throw new ServiceError('validation', 'Alleen in de laatste aangifte van het jaar kun je aanduiden dat er geen klantenlisting is.');
    return {
      filename: `btw-aangifte-${code}.xml`,
      xml: vatReturnXml({ declarant, representative, period, totals: v.vatReturn, askRefund: q.askRefund ?? false, clientListingNihil: q.noClientListing ?? false }),
      ...(v.outsideReturn ? { notices: [v.outsideReturn.message] } : {}),
    };
  } catch (e) {
    if (e instanceof IntervatError) throw new ServiceError('validation', e.message);
    throw e;
  }
}
