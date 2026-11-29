-- AlterTable
ALTER TABLE `Payment` ADD COLUMN `amountCents` INTEGER NULL,
    ADD COLUMN `captureId` VARCHAR(64) NULL,
    ADD COLUMN `capturedAt` DATETIME(3) NULL,
    ADD COLUMN `couponId` VARCHAR(191) NULL,
    ADD COLUMN `currency` VARCHAR(3) NOT NULL DEFAULT 'USD',
    ADD COLUMN `discountCents` INTEGER NULL,
    ADD COLUMN `draft` MEDIUMTEXT NULL,
    ADD COLUMN `draftExpiresAt` DATETIME(3) NULL,
    ADD COLUMN `kind` VARCHAR(16) NULL,
    ADD COLUMN `memberId` VARCHAR(191) NULL,
    ADD COLUMN `membershipId` VARCHAR(191) NULL,
    ADD COLUMN `note` TEXT NULL,
    ADD COLUMN `priceCents` INTEGER NULL,
    ADD COLUMN `refundedCents` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- CreateTable
CREATE TABLE `PaymentRefund` (
    `id` VARCHAR(191) NOT NULL,
    `paymentId` VARCHAR(191) NOT NULL,
    `amountCents` INTEGER NOT NULL,
    `requestKey` VARCHAR(100) NOT NULL,
    `paypalRefundId` VARCHAR(64) NULL,
    `status` VARCHAR(16) NOT NULL,
    `reason` VARCHAR(24) NOT NULL,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `PaymentRefund_requestKey_key`(`requestKey`),
    UNIQUE INDEX `PaymentRefund_paypalRefundId_key`(`paypalRefundId`),
    INDEX `PaymentRefund_paymentId_idx`(`paymentId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PaymentEvent` (
    `id` VARCHAR(191) NOT NULL,
    `eventId` VARCHAR(64) NOT NULL,
    `type` VARCHAR(64) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `PaymentEvent_eventId_key`(`eventId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CancellationRequest` (
    `id` VARCHAR(191) NOT NULL,
    `bookingId` VARCHAR(191) NOT NULL,
    `memberId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    `openKey` VARCHAR(191) NULL,
    `depositCents` INTEGER NOT NULL DEFAULT 0,
    `refundCents` INTEGER NOT NULL DEFAULT 0,
    `requestedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `decidedById` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `decisionNote` TEXT NULL,
    `lastError` TEXT NULL,

    UNIQUE INDEX `CancellationRequest_openKey_key`(`openKey`),
    INDEX `CancellationRequest_status_requestedAt_idx`(`status`, `requestedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Coupon` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `percent` INTEGER NOT NULL,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reservedByPaymentId` VARCHAR(191) NULL,
    `reservedUntil` DATETIME(3) NULL,
    `redeemedAt` DATETIME(3) NULL,
    `redeemedById` VARCHAR(191) NULL,
    `redeemedForType` VARCHAR(12) NULL,
    `redeemedForId` VARCHAR(191) NULL,

    UNIQUE INDEX `Coupon_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Notice` (
    `id` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(24) NOT NULL,
    `title` VARCHAR(160) NOT NULL,
    `body` TEXT NOT NULL,
    `link` VARCHAR(200) NULL,
    `audience` VARCHAR(12) NOT NULL DEFAULT 'ADMINS',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Notice_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `NoticeRead` (
    `noticeId` VARCHAR(191) NOT NULL,
    `adminId` VARCHAR(191) NOT NULL,
    `readAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`noticeId`, `adminId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `Payment_membershipId_key` ON `Payment`(`membershipId`);

-- CreateIndex
CREATE UNIQUE INDEX `Payment_captureId_key` ON `Payment`(`captureId`);

-- CreateIndex
CREATE INDEX `Payment_providerRef_idx` ON `Payment`(`providerRef`);

-- CreateIndex
CREATE INDEX `Payment_memberId_idx` ON `Payment`(`memberId`);

-- CreateIndex
CREATE INDEX `Payment_status_createdAt_idx` ON `Payment`(`status`, `createdAt`);

-- AddForeignKey
ALTER TABLE `Payment` ADD CONSTRAINT `Payment_memberId_fkey` FOREIGN KEY (`memberId`) REFERENCES `Member`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PaymentRefund` ADD CONSTRAINT `PaymentRefund_paymentId_fkey` FOREIGN KEY (`paymentId`) REFERENCES `Payment`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CancellationRequest` ADD CONSTRAINT `CancellationRequest_bookingId_fkey` FOREIGN KEY (`bookingId`) REFERENCES `Booking`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `NoticeRead` ADD CONSTRAINT `NoticeRead_noticeId_fkey` FOREIGN KEY (`noticeId`) REFERENCES `Notice`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

