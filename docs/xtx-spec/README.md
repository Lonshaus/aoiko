# .xtx スキーマ（国税庁公式 W3C XSD）

aoiko が `.xtx` 出力を生成するために参照する国税庁公式 XML スキーマ（W3C XSD）を格納する。`scripts/build-xtx-schema.js` がこれらを解析し `src/tax-schema/2026/xtx-schema-*.generated.json` を生成する。

## 出典

- 配布元：国税庁 e-Tax「仕様公開資料」一覧 <https://www.e-tax.nta.go.jp/shiyo/shiyo3.htm>
- 元 CAB（`general/` と消費税の様式）：`e-tax19.CAB`「XMLスキーマ」 <https://www.e-tax.nta.go.jp/shiyo/download/e-tax19.CAB>（約9.3MB、令和8年5月18日版）
- 展開：`7z x e-tax19.CAB` → `19XMLスキーマ/{shohi,general}/`
- 取得日：2026-05-16（2026-05-20 に 5/18 更新版と照合済。当時の General / ITdefinition / ITreference / zeimusho / zeimoku はバイト単位で一致、更新は不要）
- `shohi/SHA020-009.xsd`・`shohi/SHB070-001.xsd`（消費税・2割特例用）、`shohi/SHB047-001.xsd`・`shohi/SHB067-001.xsd`（消費税・簡易課税用）、`shohi/SHA010-010.xsd`・`shohi/SHB017-002.xsd`・`shohi/SHB033-002.xsd`（消費税・一般課税用）は 2026-07-05 に同一 CAB から追加抽出
- `shohi/RSH0010-232.xsd`・`shohi/RSH0030-232.xsd`（消費税の個人手続、23.2.0 世代）は `e-tax19.CAB`（令和8年8月28日版、<https://www.e-tax.nta.go.jp/shiyo/ksk2/download/e-tax19.CAB>）の `19XMLスキーマ/shohi/` から抽出。国税庁は個人の令和8年分の申告に「令和8年9月30日以前に開始した課税期間用」を指定している（<https://www.nta.go.jp/taxes/tetsuzuki/shinsei/shinkoku/shohi/06.htm>）。`shohi/RSH0010-260.xsd`・`shohi/RSH0030-260.xsd`（26.0.0 世代、令和8年10月1日以後に開始する課税期間用）は同じ CAB から抽出して対照用に残している
- `shohi/RSH0010-261.xsd`・`shohi/RSH0030-261.xsd`（26.1.0 世代、令和8年10月1日以後に開始する課税期間用、令和9年1月4日受付開始）と、これらが include する `shohi/SHE020-007.xsd`・`shohi/SHE040-007.xsd`・`shohi/SHE080-007.xsd`・`shohi/SHE100-006.xsd` は、`e-taxall.CAB`（2026-11-25 公開分、<https://www.e-tax.nta.go.jp/shiyo/ksk2/download/e-taxall.CAB>）の `19XMLスキーマ/shohi/` から抽出した（取得日 2027-01-01）。23.2.0・26.0.0・26.1.0 のどの世代でも、個人手続が include する様式のうち aoiko が出力するもの（`SHA010-010.xsd`・`SHA020-009.xsd` と SHB）は変わらない
- 所得税の様式 5 ファイル（`shotoku/KOA020-024.xsd`・`KOA110-013.xsd`・`KOA130-010.xsd`・`KOA210-012.xsd`・`KOA220-009.xsd`）は令和9年1月4日受付開始分で、国税庁 e-Tax「仕様公開資料」一覧（ksk2 版、<https://www.e-tax.nta.go.jp/shiyo/ksk2/ksk2_shiyo3.htm>）の全仕様書 `e-taxall.CAB`（<https://www.e-tax.nta.go.jp/shiyo/ksk2/download/e-taxall.CAB>）の `19XMLスキーマ/shotoku/` から抽出した。取得日は 2026-11-26 で、2026-11-27 の再取得で SHA256 一致を確認済み

