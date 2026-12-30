const OpenAI = require('openai');
const Course = require('../models/Course');

// Get Hugging Face token from process.env (supports finegrained, HF_TOKEN, HUGGINGFACE_API_KEY)
const getHfToken = () => {
  const raw = process.env.finegrained || 
              process.env.HF_TOKEN || 
              process.env.HUGGINGFACE_API_KEY || 
              process.env.HUGGING_FACE_API_KEY || '';
  return raw.replace(/^["']|["']$/g, '').trim();
};

let openai;
try {
  if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY !== 'your_openai_api_key_here' && !process.env.OPENAI_API_KEY.startsWith('sk-your')) {
    openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
} catch (err) {
  console.error('Failed to initialize OpenAI client:', err.message);
}

// AI Chat - tutoring assistant using Open Source Hugging Face Models
const aiChat = async (req, res) => {
  try {
    const { messages, context } = req.body;

    // Fetch published platform courses to provide accurate context
    let availableCoursesText = '';
    try {
      const courses = await Course.find({}).select('title description category level price').lean();
      if (courses && courses.length > 0) {
        availableCoursesText = 'Available Courses on Student Library LMS:\n' + 
          courses.map(c => `- ${c.title} (${c.category || 'General'}, Level: ${c.level || 'All'}${c.description ? `: ${c.description}` : ''})`).join('\n');
      } else {
        availableCoursesText = 'Available Courses: Web Development, React Basics, JavaScript Fundamentals, MongoDB & Node.js, Data Structures & Algorithms, Python Programming.';
      }
    } catch (dbErr) {
      availableCoursesText = 'Available Courses: Web Development, React Basics, JavaScript Fundamentals, MongoDB & Node.js, Data Structures & Algorithms, Python Programming.';
    }

    const systemPrompt = `You are an expert LMS learning assistant and AI tutor for Student Library. 
Help students understand course materials, answer questions, explain concepts clearly, and guide them through their learning journey.

${availableCoursesText}

${context ? `Current Context: The student is studying ${context}.` : ''}
Be encouraging, clear, friendly, and provide practical examples when helpful. Break down complex topics into easy-to-understand parts.`;

    const hfToken = getHfToken();
    // 1. Try Hugging Face Open-Source Model API
    if (hfToken) {
      // First try a simple inference endpoint model (configurable) which is easier to access
      const hfInferenceModel = process.env.HF_MODEL || process.env.HF_TEST_MODEL || 'google/flan-t5-small';
      try {
        const prompt = `${systemPrompt}\n\nUser: ${userMessage}`;
        const infRes = await fetch(`https://api-inference.huggingface.co/models/${hfInferenceModel}`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${hfToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ inputs: prompt, options: { wait_for_model: true } })
        });
        if (infRes.ok) {
          const infData = await infRes.json();
          let text = '';
          if (typeof infData === 'string') text = infData;
          else if (infData?.generated_text) text = infData.generated_text;
          else if (Array.isArray(infData) && infData[0]?.generated_text) text = infData[0].generated_text;
          else if (Array.isArray(infData) && typeof infData[0] === 'string') text = infData[0];
          else text = JSON.stringify(infData);

          return res.json({ reply: text, modelUsed: hfInferenceModel, endpoint: 'inference' });
        } else {
          const errText = await infRes.text();
          console.warn(`HuggingFace inference ${hfInferenceModel} failed (${infRes.status}):`, errText.slice(0, 200));
        }
      } catch (infErr) {
        console.error('HuggingFace inference error:', infErr.message);
      }

      // If inference endpoint doesn't work, fall back to the router chat completion flow
      const modelsToTry = [
        'Qwen/Qwen2.5-Coder-32B-Instruct',
        'Qwen/Qwen2.5-72B-Instruct'
      ];

      const fullMessages = [
        { role: 'system', content: systemPrompt },
        ...(messages || [])
      ];

      for (const model of modelsToTry) {
        try {
          const hfRes = await fetch('https://router.huggingface.co/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${hfToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              model: model,
              messages: fullMessages,
              max_tokens: 1000,
              temperature: 0.7
            })
          });

          if (hfRes.ok) {
            const data = await hfRes.json();
            const reply = data.choices?.[0]?.message?.content;
            if (reply) {
              return res.json({ reply, modelUsed: model });
            }
          } else {
            const errText = await hfRes.text();
            console.warn(`HuggingFace model ${model} failed (${hfRes.status}):`, errText.slice(0, 200));
          }
        } catch (modelErr) {
          console.error(`Error calling HuggingFace model ${model}:`, modelErr.message);
        }
      }
    }

    // 2. Fallback to OpenAI if configured
    if (openai) {
      const response = await openai.chat.completions.create({
        model: 'gpt-3.5-turbo',
        messages: [
          { role: 'system', content: systemPrompt },
          ...(messages || []),
        ],
        max_tokens: 1000,
        temperature: 0.7,
      });

      return res.json({ reply: response.choices[0].message.content, modelUsed: 'gpt-3.5-turbo' });
    }

    // 3. Demo reply when no API keys are available or working
    const userMessage = messages?.[messages.length - 1]?.content || '';
    let reply = `👋 Hi! I'm your AI tutor. (Running in Demo Mode: please configure a valid \`finegrained\` or \`HF_TOKEN\` in your \`backend/.env\` file to enable live AI responses).\n\nHere is a demo response to your query: "${userMessage}".`;
    
    const lowerMsg = userMessage.toLowerCase();
    // If user asks about available courses, return the fetched course list in demo mode
    if (lowerMsg.includes('available') && lowerMsg.includes('course')) {
      reply = `${availableCoursesText}\n\n(Configure a valid \`finegrained\` or \`HF_TOKEN\` in your \`backend/.env\` file to enable live AI responses.)`;
    } else if (lowerMsg.includes('hello') || lowerMsg.includes('hi')) {
      reply = `👋 Hello! I am your AI Study Tutor. How can I help you with your learning goals today?`;
    } else if (lowerMsg.includes('react') || lowerMsg.includes('javascript') || lowerMsg.includes('web')) {
      reply = `💻 Web development is exciting! React is a popular component-based frontend library. You can build interactive user interfaces by managing component state and props. What concepts would you like to explore?`;
    } else if (lowerMsg.includes('database') || lowerMsg.includes('mongodb')) {
      reply = `🗄️ Databases store and manage your application's data. MongoDB is a NoSQL document database, storing data in JSON-like BSON documents. It's highly scalable and flexible!`;
    }
    
    return res.json({ reply, modelUsed: 'demo' });
  } catch (err) {
    if (err.code === 'invalid_api_key' || err.status === 401) {
      return res.status(400).json({ message: 'Invalid API key. Please check your backend/.env configuration.' });
    }
    res.status(500).json({ message: err.message });
  }
};

module.exports = { aiChat };


