"use strict";

// Solo crea una tabla nueva. Es idempotente porque sync() también la crea al
// arrancar la aplicación.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      `CREATE TABLE IF NOT EXISTS "EmailCampaigns" (
         "id" SERIAL PRIMARY KEY,
         "eventId" INTEGER NOT NULL,
         "eventName" VARCHAR(255) NOT NULL,
         "status" VARCHAR(20) NOT NULL DEFAULT 'RUNNING',
         "paused" BOOLEAN NOT NULL DEFAULT false,
         "queue" JSONB NOT NULL,
         "position" INTEGER NOT NULL DEFAULT 0,
         "sent" INTEGER NOT NULL DEFAULT 0,
         "failed" INTEGER NOT NULL DEFAULT 0,
         "ownerToken" UUID NOT NULL,
         "heartbeatAt" TIMESTAMP WITH TIME ZONE NOT NULL,
         "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
         "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL
       )`
    );
  },

  async down(queryInterface) {
    await queryInterface.dropTable("EmailCampaigns");
  },
};
