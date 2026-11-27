// 分段日志落盘的不变量：任何一次落盘之后，用同一目录新建的 SessionStore 读回的
// messages 与内存里的逐条深相等。这里对会改动历史的操作逐一验证定时写、saveNow、flush。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Message } from '@tandem/protocol';
import { SessionStore } from '../src/store.js';
import type { SessionRecord } from '../src/types.js';

type PersistPath = 'saveNow' | 'timer' | 'flush';

const PATHS: PersistPath[] = ['saveNow', 'timer', 'flush'];

function message(id: string, text: string, extra: Partial<Message> = {}): Message {
  return { id, role: 'user', createdAt: 1, content: [{ type: 'text', text }], ...extra };
}

function record(id: string, messages: Message[]): SessionRecord {
  return {
    id,
    title: 'persist',
    cwd: '/tmp',
    profileId: 'p',
    model: 'm',
    permissionMode: 'default',
    status: 'idle',
    createdAt: 1,
    updatedAt: 1,
    usage: { inputTokens: 0, outputTokens: 0 },
    messages,
    todos: [],
    allowedTools: [],
  };
}

async function persist(store: SessionStore, id: string, via: PersistPath): Promise<void> {
  if (via === 'saveNow') {
    store.saveNow(id);
    return;
  }
  store.markDirty(id, false);
  if (via === 'flush') {
    store.flush();
    return;
  }
  // 定时写：等 SAVE_DELAY_MS 过后由 store 自己的计时器调用 write。
  await new Promise((resolve) => setTimeout(resolve, 400));
}

function baseMessages(): Message[] {
  return Array.from({ length: 8 }, (_, i) => message(`m${i}`, `第 ${i} 条`));
}

function replacedPrefix(count: number): Message[] {
  return Array.from({ length: count }, (_, i) => message(`s${i}`, `替换后的第 ${i} 条`));
}

interface Scenario {
  name: string;
  /** 初始落盘之后改动内存里的 messages。 */
  mutate: (messages: Message[], saved: Message[]) => Message[];
}

const SCENARIOS: Scenario[] = [
  {
    name: '纯追加',
    mutate: (messages) => [...messages, message('m8', '新增一条'), message('m9', '再新增一条')],
  },
  {
    name: '只改最后一条',
    mutate: (messages) => [...messages.slice(0, -1), message('m7', '最后一条改过了')],
  },
  {
    name: '等长的前缀替换（压缩）',
    mutate: (messages, saved) => [...replacedPrefix(4), ...messages.slice(4)],
  },
  {
    name: '前缀替换后再追加一条',
    mutate: (messages) => [...replacedPrefix(4), ...messages.slice(4), message('m8', '压缩后新增')],
  },
  {
    name: '前缀替换后条数变少',
    mutate: (messages) => [...replacedPrefix(2), ...messages.slice(6)],
  },
  {
    name: '全部压成两条（条数大幅减少）',
    mutate: () => [...replacedPrefix(2)],
  },
  {
    name: '中间插入一条',
    mutate: (messages) => [...messages.slice(0, 3), message('ins', '插队在中间'), ...messages.slice(3)],
  },
  {
    name: '删除中间一条',
    mutate: (messages) => [...messages.slice(0, 3), ...messages.slice(4)],
  },
  {
    name: '原地改非最后一条的字段（id 不变）',
    mutate: (messages) =>
      messages.map((item, i) =>
        i === 3 ? message('m3', '第 3 条正文被改过', { delivery: 'steered' }) : item,
      ),
  },
  {
    name: '两条互换顺序',
    mutate: (messages) => {
      const next = [...messages];
      [next[2], next[5]] = [next[5]!, next[2]!];
      return next;
    },
  },
];

function assertReloadedEqualsMemory(home: string, rec: SessionRecord, label: string): void {
  const reloaded = new SessionStore(home);
  assert.deepEqual(
    reloaded.get(rec.id)?.messages,
    rec.messages,
    `${label}：读回的消息与内存不一致`,
  );
  // 读回时的启动迁移会安排一次写盘；先落掉，避免删临时目录后异步写报错。
  reloaded.flush();
}

for (const scenario of SCENARIOS) {
  for (const via of PATHS) {
    test(`落盘后读回一致：${scenario.name}（${via}）`, async () => {
      const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-persist-'));
      try {
        const store = new SessionStore(home);
        const rec = record('s1', baseMessages());
        store.add(rec);
        store.saveNow(rec.id);
        const saved = structuredClone(rec.messages);

        rec.messages = scenario.mutate(rec.messages, saved);
        await persist(store, rec.id, via);
        assertReloadedEqualsMemory(home, rec, `${scenario.name}（${via}）`);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });
  }
}

test('撤销压缩：先替换前缀落盘，再换回原样后读回一致', async () => {
  for (const via of PATHS) {
    const home = mkdtempSync(path.join(os.tmpdir(), 'tandem-persist-'));
    try {
      const store = new SessionStore(home);
      const rec = record('s1', baseMessages());
      const original = structuredClone(rec.messages);
      store.add(rec);
      store.saveNow(rec.id);

      rec.messages = [...replacedPrefix(4), ...rec.messages.slice(4)];
      await persist(store, rec.id, via);

      rec.messages = structuredClone(original);
      await persist(store, rec.id, via);
      assertReloadedEqualsMemory(home, rec, `撤销（${via}）`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
});
