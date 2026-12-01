-- Accounts the clinic creates for existing customers (the 2026-12-01 client import).
-- Additive: one new column, and one column widened to allow NULL. Nothing is dropped and no
-- existing row changes value.
--
-- Why dob becomes nullable: most customers in the export have no birthdate on file, and a
-- patient record is not somewhere to invent one. Self-registration still requires a birthdate;
-- that is enforced by POST /api/account/register, not by the column.
--
-- BACK UP THE DATABASE BEFORE RUNNING THIS.

-- AlterTable
ALTER TABLE `Member` ADD COLUMN `mustChangePassword` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `Member` MODIFY `dob` DATETIME(3) NULL;
