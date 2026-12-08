'use strict';
const { randomUUID } = require('node:crypto');

// Short renewable leases, shared by every caller of this bridge instance.
// Expiration restores speech after a producer crashes without releasing its lease.
class VoiceResources {
  constructor({ services, busy = () => false, log = () => {}, now = Date.now, autoExpire = true }) {
    Object.assign(this, { services, busy, log, now });
    this.instance = randomUUID();
    this.leases = new Map();
    this.paused = false;
    this.closed = false;
    this.pending = Promise.resolve();
    if (autoExpire) this.timer = setInterval(() => this.expire().catch(e => log(`voice GPU lease: ${e.message}`)), 1000);
    this.timer?.unref();
  }

  serial(fn) {
    const result = this.pending.then(fn);
    this.pending = result.catch(() => {});
    return result;
  }

  get status() { return { version: 1, instance: this.instance, paused: this.paused, leases: this.leases.size }; }
  all() { return [...new Set(this.services().filter(w => w && !w.closed))]; }
  ttl(value) { return Math.min(120000, Math.max(10000, Number(value) || 45000)); }
  error(message, status = 409) { return Object.assign(new Error(message), { status }); }

  acquire({ reason = 'Local GPU task', ttlMs } = {}) {
    return this.serial(async () => {
      if (this.closed) throw this.error('The voice resource manager has stopped');
      if (!this.leases.size) {
        if (this.busy() || this.all().some(w => w.transcribing)) throw this.error('Speech capture or transcription is in progress; retry after it finishes');
        this.paused = true;
        const attempted = [];
        try {
          for (const service of this.all()) { attempted.push(service); await service.suspend(); }
          if (this.closed) throw this.error('The voice resource manager has stopped');
        } catch (error) {
          this.paused = false;
          if (!this.closed) await Promise.allSettled(attempted.map(w => w.resume()));
          throw error;
        }
      }
      const lease = randomUUID();
      const ttl = this.ttl(ttlMs);
      this.leases.set(lease, { deadline: this.now() + ttl, ttl });
      this.log(`speech GPU released for ${String(reason).replace(/[\r\n]/g, ' ').slice(0, 80)}`);
      return { ...this.status, lease, ttlMs: ttl };
    });
  }

  renew({ lease, instance } = {}) {
    return this.serial(() => {
      const entry = this.leases.get(lease);
      if (this.closed || instance !== this.instance || !entry || entry.deadline <= this.now()) throw this.error('Voice GPU lease is no longer active');
      entry.deadline = this.now() + entry.ttl;
      return { ...this.status, ttlMs: entry.ttl };
    });
  }

  release({ lease, instance } = {}) {
    return this.serial(async () => {
      if (this.closed || instance !== this.instance || !this.leases.has(lease)) throw this.error('Voice GPU lease is no longer active');
      this.leases.delete(lease);
      await this.restoreIfIdle();
      return this.status;
    });
  }

  expire() {
    return this.serial(async () => {
      if (this.closed) return;
      for (const [lease, entry] of this.leases) if (entry.deadline <= this.now()) this.leases.delete(lease);
      await this.restoreIfIdle();
    });
  }

  async restoreIfIdle() {
    if (!this.paused || this.leases.size || this.closed) return;
    this.paused = false;
    const restored = await Promise.allSettled(this.all().map(w => w.resume()));
    const failed = restored.find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
    this.log('speech GPU resources restored');
  }

  close() {
    // The bridge closes its voice services separately. Never revive them on shutdown.
    this.closed = true;
    clearInterval(this.timer);
    this.leases.clear();
  }
}

module.exports = { VoiceResources };
