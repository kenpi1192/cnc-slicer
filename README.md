# CNC Slicer — LY-2030 / Mach3 向け かんたん CAM

3D プリンタのスライサー (Orca Slicer など) の感覚で使える、ホビー CNC 用のスライスソフトです。
DXF / SVG / STL / 3MF を読み込んで、材料・板厚・エンドミルを選び「スライス」を押すだけで、Mach3 用の `.tap` (G コード) を作ります。

![削りシミュレーション](docs/screenshot-simulation.png)

| ① 準備 (読み込み・自動認識) | ② プレビュー (ツールパス) |
|---|---|
| ![準備画面](docs/screenshot-prepare.png) | ![プレビュー画面](docs/screenshot-preview.png) |


## ダウンロード

[Releases](https://github.com/kenpi1192/cnc-slicer/releases) から `CNCSlicer-x.y.z-mac.zip` を取得し、解凍した **CNC Slicer.app** をアプリケーションフォルダへ。
(macOS 13 以降、Apple Silicon / Intel 両対応)

> 署名・公証していないため、初回は **右クリック → 開く** で起動してください。
> それでも開けない場合: `xattr -dr com.apple.quarantine "/Applications/CNC Slicer.app"`

## できること

- **読み込み**: DXF (LINE / ARC / CIRCLE / LWPOLYLINE / SPLINE / ELLIPSE / ブロック)、SVG、STL / 3MF (板もの・3D、Orca / Bambu Studio のプロジェクト 3MF も可、オブジェクトごとに部品化)。ドラッグ&ドロップ可
- **STL の自動配置**: 斜めや縦に置かれたモデルも、一番広い平らな面を底にして寝かせ、XY の向きもそろえます
- **機種**: LY-2030 (X200 × Y300、初期値) / LY-3020 (X300 × Y200) / カスタム
- **自動認識**: 外形 → 外周カット (タブ付き)、穴 → 内周カット / 突き / 位置マーク、STL の段差 → ポケット
- **工具**: 2 / 3 / 4mm の 2枚刃フラットエンドミルを登録済み (追加・編集可)。入らない穴には細い工具を自動割り当て
- **加工条件**: 材料 (アルミ、アクリル、ポリカ、POM、MDF、木材、塩ビ/ABS、CFRP) と工具径から回転数・送り・切り込み速度・切込み深さを自動設定。手動で上書き可、1刃送りを表示
- **加工方法**: ダウン/アップカット、ランプ進入、仕上げパス、貫通時の捨て板切り込み、タブ (数・幅・高さ)、ペック穴あけ、面出し、小さな抜き穴の全削り
- **高さ**: 退避高さ・安全高さを板厚から自動設定 (手動も可)
- **3D**: STL の 3D 形状は等高線荒取り + 等高線/平行仕上げ
- **シミュレーション**: 削れていく様子を 3D で再生 (×1〜×1000、スライダーで任意の時点へ)、ツールパス表示、推定加工時間
- **書き出し**: Mach3 用 `.tap`。工具ごとに別ファイル or M0 で一時停止する 1 ファイル。原点 (左下 / 中心 / 左上、Z = 上面 / 捨て板面)、円弧 G2/G3、行番号を選択可
- 部品の数量・回転・ドラッグ移動・自動配置、プロジェクト保存 (`.cncproj`)、かんたん図形 (長方形板・円板)

DXF のレイヤー名で指定もできます: `POCKET_1.5` (深さ 1.5mm のポケット)、`ENGRAVE_0.3` (彫刻)、`IGNORE` (無視)。

## Mach3 での使い方

1. XY: 素材の左下 (手前左) に工具中心を合わせて Zero X / Zero Y
2. Z: 工具先端を素材上面に合わせて Zero Z
3. `.tap` を Load G-Code → Cycle Start
4. 工具を替えたら Z を合わせ直す (工具ごとに別ファイルが推奨)

初回は Z を浮かせた空運転で動きを確認してください。加工条件は控えめな初期値ですが、機械やエンドミルの状態に合わせて調整してください。

## 構成

| 場所 | 内容 |
|---|---|
| `mac/` | Swift (SwiftUI + WKWebView) の Mac アプリ。メニュー、ファイルを開く/保存パネル、Finder からの関連付け |
| `src/core/` | CAM エンジン (JavaScript): 形状認識、ツールパス、G コード、シミュレーション |
| `src/import/` | DXF / SVG / STL / 3MF 読み込み |
| `src/view/`, `src/ui/` | 3D 表示 (three.js) と画面 |
| `tests/` | 削り込みチェック付きのテスト (`npm test`) |

## ビルド

```bash
npm install
npm test                          # エンジンのテスト
./mac/scripts/build-app.sh 0.1.0  # build/CNC Slicer.app と zip を作成
npm run dev                       # ブラウザ版を http://localhost:5173 で開発
```

ブラウザ版は `npm run build` で `dist/CNCSlicer.html` (1ファイル) になり、Windows の Mach3 PC でもブラウザで開けます。

## ライセンス

MIT。three.js (MIT)、Clipper (Boost Software License) を利用しています。
