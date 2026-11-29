-- AlterTable
ALTER TABLE `Product` ADD COLUMN `stock` INTEGER NULL;

-- AlterTable
ALTER TABLE `Order` ADD COLUMN `couponCode` VARCHAR(40) NULL,
    ADD COLUMN `couponId` VARCHAR(191) NULL,
    ADD COLUMN `discountCents` INTEGER NULL,
    ADD COLUMN `fulfilment` VARCHAR(10) NULL,
    ADD COLUMN `placedAt` DATETIME(3) NULL,
    ADD COLUMN `shipPhone` VARCHAR(40) NULL,
    ADD COLUMN `shipStreet` VARCHAR(200) NULL,
    ADD COLUMN `shipTown` VARCHAR(120) NULL,
    ADD COLUMN `shippingCents` INTEGER NULL,
    ADD COLUMN `shippingRegionId` VARCHAR(191) NULL,
    ADD COLUMN `shippingRegionName` VARCHAR(120) NULL,
    ADD COLUMN `statusUpdatedAt` DATETIME(3) NULL,
    ADD COLUMN `statusUpdatedById` VARCHAR(191) NULL,
    ADD COLUMN `subtotalCents` INTEGER NULL,
    ADD COLUMN `totalCents` INTEGER NULL;

-- AlterTable
ALTER TABLE `OrderItem` ADD COLUMN `productName` VARCHAR(191) NULL,
    ADD COLUMN `unitCents` INTEGER NULL;

-- CreateTable
CREATE TABLE `ShippingRegion` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `rateCents` INTEGER NOT NULL,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ShippingRegion_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `GiftCard` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(24) NOT NULL,
    `amountCents` INTEGER NOT NULL,
    `remainingCents` INTEGER NOT NULL,
    `buyerId` VARCHAR(191) NOT NULL,
    `recipientName` VARCHAR(120) NOT NULL,
    `recipientEmail` VARCHAR(191) NOT NULL,
    `recipientPhone` VARCHAR(40) NOT NULL,
    `paymentId` VARCHAR(191) NULL,
    `purchasedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `emailStatus` VARCHAR(16) NULL,
    `emailedAt` DATETIME(3) NULL,

    UNIQUE INDEX `GiftCard_code_key`(`code`),
    UNIQUE INDEX `GiftCard_paymentId_key`(`paymentId`),
    INDEX `GiftCard_recipientEmail_idx`(`recipientEmail`),
    INDEX `GiftCard_purchasedAt_idx`(`purchasedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `GiftCardRedemption` (
    `id` VARCHAR(191) NOT NULL,
    `giftCardId` VARCHAR(191) NOT NULL,
    `amountCents` INTEGER NOT NULL,
    `byAdminId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `GiftCardRedemption_giftCardId_idx`(`giftCardId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `Order_status_placedAt_idx` ON `Order`(`status`, `placedAt`);

-- AddForeignKey
ALTER TABLE `GiftCardRedemption` ADD CONSTRAINT `GiftCardRedemption_giftCardId_fkey` FOREIGN KEY (`giftCardId`) REFERENCES `GiftCard`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