## なぜ XSD か（xlsx 構造設計書ではなく）

e-Tax `.xtx` は **2 段式 ID/IDREF モデル**：

- 定義側（IT部）：実値を持つ要素を `ID` 属性付きで列挙（`general/ITdefinition.xsd` の `ITtype`）
- 参照側（帳票個別部分）：様式 xsd（`shotoku/KOA020-024.xsd` 等）。各葉要素は `general/ITreference.xsd` の `*ref` 型で、`IDREF` 属性により定義側 ID を指す空要素

e-tax09 の xlsx「構造設計書」はこの 2 段式を人間向けに平坦化した派生物で、機械処理には権威ある W3C XSD（本ディレクトリ）を単一ソースとする。

## 収録ファイル

| パス | 様式/役割 | バージョン |
|---|---|---|
| `shotoku/KOA020-024.xsd` | 確定申告書（第一表〜第四表） | 24.0（令和9年1月4日受付開始分・2026-11-25 公開） |
| `shotoku/KOA210-012.xsd` | 青色申告決算書（一般用） | 12.0（令和9年1月4日受付開始分・2026-11-25 公開） |
| `shotoku/KOA110-013.xsd` | 収支内訳書（一般用、白色申告用） | 13.0（令和9年1月4日受付開始分・2026-11-25 公開） |
| `shotoku/KOA220-009.xsd` | 青色申告決算書（不動産所得用） | 9.0（令和9年1月4日受付開始分・2026-11-25 公開） |
| `shotoku/KOA130-010.xsd` | 収支内訳書（不動産所得用、白色申告用） | 10.0（令和9年1月4日受付開始分・2026-11-25 公開） |
| `shohi/SHA020-009.xsd` | 消費税及び地方消費税の申告書（簡易課税用）。2割特例もこの様式構造を使う | 9.0（2023-06-26） |
| `shohi/SHB070-001.xsd` | 付表6（税額控除に係る経過措置＝2割特例用） | 1.0（2023-06-26） |
| `shohi/SHB047-001.xsd` | 付表4-3（税率別消費税額計算表兼地方消費税の課税標準となる消費税額計算表） | 1.0（2020-09-07） |
| `shohi/SHB067-001.xsd` | 付表5-3（控除対象仕入税額等の計算表） | 1.0（2020-09-07） |
| `shohi/SHA010-010.xsd` | 消費税及び地方消費税の申告書（一般用） | 10.0（2023-06-26） |
| `shohi/SHB017-002.xsd` | 付表1-3（税率別消費税額計算表兼地方消費税の課税標準となる消費税額計算表） | 2.0（2023-06-26） |
| `shohi/SHB033-002.xsd` | 付表2-3（課税売上割合・控除対象仕入税額等の計算表） | 2.0（2023-06-26） |
| `shohi/RSH0010-232.xsd` | 手続定義：消費税及び地方消費税申告(**一般**・個人)。CONTENTS が SHA010 系統のみ許可（include は `SHA010-010.xsd`）。aoiko の出力が使う世代 | 23.2.0（2023-11-27） |
| `shohi/RSH0030-232.xsd` | 手続定義：消費税及び地方消費税申告(**簡易課税**・個人)。CONTENTS が SHA020 系統のみ許可（include は `SHA020-009.xsd`）。aoiko の出力が使う世代 | 23.2.0（2023-11-27） |
| `shohi/RSH0010-260.xsd` | 232 世代と同じ構造の手続定義（一般・個人）。令和8年10月1日以後に開始する課税期間用で、対照用に保持 | 26.0.0（2026-07-14） |
| `shohi/RSH0030-260.xsd` | 232 世代と同じ構造の手続定義（簡易課税・個人）。令和8年10月1日以後に開始する課税期間用で、対照用に保持 | 26.0.0（2026-07-14） |
| `shohi/RSH0010-261.xsd` | 手続定義：消費税及び地方消費税申告(**一般**・個人)。令和8年10月1日以後に開始する課税期間用。aoiko の出力が使う世代 | 26.1.0（2026-09-03） |
| `shohi/RSH0030-261.xsd` | 手続定義：消費税及び地方消費税申告(**簡易課税**・個人)。令和8年10月1日以後に開始する課税期間用。aoiko の出力が使う世代 | 26.1.0（2026-09-03） |
| `general/ITdefinition.xsd` | 定義側（IT部）カタログ | — |
| `general/ITreference.xsd` | 参照側 `*ref` 型（IDREF fixed） | — |
| `general/General.xsd` | 基底データ型（gen:） | — |
| `general/zeimusho.xsd` | 税務署コード（General 依存） | — |
| `general/zeimoku.xsd` | 税目コード（General 依存） | — |

