-- An invented Expert/M dossier for the test of the converter (tests/docker/expertm.spec.ts): only the tables and columns
-- that docker/expertm/export.sql reads. One closed year with a sale, half paid in dollars, a purchase and the opening.
CREATE DATABASE dossier;
GO
USE dossier;
CREATE TABLE tddossier (tddossier_expversion varchar(30), tdmunt_prime varchar(3));
CREATE TABLE tdjaar (tdjaar_prime int, tdjaar_vandat datetime, tdjaar_totdat datetime, tdjaar_alfa varchar(20), tdjaar_blok bit, tdjaar_blokexp bit, tddivers_prime int);
CREATE TABLE tdboekper (tdjaar_prime int, tdboekper_boekper int, tdboekper_vandat datetime, tdboekper_totdat datetime);
CREATE TABLE tdalgrek (tdalgrek_prime int, tdalgrek_oms1 nvarchar(50), tdalgrek_oms2 nvarchar(50));
CREATE TABLE tdklant (tdklant_prime int, tdklant_naam nvarchar(50), tdklant_straat nvarchar(50), tdklant_huisnr varchar(9), tdklant_busnr varchar(9), tdklant_postnr varchar(9), tdklant_woonplaats nvarchar(50), tdland_prime varchar(2), tdland_prime_btwnr varchar(2), tdklant_btwnr varchar(20), tdklant_email varchar(50), tdklant_telnr varchar(20), tdklant_gsmnr varchar(20));
CREATE TABLE tdlev (tdlev_prime int, tdlev_naam nvarchar(50), tdlev_straat nvarchar(50), tdlev_huisnr varchar(9), tdlev_busnr varchar(9), tdlev_postnr varchar(9), tdlev_woonplaats nvarchar(50), tdland_prime varchar(2), tdland_prime_btwnr varchar(2), tdlev_btwnr varchar(20), tdlev_email varchar(50), tdlev_telnr varchar(20), tdlev_gsmnr varchar(20));
CREATE TABLE tddagbaan (tddagbaan_prime int, tddagbaan_alfa varchar(20));
CREATE TABLE tddagbver (tddagbver_prime int, tddagbver_alfa varchar(20));
CREATE TABLE tddagbfin (tddagbfin_prime int, tddagbfin_alfa varchar(20), tddagbfin_banknr varchar(40), tdmunt_prime varchar(3));
CREATE TABLE tddagbdiv (tddagbdiv_prime int, tddagbdiv_alfa varchar(20), tddagbdiv_type int);
CREATE TABLE tdaankoop (tdaankoop_prime int, tdjaar_prime int, tdaankoop_boekper int, tdaankoop_datum datetime, tddagbaan_prime int, tdaankoop_docnr int, tdaankoop_uwref varchar(50), tdaankoop_onzeref varchar(50), tdmunt_prime varchar(3), tdlev_prime int, tdaankoop_bedragbas decimal(18,4), tdaankoop_btwbas decimal(18,4));
CREATE TABLE tdaandet (tdaandet_prime int, tdaankoop_prime int, tdalgrek_prime int, tdaandet_bedragbasd decimal(18,4), tdaandet_bedragbasc decimal(18,4), tdaandet_bedragd decimal(18,4), tdaandet_bedragc decimal(18,4), tdaandet_bedrag decimal(18,4), tdaandet_ref nvarchar(100));
CREATE TABLE tdverkoop (tdverkoop_prime int, tdjaar_prime int, tdverkoop_boekper int, tdverkoop_datum datetime, tddagbver_prime int, tdverkoop_docnr int, tdverkoop_onzeref varchar(50), tdmunt_prime varchar(3), tdklant_prime int, tdverkoop_bedragbas decimal(18,4), tdverkoop_btwbas decimal(18,4));
CREATE TABLE tdverdet (tdverdet_prime int, tdverkoop_prime int, tdalgrek_prime int, tdverdet_bedragbasd decimal(18,4), tdverdet_bedragbasc decimal(18,4), tdverdet_bedragd decimal(18,4), tdverdet_bedragc decimal(18,4), tdverdet_ref nvarchar(100), tdverdet_artoms nvarchar(100));
CREATE TABLE tdfinan (tdfinan_prime int, tdjaar_prime int, tdfinan_boekper int, tdfinan_datum datetime, tddagbfin_prime int, tdfinan_docnr int, tdmunt_prime varchar(3));
CREATE TABLE tdfindet (tdfindet_prime int, tdfinan_prime int, tdalgrek_prime int, tdfindet_bedragbasd decimal(18,4), tdfindet_bedragbasc decimal(18,4), tdfindet_bedragd decimal(18,4), tdfindet_bedragc decimal(18,4), tdfindet_ref nvarchar(100), tddockla_prime int, tddoclev_prime int, tdklant_prime int, tdlev_prime int, tdmunt_prime varchar(3));
CREATE TABLE tddivers (tddivers_prime int, tdjaar_prime int, tddivers_boekper int, tddivers_datum datetime, tddagbdiv_prime int, tddivers_docnr int);
CREATE TABLE tddivdet (tddivdet_prime int, tddivers_prime int, tdalgrek_prime int, tddivdet_bedragbasd decimal(18,4), tddivdet_bedragbasc decimal(18,4), tddivdet_bedragd decimal(18,4), tddivdet_bedragc decimal(18,4), tddivdet_ref nvarchar(100), tddockla_prime int, tddoclev_prime int, tdklant_prime int, tdlev_prime int, tdmunt_prime varchar(3));
CREATE TABLE tddockla (tddockla_prime int, tdklant_prime int, tdalgrek_prime int, tdverkoop_prime int, tdfindet_prime int, tddivdet_prime int, tddockla_docnr int, tddockla_onzeref varchar(50), tddockla_datum datetime, tddockla_verval datetime, tddockla_bedragbasd decimal(18,4), tddockla_bedragbasc decimal(18,4));
CREATE TABLE tddoclev (tddoclev_prime int, tdlev_prime int, tdalgrek_prime int, tdaankoop_prime int, tdfindet_prime int, tddivdet_prime int, tddoclev_docnr int, tddoclev_uwref varchar(50), tddoclev_datum datetime, tddoclev_verval datetime, tddoclev_bedragbasd decimal(18,4), tddoclev_bedragbasc decimal(18,4));
CREATE TABLE tdbetkla (tddockla_prime int, tdbetkla_bedragbasd decimal(18,4), tdbetkla_bedragbasc decimal(18,4));
CREATE TABLE tdbetlev (tddoclev_prime int, tdbetlev_bedragbasd decimal(18,4), tdbetlev_bedragbasc decimal(18,4));
CREATE TABLE tdbtw (tdbtw_prime int, tdbtw_datum datetime, tdbtw_definitief bit, tdbtw_btwnr varchar(20), tdbtw_naam nvarchar(50), tdbtw_vak71 decimal(18,4), tdbtw_vak72 decimal(18,4));
INSERT tddossier VALUES ('26.0.0', 'EUR');
INSERT tdjaar VALUES (1, '2024-01-01', '2024-12-31', '2024', 1, 0, 1);
INSERT tdboekper VALUES (1, 1, '2024-01-01', '2024-03-31'), (1, 2, '2024-04-01', '2024-06-30');
INSERT tdalgrek VALUES (10000, 'Waarborg', ''), (100000, 'Kapitaal', ''), (400000, 'Klanten', ''), (411000, 'Btw', ''), (440000, 'Leveranciers', ''), (451000, 'Btw', ''), (550000, 'Bank', ''), (612000, 'Kantoor', ''), (700000, 'Omzet', ''), (999999, 'Niet gebruikt', '');
INSERT tdklant VALUES (1, N'Crèmerie Voorbeeld', 'Kerkstraat', '1', '2', '9000', 'Gent', 'BE', 'BE', '0403.170.701', 'info@voorbeeld.example', '', '0470');
INSERT tdlev VALUES (1, 'Kantoorhuis', 'Markt', '3', '', '3000', 'Leuven', 'BE', 'BE', '', '', '', '');
INSERT tddagbaan VALUES (1, 'Aankoop'); INSERT tddagbver VALUES (1, 'Verkoop'); INSERT tddagbfin VALUES (550000, 'Bank', 'BE68 5390 0754 7034', 'EUR'); INSERT tddagbdiv VALUES (1, 'Opening', 1), (2, 'Diversen', 0);
INSERT tddivers VALUES (1, 1, 0, '2024-01-01', 1, 1);
INSERT tddivdet VALUES (1, 1, 550000, 1000, 0, 1000, 0, '', NULL, NULL, NULL, NULL, 'EUR'), (2, 1, 100000, 0, 1010, 0, 1010, '', NULL, NULL, NULL, NULL, 'EUR'), (3, 1, 10000, 10, 0, 10, 0, '', NULL, NULL, NULL, NULL, 'EUR');
INSERT tdverkoop VALUES (1, 1, 1, '2024-02-01', 1, 2024001, '2024-01', 'EUR', 1, 121, 21);
INSERT tdverdet VALUES (1, 1, 400000, 121, 0, 121, 0, '', ''), (2, 1, 700000, 0, 100, 0, 100, '', 'IJs "vanille"'), (3, 1, 451000, 0, 21, 0, 21, '', '');
INSERT tddockla VALUES (1, 1, 400000, 1, NULL, NULL, 2024001, '2024-01', '2024-02-01', '2024-03-02', 121, 0);
INSERT tdaankoop VALUES (1, 1, 1, '2024-02-10', 1, 1, 'KH-1', '', 'EUR', 1, 60.5, 10.5);
INSERT tdaandet VALUES (1, 1, 612000, 50, 0, 50, 0, 50, 'Papier'), (2, 1, 411000, 10.5, 0, 10.5, 0, 10.5, ''), (3, 1, 440000, 0, 60.5, 0, 60.5, 60.5, '');
INSERT tddoclev VALUES (1, 1, 440000, 1, NULL, NULL, 1, 'KH-1', '2024-02-10', '2024-03-10', 0, 60.5);
INSERT tdfinan VALUES (1, 1, 2, '2024-04-02', 550000, 1, 'EUR');
INSERT tdfindet VALUES (1, 1, 550000, 60, 0, 60, 0, '', NULL, NULL, NULL, NULL, 'EUR'), (2, 1, 400000, 0, 60, 0, 65.25, '', 1, NULL, 1, NULL, 'USD');
INSERT tdbetkla VALUES (1, 0, 60);
INSERT tdbtw VALUES (202401, '2024-04-20', 1, 'BE0123456749', 'Voorbeeld BV', 10.5, 0);
GO
BACKUP DATABASE dossier TO DISK = N'/tmp/dossier.bak' WITH INIT;
CREATE TABLE elsewhere (id int);
DROP TABLE tdbtw;
BACKUP DATABASE dossier TO DISK = N'/tmp/other.bak' WITH INIT;
GO
