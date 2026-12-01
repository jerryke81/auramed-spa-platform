-- Memberships renamed and repriced on 2026-12-01 (client's instruction).
--   PREMIUM and VIP are retired.  BOTANICAL BALANCE $59, GLOW RITUAL $159, RADIANCE LUXURY $259 a month.
--
-- Data rules this migration follows:
--   * No existing `Membership` row is touched. A PREMIUM or VIP member keeps the package,
--     price and end date they paid for, and stays an active member until it expires.
--     The application recognises both names (membership.js RETIRED_TIERS) but will not sell them.
--   * Only the price list and the privileges text change, and those are configuration.
--   * The retired price rows are deleted so nothing can be sold at the old prices. The retired
--     `MembershipTier` rows are kept so an existing member's page still finds their tier.
--
-- BACK UP THE DATABASE BEFORE RUNNING THIS (see the "Memberships renamed" section of CLAUDE.md for the command).

-- The price list for the three packages. Price = the monthly charge times the number of months.
DELETE FROM `MembershipFee` WHERE `tier` IN ('PREMIUM', 'VIP');
DELETE FROM `MembershipFee` WHERE `tier` IN ('BOTANICAL BALANCE', 'GLOW RITUAL', 'RADIANCE LUXURY');

INSERT INTO `MembershipFee` (`id`, `tier`, `months`, `priceUsd`) VALUES
  (UUID(), 'BOTANICAL BALANCE',  1,   59.00),
  (UUID(), 'BOTANICAL BALANCE',  3,  177.00),
  (UUID(), 'BOTANICAL BALANCE',  6,  354.00),
  (UUID(), 'BOTANICAL BALANCE', 12,  708.00),
  (UUID(), 'GLOW RITUAL',        1,  159.00),
  (UUID(), 'GLOW RITUAL',        3,  477.00),
  (UUID(), 'GLOW RITUAL',        6,  954.00),
  (UUID(), 'GLOW RITUAL',       12, 1908.00),
  (UUID(), 'RADIANCE LUXURY',    1,  259.00),
  (UUID(), 'RADIANCE LUXURY',    3,  777.00),
  (UUID(), 'RADIANCE LUXURY',    6, 1554.00),
  (UUID(), 'RADIANCE LUXURY',   12, 3108.00);

-- The privileges each package carries, as given by the client. Shown to logged-in clients on
-- the membership page, and editable afterwards at admin > Membership Fees.
INSERT INTO `MembershipTier` (`tier`, `privileges`) VALUES
  ('BOTANICAL BALANCE', 'Discounted Botox and all neurotoxins at $9 a unit, instead of $14\n5% off products and retail\n5% off treatments including peels, microneedling and laser\nVIP booking priority\nFree skin care consultation\nFree express botanical facial\nFunds can be banked monthly, up to 6 months'),
  ('GLOW RITUAL', 'Discounted Botox and all neurotoxins at $9 a unit, instead of $14\n10% off products and retail\n$50 off each full syringe of filler\n10% off treatments including peels, microneedling and laser\nVIP booking priority\nFree skin care consultation\nFunds can be banked monthly, up to 6 months'),
  ('RADIANCE LUXURY', 'Discounted Botox and all neurotoxins at $9 a unit, instead of $14\n$100 off each full syringe of filler\n20% off treatments including peels, microneedling and IPL\nBring a Friend bonus: 15% off\n15% off skincare products and retail\nVIP booking priority\nFree skin care consultation\nFree one hour botanical facial\nFunds can be banked monthly, up to 6 months')
ON DUPLICATE KEY UPDATE `privileges` = VALUES(`privileges`);
