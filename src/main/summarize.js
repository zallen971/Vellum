'use strict';
const Anthropic = require('@anthropic-ai/sdk');

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'summary', 'key_points', 'decisions', 'action_items'],
  properties: {
    title: { type: 'string', description: 'Short descriptive meeting title, under 70 characters' },
    summary: { type: 'string', description: 'Two to five sentence overview' },
    key_points: { type: 'array', items: { type: 'string' } },
    decisions: { type: 'array', items: { type: 'string' } },
    action_items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['task', 'owner'],
        properties: {
          task: { type: 'string' },
          owner: { type: 'string', description: 'Person responsible, or empty string if not stated' },
        },
      },
    },
  },
};

const SYSTEM = `You turn meeting transcripts into clear notes for someone who attended the meeting.
The transcript was produced by automatic speech recognition from mixed audio, so it has no speaker labels and may contain misheard words; infer the likely meaning where it is obvious and skip fragments that make no sense.
Only include what the transcript supports. Leave the decisions or action_items arrays empty when none were stated, and leave an action item's owner empty when nobody was named.`;

function fmt(sec) {
  const s = Math.max(0, Math.floor(sec));
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

async function summarize({ apiKey, model, transcript, userNotes, title }) {
  const client = new Anthropic({ apiKey });
  const lines = transcript.map((s) => `[${fmt(s.start)}] ${s.text}`).join('\n');
  const content =
    `Meeting title: ${title || '(untitled)'}\n\n` +
    (userNotes && userNotes.trim() ? `Notes the attendee typed during the meeting:\n${userNotes.trim()}\n\n` : '') +
    `Transcript:\n${lines}`;

  let message;
  try {
    const stream = client.beta.messages.stream({
      model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: 'user', content }],
    });
    message = await stream.finalMessage();
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      throw new Error('The Claude API key was rejected. Check it in Settings.');
    } else if (err instanceof Anthropic.PermissionDeniedError) {
      throw new Error('This API key does not have access to the selected model.');
    } else if (err instanceof Anthropic.RateLimitError) {
      throw new Error('The Claude API rate limit was reached. Try again in a minute.');
    } else if (err instanceof Anthropic.APIConnectionError) {
      throw new Error('Could not reach the Claude API. Check your internet connection.');
    } else if (err instanceof Anthropic.APIError) {
      throw new Error(`Claude API error ${err.status || ''}: ${err.message}`);
    }
    throw err;
  }

  if (message.stop_reason === 'refusal') {
    throw new Error('The model declined to summarize this transcript.');
  }
  if (message.stop_reason === 'max_tokens') {
    throw new Error('The summary was cut off because it was too long. Try again.');
  }
  const text = message.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
  return JSON.parse(text);
}

module.exports = { summarize };
