const express = require('express');
const router = express.Router();
const {
  getConversations,
  getMessages,
  markConversationRead,
  sendMessage,
  getUsers,
} = require('../controllers/messageController');
const { protect } = require('../middlewares/authMiddleware');
const upload = require('../middlewares/uploadMiddleware');

// 2-member conversation list & member directory search
router.get('/conversations', protect, getConversations);
router.get('/users', protect, getUsers);

// Read/mark messages in a 1-on-1 conversation
router.put('/:userId/read', protect, markConversationRead);
router.get('/:userId', protect, getMessages);

// Send text message and/or document attachments (up to 5 files)
router.post('/', protect, upload.array('files', 5), sendMessage);

module.exports = router;


