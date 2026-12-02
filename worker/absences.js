// 欠席記録の保存(Workers KV)。ユーザーごと・授業ごとに欠席した日付の配列を持つ
// キー: absences:<DiscordユーザーID>:<授業名>  値: ['YYYY-MM-DD', ...] (昇順・重複なし)

const KEY_PREFIX = 'absences:';

function keyOf(userId, className) {
  return `${KEY_PREFIX}${userId}:${className}`;
}

async function readDates(kv, key) {
  const dates = await kv.get(key, 'json');
  return Array.isArray(dates) ? dates : [];
}

async function writeDates(kv, key, dates) {
  if (dates.length === 0) {
    await kv.delete(key);
  } else {
    await kv.put(key, JSON.stringify(dates));
  }
}

// 欠席を記録する。同じ日を二重に記録しても1回として数える。記録後の欠席回数を返す
export async function addAbsence(kv, userId, className, date) {
  const key = keyOf(userId, className);
  const dates = await readDates(kv, key);
  const alreadyRecorded = dates.includes(date);
  if (!alreadyRecorded) {
    dates.push(date);
    dates.sort();
    await writeDates(kv, key, dates);
  }
  return { count: dates.length, alreadyRecorded };
}

// 欠席記録を取り消す。取り消し後の欠席回数を返す
export async function removeAbsence(kv, userId, className, date) {
  const key = keyOf(userId, className);
  const dates = await readDates(kv, key);
  const next = dates.filter((d) => d !== date);
  if (next.length !== dates.length) await writeDates(kv, key, next);
  return { count: next.length };
}

// ユーザーの全授業の欠席記録を [{ className, dates }] で返す(授業名順)
export async function listAbsences(kv, userId) {
  const prefix = `${KEY_PREFIX}${userId}:`;
  const keys = [];
  let cursor;
  do {
    const page = await kv.list({ prefix, cursor });
    keys.push(...page.keys.map((k) => k.name));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  const records = await Promise.all(
    keys.map(async (key) => ({ className: key.slice(prefix.length), dates: await readDates(kv, key) }))
  );
  return records.filter((r) => r.dates.length > 0).sort((a, b) => a.className.localeCompare(b.className, 'ja'));
}
