// Daisy test caller: a simulated lead on its own phone number.
// - Answers when Daisy calls the test number (Twilio webhook /twilio/answer).
// - Dials Daisy's inbound line on request (/admin/call-daisy).
// Every call is capped at CALL_LIMIT_SECONDS and transcribed for scoring.
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import twilio from 'twilio';
import { WebSocketServer, WebSocket } from 'ws';
import { personas, instructionsFor } from './personas.js';

const env = process.env;
const PORT = Number(env.PORT || 10000);
const PUBLIC_URL = (env.PUBLIC_URL || '').replace(/\/$/, '');
const ADMIN_TOKEN = env.ADMIN_TOKEN || '';
const OPENAI_API_KEY = env.OPENAI_API_KEY || '';
const MODEL = env.TEST_CALLER_MODEL || 'gpt-realtime-mini';
const VOICE = env.TEST_CALLER_VOICE || 'ash';
const TEST_NUMBER = env.TEST_CALLER_NUMBER || '+13213211569';
const DAISY_INBOUND = env.DAISY_INBOUND_NUMBER || '+18333028953';
const LIMIT = Number(env.CALL_LIMIT_SECONDS || 90);
const client = env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN ? twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN) : null;

const calls = new Map();          // callSid -> record
let nextAnswer = 0;
let queue = [];                   // persona ids to answer Daisy's next calls, in order               // rotates personas for calls Daisy places to us

const record = (callSid, persona, mode) => {
  const item = { callSid, mode, persona: persona.id, title: persona.title, startedAt: new Date().toISOString(),
    endedAt: null, seconds: null, endedBy: null, turns: [] };
  calls.set(callSid, item);
  return item;
};
const log = (event, data) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }));

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

function twilioSigned(req) {
  if (!env.TWILIO_AUTH_TOKEN || !PUBLIC_URL) return false;
  const url = PUBLIC_URL + req.originalUrl;
  return twilio.validateRequest(env.TWILIO_AUTH_TOKEN, req.get('X-Twilio-Signature') || '', url, req.body || {});
}
function admin(req, res, next) {
  const given = Buffer.from(req.get('x-admin-token') || '');
  const want = Buffer.from(ADMIN_TOKEN);
  if (!ADMIN_TOKEN || given.length !== want.length || !crypto.timingSafeEqual(given, want)) return res.status(401).json({ error: 'unauthorized' });
  next();
}
const pick = id => personas.find(p => p.id === id);
const streamTwiml = (mode, personaId) => {
  const vr = new twilio.twiml.VoiceResponse();
  const stream = vr.connect().stream({ url: `${PUBLIC_URL.replace(/^http/, 'ws')}/media` });
  stream.parameter({ name: 'mode', value: mode });
  stream.parameter({ name: 'persona', value: personaId });
  vr.hangup();
  return vr.toString();
};

app.get('/health', (_req, res) => res.json({ ok: true, model: MODEL, voice: VOICE, limitSeconds: LIMIT, personas: personas.length, twilio: Boolean(client), openai: Boolean(OPENAI_API_KEY) }));

// Daisy calls the test number -> next persona answers.
app.post('/twilio/answer', (req, res) => {
  if (!twilioSigned(req)) return res.status(403).send('forbidden');
  const queued = queue.length ? pick(queue.shift()) : null;
  const persona = queued || personas[nextAnswer % personas.length];
  if (!queued) nextAnswer++;
  record(req.body.CallSid, persona, 'answer');
  log('answer', { callSid: req.body.CallSid, from: req.body.From, persona: persona.id });
  res.type('text/xml').send(streamTwiml('answer', persona.id));
});

// TwiML for calls we place to Daisy.
app.post('/twilio/dial', (req, res) => {
  if (!twilioSigned(req)) return res.status(403).send('forbidden');
  const persona = pick(req.query.persona) || personas[0];
  if (!calls.has(req.body.CallSid)) record(req.body.CallSid, persona, 'caller');
  res.type('text/xml').send(streamTwiml('caller', persona.id));
});

app.post('/twilio/status', (req, res) => {
  if (!twilioSigned(req)) return res.status(403).send('forbidden');
  const item = calls.get(req.body.CallSid);
  if (item) { item.twilioStatus = req.body.CallStatus; item.twilioSeconds = Number(req.body.CallDuration || 0); }
  log('status', { callSid: req.body.CallSid, status: req.body.CallStatus, seconds: req.body.CallDuration });
  res.sendStatus(204);
});

// Admin: choose who answers Daisy's next call.
app.post('/admin/next', admin, (req, res) => {
  const index = personas.findIndex(p => p.id === req.body.persona);
  if (index < 0) return res.status(400).json({ error: 'unknown persona', personas: personas.map(p => p.id) });
  nextAnswer = index;
  res.json({ ok: true, next: personas[index].id });
});

// Admin: line up personas to answer Daisy's next calls, in order.
app.post('/admin/queue', admin, (req, res) => {
  const ids = Array.isArray(req.body.personas) ? req.body.personas : [];
  const bad = ids.filter(id => !pick(id));
  if (bad.length) return res.status(400).json({ error: 'unknown persona', bad });
  queue = ids.slice();
  res.json({ ok: true, queue });
});
app.get('/admin/queue', admin, (_req, res) => res.json({ queue }));

