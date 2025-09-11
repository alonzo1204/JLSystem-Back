"use strict";
const router = require("express").Router();
const ctrl = require("../controllers/entrypass.controller");
const {
  verifyAdmin,
  verifyClient,
  verifyClientOrAdmin,
} = require("../middleware/auth");

/**
 * IMPORTANTE: el orden evita que '/:code/...'
 * capture rutas como '/me/... o /by-purchase/...'
 */

// ---- Cliente (por transacción = purchaseId)
router.get("/me", verifyClient, ctrl.meList);
router.get("/me/tickets.pdf", verifyClient, ctrl.meTicketsPdf);
router.get("/me/:code/qr.svg", verifyClient, ctrl.meQrSvg);
router.get("/me/:code/ticket.pdf", verifyClient, ctrl.meTicketPdf);

// ---- Admin: generar y setear URL
router.post("/generate", verifyAdmin, ctrl.generate);
router.patch("/:code/qr-url", verifyAdmin, ctrl.setQrUrl);

// ---- Listados por compra (admin o dueño)
router.get(
  "/by-purchase/:purchaseId",
  verifyClientOrAdmin,
  ctrl.listByPurchase
);
router.get(
  "/by-purchase/:purchaseId/tickets.pdf",
  verifyClientOrAdmin,
  ctrl.purchaseTicketsPdf
);

// ---- QR (SVG rotulado para cualquier code con permisos)
router.get("/:code/qr.svg", verifyClientOrAdmin, ctrl.qrSvgLabeled);

// ---- PDF individual por code
router.get("/:code/ticket.pdf", verifyClientOrAdmin, ctrl.ticketPdf);

// ---- Status y Canje (puerta)
router.get("/:code/status", verifyAdmin, ctrl.status); // cámbialo a middleware de staff si tienes uno
router.post("/:code/redeem", verifyAdmin, ctrl.redeem); // idem: proteger para personal de puerta

module.exports = router;
