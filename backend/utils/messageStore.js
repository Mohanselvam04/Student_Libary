const Message = require('../models/Message');
const User = require('../models/User');
const Admin = require('../models/Admin');
const Instructor = require('../models/Instructor');
const r2Client = require('../configs/s3Client');
const { GetObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');

const MAX_CONVERSATION_MESSAGES = 100;

// Deterministic 1-on-1 conversation ID between two members
function getConversationId(id1, id2) {
  return [id1.toString(), id2.toString()].sort().join('_');
}

// Helper to get user by ID from any of the three collections/models
async function findUserById(id) {
  if (!id) return null;
  let user = await User.findById(id).select('-password');
  if (user) return user;
  user = await Instructor.findById(id).select('-password');
  if (user) return user;
  user = await Admin.findById(id).select('-password');
  return user;
}

// Helper to map user role to mongoose model name
function getModelNameByRole(role) {
  if (role === 'admin') return 'Admin';
  if (role === 'instructor') return 'Instructor';
  return 'User'; // default or student
}

// Determine messageType from text content and attachments
function determineMessageType(content, attachments = []) {
  const hasText = Boolean(content && content.trim().length > 0);
  const hasFiles = Array.isArray(attachments) && attachments.length > 0;
  if (hasText && hasFiles) return 'mixed';
  if (hasFiles) {
    return attachments.every(a => a.fileType === 'image') ? 'image' : 'file';
  }
  return 'text';
}

// Check if R2 is configured
function isR2Configured() {
  return Boolean(process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_ENDPOINT);
}

// Fetch messages for a 2-member conversation from R2 or fallback to MongoDB
async function getConversationMessages(conversationId) {
  // Always prefer MongoDB for freshest isRead state and reliable population
  const messages = await Message.find({ conversationId })
    .populate('sender', 'name avatar role email')
    .populate('receiver', 'name avatar role email')
    .sort('createdAt');

  if (messages.length > 0) {
    return messages.filter(msg => msg.sender);
  }

  // Fallback to R2 archive if MongoDB has no records
  if (isR2Configured()) {
    try {
      const command = new GetObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME || 'student-lib',
        Key: `messages/${conversationId}.json`,
      });
      const response = await r2Client.send(command);
      const strData = await response.Body.transformToString();
      return JSON.parse(strData);
    } catch (err) {
      if (err.name !== 'NoSuchKey') {
        console.error('Error fetching messages from R2:', err);
      }
    }
  }

  return [];
}

// Save 2-member message (text and/or documents) to MongoDB and sync to R2
async function saveMessageAndSync(senderId, receiverId, content = '', conversationId = null, attachments = []) {
  const senderStr = senderId.toString();
  const receiverStr = receiverId.toString();

  // Prevent messaging self
  if (senderStr === receiverStr) {
    throw new Error('You cannot send a message to yourself');
  }

  const trimmedContent = (content || '').toString().trim();
  const safeAttachments = Array.isArray(attachments) ? attachments : [];

  if (!trimmedContent && safeAttachments.length === 0) {
    throw new Error('Message must contain text or at least one document');
  }

  // 1. Validate both members exist in database
  const [sender, receiver] = await Promise.all([
    findUserById(senderStr),
    findUserById(receiverStr),
  ]);

  if (!sender || !receiver) {
    throw new Error('Recipient or sender not found in database');
  }

  // Enforce deterministic 2-member conversationId
  const convId = getConversationId(senderStr, receiverStr);
  const messageType = determineMessageType(trimmedContent, safeAttachments);

  // 2. Create message in MongoDB
  const message = await Message.create({
    sender: senderStr,
    senderModel: getModelNameByRole(sender.role),
    receiver: receiverStr,
    receiverModel: getModelNameByRole(receiver.role),
    content: trimmedContent,
    messageType,
    attachments: safeAttachments,
    conversationId: convId,
  });

  await message.populate([
    { path: 'sender', select: 'name avatar role email' },
    { path: 'receiver', select: 'name avatar role email' },
  ]);

  // 3. Sync to Cloudflare R2 (best-effort)
  if (isR2Configured()) {
    try {
      let allMessages = [];
      try {
        const command = new GetObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME || 'student-lib',
          Key: `messages/${convId}.json`,
        });
        const response = await r2Client.send(command);
        const strData = await response.Body.transformToString();
        allMessages = JSON.parse(strData);
      } catch (err) {
        if (err.name !== 'NoSuchKey') {
          console.error('Error downloading conversation from R2:', err);
        }
        const mongoMsgs = await Message.find({ conversationId: convId })
          .populate('sender', 'name avatar role email')
          .populate('receiver', 'name avatar role email')
          .sort('createdAt');
        allMessages = mongoMsgs.map(m => m.toJSON());
      }

      const formattedMessage = message.toJSON();

      if (!allMessages.some(m => (m.id || m._id) === formattedMessage.id)) {
        allMessages.push(formattedMessage);
      }

      if (allMessages.length > MAX_CONVERSATION_MESSAGES) {
        allMessages = allMessages.slice(allMessages.length - MAX_CONVERSATION_MESSAGES);

        const messagesToKeep = await Message.find({ conversationId: convId })
          .sort({ createdAt: -1 })
          .limit(MAX_CONVERSATION_MESSAGES)
          .select('_id');
        const keepIds = messagesToKeep.map(m => m._id);
        await Message.deleteMany({ conversationId: convId, _id: { $nin: keepIds } });
      }

      const putCommand = new PutObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME || 'student-lib',
        Key: `messages/${convId}.json`,
        Body: JSON.stringify(allMessages),
        ContentType: 'application/json',
      });
      await r2Client.send(putCommand);
    } catch (err) {
      console.error('R2 message sync failed:', err);
    }
  }

  return message;
}

module.exports = {
  findUserById,
  getModelNameByRole,
  getConversationId,
  getConversationMessages,
  saveMessageAndSync,
  MAX_CONVERSATION_MESSAGES,
};
