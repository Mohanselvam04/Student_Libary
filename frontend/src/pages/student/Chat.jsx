import React, { useEffect, useState, useRef, useCallback } from 'react';
import { io } from 'socket.io-client';
import Sidebar from '../../components/layout/Sidebar';
import { useAuth } from '../../context/AuthContext';
import {
  fetchConversations,
  fetchUsers,
  fetchMessages,
  sendMessageWithFiles,
  markConversationRead,
} from '../../services/messageService';
import {
  Send,
  MessageSquare,
  Search,
  Paperclip,
  X,
  FileText,
  Download,
  ExternalLink,
  Check,
  CheckCheck,
  ArrowLeft,
  Loader2,
  Image as ImageIcon,
} from 'lucide-react';
import toast from 'react-hot-toast';

const SOCKET_URL = process.env.REACT_APP_SOCKET_URL || 'http://localhost:8001';
const ALLOWED_ACCEPT =
  '.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.jpg,.jpeg,.png,.gif,.mp4,.webm';
const MAX_FILES = 5;

const getId = (val) => {
  if (!val) return '';
  if (typeof val === 'string') return val;
  return (val._id || val.id || '').toString();
};

const getConvId = (id1, id2) => [id1.toString(), id2.toString()].sort().join('_');

const formatBytes = (bytes = 0) => {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
};

