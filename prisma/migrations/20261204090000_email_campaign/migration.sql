-- AlterTable
ALTER TABLE `Member` ADD COLUMN `emailUnsubscribedAt` DATETIME(3) NULL,
    ADD COLUMN `unsubscribeToken` VARCHAR(64) NULL;

-- CreateTable
CREATE TABLE `EmailCampaign` (
    `id` VARCHAR(191) NOT NULL,
    `subject` VARCHAR(200) NOT NULL DEFAULT '',
    `body` MEDIUMTEXT NOT NULL,
    `signature` TEXT NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `dailyLimit` INTEGER NOT NULL DEFAULT 250,
    `historyResetAt` DATETIME(3) NULL,
    `lockedUntil` DATETIME(3) NULL,
    `updatedById` VARCHAR(191) NULL,
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CampaignRun` (
    `id` VARCHAR(191) NOT NULL,
    `weekKey` VARCHAR(16) NULL,
    `trigger` VARCHAR(16) NOT NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'RUNNING',
    `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastPassAt` DATETIME(3) NULL,
    `finishedAt` DATETIME(3) NULL,
    `sentCount` INTEGER NOT NULL DEFAULT 0,
    `failedCount` INTEGER NOT NULL DEFAULT 0,
    `note` VARCHAR(191) NULL,

    UNIQUE INDEX `CampaignRun_weekKey_key`(`weekKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CampaignSend` (
    `id` VARCHAR(191) NOT NULL,
    `memberId` VARCHAR(191) NOT NULL,
    `runId` VARCHAR(191) NULL,
    `sentAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CampaignSend_memberId_sentAt_idx`(`memberId`, `sentAt`),
    INDEX `CampaignSend_sentAt_idx`(`sentAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `Member_unsubscribeToken_key` ON `Member`(`unsubscribeToken`);

-- AddForeignKey
ALTER TABLE `CampaignSend` ADD CONSTRAINT `CampaignSend_memberId_fkey` FOREIGN KEY (`memberId`) REFERENCES `Member`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CampaignSend` ADD CONSTRAINT `CampaignSend_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `CampaignRun`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

