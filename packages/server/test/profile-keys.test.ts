import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ProfileGroupInput, ProfileInput } from '@tandem/protocol';
import { MODEL_PRICE_TABLE_VERSION } from '@tandem/protocol';
import { ProfileStore, effectiveProfile, looksMaskedKey } from '../src/config.js';
import { loadModelPrices } from '../src/model/index.js';
import { priceForModel } from '../src/usage.js';

// 单价只来自 model/ 的唯一入口：载入一份只含夹具型号的官方模型表，不依赖内置快照。
const MODEL = 'price-keys-model';
const tableHome = mkdtempSync(path.join(tmpdir(), 'tandem-keys-table-'));
writeFileSync(
  path.join(tableHome, 'model-prices.json'),
  JSON.stringify({
    version: MODEL_PRICE_TABLE_VERSION,
    vendors: [
      {
        id: 'test-vendor',
        label: '测试厂商',
        source: 'https://example.test/pricing',
        rules: [],
        models: [
          {
            model: MODEL,
            input: 3,
            output: 15,
            cacheRead: 0.3,
            cacheWrite5m: 3.75,
            cacheWrite1h: 6,
            maxOutputTokens: 64_000,
            contextWindow: 200_000,
          },
        ],
      },
    ],
  }),
);
loadModelPrices(tableHome);

function store(): ProfileStore {
  return new ProfileStore(mkdtempSync(path.join(tmpdir(), 'tandem-keys-')));
}

function baseInput(patch: Partial<ProfileInput> = {}): ProfileInput {
  return {
    name: '账号',
    kind: 'openai-compatible',
    baseUrl: 'https://example.com/v1',
    models: ['m1'],
    defaultModel: 'm1',
    ...patch,
  };
}

function group(patch: Partial<ProfileGroupInput> = {}): ProfileGroupInput {
  return { name: 'aws', kind: 'openai-compatible', models: ['m1'], defaultModel: 'm1', ...patch };
}

test('掩码识别：回传的掩码与空值都视为未修改', () => {
  assert.equal(looksMaskedKey('sk-t****abcd'), true);
  assert.equal(looksMaskedKey('••••abcd'), true);
  assert.equal(looksMaskedKey('sk-real-key'), false);
  assert.equal(looksMaskedKey(''), false);
});

test('账号与分组的单价、模型能力覆盖不再保存：旧数据读到丢弃，更新时忽略（MODEL-42）', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tandem-account-price-'));
  writeFileSync(
    path.join(dir, 'profiles.json'),
    JSON.stringify({
      profiles: [
        {
          id: 'p-old',
          name: '旧账号',
          kind: 'openai-compatible',
          apiKey: 'sk-old',
          models: ['m1'],
          defaultModel: 'm1',
          createdAt: 1,
          price: { m1: { input: 1, output: 2 } },
          modelCapabilities: { m1: { maxOutputTokens: 1_000 } },
          groups: [
            {
              id: 'g-old',
              name: '旧分组',
              apiKey: 'sk-old-group',
              models: ['m1'],
              defaultModel: 'm1',
              price: { m1: { input: 5, output: 6 } },
              modelCapabilities: { m1: { maxOutputTokens: 2_000, contextWindow: 3_000 } },
            },
          ],
        },
      ],
    }),
  );
  const s = new ProfileStore(dir);
  const stored = s.get('p-old') as unknown as Record<string, unknown>;
  for (const field of ['price', 'modelCapabilities']) {
    assert.equal(field in stored, false, `旧账号级 ${field} 应被丢弃`);
    assert.equal(field in (stored.groups as Array<Record<string, unknown>>)[0]!, false, `旧分组 ${field} 应被丢弃`);
  }
  assert.equal('modelCapabilities' in s.toPublic(s.get('p-old')!), false, '接口不应回账号级模型能力覆盖');
  const updated = s.update('p-old', {
    ...baseInput(),
    groups: [
      group({
        id: 'g-old',
        price: { m1: { input: 3, output: 4 } },
        modelCapabilities: { m1: { maxOutputTokens: 4_000 } },
      } as Partial<ProfileGroupInput>),
    ],
  } as ProfileInput) as unknown as Record<string, unknown>;
  const updatedGroup = (updated.groups as Array<Record<string, unknown>>)[0]!;
  assert.equal('price' in updatedGroup, false, '更新接口不应再写入分组单价');
  assert.equal('modelCapabilities' in updatedGroup, false, '更新接口不应再写入分组模型能力覆盖');
  assert.equal('price' in effectiveProfile(s.get('p-old')!, 'g-old'), false, '有效账号不应带分组单价');
});