// Admin: dial Daisy's inbound line as a persona.
app.post('/admin/call-daisy', admin, async (req, res) => {
  if (!client) return res.status(503).json({ error: 'Twilio not configured' });
  const persona = pick(req.body.persona);
  if (!persona) return res.status(400).json({ error: 'unknown persona', personas: personas.map(p => p.id) });
  try {
    const call = await client.calls.create({
      to: DAISY_INBOUND, from: TEST_NUMBER, timeLimit: LIMIT + 5,
      url: `${PUBLIC_URL}/twilio/dial?persona=${encodeURIComponent(persona.id)}`,
      statusCallback: `${PUBLIC_URL}/twilio/status`, statusCallbackEvent: ['completed']
    });
    record(call.sid, persona, 'caller');
    log('dial', { callSid: call.sid, persona: persona.id });
    res.json({ ok: true, callSid: call.sid, persona: persona.id });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

app.get('/admin/personas', admin, (_req, res) => res.json(personas.map(({ id, title, brief }) => ({ id, title, brief }))));
app.get('/admin/calls', admin, (_req, res) => res.json([...calls.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt))));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/media' });

wss.on('connection', twilioWs => {
  let streamSid = null, callSid = null, item = null, ai = null, timer = null, started = 0, closing = false;
  const toTwilio = msg => twilioWs.readyState === WebSocket.OPEN && twilioWs.send(JSON.stringify(msg));
  const toAi = msg => ai?.readyState === WebSocket.OPEN && ai.send(JSON.stringify(msg));
  const finish = endedBy => {
    if (closing) return;
    closing = true;
    clearTimeout(timer);
    if (item && !item.endedAt) { item.endedAt = new Date().toISOString(); item.seconds = Math.round((Date.now() - started) / 1000); item.endedBy = endedBy; }
    log('ended', { callSid, endedBy, seconds: item?.seconds, turns: item?.turns.length });
    try { ai?.close(); } catch {}
    try { twilioWs.close(); } catch {}   // closing the stream lets TwiML continue to <Hangup/>
  };

  function openAi(persona, mode) {
    ai = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(MODEL)}`, { headers: { Authorization: `Bearer ${OPENAI_API_KEY}` } });
    ai.on('open', () => {
      toAi({ type: 'session.update', session: {
        type: 'realtime', model: MODEL, output_modalities: ['audio'], instructions: instructionsFor(persona, mode),
        tools: [{ type: 'function', name: 'hang_up', description: 'End the phone call after saying goodbye.', parameters: { type: 'object', properties: {} } }],
        tool_choice: 'auto',
        audio: {
          input: { format: { type: 'audio/pcmu' }, transcription: { model: 'gpt-4o-mini-transcribe', language: 'en' },
            turn_detection: { type: 'server_vad', threshold: 0.6, prefix_padding_ms: 300, silence_duration_ms: 600, create_response: persona.id !== 'voicemail', interrupt_response: true } },
          output: { format: { type: 'audio/pcmu' }, voice: VOICE }
        }
      } });
      // A real person picks up and says hello; a voicemail plays its greeting.
      if (mode === 'answer') toAi({ type: 'response.create', response: { instructions: persona.id === 'voicemail' ? 'Play your voicemail greeting now.' : 'You just picked up. Say "Hello?" and nothing else.' } });
    });
    ai.on('message', raw => {
      let e; try { e = JSON.parse(raw); } catch { return; }
      if (e.type === 'response.output_audio.delta' && e.delta) toTwilio({ event: 'media', streamSid, media: { payload: e.delta } });
      else if (e.type === 'input_audio_buffer.speech_started') { toTwilio({ event: 'clear', streamSid }); }
      else if (e.type === 'conversation.item.input_audio_transcription.completed' && e.transcript?.trim()) item?.turns.push({ t: Math.round((Date.now() - started) / 1000), speaker: 'Daisy', text: e.transcript.trim() });
      else if (e.type === 'response.output_audio_transcript.done' && e.transcript?.trim()) item?.turns.push({ t: Math.round((Date.now() - started) / 1000), speaker: 'Lead', text: e.transcript.trim() });
      else if (e.type === 'response.function_call_arguments.done' && e.name === 'hang_up') setTimeout(() => finish('lead'), 2500);
      else if (e.type === 'error') log('openai_error', { callSid, message: e.error?.message });
    });
    ai.on('close', () => finish(closing ? 'done' : 'ai_closed'));
    ai.on('error', error => log('openai_socket_error', { callSid, message: error.message }));
  }

  twilioWs.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.event === 'start') {
      streamSid = m.start.streamSid; callSid = m.start.callSid; started = Date.now();
      const p = m.start.customParameters || {};
      const persona = pick(p.persona) || personas[0];
      item = calls.get(callSid) || record(callSid, persona, p.mode || 'answer');
      timer = setTimeout(() => finish('time_limit'), LIMIT * 1000);
      // Record both sides so the owner can listen afterward (Twilio console → Call Recordings).
      if (client) client.calls(callSid).recordings.create({ recordingChannels: 'dual' })
        .then(r => { item.recordingSid = r.sid; }).catch(error => log('record_error', { callSid, message: error.message }));
      openAi(persona, p.mode || 'answer');
    } else if (m.event === 'media') toAi({ type: 'input_audio_buffer.append', audio: m.media.payload });
    else if (m.event === 'stop') finish('daisy');
  });
  twilioWs.on('close', () => finish('daisy'));
});

server.listen(PORT, () => log('listening', { port: PORT, model: MODEL, voice: VOICE, limit: LIMIT }));
