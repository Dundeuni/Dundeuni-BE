CREATE TABLE "history_materials" (
    "analysisId" UUID PRIMARY KEY REFERENCES "analysis_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "consentVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "maskedText" TEXT,
    "image" BYTEA,
    "thumbnail" BYTEA,
    CONSTRAINT "history_material_kind" CHECK (
        ("maskedText" IS NOT NULL AND "image" IS NULL AND "thumbnail" IS NULL)
        OR ("maskedText" IS NULL AND "image" IS NOT NULL AND "thumbnail" IS NOT NULL)
    )
);
