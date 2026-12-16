ALTER TABLE "family_members"
ADD COLUMN "dangerNotificationsEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "cautionNotificationsEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "sosNotificationsEnabled" BOOLEAN NOT NULL DEFAULT false;
