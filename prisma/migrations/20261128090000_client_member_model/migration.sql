-- DropForeignKey
ALTER TABLE `Booking` DROP FOREIGN KEY `Booking_memberId_fkey`;

-- DropForeignKey
ALTER TABLE `Order` DROP FOREIGN KEY `Order_memberId_fkey`;

-- AlterTable
ALTER TABLE `Member` MODIFY `membershipTier` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `Booking` MODIFY `memberId` VARCHAR(191) NOT NULL;

-- AlterTable
ALTER TABLE `Order` MODIFY `memberId` VARCHAR(191) NOT NULL;

-- CreateTable
CREATE TABLE `MembershipFee` (
    `id` VARCHAR(191) NOT NULL,
    `tier` VARCHAR(191) NOT NULL,
    `months` INTEGER NOT NULL,
    `priceUsd` DECIMAL(10, 2) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `MembershipFee_tier_months_key`(`tier`, `months`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `MembershipTier` (
    `tier` VARCHAR(191) NOT NULL,
    `privileges` TEXT NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`tier`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Membership` (
    `id` VARCHAR(191) NOT NULL,
    `memberId` VARCHAR(191) NOT NULL,
    `tier` VARCHAR(191) NOT NULL,
    `months` INTEGER NOT NULL,
    `priceUsd` DECIMAL(10, 2) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'PENDING',
    `paymentMethod` VARCHAR(191) NOT NULL DEFAULT 'MANUAL',
    `paymentRef` VARCHAR(191) NULL,
    `startsAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NULL,
    `activatedAt` DATETIME(3) NULL,
    `activatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Membership_paymentRef_key`(`paymentRef`),
    INDEX `Membership_memberId_idx`(`memberId`),
    INDEX `Membership_status_expiresAt_idx`(`status`, `expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `MembershipAudit` (
    `id` VARCHAR(191) NOT NULL,
    `membershipId` VARCHAR(191) NOT NULL,
    `memberId` VARCHAR(191) NOT NULL,
    `action` VARCHAR(191) NOT NULL,
    `actorType` VARCHAR(191) NOT NULL,
    `actorId` VARCHAR(191) NULL,
    `oldStatus` VARCHAR(191) NULL,
    `newStatus` VARCHAR(191) NULL,
    `oldTier` VARCHAR(191) NULL,
    `newTier` VARCHAR(191) NULL,
    `oldExpiresAt` DATETIME(3) NULL,
    `newExpiresAt` DATETIME(3) NULL,
    `note` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `MembershipAudit_membershipId_idx`(`membershipId`),
    INDEX `MembershipAudit_memberId_idx`(`memberId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Booking` ADD CONSTRAINT `Booking_memberId_fkey` FOREIGN KEY (`memberId`) REFERENCES `Member`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Order` ADD CONSTRAINT `Order_memberId_fkey` FOREIGN KEY (`memberId`) REFERENCES `Member`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Membership` ADD CONSTRAINT `Membership_memberId_fkey` FOREIGN KEY (`memberId`) REFERENCES `Member`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MembershipAudit` ADD CONSTRAINT `MembershipAudit_membershipId_fkey` FOREIGN KEY (`membershipId`) REFERENCES `Membership`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MembershipAudit` ADD CONSTRAINT `MembershipAudit_memberId_fkey` FOREIGN KEY (`memberId`) REFERENCES `Member`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Default package prices (USD). Super Admin can edit them in admin > Membership Fees.
INSERT INTO `MembershipFee` (`id`, `tier`, `months`, `priceUsd`) VALUES
  (UUID(), 'PREMIUM', 1,   25.00),
  (UUID(), 'PREMIUM', 3,   40.00),
  (UUID(), 'PREMIUM', 6,  105.00),
  (UUID(), 'PREMIUM', 12, 180.00),
  (UUID(), 'VIP',     1,   35.00),
  (UUID(), 'VIP',     3,   60.00),
  (UUID(), 'VIP',     6,  150.00),
  (UUID(), 'VIP',     12, 240.00);

-- Privileges text per tier: empty for now, the client fills it in later.
INSERT INTO `MembershipTier` (`tier`, `privileges`) VALUES ('PREMIUM', ''), ('VIP', '');