aoiko が所得税の `.xtx` を書き出すのは令和8年分のみで、令和8年分の申告は e-Tax が令和9年1月4日から受け付ける世代で行う。そのため所得税の 5 様式はこの世代（手続 `RKO0010` 26.0.0、`KOA020` 24.0。国税庁の手続内帳票対応表 Ver260x による）だけを収録し、旧世代の様式は置かない。

ディレクトリ構成（`shotoku/`・`shohi/`・`general/`・`somu/`）は xsd 内の相対 `schemaLocation`（`../general/...`）を保つため変更しないこと。

消費税の `.xtx` で aoiko が使う手続は、課税期間の開始日で分かれる。

| 出力 | 手続 VR |
|---|---|
| 確定申告（令和8年分以前） | 23.2.0 |
| 中間申告：対象期間の開始日が 2026-09-30 以前 | 23.2.0 |
| 中間申告：対象期間の開始日が 2026-10-01 以後 | 26.1.0 |

終了日が 2027-04-01 以後の課税期間は、新しい様式に対応していないため書き出さない。

上記に加え、`RSH0010-232.xsd`／`RSH0030-232.xsd`／`RSH0010-261.xsd`／`RSH0030-261.xsd` を xmllint で単体ロードできるよう（260 世代の include は 232 世代と同じ）、これらが `xsd:include`/`xsd:import` する周辺様式（SHB013/015/025/030/043/045/055/065/100/110、SHC025、SHE020/040/060/080/100 の各世代、`general/CATALOG.xsd`、`general/XMLDSIG050.xsd`、`somu/SOZ-001.xsd` とその依存一式）も `docs/xtx-spec/{shohi,general,somu}/` に置いている。これらは aoiko が対応付けを実装した様式ではなく、**スキーマのロードを通すためだけ**の付随ファイル（`build-xtx-schema.js` の対象外。SHA256 は 261 世代と同時に追加した SHE の 4 ファイルだけを下に記録している）。

## SHA256

`scripts/build-xtx-schema.js` の `EXPECTED_SHA256` が起動時に照合する対象は、このうち `RSH*` と SHE を除くファイル。`RSH*` と SHE の値は記録のみで、スクリプトは照合しない。