test('分组倍率保存后重新加载仍在，计价按官方价 × 分组倍率（账号倍率丢弃）', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tandem-multiplier-'));
  const created = new ProfileStore(dir).create(
    baseInput({ multiplier: 0.5, groups: [group({ id: 'g1', multiplier: 0.8 })] }),
  );
  // 重启后从存储读回：分组倍率不能丢；账号级倍率不属于规格，读到就丢弃。
  const reloaded = new ProfileStore(dir).get(created.id)!;
  assert.equal((reloaded as unknown as { multiplier?: number }).multiplier, undefined, '账号倍率应被丢弃');
  assert.equal(reloaded.groups?.[0]?.multiplier, 0.8, '分组倍率重新加载后丢失');
  const effective = effectiveProfile(reloaded, 'g1');
  assert.equal(effective.groupMultiplier, 0.8);
  assert.deepEqual(priceForModel(effective, MODEL), {
    input: 2.4,
    output: 12,
    cacheWrite5m: 3,
    cacheWrite1h: 4.8,
    cacheRead: 0.24,
  });
});

test('只设分组倍率时计价为官方价 × 分组倍率', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tandem-multiplier-'));
  const created = new ProfileStore(dir).create(
    baseInput({ groups: [group({ id: 'g1', multiplier: 0.5 })] }),
  );
  const reloaded = new ProfileStore(dir).get(created.id)!;
  assert.equal((reloaded as unknown as { multiplier?: number }).multiplier, undefined);
  const effective = effectiveProfile(reloaded, 'g1');
  assert.deepEqual(priceForModel(effective, MODEL), {
    input: 1.5,
    output: 7.5,
    cacheWrite5m: 1.875,
    cacheWrite1h: 3,
    cacheRead: 0.15,
  });
});

test('编辑分组其他字段时保留原 Key', () => {
  const s = store();
  const created = s.create(baseInput({ groups: [group({ apiKey: 'sk-secret-1234' })] }));
  const gid = created.groups![0]!.id;
  s.update(created.id, baseInput({ groups: [group({ id: gid, multiplier: 0.8 })] }));
  assert.equal(s.get(created.id)?.groups?.[0]?.apiKey, 'sk-secret-1234');
  assert.equal(s.get(created.id)?.groups?.[0]?.keys?.[0]?.apiKey, 'sk-secret-1234');
});

test('缺省/空字符串 Key 不覆盖已有值，显式新 Key 才更新', () => {
  const s = store();
  const created = s.create(baseInput({ groups: [group({ apiKey: 'sk-secret-1234' })] }));
  const gid = created.groups![0]!.id;
  s.update(created.id, baseInput({ groups: [group({ id: gid, apiKey: '' })] }));
  assert.equal(s.get(created.id)?.groups?.[0]?.apiKey, 'sk-secret-1234');
  s.update(created.id, baseInput({ groups: [group({ id: gid, apiKey: 'sk-secret-5678' })] }));
  assert.equal(s.get(created.id)?.groups?.[0]?.apiKey, 'sk-secret-5678');
});

test('回传掩码不会把真实 Key 写成掩码', () => {
  const s = store();
  const created = s.create(baseInput({ groups: [group({ apiKey: 'sk-secret-1234' })] }));
  const gid = created.groups![0]!.id;
  const masked = s.toPublic(created).groups![0]!.apiKeyMasked;
  s.update(created.id, baseInput({ apiKey: masked, groups: [group({ id: gid, apiKey: masked })] }));
  assert.equal(s.get(created.id)?.groups?.[0]?.apiKey, 'sk-secret-1234');
  assert.equal(s.get(created.id)?.apiKey, '');
});

test('Key 列表按 id 保留未重传的值', () => {
  const s = store();
  const created = s.create(baseInput({ groups: [group({ apiKey: 'sk-secret-1234' })] }));
  const gid = created.groups![0]!.id;
  const publicGroup = s.toPublic(created).groups![0]!;
  const keyId = publicGroup.keys![0]!.id;
  s.update(
    created.id,
    baseInput({
      groups: [group({ id: gid, apiKeys: [{ id: keyId, label: '主' }] })],
    }),
  );
  assert.equal(s.get(created.id)?.groups?.[0]?.keys?.[0]?.apiKey, 'sk-secret-1234');
  assert.equal(s.get(created.id)?.groups?.[0]?.keys?.[0]?.label, '主');
});

test('老账号的账号级 Key 在编辑后保留', () => {
  const s = store();
  const created = s.create(baseInput({ apiKey: 'sk-legacy-9999' }));
  s.update(created.id, baseInput({ name: '改名', groups: [group({ name: '默认' })] }));
  assert.equal(s.get(created.id)?.apiKey, 'sk-legacy-9999');
  assert.equal(s.get(created.id)?.groups?.[0]?.apiKey, 'sk-legacy-9999');
});
