CREATE INDEX "analysis_requests_userId_status_completedAt_idx"
ON "analysis_requests"("userId", "status", "completedAt");
