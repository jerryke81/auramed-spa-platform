-- Appointment reminders: one row per reminder actually claimed for a booking, so the same
-- reminder can never go out twice. Additive: one new table, nothing else is touched.
--
-- The unique index on (bookingId, offset) is the duplicate guard. The application writes the
-- row BEFORE sending the email, so two job ticks running at once cannot both send: the second
-- insert fails on this index and that reminder is left alone.
--
-- BACK UP THE DATABASE BEFORE RUNNING THIS (see the reminders section of CLAUDE.md).

-- CreateTable
CREATE TABLE `BookingReminder` (
    `id` VARCHAR(191) NOT NULL,
    `bookingId` VARCHAR(191) NOT NULL,
    `offset` VARCHAR(20) NOT NULL,
    `dueAt` DATETIME(3) NOT NULL,
    `sentAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `status` VARCHAR(20) NOT NULL DEFAULT 'PENDING',

    UNIQUE INDEX `BookingReminder_bookingId_offset_key`(`bookingId`, `offset`),
    INDEX `BookingReminder_bookingId_idx`(`bookingId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `BookingReminder` ADD CONSTRAINT `BookingReminder_bookingId_fkey`
    FOREIGN KEY (`bookingId`) REFERENCES `Booking`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
