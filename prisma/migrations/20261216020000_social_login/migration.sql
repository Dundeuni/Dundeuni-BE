-- Existing local accounts and sessions are preserved. Social-only accounts have no password.
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "users" ALTER COLUMN "passwordHash" DROP NOT NULL;
CREATE TYPE "SocialProvider" AS ENUM ('KAKAO', 'GOOGLE');
CREATE TABLE "social_identities" (
    "id" UUID NOT NULL,
    "provider" "SocialProvider" NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "userId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "social_identities_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "social_identities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "social_identities_provider_subject_key" ON "social_identities"("provider", "subject");
CREATE INDEX "social_identities_userId_idx" ON "social_identities"("userId");
