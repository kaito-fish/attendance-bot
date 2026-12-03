import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchNotifications } from './notify.js';

function makeConfig(classes) {
  return {
    BOT_NAME: 'テストBot',
    BOT_AVATAR_URL: '',
    MESSAGE: '📋 出席確認です。',
    CLASSES: classes,
  };
}

const env = { WEBHOOK_URL: 'https://discord.example/webhook' };

function makeResponse({ status = 204, body = '', json } = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => body,
    json: async () => {
      if (json === undefined) throw new Error('not json');
      return json;
    },
    headers: { get: () => null },
  };
}

describe('dispatchNotifications', () => {
  let fetchMock;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(makeResponse());
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('JSTの曜日・時刻が一致する授業に通知を送る', async () => {
    // UTC 2026-07-06(月) 00:00 = JST 月曜 09:00
    const now = new Date('2026-07-06T00:00:00Z');
    const config = makeConfig([
      { name: '授業A', url: 'https://example.com/a', dayOfWeek: 'Mon', hour: 9, minute: 0 },
    ]);

    await dispatchNotifications(config, env, now);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(env.WEBHOOK_URL);
    const payload = JSON.parse(init.body);
    expect(payload.username).toBe('テストBot');
    expect(payload.content).toContain('授業A');
    expect(payload.content).toContain('https://example.com/a');
    expect(payload.avatar_url).toBeUndefined();
  });

  it('UTCとJSTで日付をまたぐ場合もJST基準で判定する', async () => {
    // UTC 2026-07-07(火) 15:30 = JST 水曜 00:30
    const now = new Date('2026-07-07T15:30:00Z');
    const config = makeConfig([
      { name: '深夜講義', dayOfWeek: 'Wed', hour: 0, minute: 30 },
    ]);

    await dispatchNotifications(config, env, now);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('曜日・時刻が一致しない授業には送らず、警告ログを出す', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const now = new Date('2026-07-06T00:00:00Z'); // JST 月曜 09:00
    const config = makeConfig([
      { name: '火曜の授業', dayOfWeek: 'Tue', hour: 9, minute: 0 },
      { name: '月曜10時の授業', dayOfWeek: 'Mon', hour: 10, minute: 0 },
      { name: '月曜9時30分の授業', dayOfWeek: 'Mon', hour: 9, minute: 30 },
    ]);

    await dispatchNotifications(config, env, now);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toContain('Mon 9:00');
    warnSpy.mockRestore();
  });

  it('minute省略時は0分として扱う', async () => {
    const now = new Date('2026-07-06T00:00:00Z'); // JST 月曜 09:00
    const config = makeConfig([
      { name: 'minute省略', dayOfWeek: 'Mon', hour: 9 },
    ]);

    await dispatchNotifications(config, env, now);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('dayOfWeekは大文字小文字を区別しない', async () => {
    const now = new Date('2026-07-06T00:00:00Z'); // JST 月曜 09:00
    const config = makeConfig([
      { name: '大文字表記', dayOfWeek: 'MON', hour: 9, minute: 0 },
    ]);

    await dispatchNotifications(config, env, now);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('BOT_AVATAR_URL設定時はavatar_urlを含める', async () => {
    const now = new Date('2026-07-06T00:00:00Z');
    const config = {
      ...makeConfig([{ name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 }]),
      BOT_AVATAR_URL: 'https://example.com/avatar.png',
    };

    await dispatchNotifications(config, env, now);

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.avatar_url).toBe('https://example.com/avatar.png');
  });

  it('同時刻に複数授業がマッチした場合は間隔を空けて全件送る', async () => {
    vi.useFakeTimers();
    const now = new Date('2026-07-06T00:00:00Z');
    const config = makeConfig([
      { name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 },
      { name: '授業B', dayOfWeek: 'Mon', hour: 9, minute: 0 },
    ]);

    const promise = dispatchNotifications(config, env, now);
    await vi.advanceTimersByTimeAsync(3000);
    await promise;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const contents = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).content);
    expect(contents[0]).toContain('授業A');
    expect(contents[1]).toContain('授業B');
  });

  it('送信失敗(fetch例外)でも他の処理を巻き込まず完了する', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockRejectedValue(new Error('network down'));
    const now = new Date('2026-07-06T00:00:00Z');
    const config = makeConfig([{ name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 }]);

    await expect(dispatchNotifications(config, env, now)).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('429が返ったらretry_afterを待って1回リトライする', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock
      .mockResolvedValueOnce(makeResponse({ status: 429, json: { retry_after: 0.5 } }))
      .mockResolvedValueOnce(makeResponse({ status: 204 }));
    const now = new Date('2026-07-06T00:00:00Z');
    const config = makeConfig([{ name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 }]);

    const promise = dispatchNotifications(config, env, now);
    await vi.advanceTimersByTimeAsync(500);
    await promise;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    warnSpy.mockRestore();
  });

  it('429以外のエラーレスポンスではリトライしない', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValue(makeResponse({ status: 500, body: 'server error' }));
    const now = new Date('2026-07-06T00:00:00Z');
    const config = makeConfig([{ name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 }]);

    await dispatchNotifications(config, env, now);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('送信失敗時、ADMIN_WEBHOOK_URLが設定されていれば管理者に通知する', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const adminEnv = { ...env, ADMIN_WEBHOOK_URL: 'https://discord.example/admin' };
    fetchMock.mockImplementation(async (url) =>
      url === adminEnv.ADMIN_WEBHOOK_URL
        ? makeResponse({ status: 204 })
        : makeResponse({ status: 500, body: 'server error' })
    );
    const now = new Date('2026-07-06T00:00:00Z');
    const config = makeConfig([{ name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 }]);

    await dispatchNotifications(config, adminEnv, now);

    const adminCall = fetchMock.mock.calls.find(([url]) => url === adminEnv.ADMIN_WEBHOOK_URL);
    expect(adminCall).toBeDefined();
    expect(JSON.parse(adminCall[1].body).content).toContain('授業A');
    errorSpy.mockRestore();
  });

  it('untilを過ぎた授業には送らない(fromは範囲内なら送る)', async () => {
    const now = new Date('2026-07-06T00:00:00Z'); // JST 月曜 09:00 (2026-07-06)
    const config = makeConfig([
      { name: '前期終了済み', dayOfWeek: 'Mon', hour: 9, minute: 0, until: '2026-07-05' },
      { name: '後期開始前', dayOfWeek: 'Mon', hour: 9, minute: 0, from: '2026-10-01' },
      { name: '期間内', dayOfWeek: 'Mon', hour: 9, minute: 0, from: '2026-04-01', until: '2026-08-07' },
    ]);

    await dispatchNotifications(config, env, now);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).content).toContain('期間内');
  });

  it('until当日(境界)は送る', async () => {
    const now = new Date('2026-07-06T00:00:00Z'); // JST 2026-07-06
    const config = makeConfig([
      { name: '最終日', dayOfWeek: 'Mon', hour: 9, minute: 0, until: '2026-07-06' },
    ]);

    await dispatchNotifications(config, env, now);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('EXCLUDE_DATESに含まれる日は送らない', async () => {
    const now = new Date('2026-07-06T00:00:00Z'); // JST 2026-07-06
    const config = {
      ...makeConfig([{ name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 }]),
      EXCLUDE_DATES: ['2026-07-06'],
    };

    await dispatchNotifications(config, env, now);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('EXCLUDE_DATESの期間指定({ from, until })に含まれる日は送らない(両端含む)', async () => {
    const config = {
      ...makeConfig([{ name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 }]),
      EXCLUDE_DATES: [{ from: '2026-07-06', until: '2026-07-13' }],
    };

    await dispatchNotifications(config, env, new Date('2026-07-06T00:00:00Z')); // 開始日
    await dispatchNotifications(config, env, new Date('2026-07-13T00:00:00Z')); // 終了日
    expect(fetchMock).not.toHaveBeenCalled();

    await dispatchNotifications(config, env, new Date('2026-07-20T00:00:00Z')); // 期間後
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('SUBSTITUTE_DATESに該当する日は、その曜日の授業として送る', async () => {
    const now = new Date('2026-11-04T00:00:00Z'); // JST 水曜 09:00 (2026-11-04)
    const config = {
      ...makeConfig([
        { name: '月曜授業', dayOfWeek: 'Mon', hour: 9, minute: 0 },
        { name: '水曜授業', dayOfWeek: 'Wed', hour: 9, minute: 0 },
      ]),
      SUBSTITUTE_DATES: [{ date: '2026-11-04', dayOfWeek: 'Mon' }],
    };

    await dispatchNotifications(config, env, now);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).content).toContain('月曜授業');
  });

  it('SUBSTITUTE_DATESに該当しない日はそのままの曜日で判定する', async () => {
    const now = new Date('2026-11-11T00:00:00Z'); // JST 水曜 09:00 (2026-11-11、振替対象外)
    const config = {
      ...makeConfig([
        { name: '月曜授業', dayOfWeek: 'Mon', hour: 9, minute: 0 },
        { name: '水曜授業', dayOfWeek: 'Wed', hour: 9, minute: 0 },
      ]),
      SUBSTITUTE_DATES: [{ date: '2026-11-04', dayOfWeek: 'Mon' }],
    };

    await dispatchNotifications(config, env, now);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).content).toContain('水曜授業');
  });

  it('SKIP_JP_HOLIDAYS有効時、祝日は送らない', async () => {
    const now = new Date('2026-07-06T00:00:00Z'); // JST 2026-07-06
    fetchMock.mockImplementation(async (url) =>
      url.includes('holidays-jp')
        ? makeResponse({ status: 200, json: { '2026-07-06': 'テスト祝日' } })
        : makeResponse({ status: 204 })
    );
    const config = {
      ...makeConfig([{ name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 }]),
      SKIP_JP_HOLIDAYS: true,
    };

    await dispatchNotifications(config, env, now);

    expect(fetchMock.mock.calls.every(([url]) => url.includes('holidays-jp'))).toBe(true);
  });

  it('SKIP_JP_HOLIDAYS有効でも平日は送る', async () => {
    const now = new Date('2026-07-06T00:00:00Z');
    fetchMock.mockImplementation(async (url) =>
      url.includes('holidays-jp')
        ? makeResponse({ status: 200, json: { '2026-01-01': '元日' } })
        : makeResponse({ status: 204 })
    );
    const config = {
      ...makeConfig([{ name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 }]),
      SKIP_JP_HOLIDAYS: true,
    };

    await dispatchNotifications(config, env, now);

    expect(fetchMock.mock.calls.some(([url]) => url === env.WEBHOOK_URL)).toBe(true);
  });

  it('祝日データの取得に失敗した場合は送信側に倒す', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const now = new Date('2026-07-06T00:00:00Z');
    fetchMock.mockImplementation(async (url) => {
      if (url.includes('holidays-jp')) throw new Error('api down');
      return makeResponse({ status: 204 });
    });
    const config = {
      ...makeConfig([{ name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 }]),
      SKIP_JP_HOLIDAYS: true,
    };

    await dispatchNotifications(config, env, now);

    expect(fetchMock.mock.calls.some(([url]) => url === env.WEBHOOK_URL)).toBe(true);
    warnSpy.mockRestore();
  });

  it('ADMIN_WEBHOOK_URL未設定なら失敗してもWEBHOOK_URL以外に送らない', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValue(makeResponse({ status: 500, body: 'server error' }));
    const now = new Date('2026-07-06T00:00:00Z');
    const config = makeConfig([{ name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 }]);

    await dispatchNotifications(config, env, now);

    expect(fetchMock.mock.calls.every(([url]) => url === env.WEBHOOK_URL)).toBe(true);
    errorSpy.mockRestore();
  });

  describe('Bot API送信(DISCORD_BOT_TOKEN + DISCORD_CHANNEL_ID設定時)', () => {
    const botEnv = { ...env, DISCORD_BOT_TOKEN: 'bot-token', DISCORD_CHANNEL_ID: '123' };

    it('チャンネルへ欠席ボタン付きで送る', async () => {
      const now = new Date('2026-07-06T00:00:00Z'); // JST 2026-07-06(月) 09:00
      const config = makeConfig([{ name: '授業A', dayOfWeek: 'Mon', hour: 9, minute: 0 }]);

      await dispatchNotifications(config, botEnv, now);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://discord.com/api/v10/channels/123/messages');
      expect(init.headers.Authorization).toBe('Bot bot-token');
      const payload = JSON.parse(init.body);
      expect(payload.content).toContain('授業A');
      expect(payload.username).toBeUndefined();
      const customIds = payload.components[0].components.map((c) => c.custom_id);
      expect(customIds).toEqual(['absent:2026-07-06:授業A', 'summary']);
    });

    it('授業名が長すぎてcustom_idの上限を超える場合はボタンなしで送る', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const now = new Date('2026-07-06T00:00:00Z');
      const config = makeConfig([{ name: 'あ'.repeat(90), dayOfWeek: 'Mon', hour: 9, minute: 0 }]);

      await dispatchNotifications(config, botEnv, now);

      const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(payload.components).toBeUndefined();
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });
  });
});
