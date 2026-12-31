"use strict";

// Solo crea tablas nuevas. Es idempotente porque sync() también las crea al
// arrancar la aplicación.
module.exports = {
  async up(queryInterface) {
    const run = (sql, transaction) =>
      queryInterface.sequelize.query(sql, { transaction });

    await queryInterface.sequelize.transaction(async (transaction) => {
      await run(
        `CREATE TABLE IF NOT EXISTS "ClientIdentities" (
           "id" SERIAL PRIMARY KEY,
           "clientId" INTEGER NOT NULL
             REFERENCES "Clients" ("id") ON DELETE CASCADE,
           "provider" VARCHAR(30) NOT NULL,
           "providerUserId" VARCHAR(128) NOT NULL,
           "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
           "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL
         )`,
        transaction
      );
      await run(
        `CREATE UNIQUE INDEX IF NOT EXISTS "ux_client_identities_provider_user"
           ON "ClientIdentities" ("provider", "providerUserId")`,
        transaction
      );
      await run(
        `CREATE UNIQUE INDEX IF NOT EXISTS "ux_client_identities_client_provider"
           ON "ClientIdentities" ("clientId", "provider")`,
        transaction
      );
      await run(
        `CREATE TABLE IF NOT EXISTS "ClientDniVerifications" (
           "clientId" INTEGER PRIMARY KEY
             REFERENCES "Clients" ("id") ON DELETE CASCADE,
           "dni" VARCHAR(15) NOT NULL,
           "source" VARCHAR(10) NOT NULL,
           "adminId" INTEGER,
           "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
           "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL
         )`,
        transaction
      );

      // Las compras antiguas no guardaban correo. Las cuentas que ya existían
      // las siguen viendo, salvo que alguna compra de ese DNI tenga otro correo:
      // esas quedan para que las revise un administrador.
      await run(
        `INSERT INTO "ClientDniVerifications"
           ("clientId", "dni", "source", "createdAt", "updatedAt")
         SELECT c."id", c."dni", 'LEGACY', NOW(), NOW()
           FROM "Clients" c
          WHERE c."isVerified" = TRUE
            AND EXISTS (SELECT 1 FROM "Users" u WHERE u."dni" = c."dni")
            AND NOT EXISTS (
              SELECT 1 FROM "Users" u
               WHERE u."dni" = c."dni"
                 AND TRIM(COALESCE(u."email", '')) <> ''
                 AND LOWER(TRIM(u."email")) <> LOWER(TRIM(c."email"))
            )
         ON CONFLICT ("clientId") DO NOTHING`,
        transaction
      );
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ClientDniVerifications");
    await queryInterface.dropTable("ClientIdentities");
  },
};
