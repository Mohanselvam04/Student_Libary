const express = require('express');
 const mongoose = require('mongoose');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const dotenv = require('dotenv');
const path = require('path');
const net = require('net');


dotenv.config({ path: path.join(__dirname, '.env') });

const { connect } = require('./configs/dbconnect');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_URL || 'http://localhost:3000',
    methods: ['GET', 'POST'],
  },
});

app.use(cors({ origin: process.env.CLIENT_URL || 'http://localhost:3000' }));
app.use(express.json());
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api/users', require('./routes/userRoutes'));
app.use('/api/courses', require('./routes/courseRoutes'));
app.use('/api/materials', require('./routes/materialRoutes'));
app.use('/api/messages', require('./routes/messageRoutes'));
app.use('/api/ai', require('./routes/aiRoutes'));
app.use('/api/admin', require('./routes/adminRoutes'));

const onlineUsers = new Map(); // Map: userId string -> Set of socket.id strings

io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  socket.on('join', (userId) => {
    if (!userId) return;
    const uid = userId.toString();
    socket.userId = uid;
    if (!onlineUsers.has(uid)) {
      onlineUsers.set(uid, new Set());
    }
    onlineUsers.get(uid).add(socket.id);
    io.emit('onlineUsers', Array.from(onlineUsers.keys()));
  });

  socket.on('sendMessage', async (data) => {
    const { senderId, receiverId, content, conversationId, attachments } = data || {};
    const { saveMessageAndSync } = require('./utils/messageStore');
    try {
      const message = await saveMessageAndSync(
        senderId,
        receiverId,
        content,
        conversationId,
        attachments || []
      );

      // Emit newMessage to all socket connections of the receiver
      const receiverSockets = onlineUsers.get(receiverId.toString());
      if (receiverSockets) {
        receiverSockets.forEach((sid) => {
          io.to(sid).emit('newMessage', message);
        });
      }

      // Emit messageSent to all socket connections of the sender (for cross-tab sync)
      const senderSockets = onlineUsers.get(senderId.toString());
      if (senderSockets) {
        senderSockets.forEach((sid) => {
          io.to(sid).emit('messageSent', message);
        });
      } else {
        socket.emit('messageSent', message);
      }
    } catch (err) {
      socket.emit('error', err.message);
    }
  });

  // 2-member typing indicator
  socket.on('typing', ({ senderId, receiverId }) => {
    if (!senderId || !receiverId) return;
    const receiverSockets = onlineUsers.get(receiverId.toString());
    if (receiverSockets) {
      receiverSockets.forEach((sid) => {
        io.to(sid).emit('userTyping', { userId: senderId.toString() });
      });
    }
  });

  socket.on('stopTyping', ({ senderId, receiverId }) => {
    if (!senderId || !receiverId) return;
    const receiverSockets = onlineUsers.get(receiverId.toString());
    if (receiverSockets) {
      receiverSockets.forEach((sid) => {
        io.to(sid).emit('userStopTyping', { userId: senderId.toString() });
      });
    }
  });

  // Read receipt for 2-member chat
  socket.on('markAsRead', async ({ readerId, senderId }) => {
    if (!readerId || !senderId) return;
    try {
      const Message = require('./models/Message');
      const { getConversationId } = require('./utils/messageStore');
      const convId = getConversationId(readerId, senderId);
      const result = await Message.updateMany(
        { conversationId: convId, receiver: readerId, isRead: false },
        { isRead: true }
      );
      if (result.modifiedCount > 0) {
        const senderSockets = onlineUsers.get(senderId.toString());
        if (senderSockets) {
          senderSockets.forEach((sid) => {
            io.to(sid).emit('messagesRead', {
              conversationId: convId,
              readBy: readerId.toString(),
            });
          });
        }
      }
    } catch (err) {
      console.error('markAsRead error:', err);
    }
  });

  socket.on('disconnect', () => {
    if (socket.userId) {
      const userSockets = onlineUsers.get(socket.userId);
      if (userSockets) {
        userSockets.delete(socket.id);
        if (userSockets.size === 0) {
          onlineUsers.delete(socket.userId);
        }
      }
      io.emit('onlineUsers', Array.from(onlineUsers.keys()));
    }
    console.log('User disconnected:', socket.id);
  });
});

app.set('io', io);
app.set('onlineUsers', onlineUsers);

const PORT = process.env.PORT || 10000;

(async () => {
  try {
    await connect();
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`🚀 Server running on port ${PORT}`);
    });
    server.on('error', (err) => {
      console.error('Server error:', err);
      process.exit(1);
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
})();

// Global error handlers to avoid crashes without logs
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
  // Optional: perform cleanup here
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection:', reason);
});
// Nodemon trigger comment 2
