/**
 * 即時通知的出口。正式執行時由 Socket.IO 實作，測試時換成記錄器。
 * 業務邏輯只呼叫 hub，不直接碰 Socket.IO。
 */
export interface Hub {
  toUser(userId: number, event: string, payload: unknown): void;
  toAdmins(event: string, payload: unknown): void;
}

let impl: Hub = { toUser() {}, toAdmins() {} };

export const hub: Hub & { use(h: Hub): void } = {
  use(h) {
    impl = h;
  },
  toUser(userId, event, payload) {
    impl.toUser(userId, event, payload);
  },
  toAdmins(event, payload) {
    impl.toAdmins(event, payload);
  },
};

/** 交易成功後才送出的通知 */
export class Outbox {
  private items: Array<() => void> = [];
  user(userId: number | null | undefined, event: string, payload: unknown) {
    if (userId) this.items.push(() => hub.toUser(userId, event, payload));
  }
  admins(event: string, payload: unknown) {
    this.items.push(() => hub.toAdmins(event, payload));
  }
  flush() {
    for (const f of this.items) f();
    this.items = [];
  }
}
