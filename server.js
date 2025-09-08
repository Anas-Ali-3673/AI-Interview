require('dotenv').config();
const express = require('express');
const fetch = require('node-fetch');
const cors = require('cors');
const bodyParser = require('body-parser');
const { WebSocketServer } = require('ws');

const app = express();
app.use(cors());
app.use(bodyParser.json());

const DAILY_API_KEY = process.env.DAILY_API_KEY || '';
const GEMINI_API_URL = process.env.GEMINI_API_URL || '';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const HEYGEN_API_KEY = process.env.HEYGEN_API_KEY || '';

let wssClients = [];

// Interview state management
const interviewSessions = new Map(); // sessionId -> interview state

const GREETING_MESSAGE = "Hello! Welcome to your React interview. I'm excited to discuss your React knowledge with you today. Let's start with our first question:";

const COMPLETION_MESSAGE = "Congratulations! You have successfully completed the React interview. Thank you for your time and thoughtful answers. We'll be in touch soon with the next steps. Have a great day!";

// React interview topics to ensure comprehensive coverage
const REACT_TOPICS = [
  "React fundamentals and basic concepts",
  "Components (functional vs class components)",
  "React Hooks (useState, useEffect, custom hooks)",
  "State management and props",
  "React performance optimization and best practices"
];

