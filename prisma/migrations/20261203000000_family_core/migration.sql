-- CreateEnum
CREATE TYPE "FamilyRole" AS ENUM ('ADMIN', 'MEMBER');

-- CreateEnum
CREATE TYPE "FamilySyncMode" AS ENUM ('IMMEDIATE', 'HOURLY', 'DAILY');

-- CreateTable
CREATE TABLE "family_groups" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "syncMode" "FamilySyncMode" NOT NULL DEFAULT 'IMMEDIATE',

    CONSTRAINT "family_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "family_members" (
    "userId" TEXT NOT NULL,
    "familyId" UUID NOT NULL,
    "role" "FamilyRole" NOT NULL,
    "slot" INTEGER NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sharingEnabled" BOOLEAN NOT NULL DEFAULT false,
    "consentedAt" TIMESTAMP(3),
    "consentVersion" TEXT,

    CONSTRAINT "family_members_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "family_invitations" (
    "id" UUID NOT NULL,
    "familyId" UUID NOT NULL,
    "activeCode" TEXT,
    "activeGroup" UUID,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "family_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "family_invitation_attempts" (
    "key" TEXT NOT NULL,
    "windowEndsAt" TIMESTAMP(3) NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "blockedUntil" TIMESTAMP(3),

    CONSTRAINT "family_invitation_attempts_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "family_groups_ownerId_key" ON "family_groups"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "family_members_familyId_slot_key" ON "family_members"("familyId", "slot");

-- CreateIndex
CREATE UNIQUE INDEX "family_invitations_activeCode_key" ON "family_invitations"("activeCode");

-- CreateIndex
CREATE UNIQUE INDEX "family_invitations_activeGroup_key" ON "family_invitations"("activeGroup");

-- CreateIndex
CREATE INDEX "family_invitations_familyId_idx" ON "family_invitations"("familyId");

-- CreateIndex
CREATE INDEX "family_invitations_expiresAt_idx" ON "family_invitations"("expiresAt");

-- CreateIndex
CREATE INDEX "family_invitation_attempts_windowEndsAt_idx" ON "family_invitation_attempts"("windowEndsAt");

-- AddForeignKey
ALTER TABLE "family_members" ADD CONSTRAINT "family_members_familyId_fkey" FOREIGN KEY ("familyId") REFERENCES "family_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "family_invitations" ADD CONSTRAINT "family_invitations_familyId_fkey" FOREIGN KEY ("familyId") REFERENCES "family_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Slots impose the group capacity even for writes outside the service.
ALTER TABLE "family_members" ADD CONSTRAINT "family_members_valid_slot"
  CHECK (("slot" = 1 AND "role" = 'ADMIN') OR ("slot" BETWEEN 2 AND 4 AND "role" = 'MEMBER'));
ALTER TABLE "family_members" ADD CONSTRAINT "family_members_sharing_consent"
  CHECK (NOT "sharingEnabled" OR ("consentedAt" IS NOT NULL AND length("consentVersion") > 0 AND "consentVersion" IS NOT NULL));
ALTER TABLE "family_invitations" ADD CONSTRAINT "family_invitations_valid_state"
  CHECK (
    ("activeCode" IS NOT NULL AND "activeGroup" IS NOT NULL AND "activeGroup" = "familyId"
      AND "usedAt" IS NULL AND "revokedAt" IS NULL)
    OR
    ("activeGroup" IS NULL AND (("usedAt" IS NULL) <> ("revokedAt" IS NULL)))
  );
