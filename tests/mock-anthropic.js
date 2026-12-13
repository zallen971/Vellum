'use strict';
// A stand-in for the Claude Messages API, for tests. Replies with a summary
// (when the request asks for structured output) or a fixed answer.
const http = require('http');

function startMockAnthropic({ summary, answer }) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      return res.end();
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      requests.push({ path: req.url, headers: req.headers, body });
      // The SDK sends the key either as x-api-key or as a bearer token, depending on version.
      const key = req.headers['x-api-key'] || String(req.headers.authorization || '').replace(/^Bearer /, '');
      if (key !== 'sk-ant-test') {
        res.writeHead(401, { 'Content-Type': 'application/json', ...cors });
        return res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
      }
      const structured = body.output_config && body.output_config.format;
      const text = structured ? JSON.stringify(summary) : answer;
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(
        JSON.stringify({
          id: `msg_${requests.length}`,
          type: 'message',
          role: 'assistant',
          model: body.model,
          content: [{ type: 'text', text }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 10 },
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${server.address().port}`, requests, close: () => server.close() }));
  });
}

module.exports = { startMockAnthropic };
