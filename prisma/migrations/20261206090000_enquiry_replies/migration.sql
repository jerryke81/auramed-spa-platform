-- CreateTable
CREATE TABLE `EnquiryReply` (
    `id` VARCHAR(191) NOT NULL,
    `enquiryId` VARCHAR(191) NOT NULL,
    `body` TEXT NOT NULL,
    `sentById` VARCHAR(191) NULL,
    `sentByName` VARCHAR(120) NOT NULL,
    `emailStatus` VARCHAR(16) NOT NULL,
    `emailError` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `EnquiryReply_enquiryId_idx`(`enquiryId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `Enquiry_email_idx` ON `Enquiry`(`email`);

-- AddForeignKey
ALTER TABLE `EnquiryReply` ADD CONSTRAINT `EnquiryReply_enquiryId_fkey` FOREIGN KEY (`enquiryId`) REFERENCES `Enquiry`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `EnquiryReply` ADD CONSTRAINT `EnquiryReply_sentById_fkey` FOREIGN KEY (`sentById`) REFERENCES `AdminUser`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

