'use strict';
// Desktop entry point for AI summaries and questions; the prompts live in
// ../shared/ai.js so the phone apps use the same ones.
const Anthropic = require('@anthropic-ai/sdk');
const { createAI } = require('../shared/ai');

const ai = (apiKey) => createAI({ Anthropic, client: new Anthropic({ apiKey }) });

function summarize({ apiKey, ...rest }) {
  return ai(apiKey).summarize(rest);
}

function ask({ apiKey, ...rest }) {
  return ai(apiKey).ask(rest);
}

module.exports = { summarize, ask };
