-- Reads a restored Expert/M dossier and prints one JSON record per line (docs/expertm.md). Only selects: the dossier
-- itself is never changed, and nothing in it is executed. Run by run.sh with sqlcmd -b, so an error stops it.
-- Amounts become whole cents, debit positive. The columns were learned from a dossier of Expert/M Plus 26.
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- ===== Is this a dossier we know? =====
DECLARE @needed TABLE (t sysname, c sysname);
INSERT @needed VALUES
 ('tddossier','tddossier_expversion'),('tddossier','tdmunt_prime'),
 ('tdjaar','tdjaar_vandat'),('tdjaar','tdjaar_totdat'),('tdjaar','tdjaar_alfa'),('tdjaar','tdjaar_blok'),('tdjaar','tdjaar_blokexp'),('tdjaar','tddivers_prime'),
 ('tdboekper','tdboekper_boekper'),('tdboekper','tdboekper_vandat'),('tdboekper','tdboekper_totdat'),
 ('tdalgrek','tdalgrek_oms1'),('tdalgrek','tdalgrek_oms2'),
 ('tdklant','tdklant_naam'),('tdklant','tdklant_btwnr'),('tdlev','tdlev_naam'),('tdlev','tdlev_btwnr'),
 ('tddagbaan','tddagbaan_alfa'),('tddagbver','tddagbver_alfa'),('tddagbfin','tddagbfin_alfa'),('tddagbfin','tddagbfin_banknr'),('tddagbdiv','tddagbdiv_alfa'),('tddagbdiv','tddagbdiv_type'),
 ('tdaankoop','tdaankoop_docnr'),('tdaankoop','tdaankoop_boekper'),('tdaankoop','tdaankoop_datum'),('tdaankoop','tdaankoop_bedragbas'),('tdaankoop','tdaankoop_btwbas'),
 ('tdaandet','tdalgrek_prime'),('tdaandet','tdaandet_bedragbasd'),('tdaandet','tdaandet_bedragbasc'),('tdaandet','tdaandet_bedrag'),
 ('tdverkoop','tdverkoop_docnr'),('tdverkoop','tdverkoop_boekper'),('tdverkoop','tdverkoop_datum'),('tdverkoop','tdverkoop_bedragbas'),('tdverkoop','tdverkoop_btwbas'),
 ('tdverdet','tdalgrek_prime'),('tdverdet','tdverdet_bedragbasd'),('tdverdet','tdverdet_bedragbasc'),
 ('tdfinan','tdfinan_docnr'),('tdfinan','tdfinan_boekper'),('tdfinan','tdfinan_datum'),
 ('tdfindet','tdalgrek_prime'),('tdfindet','tdfindet_bedragbasd'),('tdfindet','tdfindet_bedragbasc'),('tdfindet','tddockla_prime'),('tdfindet','tddoclev_prime'),
 ('tddivers','tddivers_docnr'),('tddivers','tddivers_boekper'),('tddivers','tddivers_datum'),
 ('tddivdet','tdalgrek_prime'),('tddivdet','tddivdet_bedragbasd'),('tddivdet','tddivdet_bedragbasc'),('tddivdet','tddockla_prime'),('tddivdet','tddoclev_prime'),
 ('tddockla','tdverkoop_prime'),('tddockla','tdfindet_prime'),('tddockla','tddivdet_prime'),('tddockla','tddockla_bedragbasd'),('tddockla','tddockla_bedragbasc'),
 ('tddoclev','tdaankoop_prime'),('tddoclev','tdfindet_prime'),('tddoclev','tddivdet_prime'),('tddoclev','tddoclev_bedragbasd'),('tddoclev','tddoclev_bedragbasc'),
 ('tdbetkla','tddockla_prime'),('tdbetkla','tdbetkla_bedragbasd'),('tdbetkla','tdbetkla_bedragbasc'),('tdbetlev','tddoclev_prime'),('tdbetlev','tdbetlev_bedragbasd'),('tdbetlev','tdbetlev_bedragbasc'),
 ('tdbtw','tdbtw_datum'),('tdbtw','tdbtw_definitief'),('tdbtw','tdbtw_btwnr'),('tdbtw','tdbtw_vak71'),('tdbtw','tdbtw_vak72');
DECLARE @missing nvarchar(1500) = N'';
SELECT TOP 20 @missing = @missing + N' ' + n.t + N'.' + n.c FROM @needed n
 WHERE NOT EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS i WHERE i.TABLE_SCHEMA = 'dbo' AND i.TABLE_NAME = n.t AND i.COLUMN_NAME = n.c);
