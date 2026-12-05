'use strict';

class LoopbackChatVoice {
  constructor({ agent, port, token, handoffOnly = false }) {
    this.agent = agent;
    this.handoffOnly = handoffOnly;
    this.closed = false;
    this.endpoint = 'http://127.0.0.1:' + port;
    this.token = token;
    this.chat = null;
    this.chats = [];
    this.refreshing = false;
    this.timer = setInterval(() => this.refresh(), 3500);
    this.refresh();
  }

  async exchange(path, payload) {
    const response = await fetch(this.endpoint + path, {
      method: payload ? 'POST' : 'GET',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + this.token, 'content-type': 'application/json' },
      body: payload && JSON.stringify(payload),
      signal: AbortSignal.timeout(payload ? 90000 : 2500),
    });
    if (!response.ok) throw new Error(this.agent + ' chat did not confirm the request (HTTP ' + response.status + ')');
    return response.json();
  }

  async refresh() {
    if (this.closed || this.refreshing) return;
    this.refreshing = true;
    try {
      const response = await this.exchange('/chat');
      if (response.agent !== this.agent && !(this.agent === 'Kiro' && response.agent == null)) {
        throw new Error('Unexpected chat provider');
      }
      if (this.closed) return;
      const chats = Array.isArray(response.chats) ? response.chats : [response.chat];
      this.chats = chats.filter(chat => typeof chat?.id === 'string' && typeof chat?.name === 'string');
      this.chat = this.chats[0] ?? null;
    } catch {
      this.chats = [];
      this.chat = null;
    } finally {
      this.refreshing = false;
    }
  }

  async submitPrompt(sessionId, text) {
    const result = await this.exchange('/prompt', { sessionId, text });
    return result.sessionId === sessionId && Boolean(result.receipt);
  }

  close() {
    clearInterval(this.timer);
    this.chat = null;
    this.chats = [];
    this.closed = true;
  }
}

module.exports = { LoopbackChatVoice };
