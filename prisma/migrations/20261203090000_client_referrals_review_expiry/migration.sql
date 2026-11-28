-- AlterTable
ALTER TABLE `Review` ADD COLUMN `expiresAt` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `ClientReferral` (
    `id` VARCHAR(191) NOT NULL,
    `refereeId` VARCHAR(191) NOT NULL,
    `referrerName` VARCHAR(191) NOT NULL,
    `referrerPhone` VARCHAR(64) NOT NULL,
    `referrerPhoneNorm` VARCHAR(32) NOT NULL,
    `referrerId` VARCHAR(191) NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'UNMATCHED',
    `note` VARCHAR(191) NULL,
    `matchedById` VARCHAR(191) NULL,
    `earnedBookingId` VARCHAR(191) NULL,
    `earnedAt` DATETIME(3) NULL,
    `redeemedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ClientReferral_refereeId_key`(`refereeId`),
    INDEX `ClientReferral_referrerId_idx`(`referrerId`),
    INDEX `ClientReferral_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ClientReferral` ADD CONSTRAINT `ClientReferral_refereeId_fkey` FOREIGN KEY (`refereeId`) REFERENCES `Member`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ClientReferral` ADD CONSTRAINT `ClientReferral_referrerId_fkey` FOREIGN KEY (`referrerId`) REFERENCES `Member`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

