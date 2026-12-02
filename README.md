# attendance-bot

授業ごとに設定した曜日・時刻に、Discordへ出席確認の通知を送るBotです。
Cloudflare Workers の Cron Triggers を使って定期実行します。

## なぜCloudflare Workersか

- **Cron Triggers を標準搭載** — サーバーレスの定期実行環境を用意しなくても、`wrangler.toml` に cron 式を書くだけでスケジュール実行できる
- **Secrets管理が組み込み** — Discord Webhook URLのような機密情報を `wrangler secret` でコードに含めずに管理できる
- **トリガーの時刻精度が高い** — GAS(Google Apps Script)の時間主導型トリガーは指定時刻からのずれが数分〜十数分単位で発生しうるが、Cloudflare Workersの Cron Triggers は指定時刻通りに近い精度で発動する

## 構成

```
worker/
  index.js           # scheduledイベントのエントリポイント
  notify.js          # 通知対象の判定・Discordへの送信処理
  interactions.js    # 欠席ボタンが押されたときの処理(Discord Interactions Endpoint)
  absences.js        # 欠席記録の保存・集計(Workers KV)
  components.js      # ボタンの組み立てとcustom_idの解析
  config.example.js  # 設定ファイルのテンプレート(コピーしてconfig.jsを作る)
wrangler.example.toml # wrangler.tomlのテンプレート
```

`worker/config.js` と `wrangler.toml` は `.gitignore` で除外されているため、各自のテンプレートからコピーして作成してください。

## セットアップ

### 1. 依存パッケージのインストール

```sh
npm install
```

### 2. 設定ファイルの作成

```sh
cp worker/config.example.js worker/config.js
cp wrangler.example.toml wrangler.toml
```

`worker/config.js` の `CLASSES` に、通知したい授業を追加・編集します。

```js
CLASSES: [
  { name: '授業名A', url: 'https://example.com/classA', dayOfWeek: 'Mon', hour: 9, minute: 0, until: '2026-08-07' },
],
```

- `dayOfWeek` は `'Sun'` `'Mon'` `'Tue'` `'Wed'` `'Thu'` `'Fri'` `'Sat'` の3文字略称 (JST、大文字小文字は不問)
- `hour` / `minute` はJSTの時刻
- `from` / `until` (任意、`'YYYY-MM-DD'`、両端含む) で学期などの有効期間を指定できる。期間外は通知されない

このほか、全体設定として以下が使えます。

- `SKIP_JP_HOLIDAYS: true` — 日本の祝日([holidays-jp](https://holidays-jp.github.io/) API)は通知をスキップする(祝日にも授業がある場合は `false` のまま)
- `EXCLUDE_DATES: ['2026-08-13', { from: '2026-12-26', until: '2027-01-07' }]` — 休講日など、通知をスキップする日。`{ from, until }` で期間(両端含む)も指定できる
- `SUBSTITUTE_DATES: [{ date: '2026-11-04', dayOfWeek: 'Mon' }]` — 振替授業など、特定の日付だけ別の曜日の時間割を適用する(例: 11/4(水)に月曜日の`CLASSES`を実施)。`generate:crons` の再実行が必要

### 3. Cron Triggers の生成

`wrangler.toml` の `[triggers].crons` は `config.js` の `CLASSES` から自動生成されます(JST→UTC変換もスクリプトが行うため、手で書く必要はありません)。

```sh
npm run generate:crons
```

`npm run deploy` の際にも自動実行されるため、通常は `config.js` を編集してデプロイするだけで同期されます。

### 4. Discord Webhook URLの設定

Webhook URLはコードに含めず、Wrangler Secretとして登録します。

```sh
npm run secret:webhook
```

送信失敗時に別チャンネルへ通知したい場合は、管理者向けWebhook URLも登録します(任意)。

```sh
npm run secret:admin-webhook
```

### 5. 欠席ボタン(任意)

通知に「❌ 欠席した」「📊 自分の欠席回数」ボタンを付け、押した人ごとに授業別の欠席回数を記録できます。
返信は押した本人にだけ表示され(ephemeral)、記録直後は「↩️ 取り消す」ボタンで取り消せます。同じ日を二重に押しても1回として数えます。

Webhookではボタン操作を受け取れないため、Discordアプリ(Bot)経由で送信する設定が必要です。

1. [Discord Developer Portal](https://discord.com/developers/applications) でアプリを作成し、Botを通知先のサーバーに招待する(権限: `View Channel` / `Send Messages`)
2. 欠席記録用のKVを作成し、表示された `id` を `wrangler.toml` の `[[kv_namespaces]]` に設定する

   ```sh
   npx wrangler kv namespace create ABSENCES
   ```

3. Secretを登録する

   ```sh
   npm run secret:bot-token    # Bot > Token
   npm run secret:channel-id   # 通知先チャンネルのID(開発者モードで右クリック→IDをコピー)
   npm run secret:public-key   # General Information > Public Key
   ```

4. `npm run deploy` 後、Developer Portal の General Information > **Interactions Endpoint URL** に `https://<workerのURL>/interactions` を設定して保存する(保存時にDiscordが署名検証付きの疎通確認を行う)

`DISCORD_BOT_TOKEN` と `DISCORD_CHANNEL_ID` が設定されているとBot経由(ボタン付き)、未設定なら従来どおり `WEBHOOK_URL` 経由(ボタンなし)で送信します。
欠席記録は授業名(`CLASSES` の `name`)をキーにしているため、授業名を変えると記録は別扱いになります。

## 開発・デプロイ

```sh
npm run dev      # ローカルで起動 (wrangler dev)
npm run deploy   # Cloudflare Workersへデプロイ
npm run tail     # 本番ログをtail
```

ローカルでscheduledイベントを発火させて動作確認する場合は、以下のように実行します。

```sh
npx wrangler dev --test-scheduled
```
