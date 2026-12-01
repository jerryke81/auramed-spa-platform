-- Shipping priced per US state from Kansas City (client's instruction, 2026-12-01).
-- Additive: new nullable columns, plus seed rows. Nothing is dropped and no order changes.
--
-- The 50 states and the District of Columbia are seeded with a flat rate per distance zone from
-- Kansas City. THOSE RATES ARE ESTIMATES, not carrier quotes, which is why every seeded row
-- carries the note "Estimate, replace with carrier rate" for the admin to see. Territories
-- (Puerto Rico, the U.S. Virgin Islands, Guam, American Samoa, the Northern Mariana Islands and
-- the military post offices) are deliberately not seeded.
--
-- The four older free-text regions (Kansas City, North Kansas City, Overland Park, Wichita) are
-- cities, not states, so they are DEACTIVATED rather than deleted: no order references one, and
-- keeping the rows means nothing that points at them can break. They can be deleted by hand once
-- the client is happy.
--
-- BACK UP THE DATABASE BEFORE RUNNING THIS.

-- AlterTable
ALTER TABLE `ShippingRegion` ADD COLUMN `stateCode` VARCHAR(2) NULL,
    ADD COLUMN `zone` INTEGER NULL,
    ADD COLUMN `rateNote` VARCHAR(120) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `ShippingRegion_stateCode_key` ON `ShippingRegion`(`stateCode`);

-- AlterTable: the delivery address gains an apartment, a postcode and the state it was priced from.
ALTER TABLE `Order` ADD COLUMN `shipApartment` VARCHAR(120) NULL,
    ADD COLUMN `shipPostalCode` VARCHAR(20) NULL,
    ADD COLUMN `shipStateCode` VARCHAR(2) NULL;

-- Older free-text regions are not states: switch them off so checkout stops offering them.
-- Orders already placed keep their own copy of the region name and the amount charged.
UPDATE `ShippingRegion` SET `isActive` = false WHERE `stateCode` IS NULL;

-- The 50 states and DC. INSERT IGNORE so a re-run, or a state somebody already added by hand,
-- is left exactly as it is rather than having its rate overwritten.
INSERT IGNORE INTO `ShippingRegion` (`id`, `name`, `stateCode`, `zone`, `rateCents`, `isActive`, `rateNote`) VALUES
  (UUID(), 'Kansas', 'KS', 1, 800, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Missouri', 'MO', 1, 800, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Nebraska', 'NE', 2, 1100, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Iowa', 'IA', 2, 1100, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Oklahoma', 'OK', 2, 1100, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Arkansas', 'AR', 2, 1100, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Illinois', 'IL', 2, 1100, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Colorado', 'CO', 2, 1100, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Minnesota', 'MN', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Wisconsin', 'WI', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Indiana', 'IN', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Kentucky', 'KY', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Tennessee', 'TN', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Mississippi', 'MS', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Louisiana', 'LA', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Texas', 'TX', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'New Mexico', 'NM', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Wyoming', 'WY', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'South Dakota', 'SD', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'North Dakota', 'ND', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Michigan', 'MI', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Ohio', 'OH', 3, 1500, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Alabama', 'AL', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Georgia', 'GA', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Florida', 'FL', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'South Carolina', 'SC', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'North Carolina', 'NC', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Virginia', 'VA', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'West Virginia', 'WV', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Pennsylvania', 'PA', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'New York', 'NY', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Maryland', 'MD', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Delaware', 'DE', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'New Jersey', 'NJ', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'District of Columbia', 'DC', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Montana', 'MT', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Idaho', 'ID', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Utah', 'UT', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Arizona', 'AZ', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Nevada', 'NV', 4, 1900, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Alaska', 'AK', 5, 2400, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Hawaii', 'HI', 5, 2400, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'California', 'CA', 5, 2400, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Oregon', 'OR', 5, 2400, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Washington', 'WA', 5, 2400, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Maine', 'ME', 5, 2400, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'New Hampshire', 'NH', 5, 2400, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Vermont', 'VT', 5, 2400, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Massachusetts', 'MA', 5, 2400, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Rhode Island', 'RI', 5, 2400, true, 'Estimate, replace with carrier rate'),
  (UUID(), 'Connecticut', 'CT', 5, 2400, true, 'Estimate, replace with carrier rate');
