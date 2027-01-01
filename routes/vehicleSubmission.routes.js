const express = require("express");
const controller = require("../controllers/vehicleSubmission.controller");
const { verifyAdmin, verifyClient } = require("../middleware/auth");
const { submissionLimiter } = require("../middleware/rateLimit");

const router = express.Router();
router.param("id", controller.parseId);

// El vendedor, siempre sobre sus propios anuncios
router.get("/mine", verifyClient, controller.listMine);
router.get("/brands", verifyClient, controller.listBrands);
router.get("/declaration", controller.declaration);
router.post("/", submissionLimiter, verifyClient, controller.create);
router.post("/mine/seen", verifyClient, controller.markSeen);
router.put("/:id", submissionLimiter, verifyClient, controller.update);
router.post("/:id/withdraw", verifyClient, controller.withdraw);

// El panel
router.get("/", verifyAdmin, controller.list);
router.get("/counts", verifyAdmin, controller.counts);
router.post("/:id/approve", verifyAdmin, controller.approve);
router.post("/:id/reject", verifyAdmin, controller.reject);

module.exports = router;