app.post('/create-room', async (req, res) => {
  if (!DAILY_API_KEY) {
    console.error('Missing DAILY_API_KEY in environment variables');
    return res.status(400).json({ error: 'Missing DAILY_API_KEY in env' });
  }

  // Generate unique room name with timestamp
  const timestamp = Date.now();
  const randomId = Math.random().toString(36).substring(2, 8);
  const uniqueRoomName = `ai-interview-${timestamp}-${randomId}`;

  const roomConfig = {
    name: uniqueRoomName,
    privacy: 'public',
    properties: {
      max_participants: 10,
      enable_chat: true,
      enable_screenshare: false,
      enable_knocking: false,
      enable_prejoin_ui: false,
      start_video_off: false,
      start_audio_off: false,
      owner_only_broadcast: false,
      enable_recording: false,
      eject_at_room_exp: false
    }
  };

  try {
    console.log('Creating room with config:', roomConfig);
    const resp = await fetch('https://api.daily.co/v1/rooms', {
      method: 'POST',
      headers: { Authorization: `Bearer ${DAILY_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(roomConfig)
    });
    const data = await resp.json();
    console.log('Daily.co response:', data);

    if (!resp.ok) {
      console.error('Daily.co API error:', data);
      return res.status(resp.status).json({ error: data.error || 'Failed to create room' });
    }

    res.json(data);
  } catch (err) {
    console.error('Room creation error:', err);
    res.status(500).json({ error: 'failed to create room' });
  }
});

// Generate meeting token for secure room access
app.post('/meeting-token', async (req, res) => {
  if (!DAILY_API_KEY) {
    return res.status(400).json({ error: 'Missing DAILY_API_KEY in env' });
  }

  const { room_name, user_name } = req.body;
  if (!room_name) {
    return res.status(400).json({ error: 'room_name is required' });
  }

  try {
    const tokenConfig = {
      properties: {
        room_name: room_name,
        user_name: user_name || 'Guest',
        is_owner: true,
        exp: Math.floor(Date.now() / 1000) + (60 * 60) // 1 hour expiry
      }
    };

    console.log('Creating meeting token for room:', room_name);
    const resp = await fetch('https://api.daily.co/v1/meeting-tokens', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${DAILY_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(tokenConfig)
    });

    const data = await resp.json();
    console.log('Meeting token response:', data);

    if (!resp.ok) {
      console.error('Meeting token error:', data);
      return res.status(resp.status).json({ error: data.error || 'Failed to create meeting token' });
    }

    res.json(data);
  } catch (err) {
    console.error('Meeting token creation error:', err);
    res.status(500).json({ error: 'Failed to create meeting token' });
  }
});

// Get HeyGen streaming token
app.get('/heygen-token', async (req, res) => {
  if (!HEYGEN_API_KEY) {
    return res.status(400).json({ error: 'Missing HEYGEN_API_KEY in env' });
  }

  try {
    console.log('Creating HeyGen streaming token...');
    const resp = await fetch('https://api.heygen.com/v1/streaming.create_token', {
      method: 'POST',
      headers: {
        'x-api-key': HEYGEN_API_KEY,
        'Content-Type': 'application/json'
      }
    });

    const data = await resp.json();
    console.log('HeyGen token response status:', resp.status);
    console.log('HeyGen token response:', data);

    if (!resp.ok) {
      console.error('HeyGen token error - Status:', resp.status);
      console.error('HeyGen token error - Data:', data);
      return res.status(resp.status).json({ error: data.error || data.message || 'Failed to create HeyGen token' });
    }

    res.json(data);
  } catch (err) {
    console.error('HeyGen token creation error:', err);
    res.status(500).json({ error: 'Failed to create HeyGen token' });
  }
});

// Generate dynamic React question based on interview context
async function generateReactQuestion(questionNumber, previousAnswer = '', conversationHistory = []) {
  const topicIndex = questionNumber - 1;
  const topic = REACT_TOPICS[topicIndex] || "React general concepts";

  let prompt;

  if (questionNumber === 1) {
    // First question - always start with React fundamentals
    prompt = `You are conducting a React technical interview. Ask the first question about React fundamentals and basic concepts. The question should be clear, professional, and assess the candidate's understanding of what React is and its core benefits. Keep it concise and focused. Do not include any greeting or introduction, just ask the question directly.`;
  } else {
    // Subsequent questions based on previous answer and topic
    prompt = `You are conducting a React technical interview. This is question ${questionNumber} of 5.

Previous conversation:
${conversationHistory.map((item, index) => `Q${index + 1}: ${item.question}\nA${index + 1}: ${item.answer}`).join('\n\n')}

Current candidate's answer: "${previousAnswer}"

Based on their previous answer, ask a follow-up question about "${topic}". The question should:
1. Be directly related to React development
2. Build upon their previous response naturally
3. Assess their technical knowledge at an appropriate level
4. Be clear and professional
5. Be a single, focused question

Do not include any praise, commentary, or introduction. Just ask the question directly.`;
  }

  try {
    const question = await askGemini(prompt);
    return question;
  } catch (err) {
    console.error('Error generating question:', err);
    // Fallback questions for each topic
    const fallbackQuestions = [
      "What is React and what are its main advantages over vanilla JavaScript?",
      "Can you explain the difference between functional components and class components in React?",
      "What is the useState hook and how does it work? Can you provide an example?",
      "How do you manage state in React applications? What are the different approaches?",
      "What are some React performance optimization techniques you've used?"
    ];
    return fallbackQuestions[questionNumber - 1] || "Can you tell me about your experience with React?";
  }
}

// Start interview endpoint
app.post('/start-interview', async (req, res) => {
  const { sessionId } = req.body;
  if (!sessionId) {
    return res.status(400).json({ error: 'sessionId is required' });
  }

  try {
    // Initialize interview session
    interviewSessions.set(sessionId, {
      currentQuestionNumber: 0,
      isCompleted: false,
      startTime: new Date(),
      conversationHistory: []
    });

    // Generate first question
    const firstQuestion = await generateReactQuestion(1);
    const fullMessage = `${GREETING_MESSAGE} ${firstQuestion}`;

    console.log('Starting interview for session:', sessionId);
    console.log('First question:', fullMessage);

    broadcast({
      type: 'interview_question',
      question: fullMessage,
      questionNumber: 1,
      totalQuestions: 5,
      sessionId,
      from: 'backend'
    });

    res.json({
      message: 'Interview started',
      question: fullMessage,
      questionNumber: 1,
      totalQuestions: 5
    });
  } catch (err) {
    console.error('Error starting interview:', err);
    res.status(500).json({ error: 'Failed to start interview' });
  }
});

// Get interview status
app.get('/interview-status/:sessionId', (req, res) => {
  const { sessionId } = req.params;
  const session = interviewSessions.get(sessionId);

  if (!session) {
    return res.status(404).json({ error: 'Interview session not found' });
  }

  res.json({
    currentQuestionNumber: session.currentQuestionNumber,
    isCompleted: session.isCompleted,
    totalQuestions: 5
  });
});

app.post('/transcript', async (req, res) => {
  const { transcript, sessionId } = req.body;
  if (!transcript) return res.status(400).json({ error: 'transcript required' });
  if (!sessionId) return res.status(400).json({ error: 'sessionId required' });

  console.log('Received transcript for session:', sessionId, 'transcript:', transcript);

  const session = interviewSessions.get(sessionId);
  if (!session) {
    return res.status(404).json({ error: 'Interview session not found' });
  }

  if (session.isCompleted) {
    return res.status(400).json({ error: 'Interview already completed' });
  }

  try {
    // Store the current answer in conversation history
    if (session.currentQuestionNumber > 0) {
      // Add the previous Q&A to history (if not the first question)
      const lastQuestion = session.conversationHistory.length > 0 ?
        session.conversationHistory[session.conversationHistory.length - 1].question :
        "Initial question";

      session.conversationHistory.push({
        question: lastQuestion,
        answer: transcript,
        questionNumber: session.currentQuestionNumber
      });
    }

    // Move to next question
    session.currentQuestionNumber++;

    if (session.currentQuestionNumber > 5) {
      // Interview completed after 5 questions
      session.isCompleted = true;
      console.log('Interview completed for session:', sessionId);

      broadcast({
        type: 'interview_completed',
        message: COMPLETION_MESSAGE,
        sessionId,
        from: 'backend'
      });

      res.json({
        message: 'Interview completed',
        completionMessage: COMPLETION_MESSAGE,
        isCompleted: true
      });
    } else {
      // Generate next question based on previous answer and conversation history
      const nextQuestion = await generateReactQuestion(
        session.currentQuestionNumber,
        transcript,
        session.conversationHistory
      );

      console.log('Sending next question for session:', sessionId);
      console.log('Question number:', session.currentQuestionNumber, 'Question:', nextQuestion);

      // Store the current question for next iteration
      session.currentQuestion = nextQuestion;

      broadcast({
        type: 'interview_question',
        question: nextQuestion,
        questionNumber: session.currentQuestionNumber,
        totalQuestions: 5,
        sessionId,
        from: 'backend'
      });

      res.json({
        question: nextQuestion,
        questionNumber: session.currentQuestionNumber,
        totalQuestions: 5,
        isCompleted: false
      });
    }
  } catch (err) {
    console.error('Transcript processing error:', err);
    res.status(500).json({ error: 'Failed to process transcript' });
  }
});

async function askGemini(prompt) {
  if (!GEMINI_API_KEY || !GEMINI_API_URL) {
    console.log('Missing Gemini API configuration, using fallback question');
    return 'Can you describe a technical challenge you recently solved?';
  }

  try {
    // Correct format for Google Generative AI API
    const body = {
      contents: [{
        parts: [{
          text: prompt
        }]
      }],
      generationConfig: {
        maxOutputTokens: 128,
        temperature: 0.7
      }
    };

    const url = `${GEMINI_API_URL}?key=${GEMINI_API_KEY}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    const data = await resp.json();
    console.log('Gemini API response:', data);

    if (!resp.ok) {
      console.error('Gemini API error:', data);
      return 'What programming languages are you most comfortable with?';
    }

    // Extract response from Gemini API format
    if (data?.candidates?.[0]?.content?.parts?.[0]?.text) {
      return data.candidates[0].content.parts[0].text;
    }

    console.warn('Unexpected Gemini response format:', data);
    return 'Tell me about your experience with software development.';
  } catch (err) {
    console.error('Gemini API error:', err);
    return 'What interests you most about this role?';
  }
}

const server = app.listen(process.env.PORT || 4000, () => {
  console.log('Backend listening on', server.address().port);
});

const wss = new WebSocketServer({ server });
wss.on('connection', function connection(ws) {
  console.log('WebSocket client connected');
  wssClients.push(ws);
  ws.on('message', function incoming(message) {
    try {
      const msg = JSON.parse(message);
      if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
    } catch (err) {
      console.warn('Invalid ws message', err);
    }
  });
  ws.on('close', () => {
    wssClients = wssClients.filter(c => c !== ws);
  });
});

function broadcast(obj) {
  const str = JSON.stringify(obj);
  wssClients.forEach(ws => {
    if (ws.readyState === ws.OPEN) ws.send(str);
  });
}
