"use strict";

// Solo crea tablas nuevas; no toca Users, Events ni Subscriptions. Es
// idempotente porque sync() también las crea al arrancar la aplicación.
const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS "RetroactiveBenefitSettings" (
     "id" INTEGER PRIMARY KEY,
     "eventId" INTEGER,
     "changedByAdminId" INTEGER,
     "changedAt" TIMESTAMP WITH TIME ZONE NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS "SubscriptionBenefitJobs" (
     "id" SERIAL PRIMARY KEY,
     "subscriptionId" INTEGER NOT NULL,
     "source" VARCHAR(40) NOT NULL,
     "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
     "runAt" TIMESTAMP WITH TIME ZONE NOT NULL,
     "effectiveAt" TIMESTAMP WITH TIME ZONE NOT NULL,
     "attempts" INTEGER NOT NULL DEFAULT 0,
     "leaseToken" UUID,
     "leaseUntil" TIMESTAMP WITH TIME ZONE,
     "eventId" INTEGER,
     "outcome" VARCHAR(60),
     "results" JSONB NOT NULL DEFAULT '[]',
     "lastError" TEXT,
     "finishedAt" TIMESTAMP WITH TIME ZONE,
     "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
     "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ux_benefit_jobs_subscription"
     ON "SubscriptionBenefitJobs" ("subscriptionId")`,
  `CREATE INDEX IF NOT EXISTS "ix_benefit_jobs_status_runAt"
     ON "SubscriptionBenefitJobs" ("status", "runAt")`,
  `CREATE TABLE IF NOT EXISTS "SubscriptionBenefitReviews" (
     "id" SERIAL PRIMARY KEY,
     "purchaseId" INTEGER NOT NULL,
     "reason" VARCHAR(60) NOT NULL,
     "source" VARCHAR(40) NOT NULL,
     "subscriptionId" INTEGER,
     "eventId" INTEGER,
     "status" VARCHAR(20) NOT NULL DEFAULT 'OPEN',
     "occurrences" INTEGER NOT NULL DEFAULT 1,
     "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
     "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ux_benefit_reviews_purchase_reason"
     ON "SubscriptionBenefitReviews" ("purchaseId", "reason")`,
  `CREATE INDEX IF NOT EXISTS "ix_benefit_reviews_status"
     ON "SubscriptionBenefitReviews" ("status")`,
  `CREATE TABLE IF NOT EXISTS "EventModalities" (
     "eventId" INTEGER PRIMARY KEY,
     "qrOnly" BOOLEAN NOT NULL DEFAULT false,
     "changedByAdminId" INTEGER,
     "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
     "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL
   )`,
];

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const sql of STATEMENTS) {
        await queryInterface.sequelize.query(sql, { transaction });
      }
    });
  },

  // Elimina la configuración, la cola y las revisiones; no afecta a los bonus
  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const table of [
        "EventModalities",
        "SubscriptionBenefitReviews",
        "SubscriptionBenefitJobs",
        "RetroactiveBenefitSettings",
      ]) {
        await queryInterface.dropTable(table, { transaction });
      }
    });
  },
};
