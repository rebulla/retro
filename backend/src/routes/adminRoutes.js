const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const { requireAuth, requireGlobalAdmin, requireAdminOrSquadManager } = require('../middlewares/authMiddleware');

router.use(requireAuth);

router.get('/users', requireAdminOrSquadManager, adminController.getUsers);
router.put('/users/:id/approve', requireAdminOrSquadManager, adminController.approveUser);
router.put('/users/:id/reject', requireGlobalAdmin, adminController.rejectUser);
router.delete('/users/:id/squads/:squadId', requireAdminOrSquadManager, adminController.removeSquadFromUser);
router.delete('/users/:id', requireGlobalAdmin, adminController.deleteUser);

module.exports = router;
