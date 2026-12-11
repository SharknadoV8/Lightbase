# 現像室 (Lightbase) — GitHub Pages版

Lightroom風の写真現像Webアプリ。プリセット・スライダー・書き出し・テキスト入出力はすべてブラウザ内で完結します。

## 構成

- `index.html` — アプリ本体（レイアウト・現像エンジン・プリセット）
- `assets/liquid-glass.js` — Liquid Glass UIエンジン（React + WebGL2）
  - 1つのWebGL2コンテキストがページ上の全ガラス面を描画し、背景写真の屈折・縁のスペキュラハイライト・色収差・ポインタでの膨らみ（バネ物理）を実装
  - レイアウトや配置は従来のまま、質感だけを底上げする設計。ガラスは既存DOMの上に重なるcanvasなので、マークアップはそのまま
  - 静止時はレンダーループが完全に停止。WebGL2非対応・reduced motionではCSSのガラス見た目にフォールバック
  - React 18 はCDN（unpkg）から読み込み。ビルド不要
- `assets/sample-*.jpg` — サンプル写真（ライブラリ版と同じ猫／夜の街／ポートレート）

## 開発・公開

ビルド工程はありません。ファイルを編集してpushすれば、そのままGitHub Pagesに反映されます。

```sh
git add -A
git commit -m "..."
git push
```

ローカル確認は任意の静的サーバーで:

```sh
python3 -m http.server 8000
# http://localhost:8000 を開く
```
