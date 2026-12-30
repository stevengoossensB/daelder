# Schema van het SEPA-betaalbestand

`pain.001.001.09.xsd` is het schema CustomerCreditTransferInitiationV09 van [ISO 20022](https://www.iso20022.org/catalogue-messages/iso-20022-messages-archive).
`tests/helpers/sepa.ts` controleert er de betaalbestanden van Daelder mee, zonder netwerk, en bewaakt de hash.

De site van ISO 20022 was niet bereikbaar vanuit de omgeving waarin dit is gebouwd. Het bestand komt daarom ongewijzigd uit het
Python-pakket `pain001`; dat van het pakket `sepaxml` is op de regeleinden na gelijk (allebei opgehaald van PyPI op 30-12-2026).

SHA-256: `05440a7e84f695e7dbc6677082f43623cd7393881b76a5e8d648ae21d7d728e3`
