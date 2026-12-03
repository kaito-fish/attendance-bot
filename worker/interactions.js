// Discord Interactions Endpoint(ボタンが押されたときにDiscordから届くリクエスト)の処理
import { addAbsence, listAbsences, removeAbsence } from './absences.js';
import { buildUndoComponents, parseCustomId } from './components.js';

const INTERACTION_PING = 1;
const INTERACTION_MESSAGE_COMPONENT = 3;

const RESPONSE_PONG = 1;
const RESPONSE_CHANNEL_MESSAGE = 4;
const RESPONSE_UPDATE_MESSAGE = 7;

const FLAG_EPHEMERAL = 64; // 押した本人にだけ見えるメッセージ

function hexToBytes(hex) {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex ?? '')) return null;
  return Uint8Array.from(hex.match(/../g), (byte) => parseInt(byte, 16));
}

// Discordの署名(Ed25519)を検証する。検証できないリクエストは必ず拒否する(Discordの要件)
export async function verifyDiscordRequest(publicKeyHex, signatureHex, timestamp, body) {
  const publicKey = hexToBytes(publicKeyHex);
  const signature = hexToBytes(signatureHex);
  if (!publicKey || !signature || !timestamp) return false;

  try {
    const key = await crypto.subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, signature, new TextEncoder().encode(timestamp + body));
  } catch (err) {
    console.error('署名の検証に失敗しました:', err);
    return false;
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

function ephemeral(content, components = []) {
  return json({ type: RESPONSE_CHANNEL_MESSAGE, data: { content, flags: FLAG_EPHEMERAL, components } });
}

function formatDate(date) {
  const [, month, day] = date.split('-').map(Number);
  return `${month}/${day}`;
}

function formatSummary(records) {
  if (records.length === 0) return '📊 欠席の記録はまだありません。';
  const lines = records.map(
    ({ className, dates }) => `・**${className}**: ${dates.length}回 (${dates.map(formatDate).join(', ')})`
  );
  return ['📊 あなたの欠席回数', ...lines].join('\n');
}

async function handleComponent(interaction, env) {
  const userId = interaction.member?.user?.id ?? interaction.user?.id;
  const parsed = parseCustomId(interaction.data?.custom_id);
  if (!userId || !parsed) return ephemeral('⚠️ 不明な操作です。');

  if (!env.ABSENCES) {
    console.error('KV namespace ABSENCES がバインドされていません (wrangler.toml の kv_namespaces を確認)');
    return ephemeral('⚠️ 欠席記録の保存先が設定されていません。管理者に連絡してください。');
  }

  if (parsed.action === 'summary') {
    return ephemeral(formatSummary(await listAbsences(env.ABSENCES, userId)));
  }

  const { className, date } = parsed;

  if (parsed.action === 'absent') {
    const { count, alreadyRecorded } = await addAbsence(env.ABSENCES, userId, className, date);
    const head = alreadyRecorded
      ? `ℹ️ **${className}** (${formatDate(date)}) の欠席は記録済みです。`
      : `❌ **${className}** (${formatDate(date)}) の欠席を記録しました。`;
    return ephemeral(`${head}\nこの授業の欠席: 計${count}回`, buildUndoComponents(className, date));
  }

  // undo: 「取り消す」ボタンが付いた本人向けメッセージをそのまま書き換える
  const { count } = await removeAbsence(env.ABSENCES, userId, className, date);
  return json({
    type: RESPONSE_UPDATE_MESSAGE,
    data: {
      content: `↩️ **${className}** (${formatDate(date)}) の欠席記録を取り消しました。\nこの授業の欠席: 計${count}回`,
      components: [],
    },
  });
}

export async function handleInteraction(request, env) {
  const body = await request.text();
  const valid = await verifyDiscordRequest(
    env.DISCORD_PUBLIC_KEY,
    request.headers.get('X-Signature-Ed25519'),
    request.headers.get('X-Signature-Timestamp'),
    body
  );
  if (!valid) return new Response('Invalid request signature', { status: 401 });

  const interaction = JSON.parse(body);

  if (interaction.type === INTERACTION_PING) return json({ type: RESPONSE_PONG });

  if (interaction.type === INTERACTION_MESSAGE_COMPONENT) {
    try {
      return await handleComponent(interaction, env);
    } catch (err) {
      console.error('ボタン操作の処理に失敗しました:', err);
      return ephemeral('⚠️ 記録に失敗しました。時間をおいてもう一度試してください。');
    }
  }

  return new Response('Unsupported interaction type', { status: 400 });
}
