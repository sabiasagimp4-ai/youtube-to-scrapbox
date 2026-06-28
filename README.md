# YouTube to Obsidian / Scrapbox

動画・SNS投稿を開いた状態でアイコンをクリックするだけで、メタデータ・クレジット・サムネイルを **Obsidian** または **Scrapbox** に自動保存するChrome拡張機能。

---

## 対応プラットフォーム

| プラットフォーム | タイトル | チャンネル | 投稿日 | サムネイル | クレジット抽出 |
|---|---|---|---|---|---|
| YouTube | ✅ | ✅ | ✅ | ✅ Gyazo | ✅ LLM |
| ニコニコ動画 | ✅ | ✅ | ✅ | ✅ Gyazo | ✅ LLM |
| Vimeo | ✅ | ✅ | ✅ | ✅ Gyazo | ✅ LLM |
| Instagram | ✅ | ✅ | — | ✅ Gyazo | ✅ LLM |
| Twitter / X | ✅ | ✅ | — | ✅ Gyazo | — |

Twitter GIFは動画ではなくGIFとして保存されます（`.mp4` 直リンク埋め込み）。

---

## 出力先

### Obsidian
- Advanced URI プラグイン経由でVaultにMarkdownファイルを作成
- ローカル保存のみ

### Scrapbox
- Scrapboxページとして保存（重複チェックあり）
- ページ内の人物名を既存Scrapboxページに自動リンク
- 保存のたびにDiscord Webhookへ通知（任意）

---

## 保存されるページ形式

### Obsidian（YouTube）
```markdown
#リファレンス

![](https://www.youtube.com/watch?v=xxxxxxx)

---
URL : https://www.youtube.com/watch?v=xxxxxxx
動画クレジット : Direction: 山田太郎
                 Illustration: 鈴木花子
投稿者 : チャンネル名
ジャンル : 
感想 : 
```

### Scrapbox（YouTube以外はmovie :）
```
動画タイトル
[サムネイルGyazo画像URL]
[動画URL]
動画クレジット :  Direction: 山田太郎
movie : チャンネル名
投稿日 : 2024-01-01
```

クレジット内の人物名はScrapboxの既存ページと照合され、一致すれば `[名前]` の形で自動リンクされます。

---

## インストール

1. `chrome://extensions/` を開く
2. **デベロッパーモード** をON
3. **「パッケージ化されていない拡張機能を読み込む」** → このフォルダを選択

---

## 設定項目

拡張機能アイコン → ⚙ 設定 から設定します。

### 出力先
| 項目 | 説明 |
|------|------|
| 出力先 | `obsidian` または `scrapbox` を選択 |

### Obsidian
| 項目 | 説明 | 例 |
|------|------|----|
| Vault 名 | ObsidianのVault名 | `my-vault` |
| 保存先パス | Vault内の保存先パス | `Notes/YouTube` |
| Obsidian API Key | Local REST API プラグインのキー | |
| Obsidian API Port | Local REST API のポート | `27124` |

### Scrapbox
| 項目 | 説明 | 例 |
|------|------|----|
| プロジェクト名 | ScrapboxプロジェクトのURL上の名前 | `myproject` |
| 名前マッピングページ | 表記ゆれ定義ページのタイトル | `名前マッピング` |
| Gyazo Access Token | サムネイル画像のアップロードに使用 | |
| Discord Webhook URL | 保存通知の送信先（空欄で無効） | |

### AIプロバイダー（クレジット抽出）
| プロバイダー | 設定 |
|---|---|
| ローカル (LM Studio) | サーバーURL・モデル名 |
| OpenRouter | APIキー・モデル名 |
| Gemini | APIキー・モデル名 |

---

## Scrapbox 名前リンク機能

クレジット欄の人物名をScrapboxの既存ページタイトルと照合し、一致した場合に `[正式名]` としてリンクします。

### 照合ロジック

1. **完全一致**（大文字小文字無視）: 最優先で一致
2. **名前マッピングページ**: 手動で表記ゆれを定義
3. **文字重複率（Dice係数 ≥ 0.9）**: ローマ字名の自動ゆれ対応

### 名前マッピングページの書き方

Scrapboxプロジェクト内に `名前マッピング`（設定で変更可）というページを作成し、以下の形式で記述します：

```
正式名, 別名1, 別名2
山口駿, Shun Yamaguchi, Yamaguchi Shun
田中太郎, Taro Tanaka
```

- 1行目が正式名（Scrapboxページのタイトルと一致している必要があります）
- 2つ目以降が別名（カンマまたは読点 `、` で区切る）
- このページ自体が `persistent: true` である必要があります（一度でも保存すればOK）

---

## ファイル構成

```
youtube-to-obsidian/
├── manifest.json          # 拡張機能の定義（権限・content_scripts）
├── background.js          # メインロジック（API呼び出し・Scrapbox保存・名前リンク）
├── popup.html / popup.js  # ポップアップUI
├── options.html / options.js  # 設定画面
├── content.js             # YouTube用コンテンツスクリプト
├── content-niconico.js    # ニコニコ動画用
├── content-vimeo.js       # Vimeo用（ld+json解析）
└── content-instagram.js   # Instagram用（DOM解析）
```

### background.js 主要関数

| 関数 | 役割 |
|------|------|
| `fetchScrapboxNameMap()` | 名前マッピングページを取得・パース |
| `buildScrapboxLinkTargets()` | 全ページタイトル＋マッピングからリンク対象Mapを構築 |
| `linkify()` | テキスト内の名前を `[名前]` に置換（大文字小文字無視） |
| `charOverlapRatio()` | Dice係数で文字重複率を計算（ローマ字ゆれ検出） |
| `applyScrapboxLinks()` | クレジット行に名前リンクを適用 |
| `scrapboxPageExists()` | 重複チェック（`persistent: true` で判定） |
| `saveToScrapboxChecked()` | 重複確認→保存→Discord通知 |
| `notifyDiscord()` | Discord Webhookに通知を送信 |
| `captureTweetMedia()` | ツイートのメディア（動画/GIF）を検出 |

---

## トラブルシューティング

| 症状 | 対処 |
|------|------|
| LM Studioに接続できない | ServerタブでRunning状態か確認。CORS有効化を確認 |
| クレジットが「なし」 | 概要欄にクレジット記載がない、または概要欄が折りたたまれている |
| Scrapboxが全て重複判定 | ページが `persistent: true` でない（一度も保存していない） |
| 名前がリンクされない | マッピングページが存在しないか、ページ名が完全一致していない |
| Discordに通知が来ない | Webhook URLが正しいか確認 |
| content.jsと通信できない | ページをリロードしてから再試行 |
