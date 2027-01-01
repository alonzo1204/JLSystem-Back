"use strict";

// Solo crea una tabla nueva. Es idempotente porque sync() también la crea al
// arrancar la aplicación.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.sequelize.query(
        `CREATE TABLE IF NOT EXISTS "VehicleSellerDeclarations" (
           "id" SERIAL PRIMARY KEY,
           "submissionId" INTEGER NOT NULL,
           "revision" INTEGER NOT NULL,
           "clientId" INTEGER NOT NULL,
           "clientDocument" VARCHAR(20),
           "clientName" VARCHAR(200),
           "version" VARCHAR(20) NOT NULL,
           "text" TEXT NOT NULL,
           "listing" JSONB NOT NULL,
           "ip" VARCHAR(64),
           "userAgent" VARCHAR(300),
           "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL
         )`,
        { transaction }
      );
      await queryInterface.sequelize.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS "ux_vehicle_seller_declarations"
           ON "VehicleSellerDeclarations" ("submissionId", "revision")`,
        { transaction }
      );
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("VehicleSellerDeclarations");
  },
};
