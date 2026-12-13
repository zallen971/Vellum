'use strict';
// Meeting summaries and questions with Claude, shared by the desktop app and
// the phone apps so both use the same prompts. The caller supplies the
// Anthropic SDK and how to reach the API.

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

const TRANSCRIPT_NOTE = `The transcript was produced by automatic speech recognition, so it may contain misheard words; infer the likely meaning where it is obvious and skip fragments that make no sense.
When lines carry a speaker label, "Me" is the person using this app and "Others" is everyone else on the call combined (they cannot be told apart from the audio).`;

const SYSTEM = `You turn meeting transcripts into clear notes for someone who attended the meeting.
${TRANSCRIPT_NOTE}
Only include what the transcript supports. Leave the decisions or action_items arrays empty when none were stated, and leave an action item's owner empty when nobody was named; use the attendee list only to spell names correctly, never to guess who said something.`;

const ASK_SYSTEM = `You answer questions about one meeting for someone who attended it, using its transcript and their notes.
${TRANSCRIPT_NOTE}
Answer directly and briefly in plain text without Markdown. Base every answer on the transcript or notes, and mention the timestamp (like 12:30) where the relevant part was said when that helps. If the meeting did not cover what is asked, say so plainly instead of guessing.`;

function fmt(sec) {
  const s = Math.max(0, Math.floor(sec));
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

function context({ transcript, userNotes, title, attendees, terms }) {
  const lines = transcript
    .map((s) => `[${fmt(s.start)}] ${s.speaker === 'me' ? 'Me: ' : s.speaker === 'others' ? 'Others: ' : ''}${s.text}`)
    .join('\n');
  return (
    `Meeting title: ${title || '(untitled)'}\n` +
    (attendees && attendees.length ? `Invited attendees: ${attendees.join(', ')}\n` : '') +
    (terms && terms.length ? `Names and terms that may appear (correct spellings): ${terms.join(', ')}\n` : '') +
    (userNotes && userNotes.trim() ? `\nNotes the attendee typed:\n${userNotes.trim()}\n` : '') +
    `\nTranscript:\n${lines}`
  );
}

function textOf(message) {
  if (message.stop_reason === 'refusal') throw new Error('The model declined this request.');
  if (message.stop_reason === 'max_tokens') throw new Error('The response was cut off because it was too long. Try again.');
  return message.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

function friendly(Anthropic, err) {
  if (err instanceof Anthropic.AuthenticationError) return new Error('The Claude API key was rejected. Check it in Settings.');
  if (err instanceof Anthropic.PermissionDeniedError) return new Error('This API key does not have access to the selected model.');
  if (err instanceof Anthropic.RateLimitError) return new Error('The Claude API rate limit was reached. Try again in a minute.');
  if (err instanceof Anthropic.APIConnectionError) return new Error('Could not reach the Claude API. Check your internet connection.');
  if (err instanceof Anthropic.APIError) return new Error(`Claude API error ${err.status || ''}: ${err.message}`);
  return err;
}

/**
 * @param {{Anthropic: Function, client: object, stream?: boolean}} o
 *   stream: false where responses cannot be streamed (the phone apps' native
 *   networking returns whole responses).
 */
function createAI({ Anthropic, client, stream = true }) {
  async function run(params) {
    const req = {
      max_tokens: stream ? 16000 : 8000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      ...params,
    };
    try {
      const message = stream ? await client.beta.messages.stream(req).finalMessage() : await client.beta.messages.create(req);
      return textOf(message);
    } catch (err) {
      throw friendly(Anthropic, err);
    }
  }

  return {
    async summarize({ model, ...note }) {
      const text = await run({
        model,
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
        system: SYSTEM,
        messages: [{ role: 'user', content: context(note) }],
      });
      return JSON.parse(text);
    },

    /** Answers a question about a meeting. `history` is earlier [{q, a}] pairs. */
    async ask({ model, question, history = [], ...note }) {
      const messages = [{ role: 'user', content: [{ type: 'text', text: context(note), cache_control: { type: 'ephemeral' } }] }];
      messages.push({ role: 'assistant', content: 'I have read the meeting. What would you like to know?' });
      for (const h of history) messages.push({ role: 'user', content: h.q }, { role: 'assistant', content: h.a });
      messages.push({ role: 'user', content: question });
      const text = await run({ model, output_config: { effort: 'medium' }, system: ASK_SYSTEM, messages });
      return text.trim();
    },
  };
}

module.exports = { createAI, context, SCHEMA };
