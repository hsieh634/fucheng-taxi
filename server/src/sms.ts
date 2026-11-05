import { config } from './config.js';

export interface SmsSender { send(phone: string, text: string): Promise<void> }

/** 開發用：把簡訊內容印在伺服器紀錄 */
export const consoleSms: SmsSender & { last: Map<string, string> } = {
  last: new Map(),
  async send(phone, text) {
    consoleSms.last.set(phone, text);
    if (config.nodeEnv !== 'test') console.log(`[簡訊] ${phone}: ${text}`);
  },
};

/** 三竹簡訊 HTTP API（正式上線前請依三竹提供的最新文件確認參數） */
const mitakeSms: SmsSender = {
  async send(phone, text) {
    const body = new URLSearchParams({
      username: config.mitake.username,
      password: config.mitake.password,
      dstaddr: phone,
      smbody: text,
    });
    const res = await fetch(`${config.mitake.apiUrl}?CharsetURL=UTF-8`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(8000),
    });
    const out = await res.text();
    if (!res.ok || !/statuscode=[0-4]/.test(out)) throw new Error(`簡訊發送失敗：${out.slice(0, 200)}`);
  },
};

export const sms: SmsSender = config.smsProvider === 'mitake' ? mitakeSms : consoleSms;
