'use strict';
const crypto = require('crypto');

const now = () => Date.now();
const rid = (n = 12) => crypto.randomBytes(n).toString('base64url').slice(0, n);
const roomCode = () => String(Math.floor(100000 + Math.random() * 900000));
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const jitter = ms => Math.floor(ms * 30 + Math.random() * ms * 70);

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
const bad = (msg, extra) => new HttpError(400, msg, extra);
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** 简单的内存限流：windowMs 内同一 key 最多 max 次。peek = true 只查询不计数 */
function rateLimit(windowMs, max) {
  const hits = new Map();
  return (key, peek) => {
    const t = now();
    const arr = (hits.get(key) || []).filter(x => t - x < windowMs);
    if (arr.length >= max) {
      hits.set(key, arr);
      return false;
    }
    if (!peek) { arr.push(t); hits.set(key, arr); }
    if (hits.size > 5000) hits.delete(hits.keys().next().value);
    return true;
  };
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const str = (v, max = 200) => String(v == null ? '' : v).trim().slice(0, max);

module.exports = { crypto, now, rid, roomCode, pick, jitter, HttpError, bad, wrap, rateLimit, clamp, str };
