-- Optional product measurement: a size number and a unit, shown as "50 ml".
-- Additive and reversible in effect: nothing is dropped, and the older weightValue /
-- weightUnit pair is only made nullable so new products no longer have to carry it.
--
-- BACK UP THE DATABASE BEFORE RUNNING THIS (see the "Memberships renamed" section of CLAUDE.md for the command).

-- AlterTable
ALTER TABLE `Product` ADD COLUMN `unit` VARCHAR(8) NULL,
    ADD COLUMN `sizeValue` DOUBLE NULL;

-- AlterTable: the old weight pair is no longer required.
ALTER TABLE `Product` MODIFY `weightValue` DOUBLE NULL,
    MODIFY `weightUnit` VARCHAR(191) NULL;

-- Carry every existing product's weight over into the new measurement fields, so the
-- shop card and product page keep showing the same thing after this runs.
UPDATE `Product` SET `sizeValue` = `weightValue`, `unit` = 'kg'
  WHERE `unit` IS NULL AND `weightValue` IS NOT NULL AND `weightUnit` = 'KG';
UPDATE `Product` SET `sizeValue` = `weightValue`, `unit` = 'g'
  WHERE `unit` IS NULL AND `weightValue` IS NOT NULL AND `weightUnit` = 'GRAMS';
UPDATE `Product` SET `sizeValue` = `weightValue`, `unit` = 'l'
  WHERE `unit` IS NULL AND `weightValue` IS NOT NULL AND `weightUnit` = 'LITER';
