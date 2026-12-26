# Schema's van Intervat

De officiële XSD-schema's van de FOD Financiën, ongewijzigd (byte voor byte). `tests/integration/belgium/intervat-schema.test.ts`
controleert de bestanden die Daelder maakt met deze schema's, zonder netwerk, en bewaakt de hashes hieronder.

Ze zijn gepubliceerd op de pagina [technische documentatie van Intervat](https://finances.belgium.be/fr/E-services/Intervat/documentation-technique).
Die pagina geeft een captcha aan een programma. De bestanden komen daarom uit [Komptine](https://github.com/Komptine/komptine/tree/e4f1891/src/komptine/schemas/intervat)
(commit e4f1891), dat ze op 26-10-2026 uit de officiële archieven haalde en de adressen en hashes vastlegde. De hashes zijn op 26-12-2026
nagerekend op de bestanden zelf; het archief zelf is toen niet opnieuw gedownload.

| Schema | Archief | SHA-256 van het archief | SHA-256 van het schema |
|---|---|---|---|
| `NewTVA-in_v0_9.xsd` | `https://finances.belgium.be/sites/default/files/downloads/NewTVA-in_v0_9-20231231.zip` | `4c07e5a0add31b670121c1696c85e6afcc0120ba050b8362c193cf96ef727ead` | `af24ea50d0d92beff6ef10be80b94a2b0f3699eff1433714c1d250cc741ea43b` |
| `NewLK-in_v0_9.xsd` | `https://finances.belgium.be/sites/default/files/downloads/NewLK-in_v0_9.zip` | `4ecbbfdd2253b65090aa9e72a8cf700f865ccf24ce5a8d9d80ebf47dcc2abaae` | `ea0bdb1bf2c8f12171d077919e6a2209352bdc265b095ce90d0a0be1c8b714e0` |
| `NewICO-in_v0_9.xsd` | `https://finances.belgium.be/sites/default/files/downloads/NewICO-in_v0_9.zip` | `429804d2cc6ecbc92f1b83c21eea1f2dd976b1ad86236e23bf63f55e1e5886ea` | `10989feaa31a5a9a54664d317ac353cf3df0edb3e4a70ff520e6386ed4c53d20` |
| `IntervatInputCommon_v0_9.xsd` | `https://finances.belgium.be/sites/default/files/downloads/IntervatInputCommon_v0_9-20240703.zip` | `2b1e2f2d46e138221b1c40750ee573c7952a58e65a772587a16e5364f5bd0cd6` | `6c984643013c7b5edb6238e8034d4025f2dd7dd60e1440e149c663670274b898` |
| `IntervatIsoTypes_v0_9.xsd` | `https://finances.belgium.be/sites/default/files/downloads/IntervatIsoTypes_v0_9-20240806.zip` | `8f443a02adcd9087015776292c24b0bbb0ca081c58ed2350ca6f6c5590cb932f` | `508cc5a5a30ed1b51b58db943ee7ad15426475e29823b8d5b12bf5ebbfada68a` |
| `commontypes_v1.xsd` | `https://finances.belgium.be/sites/default/files/downloads/commontypes_v1.zip` | `97080b416d700ab78fd21a9ced3daa831fdb15104380d6d5c8ddc93510a1c1be` | `bfd68320320dd80badcd58b96b6f0fb6bed2299897a86f023f74a7af6f6670a1` |
| `isotypes_v1.xsd` | `https://financien.belgium.be/sites/default/files/downloads/isotypes_v1.zip` | `02792db66e136e3502d711ab877f7266cffb8f960329a76d31600211a2be72a1` | `9e239c1ac23b7641b8278c13ccee42ab905a2ec5bed0c19da687a4a10193a6fb` |

Een nieuw schema neem je alleen over uit een nieuwer officieel archief, met zijn hash in dezelfde wijziging.