```text
6d61b49e124e893bf5d7b245b044189e711730d60c98fd518b7be49054e5e183  shotoku/KOA020-024.xsd
9bed1357e4ba81bd2a99bbfc021b1e9b951173f541f50d0b5b90818252c97584  shotoku/KOA210-012.xsd
94f2858b163167692b3a1b11c52d38cae0877c97809958350095e8d30ed21291  shotoku/KOA110-013.xsd
a0139de326f16926a98f407b0dd63359d74f3501be172630c301f1742144886b  shotoku/KOA220-009.xsd
3d2457e715a92d736f2409083d5080929b6071f95316dd3f4afdf9aa25531512  shotoku/KOA130-010.xsd
977957b3407eb3b1ac0888ae86ac77cb1e2b1bf048ef0b272db98a45e8968d53  shohi/SHA020-009.xsd
25a603aa463d35803264ed2c55ad39a76146723fd6fa727b1a31a93bb6448fbc  shohi/SHB070-001.xsd
db0fb768bd9868a26d2b3ad8639c82c8c68b8a44b964fb845795f78f19719dbe  shohi/SHB047-001.xsd
43ccd8e2d01e22ca8c705b530aef4787a43752ab2ddcf14cac1075feb9bfe452  shohi/SHB067-001.xsd
1da04ae0ceaa9608967b0f3dbf6e882bcbfbd1975c48d3e65bc376ac83ca6465  shohi/SHA010-010.xsd
177ee78a92e30c2434cc862e39a8b7d6c0c456920c1cfca57347a974ff7509c5  shohi/SHB017-002.xsd
2205915de109a05b86525c27a2e43a131d4730fdf3961b672f8733c022b51713  shohi/SHB033-002.xsd
007ccdff1726206a82ac4d25954c1b5a864cca2f5eb54a927d78b5c471b160e2  shohi/RSH0010-232.xsd
6bb6289f54cc8b3976a59ec92d63acd8595d43db266f57f53a4e8ca4bf876397  shohi/RSH0030-232.xsd
9ef7a9475bccd315ed917e253452d8a303f354f31e2c21709c433d8532a37a25  shohi/RSH0010-260.xsd
641f509327738168857e01caa47435ec62e4c926cf750aaa17018a280c5861ce  shohi/RSH0030-260.xsd
28fbe461da840c14b6cc04e409b3af56710898dea5aed2bfdb9fde6931b1830f  shohi/RSH0010-261.xsd
8a4997366094045eb9b15f6df3c436f9045d89ab3b024198ba9761c7df0fdf33  shohi/RSH0030-261.xsd
46a1e8d066e433a9d73abf54245403487dc205cba976374819765a4a41db7bc0  shohi/SHE020-007.xsd
228ecb5c659a1d77cf6251013165fe1af3b776d2adf3b0b22a74202929af4ca8  shohi/SHE040-007.xsd
1147541a40e5d8868bcf016c35635fb8dfdd07c9b52d3f87650adf3513612c07  shohi/SHE080-007.xsd
333ba1b41d981537b68d0ddd33a55dda531ea33fb3bb56d5d4f14be40ca8ca90  shohi/SHE100-006.xsd
b48b1afcacfc3623ad33bc0fc1c65ecf01ac9abf6587914bdde2aaaa60c30643  general/ITdefinition.xsd
09117f8c211ed60d1b86284da56593da55f1e0405c0bcd74d306ec2178e1c8d4  general/ITreference.xsd
```

## 著作権

国の機関が発する告示・通達等は**著作権法第 13 条**により著作権の目的とならないため、再配布に著作権法上の制限は無い。

## 更新方針

決算書（KOA210）は構造が安定しており毎年は改定されない。確定申告書（KOA020）は年度ごとのバージョンが増える。新しいバージョンが出たら：

1. 仕様公開資料の全仕様書 `e-taxall.CAB` を再取得し `7z x` で展開
2. 最新版 xsd（`KOA020-0NN.xsd` 等）を本ディレクトリへ更新（旧バージョンは履歴で追跡）
3. 本 README の SHA256 と `scripts/build-xtx-schema.js` の `EXPECTED_SHA256` を更新
4. `npm run xtx:build-schema` で JSON 再生成、`npm run verify`

### 消費税：対応状況

