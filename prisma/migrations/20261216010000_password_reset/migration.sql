CREATE TYPE "EmailVerificationPurpose" AS ENUM ('SIGNUP', 'PASSWORD_RESET');
ALTER TABLE "email_verifications"
ADD COLUMN "purpose" "EmailVerificationPurpose" NOT NULL DEFAULT 'SIGNUP';
-- Codes issued before purpose binding must be reissued with the new HMAC format.
UPDATE "email_verifications"
SET "expiresAt" = TIMESTAMP '1970-01-01 00:00:00', "proofHash" = NULL, "proofExpiresAt" = NULL;
