const path = require('path');
const fs = require('fs');
const { PutObjectCommand } = require('@aws-sdk/client-s3');
const r2Client = require('../configs/s3Client');
const Message = require('../models/Message');
const User = require('../models/User');
const Admin = require('../models/Admin');
const Instructor = require('../models/Instructor');
const {
  getConversationId,
  getConversationMessages,
  saveMessageAndSync,
} = require('../utils/messageStore');

// Map file extension to a simplified fileType category
function getFileType(fileName) {
  const ext = path.extname(fileName || '').toLowerCase().replace('.', '');
  if (['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext)) return 'image';
  if (ext === 'pdf') return 'pdf';
  if (['doc', 'docx'].includes(ext)) return 'doc';
  if (['ppt', 'pptx'].includes(ext)) return 'ppt';
  if (['xls', 'xlsx'].includes(ext)) return 'xls';
  if (['txt', 'md', 'csv'].includes(ext)) return 'text';
  if (['mp4', 'webm'].includes(ext)) return 'video';
  return 'other';
}

// Helper to emit a socket event to all active tabs of a specific userId
function emitToUser(app, userId, event, payload) {
  const io = app.get('io');
  const onlineUsers = app.get('onlineUsers');
  if (!io || !onlineUsers) return;
  const sockets = onlineUsers.get(userId.toString());
  if (sockets) {
    sockets.forEach((sid) => {
      io.to(sid).emit(event, payload);
    });
  }
}

// Upload a multer file to Cloudflare R2 if configured, otherwise keep local /uploads/ path
async function storeAttachmentFile(file) {
  const safeOriginal = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
  const r2Configured = Boolean(
    process.env.R2_ACCESS_KEY_ID &&
    process.env.R2_SECRET_ACCESS_KEY &&
    process.env.R2_ENDPOINT &&
    process.env.R2_PUBLIC_URL
  );

  let url = `/uploads/${file.filename}`;

  if (r2Configured) {
    try {
      const r2Key = `chat-attachments/${Date.now()}-${safeOriginal}`;
      await r2Client.send(new PutObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME || 'student-lib',
        Key: r2Key,
        Body: fs.readFileSync(file.path),
        ContentType: file.mimetype || 'application/octet-stream',
      }));

      // Remove temp local file after successful R2 upload
      try {
        fs.unlinkSync(file.path);
      } catch (unlinkErr) {
        console.error('Failed to delete temp chat file:', unlinkErr);
      }

      const publicUrl = process.env.R2_PUBLIC_URL.replace(/\/$/, '');
      url = `${publicUrl}/${r2Key}`;
    } catch (r2Err) {
      console.error('R2 attachment upload failed, falling back to local storage:', r2Err.message);
      url = `/uploads/${file.filename}`;
    }
  }

  return {
    url,
    fileName: file.originalname,
    fileSize: file.size || 0,
    mimeType: file.mimetype || 'application/octet-stream',
    fileType: getFileType(file.originalname),
  };
}

// Get all 2-member conversations for current user
const getConversations = async (req, res) => {
  try {
    const userId = req.user._id.toString();
    const messages = await Message.find({
      $or: [{ sender: userId }, { receiver: userId }],
    })
      .populate('sender', 'name avatar role email')
      .populate('receiver', 'name avatar role email')
      .sort('-createdAt');

    const conversationMap = new Map();
    const validMessages = messages.filter(msg => msg.sender && msg.receiver);

    validMessages.forEach((msg) => {
      const cid = msg.conversationId;
      const senderId = (msg.sender._id || msg.sender.id).toString();
      const receiverId = (msg.receiver._id || msg.receiver.id).toString();

      if (!conversationMap.has(cid)) {
        const otherUser = senderId === userId ? msg.receiver : msg.sender;
        conversationMap.set(cid, {
          conversationId: cid,
          lastMessage: msg,
          otherUser,
          unread: receiverId === userId && !msg.isRead ? 1 : 0,
        });
      } else if (receiverId === userId && !msg.isRead) {
        conversationMap.get(cid).unread++;
      }
    });

    res.json(Array.from(conversationMap.values()));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// Get messages in a 2-member conversation
const getMessages = async (req, res) => {
  try {
    const { userId } = req.params;
    const currentUserId = req.user._id.toString();
    const conversationId = getConversationId(currentUserId, userId);

    const messages = await getConversationMessages(conversationId);

    // Mark incoming unread messages as read
    const result = await Message.updateMany(
      { conversationId, receiver: req.user._id, isRead: false },
      { isRead: true }
    );

    if (result.modifiedCount > 0) {
      emitToUser(req.app, userId, 'messagesRead', {
        conversationId,
        readBy: currentUserId,
      });
    }

    res.json(messages);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// Mark a conversation as read explicitly
const markConversationRead = async (req, res) => {
  try {
    const { userId } = req.params;
    const currentUserId = req.user._id.toString();
    const conversationId = getConversationId(currentUserId, userId);

    const result = await Message.updateMany(
      { conversationId, receiver: req.user._id, isRead: false },
      { isRead: true }
    );

    if (result.modifiedCount > 0) {
      emitToUser(req.app, userId, 'messagesRead', {
        conversationId,
        readBy: currentUserId,
      });
    }

    res.json({ updated: result.modifiedCount });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// Send text message and/or document attachments via REST (and emit real-time socket events)
const sendMessage = async (req, res) => {
  try {
    const senderId = req.user._id.toString();
    const { receiverId, content } = req.body;

    if (!receiverId) {
      return res.status(400).json({ message: 'receiverId is required' });
    }

    const uploadedFiles = Array.isArray(req.files)
      ? req.files
      : (req.file ? [req.file] : []);

    const attachments = await Promise.all(
      uploadedFiles.map(file => storeAttachmentFile(file))
    );

    const conversationId = getConversationId(senderId, receiverId);
    const message = await saveMessageAndSync(
      senderId,
      receiverId,
      content || '',
      conversationId,
      attachments
    );

    // Real-time delivery to both members in the 2-member chat
    emitToUser(req.app, receiverId, 'newMessage', message);
    emitToUser(req.app, senderId, 'messageSent', message);

    res.status(201).json(message);
  } catch (err) {
    res.status(err.message.includes('not found') ? 404 : 400).json({ message: err.message });
  }
};

// Search all active members in database (students, instructors, admins)
const getUsers = async (req, res) => {
  try {
    const search = (req.query.search || '').trim();
    const baseFilter = {
      _id: { $ne: req.user._id },
      isActive: { $ne: false },
    };

    if (search) {
      const regex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      baseFilter.$or = [{ name: regex }, { email: regex }];
    }

    const [students, instructors, admins] = await Promise.all([
      User.find(baseFilter).select('name email avatar role').lean(),
      Instructor.find(baseFilter).select('name email avatar role').lean(),
      Admin.find(baseFilter).select('name email avatar role').lean(),
    ]);

    const seen = new Set();
    const users = [
      ...students.map(u => ({ ...u, _id: u._id.toString(), role: u.role || 'student' })),
      ...instructors.map(u => ({ ...u, _id: u._id.toString(), role: u.role || 'instructor' })),
      ...admins.map(u => ({ ...u, _id: u._id.toString(), role: u.role || 'admin' })),
    ].filter((u) => {
      if (seen.has(u._id)) return false;
      seen.add(u._id);
      return true;
    }).sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    res.json(users);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

module.exports = {
  getConversations,
  getMessages,
  markConversationRead,
  sendMessage,
  getUsers,
};
