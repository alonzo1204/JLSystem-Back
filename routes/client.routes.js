// routes/client.routes.js
const express = require("express");
const router = express.Router();
const controller = require("../controllers/client.Controller"); // <- corregido el nombre
const { verifyAdmin,verifyToken, verifyClient, verifyClientOrAdmin, verifySelfOrAdmin } = require("../middleware/auth");
const { loginLimiter, accountLimiter } = require("../middleware/rateLimit");
const { verifyDniOwner } = require("../middleware/ownership");

// Rutas públicas
router.post("/register", accountLimiter, controller.registerClient);
router.get("/verify-email", controller.verifyEmail);
router.post('/:id/verify', verifyAdmin, controller.adminVerifyClient);
// (opcional) Des-verificar
router.post('/:id/unverify', verifyAdmin, controller.adminUnverifyClient);
router.post("/login", loginLimiter, controller.loginClient);
for (const provider of ["google", "facebook"]) {
  router.post(`/${provider}`, loginLimiter, controller.socialLogin(provider));
  router.post(`/${provider}/register`, accountLimiter, controller.socialRegister(provider));
}
router.post("/resend-verification", accountLimiter, controller.resendVerificationEmail);

// Rutas protegidas por token del cliente
router.patch("/profile/:id/deactivate", verifySelfOrAdmin, controller.deactivateSelf);
router.patch("/profile/:id/reactivate", verifyAdmin, controller.reactivateSelf);
router.get('/profile/me', verifyClient, controller.getMyProfile); // solo para cliente
router.get('/profile/:id', verifySelfOrAdmin, controller.getClientProfile); //solo para admin
router.put("/profile/:id", verifySelfOrAdmin, controller.updateClientProfile);
router.put("/change-password/:id", verifySelfOrAdmin, controller.changePassword);
router.post("/forgot-password", accountLimiter, controller.forgotPassword);

router.get(
  "/participation/:dni",
  verifyClientOrAdmin,
  verifyDniOwner,
  controller.getClientParticipation
);

// Rutas de administración protegidas
router.get("/", verifyAdmin, controller.getAllClients);
router.get("/dni-reviews", verifyAdmin, controller.listDniReviews);
router.post("/:id/verify-dni", verifyAdmin, controller.approveDni);
router.post("/:id/unverify-dni", verifyAdmin, controller.revokeDni);
router.delete("/:id", verifyAdmin, controller.deleteClient);
router.get("/lookup/:dni", verifyAdmin, controller.getClientNameByDni);

module.exports = router;
