const mongoose = require('mongoose');

const attachmentSchema = new mongoose.Schema({
  url: { type: String, required: true },
  fileName: { type: String, required: true },
  fileSize: { type: Number, default: 0 },
  mimeType: { type: String, default: 'application/octet-stream' },
  fileType: { type: String, enum: ['image', 'pdf', 'doc', 'ppt', 'xls', 'text', 'video', 'other'], default: 'other' },
}, { _id: false });

const messageSchema = new mongoose.Schema({
  sender: { type: mongoose.Schema.Types.ObjectId, required: true, refPath: 'senderModel' },
  senderModel: { type: String, required: true, enum: ['User', 'Instructor', 'Admin'], default: 'User' },
  receiver: { type: mongoose.Schema.Types.ObjectId, required: true, refPath: 'receiverModel' },
  receiverModel: { type: String, required: true, enum: ['User', 'Instructor', 'Admin'], default: 'User' },
  content: { type: String, default: '' },
  messageType: { type: String, enum: ['text', 'file', 'image', 'mixed'], default: 'text' },
  attachments: { type: [attachmentSchema], default: [] },
  conversationId: { type: String, required: true, index: true },
  isRead: { type: Boolean, default: false },
}, {
  timestamps: true,
  toJSON: {
    virtuals: true,
    transform(doc, ret) {
      ret.id = ret._id.toString();
      delete ret._id;
      delete ret.__v;
    },
  },
  toObject: { virtuals: true },
});

messageSchema.index({ conversationId: 1, createdAt: 1 });

module.exports = mongoose.models.Message || mongoose.model('Message', messageSchema);