IF @missing <> N''
BEGIN
  DECLARE @m nvarchar(2000) = N'STRUCTURE' + @missing;
  THROW 50001, @m, 1;
END;
IF (SELECT COUNT(*) FROM dbo.tddossier) <> 1 THROW 50002, N'STRUCTURE tddossier', 1;

-- ===== The journal: the four document tables together =====
CREATE TABLE #e (id varchar(20) COLLATE DATABASE_DEFAULT PRIMARY KEY, y int, p int, dt date, j varchar(20), nr bigint, ref nvarchar(200), cur varchar(3), ord int IDENTITY);
INSERT #e (id, y, p, dt, j, nr, ref, cur)
SELECT id, y, p, dt, j, nr, ref, cur FROM (
  SELECT CONCAT('M', d.tddivers_prime) id, d.tdjaar_prime y, d.tddivers_boekper p, CAST(d.tddivers_datum AS date) dt, CONCAT('M', d.tddagbdiv_prime) j, d.tddivers_docnr nr, CAST(NULL AS nvarchar(200)) ref, CAST(NULL AS varchar(3)) cur FROM dbo.tddivers d
  UNION ALL SELECT CONCAT('P', a.tdaankoop_prime), a.tdjaar_prime, a.tdaankoop_boekper, a.tdaankoop_datum, CONCAT('P', a.tddagbaan_prime), a.tdaankoop_docnr, LEFT(COALESCE(NULLIF(LTRIM(a.tdaankoop_uwref), ''), NULLIF(LTRIM(a.tdaankoop_onzeref), '')), 200), a.tdmunt_prime FROM dbo.tdaankoop a
  UNION ALL SELECT CONCAT('S', v.tdverkoop_prime), v.tdjaar_prime, v.tdverkoop_boekper, v.tdverkoop_datum, CONCAT('S', v.tddagbver_prime), v.tdverkoop_docnr, LEFT(NULLIF(LTRIM(v.tdverkoop_onzeref), ''), 200), v.tdmunt_prime FROM dbo.tdverkoop v
  UNION ALL SELECT CONCAT('B', f.tdfinan_prime), f.tdjaar_prime, f.tdfinan_boekper, f.tdfinan_datum, CONCAT('B', f.tddagbfin_prime), f.tdfinan_docnr, NULL, f.tdmunt_prime FROM dbo.tdfinan f
) x ORDER BY y, p, dt, id;

CREATE TABLE #l (e varchar(20) COLLATE DATABASE_DEFAULT, n int, a int, deb decimal(18,4), cre decimal(18,4), doc varchar(20), rel varchar(20), txt nvarchar(300), curamt decimal(18,4), cur varchar(3));
INSERT #l
SELECT CONCAT('P', h.tdaankoop_prime), d.tdaandet_prime, d.tdalgrek_prime, d.tdaandet_bedragbasd, d.tdaandet_bedragbasc,
       CASE WHEN o.tddoclev_prime IS NOT NULL THEN CONCAT('P', o.tddoclev_prime) END, CONCAT('S', h.tdlev_prime), d.tdaandet_ref, d.tdaandet_bedragd - d.tdaandet_bedragc, h.tdmunt_prime
  FROM dbo.tdaankoop h JOIN dbo.tdaandet d ON d.tdaankoop_prime = h.tdaankoop_prime
  LEFT JOIN dbo.tddoclev o ON o.tdaankoop_prime = h.tdaankoop_prime AND o.tdalgrek_prime = d.tdalgrek_prime;
INSERT #l
SELECT CONCAT('S', h.tdverkoop_prime), d.tdverdet_prime, d.tdalgrek_prime, d.tdverdet_bedragbasd, d.tdverdet_bedragbasc,
       CASE WHEN o.tddockla_prime IS NOT NULL THEN CONCAT('S', o.tddockla_prime) END, CONCAT('C', h.tdklant_prime), COALESCE(NULLIF(d.tdverdet_ref, ''), d.tdverdet_artoms), d.tdverdet_bedragd - d.tdverdet_bedragc, h.tdmunt_prime
  FROM dbo.tdverkoop h JOIN dbo.tdverdet d ON d.tdverkoop_prime = h.tdverkoop_prime
  LEFT JOIN dbo.tddockla o ON o.tdverkoop_prime = h.tdverkoop_prime AND o.tdalgrek_prime = d.tdalgrek_prime;
