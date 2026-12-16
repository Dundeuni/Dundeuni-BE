CREATE TABLE "email_verifications" (
    "email" VARCHAR(254) NOT NULL,
    "codeHash" CHAR(64) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "proofHash" CHAR(64),
    "proofExpiresAt" TIMESTAMP(3),
    "sendCount" INTEGER NOT NULL DEFAULT 1,
    "windowEndsAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "email_verifications_pkey" PRIMARY KEY ("email")
);
