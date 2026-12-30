const router = require('express').Router();
const ctrl = require('../controllers/user.controller');
const { verifyAdmin, optionalAuth } = require('../middleware/auth');
const { lookupLimiter } = require('../middleware/rateLimit');

// Rutas públicas para clientes
router.post('/', optionalAuth, ctrl.create);
router.get('/code/:dni', lookupLimiter, ctrl.getCodeByDni);

// Rutas protegidas para admin
router.get('/', verifyAdmin, ctrl.findAll);
router.get('/event/code/:code', verifyAdmin, ctrl.findUsersByEventCode);
router.get('/:id', verifyAdmin, ctrl.findOne);
router.put('/:id', verifyAdmin, ctrl.update);
router.delete('/:id', verifyAdmin, ctrl.remove);
router.post(
  "/send-entry-qr",verifyAdmin,
  ctrl.sendQrAccessEmail
);
module.exports = router;
