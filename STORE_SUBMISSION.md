# Chrome Web Store 公開・審査申請ガイド（Amazon版 v1.5.0 最新版）

- **Chrome Web Store URL**: `https://chromewebstore.google.com/detail/olhecjhlhnjdpdbfieddmcckhnlkliia`
- **公式サイト（LP）URL**: `https://fk7ryu.github.io/amazon-invoice-pro-jp/`
- **プライバシーポリシーURL**: `https://fk7ryu.github.io/amazon-invoice-pro-jp/privacy.html`

---

## 1. ストア掲載用テキスト（Chrome Web Store「ストアの掲載情報」コピペ用）

### 詳細説明（v1.4.0 結合PDF・ZIP・会計ソフトCSV対応版）
```text
確定申告や月次経理、経費精算で毎回Amazon.co.jpの注文履歴から領収書・適格請求書を1枚ずつ開いてPDF保存・リネームする作業をワンクリックで自動化します。
個人アカウントはもちろん、Amazon Business（法人・個人事業主アカウント）やKindle本などのデジタル注文にも対応しています。

【主な機能】
■ 領収書・適格請求書（インボイス）の一括保存（個別PDF / 1つの結合PDF / ZIP）
・指定したページ数や期間（開始日〜終了日）の注文をスキャンし、チェックした注文だけをまとめて保存します。
・適格請求書（インボイス）の原本PDFがある注文は、原本PDFを優先して取得します。
・保存形式は「個別PDF」「1つのPDFファイルに結合して保存（1ページ目に対象期間・合計金額・明細一覧の表紙サマリー表を自動追加可能）」「1つのZIPファイルにまとめて保存」の3種類から選べます。

■ 会計ソフト別CSVの同時出力（Proプラン）
・標準一覧（Excel確認用）に加え、「freee会計」「マネーフォワード クラウド会計」「弥生会計」のインポート形式に合わせたUTF-8（BOM付き）CSVを出力します。Windows / MacのExcelでも文字化けせずそのまま開けます。

■ ファイル名の自動リネーム＆月別フォルダ分け（電子帳簿保存法の整理に便利）
・「20261201_3980円_Amazon_注文番号.pdf」のように日付・金額・注文番号・商品名を含めたファイル名へ自動整形します。
・プリセットから1クリックで「年/月別フォルダ分け」や「freee・マネーフォワード向け命名形式」に切り替え可能です。

■ 取得済み注文のスキップ＆検索フィルタ・合計金額表示
・一度保存した注文番号を記録し、毎月の経理作業での重複ダウンロードを防ぎます。
・スキャン結果から商品名・注文番号で絞り込み検索ができ、選択中の件数と合計金額をリアルタイムで確認できます。

【料金プラン】
・無料プラン：月10件まで個別PDF・結合PDF・ZIP一括保存が可能（毎月自動リセット）
・Proプラン：個別PDF・結合PDF・ZIP一括保存が無制限 ＋ 会計ソフト別CSV出力（freee / マネーフォワード / 弥生会計 / 標準一覧）

【プライバシーとセキュリティ】
・注文履歴や領収書データはすべてお使いのChromeブラウザ内（ローカル環境）のみで処理され、外部サーバーへ送信・保存されることは一切ありません。

【姉妹ツール】
・楽天市場・楽天ブックス対応の「楽天領収書一括ダウンローダー」も公開中です。
https://chromewebstore.google.com/detail/jngiplcihhpbmdhkjkhfkcjahlagflan
```

---

## 2. 審査フォーム用回答テンプレート（権限・単一目的）

### Single purpose description（単一目的の説明）
> Batch-collects order receipts and tax invoices from Amazon.co.jp order history pages, saves them as individual PDFs, a single merged PDF, or a ZIP archive with customizable filenames, and optionally exports a bookkeeping CSV.

### Permission justifications（各権限の理由）
- **`downloads`**
  - Used to save downloaded/generated receipt PDF files, merged PDFs, ZIP archives, and summary CSV files directly into the user's Downloads folder with formatted filenames.
- **`storage`**
  - Used to persist user preferences (output mode, filename template, date filters), downloaded order IDs to prevent duplicates, and monthly free-tier usage count locally.
- **`tabs`**
  - Used to open receipt print pages sequentially in a background tab so they can be rendered and exported as PDFs, and to run an internal extension helper tab for large Blob downloads.
- **`debugger`**
  - Used solely to invoke the `Page.printToPDF` Chrome DevTools Protocol command on the temporary background receipt tab to generate clean A4 PDFs without triggering interactive print dialogs. The debugger is detached immediately after processing and never inspects or transmits user browsing data.
- **`notifications`**
  - Used to notify the user when a batch PDF download job completes or encounters an error.
- **`host_permissions` (`https://www.amazon.co.jp/*`)**
  - Required to read order metadata (date, order ID, price, receipt URL) from Amazon.co.jp order history pages and fetch receipt/invoice documents using the user's authenticated session.
