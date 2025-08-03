// routes/client.routes.js
const express = require("express");
const router = express.Router();
const controller = require("../controllers/client.Controller"); // <- corregido el nombre
const { verifyAdmin, verifyClient } = require("../middleware/auth");

// Rutas públicas
router.post("/register", controller.registerClient);
router.get("/verify-email", controller.verifyEmail);
router.post("/login", controller.loginClient);
router.post("/resend-verification", controller.resendVerificationEmail);

// Rutas protegidas por token del cliente
router.get("/profile/:email", verifyClient, controller.getClientProfile);
router.put("/profile/:id", verifyClient, controller.updateClientProfile);
router.put("/change-password/:id", verifyClient, controller.changePassword);
router.get("/participation/:dni", verifyClient, controller.getClientParticipation);

// Rutas de administración protegidas
router.get("/", verifyAdmin, controller.getAllClients);
router.delete("/:id", verifyAdmin, controller.deleteClient);

module.exports = router;
