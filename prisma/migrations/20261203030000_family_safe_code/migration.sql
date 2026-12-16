CREATE TABLE "family_safe_codes" (
    "familyId" UUID NOT NULL,
    "questionId" TEXT NOT NULL,
    "questionText" TEXT NOT NULL,
    "answerHash" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "family_safe_codes_pkey" PRIMARY KEY ("familyId")
);

ALTER TABLE "family_safe_codes" ADD CONSTRAINT "family_safe_codes_familyId_fkey"
    FOREIGN KEY ("familyId") REFERENCES "family_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