- **2割特例**（`SHA020` ＋付表6）・**簡易課税**（`SHA020` ＋付表4-3 ＋付表5-3、固定資産の売却〔常に第四種〕と設定事業区分が異なる場合の消費税法施行令57条の二区分計算〔原則・75%特例〕込み）・**一般課税（本則）**（`SHA010` ＋付表1-3 ＋付表2-3）：対応済み。`src/tax-schema/2026/xtx-mapping-sha020.ts` の `mapTwoWari()`/`mapSimplified()`、`xtx-mapping-sha010.ts` の `mapGeneral()`
- **一般課税・課税売上割合95%未満／課税売上高5億円超の場合の按分控除**（個別対応方式・一括比例配分方式）：対応済み（設定 → 消費税で選択）。免税売上（輸出）・非課税売上・課税貨物に係る消費税額（輸入消費税）・特定課税仕入れ（リバースチャージ）も `TaxCategory`/`InputUsageCategory` として記帳側で分類可能。`src/domain/consumption-tax.ts` の `computeTaxableSalesRatio()`/`isFullDeductionEligible()`、付表2-3 の DTB/DTC/DTD/DTE/DTG 各欄に反映
- **貸倒れに係る消費税額の調整・貸倒回収**（消費税法39条）：対応済み。本則・簡易課税・2割特例・3割特例のすべてに適用。記帳側は仕訳の `TaxCategory` に `badDebt`/`badDebtRecovery` を指定（その行の既存 `taxRate`/`taxIncluded` から税額を逆算）。`src/domain/consumption-tax.ts` の `badDebtTotals()`、一般課税は SHA010 の AAJ00030/AAJ00070 ＋付表1-3 の DSE/DSF ＋付表2-3 の DTJ、簡易課税は付表4-3 の DUE/DUF ＋付表5-3 の DVB（基準消費税額に貸倒回収を算入）、2割特例は付表6 の AYB/AYD に反映
- **中間申告**（予定申告方式の義務判定・仮決算方式の`.xtx`出力、消費税法42条）：対応済み。本則・簡易課税・2割特例に適用（3割特例は下記のとおり未対応）。義務判定・予定納付額は `src/domain/interim-filing.ts` の `interimFilingObligation()`（前年確定消費税額・国税分のみを直前の課税期間の月数で割り、×6 が24万円超・×3 が100万円超・×1 が400万円超で年1/3/11回を判定。月数は既定12。任意の中間申告の届出と期限徒過による取りやめにも対応）。仮決算は `consumption-tax.ts` の `processYear()`/`computeGeneral()`/`computeSimplified()`/`computeTwoWari()` に任意の `period`（開始・終了日）を渡して期間限定集計。`.xtx`側はSHA010のAAI00160・SHA020のABH00160/ABM00130（対象期間、`gen:yymmdd`複合型で`xtx-document.ts`の`toYymmdd()`が組み立て）とIT部共有のSHINKOKU_KBN（申告の種類、`XtxDocumentOptions.shinkokuKbn`で1→2に上書き）に対応。確定申告への中間納付税額の充当（AAJ00110-130・ABI00110-130、超過時は還付欄に切替）も実装。前年度確定消費税額は新設の`ReportSnapshot`type `'consumption-tax'`（`markYearFiled()`の`consumptionTax` のペイロード・`getConsumptionTaxSnapshot()`）に記録、無い場合は利用者が手入力（架空の記録は作らない）
- **簡易課税で実際に複数の事業区分を営む場合の按分計算**（付表5-3 二面）：未対応。対応済みなのは固定資産の売却に係る第四種事業と設定事業区分の二区分のみ（消費税法施行令57条、上記）。aoiko の設定は単一の事業区分のみを持つ前提
- **3割特例**：`.xtx` 出力は未対応。個人の手続（RSH0010・RSH0030）の確定版で最も新しい 26.1.0 は `SHA010` Ver10.0 と `SHA020` Ver9.0 を使い、どちらにも3割特例を示す値がない。2026-11-30 公開のドラフト版では、26.2.0 が `SHA010` Ver11.0 と `SHA020` Ver10.0、27.0.0 が `SHA010` Ver12.0 と `SHA020` Ver11.0 を使い、3割特例を `SHA010` の `AAM00020`（値 8）と `SHA020` の `ABY00000` で表す。ドラフト版の受付開始は 2027-05-24 の予定で、確定までに内容が変わる可能性がある
- 簡易課税・一般課税は「売上対価の返還等に係る税額」欄を意図的に省略している（課税標準額へネット計上済みのため、最終税額は正しいが内訳非表示）。2割特例（付表6）は画面で入力した税率別（7.8%/6.24%）の返還等に係る消費税額をこの欄に反映する。詳細は各 `xtx-mapping-*.ts` 冒頭コメント参照

