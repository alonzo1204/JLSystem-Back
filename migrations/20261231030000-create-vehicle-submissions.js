"use strict";

// Solo crea una tabla nueva. Es idempotente porque sync() también la crea al
// arrancar la aplicación.
module.exports = {
  async up(queryInterface) {
    const run = (sql, transaction) =>
      queryInterface.sequelize.query(sql, { transaction });

    await queryInterface.sequelize.transaction(async (transaction) => {
      await run(
        `CREATE TABLE IF NOT EXISTS "VehicleSubmissions" (
           "id" SERIAL PRIMARY KEY,
           "clientId" INTEGER NOT NULL
             REFERENCES "Clients" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
           "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
           "revision" INTEGER NOT NULL DEFAULT 1,
           "name" VARCHAR(120) NOT NULL,
           "phone" VARCHAR(20) NOT NULL,
           "brand" VARCHAR(60) NOT NULL,
           "model" VARCHAR(80) NOT NULL,
           "year" INTEGER NOT NULL,
           "mileage" INTEGER NOT NULL,
           "price" DECIMAL(10,2) NOT NULL,
           "ownerCount" INTEGER,
           "district" VARCHAR(160) NOT NULL,
           "paymentMethod" VARCHAR(40),
           "lastMaintenance" DATE,
           "soat" BOOLEAN NOT NULL DEFAULT false,
           "technicalInspection" BOOLEAN NOT NULL DEFAULT false,
           "description" TEXT,
           "imgUrls" TEXT[] NOT NULL,
           "rejectionReason" VARCHAR(500),
           "reviewedByAdminId" INTEGER,
           "reviewedAt" TIMESTAMP WITH TIME ZONE,
           "clientSeenAt" TIMESTAMP WITH TIME ZONE,
           "vehicleId" INTEGER
             REFERENCES "Vehicles" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
           "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
           "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL
         )`,
        transaction
      );
      await run(
        `CREATE INDEX IF NOT EXISTS "ix_vehicle_submissions_status"
           ON "VehicleSubmissions" ("status", "id")`,
        transaction
      );
      await run(
        `CREATE INDEX IF NOT EXISTS "ix_vehicle_submissions_client"
           ON "VehicleSubmissions" ("clientId")`,
        transaction
      );
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("VehicleSubmissions");
  },
};
