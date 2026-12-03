import { beforeAll, describe, expect, it, vi } from 'vitest';
import { handleInteraction } from './interactions.js';

// テスト用のEd25519鍵ペアでDiscordの署名を再現する
let keyPair;
let publicKeyHex;

const toHex = (buf) => Buffer.from(buf).toString('hex');

beforeAll(async () => {
  keyPair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  publicKeyHex = toHex(await crypto.subtle.exportKey('raw', keyPair.publicKey));
});

async function signedRequest(interaction, { tamper = false } = {}) {
  const body = JSON.stringify(interaction);
  const timestamp = '1700000000';
  const signature = await crypto.subtle.sign('Ed25519', keyPair.privateKey, new TextEncoder().encode(timestamp + body));
  return new Request('https://bot.example/interactions', {
    method: 'POST',
    headers: { 'X-Signature-Ed25519': toHex(signature), 'X-Signature-Timestamp': timestamp },
    body: tamper ? body.replace('}', ',"x":1}') : body,
  });
}

// Workers KVの最小限のインメモリ実装
function makeKv() {
  const store = new Map();
  return {
    store,
    get: async (key, type) => {
      const value = store.get(key);
      if (value === undefined) return null;
      return type === 'json' ? JSON.parse(value) : value;
    },
    put: async (key, value) => void store.set(key, value),
    delete: async (key) => void store.delete(key),
    list: async ({ prefix }) => ({
      keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    }),
  };
}

function press(customId, userId = 'user-1') {
  return { type: 3, member: { user: { id: userId } }, data: { custom_id: customId } };
}

async function call(interaction, env) {
  const response = await handleInteraction(await signedRequest(interaction), env);
  return { status: response.status, body: response.status === 200 ? await response.json() : null };
}

describe('handleInteraction', () => {
  it('署名が不正なリクエストは401で拒否する', async () => {
    const env = { DISCORD_PUBLIC_KEY: publicKeyHex, ABSENCES: makeKv() };
    const response = await handleInteraction(await signedRequest({ type: 1 }, { tamper: true }), env);
    expect(response.status).toBe(401);
  });

  it('PINGにはPONGを返す', async () => {
    const env = { DISCORD_PUBLIC_KEY: publicKeyHex };
    const { body } = await call({ type: 1 }, env);
    expect(body).toEqual({ type: 1 });
  });

  it('欠席ボタンで押した本人の記録を追加し、本人にだけ回数を返す', async () => {
    const env = { DISCORD_PUBLIC_KEY: publicKeyHex, ABSENCES: makeKv() };

    await call(press('absent:2026-07-06:授業A'), env);
    const { body } = await call(press('absent:2026-07-13:授業A'), env);

    expect(body.type).toBe(4);
    expect(body.data.flags).toBe(64);
    expect(body.data.content).toContain('計2回');
    expect(body.data.components[0].components[0].custom_id).toBe('undo:2026-07-13:授業A');
    expect(JSON.parse(env.ABSENCES.store.get('absences:user-1:授業A'))).toEqual(['2026-07-06', '2026-07-13']);
  });

  it('同じ日を二重に押しても1回として数える', async () => {
    const env = { DISCORD_PUBLIC_KEY: publicKeyHex, ABSENCES: makeKv() };

    await call(press('absent:2026-07-06:授業A'), env);
    const { body } = await call(press('absent:2026-07-06:授業A'), env);

    expect(body.data.content).toContain('記録済み');
    expect(body.data.content).toContain('計1回');
  });

  it('記録はユーザーごとに分かれる', async () => {
    const env = { DISCORD_PUBLIC_KEY: publicKeyHex, ABSENCES: makeKv() };

    await call(press('absent:2026-07-06:授業A', 'user-1'), env);
    await call(press('absent:2026-07-13:授業A', 'user-1'), env);
    const { body } = await call(press('absent:2026-07-06:授業A', 'user-2'), env);

    expect(body.data.content).toContain('計1回');
    const summary = await call(press('summary', 'user-2'), env);
    expect(summary.body.data.content).toContain('授業A**: 1回');
  });

  it('DMなどmemberがない場合はuser.idで記録する', async () => {
    const env = { DISCORD_PUBLIC_KEY: publicKeyHex, ABSENCES: makeKv() };
    await call({ type: 3, user: { id: 'dm-user' }, data: { custom_id: 'absent:2026-07-06:授業A' } }, env);
    expect(env.ABSENCES.store.has('absences:dm-user:授業A')).toBe(true);
  });

  it('取り消しボタンでその日の記録を消し、本人向けメッセージを書き換える', async () => {
    const env = { DISCORD_PUBLIC_KEY: publicKeyHex, ABSENCES: makeKv() };

    await call(press('absent:2026-07-06:授業A'), env);
    const { body } = await call(press('undo:2026-07-06:授業A'), env);

    expect(body.type).toBe(7);
    expect(body.data.content).toContain('取り消しました');
    expect(body.data.content).toContain('計0回');
    expect(body.data.components).toEqual([]);
    expect(env.ABSENCES.store.has('absences:user-1:授業A')).toBe(false);
  });

  it('欠席回数ボタンで本人の授業ごとの回数と日付を返す', async () => {
    const env = { DISCORD_PUBLIC_KEY: publicKeyHex, ABSENCES: makeKv() };

    await call(press('absent:2026-07-06:授業B'), env);
    await call(press('absent:2026-07-06:授業A'), env);
    await call(press('absent:2026-07-13:授業A'), env);
    const { body } = await call(press('summary'), env);

    expect(body.data.flags).toBe(64);
    expect(body.data.content).toContain('**授業A**: 2回 (7/6, 7/13)');
    expect(body.data.content).toContain('**授業B**: 1回 (7/6)');
    expect(body.data.content.indexOf('授業A')).toBeLessThan(body.data.content.indexOf('授業B'));
  });

  it('記録がない場合はその旨を返す', async () => {
    const env = { DISCORD_PUBLIC_KEY: publicKeyHex, ABSENCES: makeKv() };
    const { body } = await call(press('summary'), env);
    expect(body.data.content).toContain('まだありません');
  });

  it('KVが未設定ならエラーを本人にだけ返す', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = { DISCORD_PUBLIC_KEY: publicKeyHex };
    const { body } = await call(press('absent:2026-07-06:授業A'), env);
    expect(body.data.flags).toBe(64);
    expect(body.data.content).toContain('設定されていません');
    errorSpy.mockRestore();
  });

  it('授業名にコロンを含んでも正しく解析する', async () => {
    const env = { DISCORD_PUBLIC_KEY: publicKeyHex, ABSENCES: makeKv() };
    await call(press('absent:2026-07-06:演習: 応用編'), env);
    expect(env.ABSENCES.store.has('absences:user-1:演習: 応用編')).toBe(true);
  });
});