-- A payment points at the document it pays; a payment without one is itself an open document.
INSERT #l
SELECT CONCAT('B', d.tdfinan_prime), d.tdfindet_prime, d.tdalgrek_prime, d.tdfindet_bedragbasd, d.tdfindet_bedragbasc,
       CASE WHEN COALESCE(d.tddoclev_prime, ol.tddoclev_prime) IS NOT NULL THEN CONCAT('P', COALESCE(d.tddoclev_prime, ol.tddoclev_prime)) WHEN COALESCE(d.tddockla_prime, ok.tddockla_prime) IS NOT NULL THEN CONCAT('S', COALESCE(d.tddockla_prime, ok.tddockla_prime)) END,
       CASE WHEN d.tdlev_prime IS NOT NULL THEN CONCAT('S', d.tdlev_prime) WHEN d.tdklant_prime IS NOT NULL THEN CONCAT('C', d.tdklant_prime) END, d.tdfindet_ref, d.tdfindet_bedragd - d.tdfindet_bedragc, d.tdmunt_prime
  FROM dbo.tdfindet d LEFT JOIN dbo.tddoclev ol ON ol.tdfindet_prime = d.tdfindet_prime LEFT JOIN dbo.tddockla ok ON ok.tdfindet_prime = d.tdfindet_prime;
INSERT #l
SELECT CONCAT('M', d.tddivers_prime), d.tddivdet_prime, d.tdalgrek_prime, d.tddivdet_bedragbasd, d.tddivdet_bedragbasc,
       CASE WHEN COALESCE(d.tddoclev_prime, ol.tddoclev_prime) IS NOT NULL THEN CONCAT('P', COALESCE(d.tddoclev_prime, ol.tddoclev_prime)) WHEN COALESCE(d.tddockla_prime, ok.tddockla_prime) IS NOT NULL THEN CONCAT('S', COALESCE(d.tddockla_prime, ok.tddockla_prime)) END,
       CASE WHEN d.tdlev_prime IS NOT NULL THEN CONCAT('S', d.tdlev_prime) WHEN d.tdklant_prime IS NOT NULL THEN CONCAT('C', d.tdklant_prime) END, d.tddivdet_ref, d.tddivdet_bedragd - d.tddivdet_bedragc, d.tdmunt_prime
  FROM dbo.tddivdet d LEFT JOIN dbo.tddoclev ol ON ol.tddivdet_prime = d.tddivdet_prime LEFT JOIN dbo.tddockla ok ON ok.tddivdet_prime = d.tddivdet_prime;

