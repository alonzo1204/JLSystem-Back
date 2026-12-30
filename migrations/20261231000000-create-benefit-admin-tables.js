"use strict";

// Solo crea tablas nuevas; no toca ninguna existente. Es idempotente porque
// sync() también las crea al arrancar la aplicación.
const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS "SubscriptionBenefitAudits" (
     "id" SERIAL PRIMARY KEY,
     "action" VARCHAR(40) NOT NULL,
     "adminId" INTEGER,
     "eventId" INTEGER,
     "targetType" VARCHAR(20) NOT NULL,
     "targetId" INTEGER,
     "reason" VARCHAR(500),
     "details" JSONB NOT NULL DEFAULT '{}',
     "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
     "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS "ix_benefit_audits_target"
     ON "SubscriptionBenefitAudits" ("targetType", "targetId")`,
  `CREATE INDEX IF NOT EXISTS "ix_benefit_audits_event"
     ON "SubscriptionBenefitAudits" ("eventId")`,
  `CREATE TABLE IF NOT EXISTS "SubscriptionBenefitTaskStates" (
     "jobId" INTEGER PRIMARY KEY,
     "effectiveAt" TIMESTAMP WITH TIME ZONE NOT NULL,
     "eventId" INTEGER NOT NULL,
     "lastPurchaseId" INTEGER,
     "evaluated" INTEGER NOT NULL DEFAULT 0,
     "applied" INTEGER NOT NULL DEFAULT 0,
     "failed" INTEGER NOT NULL DEFAULT 0,
     "authorizedByAdminId" INTEGER,
     "authorizedAt" TIMESTAMP WITH TIME ZONE,
     "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
     "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS "SubscriptionBenefitReviewResolutions" (
     "reviewId" INTEGER PRIMARY KEY,
     "status" VARCHAR(20) NOT NULL,
     "adminId" INTEGER,
     "note" VARCHAR(500) NOT NULL,
     "resolvedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
     "occurrencesAtClosure" INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS "SubscriptionBenefitNotifications" (
     "id" SERIAL PRIMARY KEY,
     "bonusUserId" INTEGER NOT NULL,
     "purchaseId" INTEGER NOT NULL,
     "eventId" INTEGER NOT NULL,
     "clientId" INTEGER NOT NULL,
     "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
     "runAt" TIMESTAMP WITH TIME ZONE NOT NULL,
     "attempts" INTEGER NOT NULL DEFAULT 0,
     "leaseToken" UUID,
     "leaseUntil" TIMESTAMP WITH TIME ZONE,
     "lastError" VARCHAR(500),
     "sentAt" TIMESTAMP WITH TIME ZONE,
     "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
     "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ux_benefit_notifications_bonus"
     ON "SubscriptionBenefitNotifications" ("bonusUserId")`,
  `CREATE INDEX IF NOT EXISTS "ix_benefit_notifications_status_runAt"
     ON "SubscriptionBenefitNotifications" ("status", "runAt")`,
];

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const sql of STATEMENTS) {
        await queryInterface.sequelize.query(sql, { transaction });
      }
    });
  },

  // Elimina auditoría, avance, cierres y avisos; no afecta a los bonus
  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const table of [
        "SubscriptionBenefitNotifications",
        "SubscriptionBenefitReviewResolutions",
        "SubscriptionBenefitTaskStates",
        "SubscriptionBenefitAudits",
      ]) {
        await queryInterface.dropTable(table, { transaction });
      }
    });
  },
};
