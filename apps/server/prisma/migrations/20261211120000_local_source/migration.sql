-- CreateTable
CREATE TABLE "ProjectLocalSource" (
    "projectId" TEXT NOT NULL PRIMARY KEY,
    "path" TEXT NOT NULL,
    "lockfileName" TEXT,
    "lockfileSha" TEXT,
    "nodeVersion" TEXT,
    "nodeVersionFile" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OK',
    "error" TEXT,
    "lastCheckedAt" DATETIME,
    "lastChangedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectLocalSource_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "ProjectLocalSource_lastCheckedAt_idx" ON "ProjectLocalSource"("lastCheckedAt");