const formatTime = (dateStr) => {
  if (!dateStr) return '';
  return new Date(dateStr).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const formatDateLabel = (dateStr) => {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
};

const getLastMessagePreview = (msg) => {
  if (!msg) return '';
  if (msg.content && msg.content.trim()) return msg.content;
  const attachments = msg.attachments || [];
  if (attachments.length === 1) {
    return attachments[0].fileType === 'image'
      ? `📷 ${attachments[0].fileName || 'Image'}`
      : `📎 ${attachments[0].fileName || 'Document'}`;
  }
  if (attachments.length > 1) {
    return `📎 ${attachments.length} attachments`;
  }
  return '';
};

const roleBadgeStyle = (role) => {
  const r = (role || 'student').toLowerCase();
  if (r === 'admin') {
    return { background: 'rgba(239,68,68,0.1)', color: '#dc2626' };
  }
  if (r === 'instructor') {
    return { background: 'rgba(59,130,246,0.1)', color: '#2563eb' };
  }
  return { background: 'rgba(46,125,50,0.1)', color: '#2e7d32' };
};

const initials = (name) =>
  name?.split(' ').map((n) => n[0]).join('').toUpperCase().slice(0, 2) || '?';

const Chat = () => {
  const { user } = useAuth();
  const currentUserId = getId(user);

  const [conversations, setConversations] = useState([]);
  const [searchResults, setSearchResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [selectedUser, setSelectedUser] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [msgInput, setMsgInput] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [sending, setSending] = useState(false);
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [typingUserIds, setTypingUserIds] = useState(new Set());
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 768);

  const socketRef = useRef(null);
  const selectedUserRef = useRef(null);
  const msgEndRef = useRef(null);
  const fileInputRef = useRef(null);
  const typingTimeoutRef = useRef(null);

  selectedUserRef.current = selectedUser;

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth <= 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const appendUniqueMessage = useCallback((msg) => {
    const msgId = getId(msg);
    setMessages((prev) => {
      if (msgId && prev.some((m) => getId(m) === msgId)) {
        return prev;
      }
      return [...prev, msg];
    });
  }, []);

  const loadConversations = useCallback(async () => {
    try {
      const data = await fetchConversations();
      setConversations(Array.isArray(data) ? data : []);
    } catch {
      // ignore transient errors
    }
  }, []);

  // Initialize Socket.io connection once per authenticated user
  useEffect(() => {
    if (!currentUserId) return;

    const socket = io(SOCKET_URL);
    socketRef.current = socket;

    socket.emit('join', currentUserId);

    socket.on('onlineUsers', (ids) => {
      setOnlineUsers(Array.isArray(ids) ? ids.map(String) : []);
    });

    socket.on('newMessage', (msg) => {
      const activeOther = selectedUserRef.current;
      const activeOtherId = getId(activeOther);
      const senderId = getId(msg.sender);

      if (activeOtherId && senderId === activeOtherId) {
        appendUniqueMessage(msg);
        // Mark incoming message as read immediately since the 2-member chat is open
        socket.emit('markAsRead', {
          readerId: currentUserId,
          senderId: activeOtherId,
        });
      }
      loadConversations();
    });

    socket.on('messageSent', (msg) => {
      const activeOther = selectedUserRef.current;
      if (activeOther) {
        const activeConvId = getConvId(currentUserId, getId(activeOther));
        if (msg.conversationId === activeConvId) {
          appendUniqueMessage(msg);
        }
      }
      loadConversations();
    });

    socket.on('messagesRead', ({ conversationId }) => {
      const activeOther = selectedUserRef.current;
      if (activeOther && conversationId === getConvId(currentUserId, getId(activeOther))) {
        setMessages((prev) =>
          prev.map((m) =>
            getId(m.sender) === currentUserId ? { ...m, isRead: true } : m
          )
        );
      }
      loadConversations();
    });

    socket.on('userTyping', ({ userId }) => {
      setTypingUserIds((prev) => new Set(prev).add(String(userId)));
    });

    socket.on('userStopTyping', ({ userId }) => {
      setTypingUserIds((prev) => {
        const next = new Set(prev);
        next.delete(String(userId));
        return next;
      });
    });

    socket.on('error', (errorMsg) => {
      toast.error(errorMsg || 'Failed to send message');
    });

    loadConversations();

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [currentUserId, appendUniqueMessage, loadConversations]);

  // Debounced database search for any member (student, instructor, admin)
  useEffect(() => {
    const query = userSearch.trim();
    if (!query) {
      setSearchResults([]);
      setIsSearching(false);
      return;
    }

    let cancelled = false;
    setIsSearching(true);
    const timer = setTimeout(async () => {
      try {
        const data = await fetchUsers(query);
        if (!cancelled) {
          setSearchResults(Array.isArray(data) ? data : []);
        }
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setIsSearching(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [userSearch]);

  useEffect(() => {
    msgEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, typingUserIds]);

  const selectUser = async (targetUser) => {
    const targetId = getId(targetUser);
    if (!targetId) return;

    setSelectedUser(targetUser);
    setSelectedFiles([]);
    setLoadingMessages(true);

    try {
      const data = await fetchMessages(targetId);
      setMessages(Array.isArray(data) ? data : []);
      // Ensure unread count clears on server & sidebar
      await markConversationRead(targetId).catch(() => {});
      loadConversations();
    } catch {
      toast.error('Failed to load conversation');
      setMessages([]);
    } finally {
      setLoadingMessages(false);
    }
  };

  const handleInputChange = (e) => {
    setMsgInput(e.target.value);
    const socket = socketRef.current;
    const receiverId = getId(selectedUser);
    if (!socket || !receiverId) return;

    socket.emit('typing', { senderId: currentUserId, receiverId });

    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      socket.emit('stopTyping', { senderId: currentUserId, receiverId });
    }, 1200);
  };

  const handleFileSelect = (e) => {
    const incoming = Array.from(e.target.files || []);
    if (!incoming.length) return;

    setSelectedFiles((prev) => {
      const combined = [...prev, ...incoming];
      if (combined.length > MAX_FILES) {
        toast.error(`You can attach up to ${MAX_FILES} files per message`);
        return combined.slice(0, MAX_FILES);
      }
      return combined;
    });

    // Reset input so re-selecting same file works
    e.target.value = '';
  };

  const removeSelectedFile = (index) => {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const sendMessage = async (e) => {
    e.preventDefault();
    if (!selectedUser || sending) return;

    const receiverId = getId(selectedUser);
    const content = msgInput.trim();
    const hasFiles = selectedFiles.length > 0;

    if (!content && !hasFiles) return;

    if (socketRef.current) {
      socketRef.current.emit('stopTyping', { senderId: currentUserId, receiverId });
    }
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);

    if (hasFiles) {
      setSending(true);
      try {
        const saved = await sendMessageWithFiles({
          receiverId,
          content,
          files: selectedFiles,
        });
        appendUniqueMessage(saved);
        setMsgInput('');
        setSelectedFiles([]);
        loadConversations();
      } catch (err) {
        toast.error(err.response?.data?.message || 'Failed to send document');
      } finally {
        setSending(false);
      }
    } else {
      setMsgInput('');
      const convId = getConvId(currentUserId, receiverId);
      socketRef.current?.emit('sendMessage', {
        senderId: currentUserId,
        receiverId,
        content,
        conversationId: convId,
      });
    }
  };

  const isUserOnline = (u) => onlineUsers.includes(getId(u));
  const selectedUserId = getId(selectedUser);
  const isSelectedTyping = selectedUserId && typingUserIds.has(selectedUserId);

  const displayList =
    userSearch.trim() === ''
      ? conversations.map((c) => c.otherUser).filter(Boolean)
      : searchResults;

  const showListPane = !isMobile || !selectedUser;
  const showChatPane = !isMobile || Boolean(selectedUser);

  return (
    <div className="page-layout">
      <Sidebar />
      <main
        className="main-content"
        style={{
          padding: 0,
          display: 'flex',
          flexDirection: 'column',
          height: '100vh',
          overflow: 'hidden',
        }}
      >
        {/* Top Bar */}
        <div
          style={{
            padding: '16px 28px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-card)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <h1 style={{ fontSize: 19, fontWeight: 700, margin: 0 }}>Messaging</h1>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '2px 0 0' }}>
              Direct 1-on-1 chat & document sharing with any member
            </p>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: '#22c55e',
                display: 'inline-block',
              }}
            />
            {onlineUsers.length} online
          </div>
        </div>

        {/* Main Split View */}
        <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
          {/* Left Panel: Search & 1-on-1 Conversations */}
          {showListPane && (
            <div
              style={{
                width: isMobile ? '100%' : 300,
                borderRight: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                flexShrink: 0,
                background: 'var(--bg-card)',
              }}
            >
              <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)' }}>
                <div className="search-bar" style={{ position: 'relative' }}>
                  <Search size={14} />
                  <input
                    placeholder="Search any member by name or email..."
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    style={{ fontSize: 13, paddingRight: userSearch ? 26 : 8 }}
                  />
                  {userSearch && (
                    <button
                      type="button"
                      onClick={() => setUserSearch('')}
                      style={{
                        position: 'absolute',
                        right: 8,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        border: 'none',
                        background: 'transparent',
                        cursor: 'pointer',
                        color: 'var(--text-muted)',
                        padding: 2,
                      }}
                      aria-label="Clear search"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
                {userSearch.trim() !== '' && (
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>
                    {isSearching
                      ? 'Searching database...'
                      : `${searchResults.length} member${searchResults.length === 1 ? '' : 's'} found`}
                  </div>
                )}
              </div>

              <div style={{ overflowY: 'auto', flex: 1 }}>
                {displayList.length === 0 ? (
                  <div
                    style={{
                      padding: '28px 18px',
                      textAlign: 'center',
                      color: 'var(--text-muted)',
                      fontSize: 12.5,
                      lineHeight: 1.5,
                    }}
                  >
                    {userSearch.trim() === ''
                      ? 'No active chats yet. Search any member by name or email above to start a 1-on-1 conversation.'
                      : isSearching
                        ? 'Searching...'
                        : 'No matching members found.'}
                  </div>
                ) : (
                  displayList.map((u) => {
                    const uid = getId(u);
                    const conv = conversations.find(
                      (c) => c.conversationId === getConvId(currentUserId, uid)
                    );
                    const isSel = selectedUserId === uid;
                    const online = isUserOnline(u);
                    const typing = typingUserIds.has(uid);

                    return (
                      <div
                        key={uid}
                        onClick={() => selectUser(u)}
                        style={{
                          padding: '12px 16px',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 11,
                          background: isSel ? 'rgba(46,125,50,0.08)' : 'transparent',
                          borderLeft: isSel ? '3px solid var(--primary)' : '3px solid transparent',
                          borderBottom: '1px solid rgba(148,163,184,0.1)',
                          transition: 'all 0.15s',
                        }}
                      >
                        <div style={{ position: 'relative', flexShrink: 0 }}>
                          <div
                            className="avatar"
                            style={{
                              width: 38,
                              height: 38,
                              fontSize: 13,
                              background: 'var(--primary)',
                            }}
                          >
                            {initials(u.name)}
                          </div>
                          <span
                            style={{
                              position: 'absolute',
                              bottom: 0,
                              right: 0,
                              width: 10,
                              height: 10,
                              borderRadius: '50%',
                              background: online ? '#22c55e' : '#94a3b8',
                              border: '2px solid white',
                            }}
                          />
                        </div>

                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 6,
                            }}
                          >
                            <div
                              style={{
                                fontWeight: 600,
                                fontSize: 13.5,
                                color: 'var(--text)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {u.name}
                            </div>
                            {conv?.lastMessage?.createdAt && (
                              <span style={{ fontSize: 10, color: 'var(--text-faint)', flexShrink: 0 }}>
                                {formatTime(conv.lastMessage.createdAt)}
                              </span>
                            )}
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
                            <span
                              style={{
                                ...roleBadgeStyle(u.role),
                                fontSize: 9.5,
                                fontWeight: 600,
                                padding: '1px 6px',
                                borderRadius: 99,
                                textTransform: 'capitalize',
                                flexShrink: 0,
                              }}
                            >
                              {u.role || 'student'}
                            </span>
                            {userSearch.trim() !== '' && u.email && (
                              <span
                                style={{
                                  fontSize: 11,
                                  color: 'var(--text-muted)',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {u.email}
                              </span>
                            )}
                          </div>

                          {typing ? (
                            <div style={{ fontSize: 11, color: 'var(--primary)', fontStyle: 'italic', marginTop: 3 }}>
                              typing...
                            </div>
                          ) : conv?.lastMessage ? (
                            <div
                              style={{
                                fontSize: 11.5,
                                color: conv.unread > 0 ? 'var(--text)' : 'var(--text-faint)',
                                fontWeight: conv.unread > 0 ? 600 : 400,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                marginTop: 3,
                              }}
                            >
                              {getLastMessagePreview(conv.lastMessage)}
                            </div>
                          ) : null}
                        </div>

                        {conv?.unread > 0 && (
                          <span
                            style={{
                              background: 'var(--primary)',
                              color: 'white',
                              borderRadius: '50%',
                              minWidth: 19,
                              height: 19,
                              fontSize: 10,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              fontWeight: 700,
                              padding: '0 4px',
                            }}
                          >
                            {conv.unread}
                          </span>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* Right Panel: Active 2-Member Chat */}
          {showChatPane &&
            (selectedUser ? (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                {/* Chat Header */}
                <div
                  style={{
                    padding: '14px 20px',
                    borderBottom: '1px solid var(--border)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    background: 'var(--bg-card)',
                  }}
                >
                  {isMobile && (
                    <button
                      type="button"
                      onClick={() => setSelectedUser(null)}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        cursor: 'pointer',
                        color: 'var(--text)',
                        display: 'flex',
                        padding: 4,
                      }}
                      aria-label="Back to conversations"
                    >
                      <ArrowLeft size={18} />
                    </button>
                  )}

                  <div style={{ position: 'relative', flexShrink: 0 }}>
                    <div
                      className="avatar"
                      style={{ width: 38, height: 38, fontSize: 13, background: 'var(--primary)' }}
                    >
                      {initials(selectedUser.name)}
                    </div>
                    <span
                      style={{
                        position: 'absolute',
                        bottom: 0,
                        right: 0,
                        width: 10,
                        height: 10,
                        borderRadius: '50%',
                        background: isUserOnline(selectedUser) ? '#22c55e' : '#94a3b8',
                        border: '2px solid white',
                      }}
                    />
                  </div>

                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontWeight: 700, fontSize: 14.5 }}>{selectedUser.name}</span>
                      <span
                        style={{
                          ...roleBadgeStyle(selectedUser.role),
                          fontSize: 10,
                          fontWeight: 600,
                          padding: '1px 7px',
                          borderRadius: 99,
                          textTransform: 'capitalize',
                        }}
                      >
                        {selectedUser.role || 'student'}
                      </span>
                    </div>
                    <div style={{ fontSize: 11.5, color: isSelectedTyping ? 'var(--primary)' : 'var(--text-muted)' }}>
                      {isSelectedTyping
                        ? 'typing...'
                        : isUserOnline(selectedUser)
                          ? `Online${selectedUser.email ? ` • ${selectedUser.email}` : ''}`
                          : `Offline${selectedUser.email ? ` • ${selectedUser.email}` : ''}`}
                    </div>
                  </div>
                </div>

                {/* Message History */}
                <div
                  style={{
                    flex: 1,
                    overflowY: 'auto',
                    padding: '20px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  {loadingMessages ? (
                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--text-muted)',
                        gap: 8,
                        fontSize: 13,
                      }}
                    >
                      <Loader2 size={16} className="spin" /> Loading messages...
                    </div>
                  ) : messages.length === 0 ? (
                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--text-muted)',
                        textAlign: 'center',
                        fontSize: 13,
                      }}
                    >
                      <MessageSquare size={40} style={{ opacity: 0.25, marginBottom: 10 }} />
                      <div>No messages yet with <strong>{selectedUser.name}</strong>.</div>
                      <div style={{ fontSize: 12, marginTop: 4 }}>
                        Send a text message or attach a document to start chatting.
                      </div>
                    </div>
                  ) : (
                    messages.map((msg, i) => {
                      const isMe = getId(msg.sender) === currentUserId;
                      const prevDate = i > 0 ? formatDateLabel(messages[i - 1].createdAt) : null;
                      const currDate = formatDateLabel(msg.createdAt);
                      const showDateDivider = currDate && currDate !== prevDate;
                      const attachments = msg.attachments || [];

                      return (
                        <React.Fragment key={getId(msg) || i}>
                          {showDateDivider && (
                            <div
                              style={{
                                textAlign: 'center',
                                margin: '8px 0',
                              }}
                            >
                              <span
                                style={{
                                  fontSize: 10.5,
                                  color: 'var(--text-muted)',
                                  background: 'var(--bg-card)',
                                  border: '1px solid var(--border)',
                                  padding: '3px 10px',
                                  borderRadius: 99,
                                }}
                              >
                                {currDate}
                              </span>
                            </div>
                          )}

                          <div
                            style={{
                              display: 'flex',
                              justifyContent: isMe ? 'flex-end' : 'flex-start',
                            }}
                          >
                            <div
                              style={{
                                background: isMe ? 'var(--primary)' : 'var(--bg-card)',
                                border: isMe ? 'none' : '1px solid var(--border)',
                                borderRadius: isMe
                                  ? '16px 4px 16px 16px'
                                  : '4px 16px 16px 16px',
                                padding: '10px 14px',
                                maxWidth: isMobile ? '85%' : '66%',
                                fontSize: 13.5,
                                color: isMe ? 'white' : 'var(--text)',
                                boxShadow: isMe ? 'none' : 'var(--shadow)',
                                wordBreak: 'break-word',
                              }}
                            >
                              {/* Attachments */}
                              {attachments.length > 0 && (
                                <div
                                  style={{
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 8,
                                    marginBottom: msg.content ? 8 : 0,
                                  }}
                                >
                                  {attachments.map((att, attIdx) => {
                                    const isImage = att.fileType === 'image';
                                    return isImage ? (
                                      <div key={attIdx} style={{ borderRadius: 10, overflow: 'hidden' }}>
                                        <a href={att.url} target="_blank" rel="noreferrer">
                                          <img
                                            src={att.url}
                                            alt={att.fileName}
                                            style={{
                                              maxWidth: '100%',
                                              maxHeight: 240,
                                              borderRadius: 8,
                                              display: 'block',
                                              objectFit: 'cover',
                                            }}
                                          />
                                        </a>
                                        <div
                                          style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            gap: 8,
                                            marginTop: 4,
                                            fontSize: 11,
                                            color: isMe ? 'rgba(255,255,255,0.85)' : 'var(--text-muted)',
                                          }}
                                        >
                                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                            {att.fileName}
                                          </span>
                                          <a
                                            href={att.url}
                                            download={att.fileName}
                                            target="_blank"
                                            rel="noreferrer"
                                            style={{ color: 'inherit', display: 'flex', flexShrink: 0 }}
                                            title="Download"
                                          >
                                            <Download size={13} />
                                          </a>
                                        </div>
                                      </div>
                                    ) : (
                                      <div
                                        key={attIdx}
                                        style={{
                                          display: 'flex',
                                          alignItems: 'center',
                                          gap: 10,
                                          padding: '8px 10px',
                                          borderRadius: 10,
                                          background: isMe
                                            ? 'rgba(255,255,255,0.16)'
                                            : 'rgba(46,125,50,0.06)',
                                          border: isMe
                                            ? '1px solid rgba(255,255,255,0.2)'
                                            : '1px solid var(--border)',
                                        }}
                                      >
                                        <FileText
                                          size={20}
                                          style={{ flexShrink: 0, color: isMe ? 'white' : 'var(--primary)' }}
                                        />
                                        <div style={{ flex: 1, minWidth: 0 }}>
                                          <div
                                            style={{
                                              fontSize: 12.5,
                                              fontWeight: 600,
                                              overflow: 'hidden',
                                              textOverflow: 'ellipsis',
                                              whiteSpace: 'nowrap',
                                            }}
                                          >
                                            {att.fileName}
                                          </div>
                                          <div
                                            style={{
                                              fontSize: 10.5,
                                              color: isMe ? 'rgba(255,255,255,0.75)' : 'var(--text-muted)',
                                            }}
                                          >
                                            {formatBytes(att.fileSize)}
                                          </div>
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                          <a
                                            href={att.url}
                                            target="_blank"
                                            rel="noreferrer"
                                            style={{ color: isMe ? 'white' : 'var(--primary)', display: 'flex' }}
                                            title="Open document"
                                          >
                                            <ExternalLink size={14} />
                                          </a>
                                          <a
                                            href={att.url}
                                            download={att.fileName}
                                            target="_blank"
                                            rel="noreferrer"
                                            style={{ color: isMe ? 'white' : 'var(--primary)', display: 'flex' }}
                                            title="Download document"
                                          >
                                            <Download size={14} />
                                          </a>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}

                              {/* Text content */}
                              {msg.content && (
                                <div style={{ whiteSpace: 'pre-wrap' }}>{msg.content}</div>
                              )}

                              {/* Timestamp & Read Receipt */}
                              <div
                                style={{
                                  fontSize: 10,
                                  color: isMe ? 'rgba(255,255,255,0.7)' : 'var(--text-faint)',
                                  marginTop: 4,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'flex-end',
                                  gap: 4,
                                }}
                              >
                                <span>{formatTime(msg.createdAt)}</span>
                                {isMe &&
                                  (msg.isRead ? (
                                    <CheckCheck size={13} style={{ color: '#bbf7d0' }} />
                                  ) : (
                                    <Check size={13} />
                                  ))}
                              </div>
                            </div>
                          </div>
                        </React.Fragment>
                      );
                    })
                  )}
                  <div ref={msgEndRef} />
                </div>

                {/* Composer */}
                <div
                  style={{
                    padding: '12px 18px',
                    borderTop: '1px solid var(--border)',
                    background: 'var(--bg-card)',
                  }}
                >
                  {/* Selected File Chips */}
                  {selectedFiles.length > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 8,
                        marginBottom: 10,
                      }}
                    >
                      {selectedFiles.map((file, idx) => {
                        const isImg = file.type?.startsWith('image/');
                        return (
                          <div
                            key={`${file.name}-${idx}`}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '5px 10px',
                              borderRadius: 8,
                              background: 'rgba(46,125,50,0.08)',
                              border: '1px solid rgba(46,125,50,0.2)',
                              fontSize: 12,
                              maxWidth: 240,
                            }}
                          >
                            {isImg ? (
                              <ImageIcon size={13} style={{ color: 'var(--primary)', flexShrink: 0 }} />
                            ) : (
                              <FileText size={13} style={{ color: 'var(--primary)', flexShrink: 0 }} />
                            )}
                            <span
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {file.name}
                            </span>
                            <span style={{ fontSize: 10.5, color: 'var(--text-muted)', flexShrink: 0 }}>
                              ({formatBytes(file.size)})
                            </span>
                            <button
                              type="button"
                              onClick={() => removeSelectedFile(idx)}
                              style={{
                                border: 'none',
                                background: 'transparent',
                                cursor: 'pointer',
                                color: 'var(--text-muted)',
                                display: 'flex',
                                padding: 0,
                                marginLeft: 2,
                              }}
                              aria-label={`Remove ${file.name}`}
                            >
                              <X size={13} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <form
                    onSubmit={sendMessage}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      background: 'var(--bg-card2)',
                      padding: '6px',
                      borderRadius: 12,
                      border: '1px solid var(--border)',
                    }}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept={ALLOWED_ACCEPT}
                      onChange={handleFileSelect}
                      style={{ display: 'none' }}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="btn"
                      title="Attach documents or images"
                      style={{
                        borderRadius: 9,
                        padding: '8px 10px',
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--text-muted)',
                        display: 'flex',
                        alignItems: 'center',
                      }}
                    >
                      <Paperclip size={17} />
                    </button>

                    <input
                      value={msgInput}
                      onChange={handleInputChange}
                      placeholder={`Message ${selectedUser.name}...`}
                      style={{
                        flex: 1,
                        background: 'none',
                        border: 'none',
                        boxShadow: 'none',
                        padding: '8px 6px',
                        fontSize: 13.5,
                      }}
                    />

                    <button
                      type="submit"
                      className="btn btn-primary"
                      style={{ borderRadius: 9, padding: '8px 14px', display: 'flex', alignItems: 'center', gap: 6 }}
                      disabled={sending || (!msgInput.trim() && selectedFiles.length === 0)}
                    >
                      {sending ? <Loader2 size={15} className="spin" /> : <Send size={15} />}
                    </button>
                  </form>
                </div>
              </div>
            ) : (
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexDirection: 'column',
                  color: 'var(--text-muted)',
                  padding: 24,
                  textAlign: 'center',
                }}
              >
                <MessageSquare size={52} style={{ opacity: 0.2, marginBottom: 14 }} />
                <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)' }}>
                  Start a 1-on-1 conversation
                </div>
                <p style={{ fontSize: 13, marginTop: 6, maxWidth: 320 }}>
                  Search any member in the database by name or email to exchange real-time text messages and documents.
                </p>
              </div>
            ))}
        </div>
      </main>
    </div>
  );
};

export default Chat;
