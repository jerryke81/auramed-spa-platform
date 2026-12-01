-- Provider clinical treatment records: one per booking per form type.
-- Additive: one new table, nothing else is touched.
--
-- The unique index on (bookingId, formType) is what makes "saved once per booking per form
-- type" a database rule rather than a hope, so two saves sent at once cannot both land.
--
-- BACK UP THE DATABASE BEFORE RUNNING THIS (see the treatment forms section of CLAUDE.md).

-- CreateTable
CREATE TABLE `TreatmentForm` (
    `id` VARCHAR(191) NOT NULL,
    `bookingId` VARCHAR(191) NOT NULL,
    `memberId` VARCHAR(191) NOT NULL,
    `specialistId` VARCHAR(191) NOT NULL,
    `formType` VARCHAR(40) NOT NULL,
    `data` TEXT NOT NULL,
    `createdById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `TreatmentForm_bookingId_formType_key`(`bookingId`, `formType`),
    INDEX `TreatmentForm_memberId_idx`(`memberId`),
    INDEX `TreatmentForm_specialistId_idx`(`specialistId`),
    INDEX `TreatmentForm_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `TreatmentForm` ADD CONSTRAINT `TreatmentForm_bookingId_fkey`
    FOREIGN KEY (`bookingId`) REFERENCES `Booking`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TreatmentForm` ADD CONSTRAINT `TreatmentForm_memberId_fkey`
    FOREIGN KEY (`memberId`) REFERENCES `Member`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TreatmentForm` ADD CONSTRAINT `TreatmentForm_specialistId_fkey`
    FOREIGN KEY (`specialistId`) REFERENCES `Specialist`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