### 消費税 .xtx：実機での取り込みで発覚した手続レベルの不具合（2026-07-05・修正済み）

xmllint による様式単体の検証（`xtx-validate-consumption-tax.test.ts`）は通っていたが、実際に e-Taxソフト(ダウンロード版) へ組み込んだところ「不明な要素 'SHA020'」等、SHA020 配下の全要素が未定義扱いになるエラーで失敗した。原因は 2 点、いずれも**手続（procedure）レベルのエンベロープ構造**の誤りで、様式ごとの対応付けには問題なかった：

1. **procedure_CD の取り違え**：2割特例・簡易課税は手続 `RSH0010`（消費税及び地方消費税申告・**一般**・個人）ではなく `RSH0030`（同・**簡易課税**・個人）を使う必要がある。`RSH0010-232.xsd` の CONTENTS 型を実際に読むと、xsd:group で許可される様式が `SHA010`・付表1-3/2-3 等の**一般課税系統のみ**で、`SHA020` 系統は一切許可されていない（`RSH0030-232.xsd` の方が `SHA020`・付表4-3/5-3/6 を許可する）。一般課税（`SHA010`）は元々 RSH0010 のままで正しい。
2. **SOFUSHO（送信票）を含めていた**：所得税 RKO0010 のエンベロープ構造をそのまま流用して `<SOFUSHO fid="TEA060" .../>` を CONTENTS に含めていたが、RSH0010/RSH0030 いずれの CONTENTS 型にも SOFUSHO は定義されていない（許可される子要素ではない）。

いずれも `xtx-document.ts` の `buildXtxBundle()` に `includeSofusho` オプションを追加し（既定 true＝所得税は従来どおり、消費税は false）、`xtx-consumption-tax.ts` で手続ごとに正しい procedureTag（RSH0010/RSH0030）を渡すよう修正して解決した。

**教訓**：様式単体の xmllint 検証だけでは、手続の CONTENTS 型がその様式を許可しているかどうか、手続がどの要素を必須/禁止としているかは検証できない。`RSH0010-232.xsd`／`RSH0030-232.xsd` を直接読んで CONTENTS の `xsd:sequence`/`xsd:group ref` を確認した上で、組み立てた完全な `.xtx`（手続込み）をその手続の xsd に対して xmllint 検証する（`xtx-validate-consumption-tax-envelope.test.ts`）ことで、この種の不具合を機械的に検出できるようにした。新しい手続を追加する時は、様式単体の検証に加えて必ずこのエンベロープ全体の検証も書くこと。

### スキーマ生成時の simpleContent 型の誤判定に注意

`scripts/build-xtx-schema.js` の型判定は、`xsd:complexType` を参照する要素を無条件に `kind: 'branch'` として扱っていたため、`simpleContent`（例：`AutoCalc` 属性付き decimal/string、KOA110 の耐用年数 `AIM00090`・付表2-3 の課税売上割合 `DTD00000` 等）を持つ型が「子の無い branch」として値を握り潰す不具合があった（2026-07-05 発見・修正）。`isSimpleContentType()` で `xsd:simpleContent` の有無を判定し、該当すれば `kind: 'leaf'` として扱うよう修正済み。新しい様式を追加する際、appinfo はあるのに値が出力されないフィールドがあれば、まずこのパターン（simpleContent 型）を疑うこと。