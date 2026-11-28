-- AlterTable
ALTER TABLE `Booking` ADD COLUMN `completedAt` DATETIME(3) NULL,
    ADD COLUMN `completedById` VARCHAR(191) NULL,
    ADD COLUMN `completionNotes` TEXT NULL,
    ADD COLUMN `originalDatetime` DATETIME(3) NULL,
    ADD COLUMN `rescheduleCount` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `rescheduledAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `AdminUser` ADD COLUMN `isActive` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `mustChangePassword` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `specialistId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `PasswordResetToken` (
    `id` VARCHAR(191) NOT NULL,
    `adminUserId` VARCHAR(191) NOT NULL,
    `tokenHash` VARCHAR(191) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `usedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `PasswordResetToken_tokenHash_key`(`tokenHash`),
    INDEX `PasswordResetToken_adminUserId_idx`(`adminUserId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `BookingRescheduleLog` (
    `id` VARCHAR(191) NOT NULL,
    `bookingId` VARCHAR(191) NOT NULL,
    `actorRole` VARCHAR(191) NOT NULL,
    `actorId` VARCHAR(191) NULL,
    `oldDatetime` DATETIME(3) NOT NULL,
    `newDatetime` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `BookingRescheduleLog_bookingId_idx`(`bookingId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `Booking_specialistId_requestedDatetime_idx` ON `Booking`(`specialistId`, `requestedDatetime`);

-- CreateIndex
CREATE INDEX `Booking_status_requestedDatetime_idx` ON `Booking`(`status`, `requestedDatetime`);

-- CreateIndex
CREATE UNIQUE INDEX `AdminUser_specialistId_key` ON `AdminUser`(`specialistId`);

-- AddForeignKey
ALTER TABLE `Booking` ADD CONSTRAINT `Booking_completedById_fkey` FOREIGN KEY (`completedById`) REFERENCES `AdminUser`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AdminUser` ADD CONSTRAINT `AdminUser_specialistId_fkey` FOREIGN KEY (`specialistId`) REFERENCES `Specialist`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PasswordResetToken` ADD CONSTRAINT `PasswordResetToken_adminUserId_fkey` FOREIGN KEY (`adminUserId`) REFERENCES `AdminUser`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `BookingRescheduleLog` ADD CONSTRAINT `BookingRescheduleLog_bookingId_fkey` FOREIGN KEY (`bookingId`) REFERENCES `Booking`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

