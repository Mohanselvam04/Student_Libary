import api from './api';

export const fetchConversations = async () => {
  const res = await api.get('/api/messages/conversations');
  return res.data;
};

export const fetchUsers = async (search = '') => {
  const params = search.trim() ? { search: search.trim() } : {};
  const res = await api.get('/api/messages/users', { params });
  return res.data;
};

export const fetchMessages = async (userId) => {
  const res = await api.get(`/api/messages/${userId}`);
  return res.data;
};

export const markConversationRead = async (userId) => {
  const res = await api.put(`/api/messages/${userId}/read`);
  return res.data;
};

export const sendMessageWithFiles = async ({ receiverId, content = '', files = [] }) => {
  const formData = new FormData();
  formData.append('receiverId', receiverId);
  formData.append('content', content);
  files.forEach((file) => {
    formData.append('files', file);
  });

  const res = await api.post('/api/messages', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return res.data;
};

export const triggerAiChat = async (messages) => {
  const res = await api.post('/api/ai/chat', { messages });
  return res.data;
};