-- Nothing may get lost or rounded on the way.
IF (SELECT COUNT(*) FROM #l) <> (SELECT (SELECT COUNT(*) FROM dbo.tdaandet) + (SELECT COUNT(*) FROM dbo.tdverdet) + (SELECT COUNT(*) FROM dbo.tdfindet) + (SELECT COUNT(*) FROM dbo.tddivdet)) THROW 50003, N'LINES', 1;
IF EXISTS (SELECT 1 FROM #l WHERE a IS NULL OR deb IS NULL OR cre IS NULL) THROW 50004, N'LINES', 1;
IF EXISTS (SELECT 1 FROM #l WHERE deb <> ROUND(deb, 2) OR cre <> ROUND(cre, 2)) THROW 50005, N'CENTS', 1;

-- ===== The records =====
-- Expert/M keeps the account as a number, so class 0 (010000) lost its zero. All accounts of a dossier are equally long.
DECLARE @len int = (SELECT MAX(LEN(CAST(tdalgrek_prime AS varchar(20)))) FROM dbo.tdalgrek);
DECLARE @vat varchar(50), @company nvarchar(200);
SELECT TOP 1 @vat = tdbtw_btwnr, @company = tdbtw_naam FROM dbo.tdbtw WHERE tdbtw_btwnr <> '' ORDER BY tdbtw_prime DESC;
SELECT (SELECT 'header' t, 'daelder-expertm' format, 1 version, CAST(tddossier_expversion AS varchar(30)) program, tdmunt_prime currency, @company company, @vat vat FROM dbo.tddossier FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
SELECT (SELECT 'year' t, y.tdjaar_prime id, y.tdjaar_alfa label, CONVERT(char(10), y.tdjaar_vandat, 23) [from], CONVERT(char(10), y.tdjaar_totdat, 23) [to],
               CAST(CASE WHEN y.tdjaar_blok = 1 OR y.tdjaar_blokexp = 1 THEN 1 ELSE 0 END AS bit) closed, CASE WHEN y.tddivers_prime IS NOT NULL THEN CONCAT('M', y.tddivers_prime) END opening FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
  FROM dbo.tdjaar y ORDER BY y.tdjaar_vandat;
SELECT (SELECT 'period' t, p.tdjaar_prime y, p.tdboekper_boekper nr, CONVERT(char(10), p.tdboekper_vandat, 23) [from], CONVERT(char(10), p.tdboekper_totdat, 23) [to] FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
  FROM dbo.tdboekper p WHERE p.tdjaar_prime IS NOT NULL AND p.tdboekper_vandat IS NOT NULL AND p.tdboekper_totdat IS NOT NULL ORDER BY p.tdjaar_prime, p.tdboekper_boekper;
SELECT (SELECT 'account' t, RIGHT(REPLICATE('0', @len) + CAST(a.tdalgrek_prime AS varchar(20)), @len) code, COALESCE(NULLIF(LTRIM(a.tdalgrek_oms1), ''), NULLIF(LTRIM(a.tdalgrek_oms2), ''), CAST(a.tdalgrek_prime AS varchar(20))) name FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
  FROM dbo.tdalgrek a WHERE a.tdalgrek_prime IN (SELECT a FROM #l) ORDER BY a.tdalgrek_prime;
SELECT (SELECT 'journal' t, j.id, j.name, j.kind, j.iban, j.account, j.currency FOR JSON PATH, WITHOUT_ARRAY_WRAPPER) FROM (
  SELECT CONCAT('P', tddagbaan_prime) id, tddagbaan_alfa name, 'purchase' kind, NULL iban, NULL account, NULL currency FROM dbo.tddagbaan
  UNION ALL SELECT CONCAT('S', tddagbver_prime), tddagbver_alfa, 'sales', NULL, NULL, NULL FROM dbo.tddagbver
  UNION ALL SELECT CONCAT('B', tddagbfin_prime), tddagbfin_alfa, 'bank', NULLIF(tddagbfin_banknr, ''), RIGHT(REPLICATE('0', @len) + CAST(tddagbfin_prime AS varchar(20)), @len), tdmunt_prime FROM dbo.tddagbfin
  UNION ALL SELECT CONCAT('M', tddagbdiv_prime), tddagbdiv_alfa, CASE tddagbdiv_type WHEN 1 THEN 'opening' WHEN 2 THEN 'closing' ELSE 'general' END, NULL, NULL, NULL FROM dbo.tddagbdiv) j;
SELECT (SELECT 'relation' t, CONCAT('C', k.tdklant_prime) id, k.tdklant_naam name, LTRIM(RTRIM(CONCAT(k.tdklant_straat, ' ', k.tdklant_huisnr, CASE WHEN k.tdklant_busnr <> '' THEN ' bus ' + k.tdklant_busnr END))) street, k.tdklant_postnr postal, k.tdklant_woonplaats city, k.tdland_prime country, k.tdland_prime_btwnr vatCountry, k.tdklant_btwnr vat, k.tdklant_email email, COALESCE(NULLIF(k.tdklant_telnr, ''), k.tdklant_gsmnr) phone FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
  FROM dbo.tdklant k ORDER BY k.tdklant_prime;
SELECT (SELECT 'relation' t, CONCAT('S', k.tdlev_prime) id, k.tdlev_naam name, LTRIM(RTRIM(CONCAT(k.tdlev_straat, ' ', k.tdlev_huisnr, CASE WHEN k.tdlev_busnr <> '' THEN ' bus ' + k.tdlev_busnr END))) street, k.tdlev_postnr postal, k.tdlev_woonplaats city, k.tdland_prime country, k.tdland_prime_btwnr vatCountry, k.tdlev_btwnr vat, k.tdlev_email email, COALESCE(NULLIF(k.tdlev_telnr, ''), k.tdlev_gsmnr) phone FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
  FROM dbo.tdlev k ORDER BY k.tdlev_prime;
-- open is what the customer and supplier side of Expert/M says is left: the app compares it with the lines.
SELECT (SELECT 'doc' t, CONCAT('S', o.tddockla_prime) id, CONCAT('C', o.tdklant_prime) rel, CAST(o.tddockla_docnr AS varchar(20)) nr, LEFT(NULLIF(LTRIM(COALESCE(v.tdverkoop_onzeref, o.tddockla_onzeref)), ''), 100) ref, CONVERT(char(10), o.tddockla_datum, 23) date, CONVERT(char(10), o.tddockla_verval, 23) due,
               CAST(ROUND((o.tddockla_bedragbasd - o.tddockla_bedragbasc) * 100, 0) AS bigint) total, CAST(ROUND(ISNULL(v.tdverkoop_btwbas, 0) * 100, 0) AS bigint) vat,
               CAST(ROUND((o.tddockla_bedragbasd - o.tddockla_bedragbasc + ISNULL((SELECT SUM(b.tdbetkla_bedragbasd - b.tdbetkla_bedragbasc) FROM dbo.tdbetkla b WHERE b.tddockla_prime = o.tddockla_prime), 0)) * 100, 0) AS bigint) [open] FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
  FROM dbo.tddockla o LEFT JOIN dbo.tdverkoop v ON v.tdverkoop_prime = o.tdverkoop_prime ORDER BY o.tddockla_prime;
SELECT (SELECT 'doc' t, CONCAT('P', o.tddoclev_prime) id, CONCAT('S', o.tdlev_prime) rel, CAST(o.tddoclev_docnr AS varchar(20)) nr, LEFT(COALESCE(NULLIF(LTRIM(v.tdaankoop_uwref), ''), NULLIF(LTRIM(v.tdaankoop_onzeref), ''), NULLIF(LTRIM(o.tddoclev_uwref), '')), 100) ref, CONVERT(char(10), o.tddoclev_datum, 23) date, CONVERT(char(10), o.tddoclev_verval, 23) due,
               CAST(ROUND((o.tddoclev_bedragbasd - o.tddoclev_bedragbasc) * 100, 0) AS bigint) total, CAST(ROUND(ISNULL(v.tdaankoop_btwbas, 0) * 100, 0) AS bigint) vat,
               CAST(ROUND((o.tddoclev_bedragbasd - o.tddoclev_bedragbasc + ISNULL((SELECT SUM(b.tdbetlev_bedragbasd - b.tdbetlev_bedragbasc) FROM dbo.tdbetlev b WHERE b.tddoclev_prime = o.tddoclev_prime), 0)) * 100, 0) AS bigint) [open] FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
  FROM dbo.tddoclev o LEFT JOIN dbo.tdaankoop v ON v.tdaankoop_prime = o.tdaankoop_prime ORDER BY o.tddoclev_prime;
SELECT (SELECT 'entry' t, e.id, e.y, e.p, CONVERT(char(10), e.dt, 23) date, e.j, CAST(e.nr AS varchar(20)) nr, e.ref FOR JSON PATH, WITHOUT_ARRAY_WRAPPER) FROM #e e ORDER BY e.ord;
SELECT (SELECT 'line' t, l.e, RIGHT(REPLICATE('0', @len) + CAST(l.a AS varchar(20)), @len) a, CAST((l.deb - l.cre) * 100 AS bigint) c, l.doc d, l.rel r, NULLIF(LTRIM(l.txt), '') x,
               CASE WHEN l.cur <> h.cur THEN l.cur END cu, CASE WHEN l.cur <> h.cur THEN CAST(ROUND(l.curamt * 100, 0) AS bigint) END cc FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
  FROM #l l JOIN #e e ON e.id = l.e CROSS JOIN (SELECT tdmunt_prime cur FROM dbo.tddossier) h WHERE l.deb <> l.cre ORDER BY e.ord, l.n;
SELECT (SELECT 'vat' t, b.tdbtw_prime period, CONVERT(char(10), b.tdbtw_datum, 23) date, CAST(CASE WHEN b.tdbtw_definitief = 1 THEN 1 ELSE 0 END AS bit) final, CAST(ROUND(ISNULL(b.tdbtw_vak71, 0) * 100, 0) AS bigint) due, CAST(ROUND(ISNULL(b.tdbtw_vak72, 0) * 100, 0) AS bigint) refund FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
  FROM dbo.tdbtw b ORDER BY b.tdbtw_prime;
-- What the app does not take over, so that it can say so.
IF OBJECT_ID('dbo.tdafschr') IS NOT NULL SELECT (SELECT 'skipped' t, 'assets' what, (SELECT COUNT(*) FROM dbo.tdafschr) n FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
IF OBJECT_ID('dbo.tdaanan') IS NOT NULL SELECT (SELECT 'skipped' t, 'analytical' what, (SELECT COUNT(*) FROM dbo.tdaanan) n FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
SELECT (SELECT 'end' t, (SELECT COUNT(*) FROM #e) entries, (SELECT COUNT(*) FROM #l WHERE deb <> cre) lines FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
