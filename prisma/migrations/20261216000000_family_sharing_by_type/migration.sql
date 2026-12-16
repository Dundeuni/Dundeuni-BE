-- Legacy consent does not authorize either scope. Require explicit opt-in again.
ALTER TABLE "family_members"
  DROP CONSTRAINT "family_members_sharing_consent",
  DROP COLUMN "sharingEnabled",
  DROP COLUMN "consentedAt",
  DROP COLUMN "consentVersion",
  ADD COLUMN "textSharingEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "textSharingConsentedAt" TIMESTAMP(3),
  ADD COLUMN "textSharingConsentVersion" TEXT,
  ADD COLUMN "imageSharingEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "imageSharingConsentedAt" TIMESTAMP(3),
  ADD COLUMN "imageSharingConsentVersion" TEXT,
  ADD CONSTRAINT "family_members_text_sharing_consent" CHECK (
    NOT "textSharingEnabled" OR ("textSharingConsentedAt" IS NOT NULL
      AND NULLIF(btrim("textSharingConsentVersion"), '') IS NOT NULL)
  ),
  ADD CONSTRAINT "family_members_image_sharing_consent" CHECK (
    NOT "imageSharingEnabled" OR ("imageSharingConsentedAt" IS NOT NULL
      AND NULLIF(btrim("imageSharingConsentVersion"), '') IS NOT NULL)
  );
