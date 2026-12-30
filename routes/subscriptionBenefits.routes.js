// Administración de beneficios. Contrato: docs/subscriptions/ADMIN_BENEFITS_API.md
const router = require("express").Router();
const ctrl = require("../controllers/subscriptionBenefits.controller");
const { verifyAdmin } = require("../middleware/auth");

// Todo el módulo es solo para administradores
router.use(verifyAdmin);

router.get("/dashboard", ctrl.dashboard);
router.get("/purchases", ctrl.purchases);

router.post("/reprocess/preview", ctrl.preview);
router.post("/reprocess", ctrl.reprocess);

router.get("/tasks", ctrl.tasks);
router.get("/tasks/:id", ctrl.task);
router.post("/tasks/:id/retry", ctrl.retryTask);

router.get("/reviews", ctrl.reviews);
router.get("/reviews/:id", ctrl.review);
router.post("/reviews/:id/close", ctrl.closeReview);
router.post("/reviews/:id/reopen", ctrl.reopenReview);

router.get("/notifications", ctrl.notifications);
router.post("/notifications/:id/retry", ctrl.retryNotification);

router.get("/audits", ctrl.audits);

module.exports = router;
