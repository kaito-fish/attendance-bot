// Discordのボタン(message components)の組み立てとcustom_idの解析
// custom_id形式: 'absent:<YYYY-MM-DD>:<授業名>' / 'undo:<YYYY-MM-DD>:<授業名>' / 'summary'

const CUSTOM_ID_MAX_LENGTH = 100; // Discordの上限

const COMPONENT_ACTION_ROW = 1;
const COMPONENT_BUTTON = 2;
const BUTTON_STYLE_SECONDARY = 2;
const BUTTON_STYLE_DANGER = 4;

function button(label, customId, style) {
  return { type: COMPONENT_BUTTON, style, label, custom_id: customId };
}

function absenceCustomId(action, date, className) {
  return `${action}:${date}:${className}`;
}

// 授業名が長すぎてcustom_idの上限を超える場合はnull(ボタンを付けられない)
export function buildNotificationComponents(className, date) {
  const absentId = absenceCustomId('absent', date, className);
  if (absentId.length > CUSTOM_ID_MAX_LENGTH) return null;
  return [
    {
      type: COMPONENT_ACTION_ROW,
      components: [
        button('❌ 欠席した', absentId, BUTTON_STYLE_DANGER),
        button('📊 自分の欠席回数', 'summary', BUTTON_STYLE_SECONDARY),
      ],
    },
  ];
}

export function buildUndoComponents(className, date) {
  return [
    {
      type: COMPONENT_ACTION_ROW,
      components: [button('↩️ 取り消す', absenceCustomId('undo', date, className), BUTTON_STYLE_SECONDARY)],
    },
  ];
}

export function parseCustomId(customId) {
  if (customId === 'summary') return { action: 'summary' };
  const match = /^(absent|undo):(\d{4}-\d{2}-\d{2}):(.+)$/s.exec(customId ?? '');
  if (!match) return null;
  return { action: match[1], date: match[2], className: match[3] };
}
