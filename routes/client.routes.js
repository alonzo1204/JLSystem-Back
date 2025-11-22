// routes/client.routes.js
const express = require("express");
const router = express.Router();
const controller = require("../controllers/client.Controller"); // <- corregido el nombre
const { verifyAdmin,verifyToken, verifyClient, verifyClientOrAdmin } = require("../middleware/auth");

// Rutas públicas
router.post("/register", controller.registerClient);
router.get("/verify-email", controller.verifyEmail);
router.post('/:id/verify', verifyAdmin, controller.adminVerifyClient);
// (opcional) Des-verificar
router.post('/:id/unverify', verifyAdmin, controller.adminUnverifyClient);
router.post("/login", controller.loginClient);
router.post("/resend-verification", controller.resendVerificationEmail);

// Rutas protegidas por token del cliente
router.patch("/profile/:id/deactivate", verifyClientOrAdmin, controller.deactivateSelf);
router.patch("/profile/:id/reactivate", verifyClientOrAdmin, controller.reactivateSelf);
router.get('/profile/me', verifyClient, controller.getMyProfile); // solo para cliente
router.get('/profile/:id', verifyClientOrAdmin, controller.getClientProfile); //solo para admin
router.put("/profile/:id", verifyClientOrAdmin, controller.updateClientProfile);
router.put("/change-password/:id", verifyClientOrAdmin, controller.changePassword);
router.post("/forgot-password", controller.forgotPassword);

router.get(
  "/participation/:dni",
  verifyClientOrAdmin,
  controller.getClientParticipation
);

// Rutas de administración protegidas
router.get("/", verifyAdmin, controller.getAllClients);
router.delete("/:id", verifyAdmin, controller.deleteClient);
router.get("/lookup/:dni", verifyAdmin, controller.getClientNameByDni);

module.exports = router;
