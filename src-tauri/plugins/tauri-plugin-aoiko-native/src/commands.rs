use std::path::PathBuf;

use tauri::{AppHandle, Manager, Runtime};

use crate::backup::{self, OpenFiles};
use crate::notify::{AnalysisKind, JobId, NotifyStatus, Outcome, Tokens, UiLocale};
use crate::path::SafeTarget;
use crate::runner::{StartError, TakeResult};
use crate::store::{self, StoredFolder};
use crate::{Error, PickedFolder, RecognizedText, Resolved, ResolvedFolder, Result};

#[cfg(target_os = "ios")]
use crate::ios::AoikoNativeExt;
// (async) が要る。同期コマンドはメインスレッドで走り、選択ダイアログも run_mobile_plugin も
// 応答までそのスレッドを止める。どちらも表示にメインスレッドを要求するので、同期のままだと
// 互いに待ち合って UI ごと固まる（スクロールだけ生きて操作が死ぬ）。
#[tauri::command(async)]
pub(crate) fn pick_folder<R: Runtime>(app: AppHandle<R>) -> Result<Option<PickedFolder>> {
    let Some(folder) = pick(&app)? else {
        return Ok(None);
    };
    store::save(&app, &folder)?;
    // 選び直したら前のフォルダの解決結果は用済み。
    app.state::<Resolved>().clear();
    Ok(Some(PickedFolder {
        token: folder.handle,
        name: folder.name,
    }))
}

#[cfg(target_os = "ios")]
fn pick<R: Runtime>(app: &AppHandle<R>) -> Result<Option<StoredFolder>> {
    let Some(picked) = app.aoiko_native().pick_folder()? else {
        return Ok(None);
    };
    Ok(Some(StoredFolder {
        name: picked.name,
        handle: picked.token,
    }))
}

#[cfg(not(target_os = "ios"))]
fn pick<R: Runtime>(app: &AppHandle<R>) -> Result<Option<StoredFolder>> {
    let Some(dir) = crate::desktop::pick_folder(app) else {
        return Ok(None);
    };
    let name = dir
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| dir.to_string_lossy().into_owned());
    Ok(Some(StoredFolder {
        name,
        handle: crate::desktop::make_handle(&dir),
    }))
}
// 記録済みのフォルダが今この場で読み書きできるかを返すだけ。実際の入出力は下の
// backup_* が同じ resolved_dir を通して行う。解決できなければ ready=false
// （web 側は理由を問わず「選び直し」へ倒す）。
#[tauri::command(async)]
pub(crate) fn resolve_folder<R: Runtime>(app: AppHandle<R>) -> Result<ResolvedFolder> {
    let Some((path, _dir)) = resolved_dir(&app) else {
        return Ok(ResolvedFolder::unavailable());
    };
    Ok(ResolvedFolder {
        ready: true,
        path: Some(path),
    })
}
// 記録済みのフォルダを実パスへ解くのはここだけにする。ready の判定と実際に読み書きする
// 場所が別々の手順で決まると、片方だけ検査が抜けても気付けない。
// 解決できなければ None（web 側は理由を問わず「選び直し」へ倒す）。
fn resolved_dir<R: Runtime>(app: &AppHandle<R>) -> Option<(String, PathBuf)> {
    let folder = store::load(app)?;
    let cache = app.state::<Resolved>();
    let path = match cache.get(&folder.handle) {
        Some(path) => path,
        None => {
            let path = resolve(app, &folder.handle)?;
            cache.set(&folder.handle, &path);
            path
        }
    };
    // 解決できても、フォルダごと消えている・外付けが外れていることはある。
    let dir = to_file_path(&path);
    dir.is_dir().then_some((path, dir))
}

#[cfg(target_os = "ios")]
fn resolve<R: Runtime>(app: &AppHandle<R>, handle: &str) -> Option<String> {
    app.aoiko_native()
        .resolve_bookmark(handle.to_string())
        .ok()?
        .path
}

#[cfg(not(target_os = "ios"))]
fn resolve<R: Runtime>(_app: &AppHandle<R>, handle: &str) -> Option<String> {
    Some(
        crate::desktop::resolve(handle)?
            .to_string_lossy()
            .into_owned(),
    )
}
// モバイルの解決結果は file:// URL、デスクトップは素のパス。存在確認も入出力もパスで行う。
fn to_file_path(path: &str) -> std::path::PathBuf {
    tauri::Url::parse(path)
        .ok()
        .and_then(|u| u.to_file_path().ok())
        .unwrap_or_else(|| std::path::PathBuf::from(path))
}

#[tauri::command(async)]
pub(crate) fn print_page<R: Runtime>(app: AppHandle<R>) -> Result<()> {
    #[cfg(target_os = "ios")]
    {
        app.aoiko_native().print_page()
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = app;
        Err(Error::UnsupportedPlatform)
    }
}
// Vision の perform は同期。(async) がワーカースレッドへ逃がすので、DispatchQueue.main には
// 乗せない（乗せると画像 1 枚ぶんの認識のあいだメインスレッド、ひいては UI が止まる）。
#[tauri::command(async)]
pub(crate) fn recognize_text<R: Runtime>(
    app: AppHandle<R>,
    image_base64: String,
) -> Result<RecognizedText> {
    #[cfg(target_os = "ios")]
    {
        app.aoiko_native().recognize_text(image_base64)
    }
    #[cfg(target_os = "macos")]
    {
        let _ = &app;
        use base64::{engine::general_purpose::STANDARD, Engine};
        let bytes = STANDARD
            .decode(image_base64.as_bytes())
            .map_err(|e| Error::Ocr(format!("base64 を解けません: {e}")))?;
        crate::desktop::recognize_text(&bytes)
    }
    #[cfg(target_os = "windows")]
    {
        let _ = &app;
        use base64::{engine::general_purpose::STANDARD, Engine};
        let bytes = STANDARD
            .decode(image_base64.as_bytes())
            .map_err(|e| Error::Ocr(format!("base64 を解けません: {e}")))?;
        crate::desktop::recognize_text(&bytes)
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, image_base64);
        Err(Error::UnsupportedPlatform)
    }
}
// 設定画面はこの答えで案内を出し分ける。選択肢自体は消さない（消すと、選べない
// 理由が画面のどこにも出ない）。関数が生えていることと読めることは別。
#[tauri::command(async)]
pub(crate) fn is_text_recognition_available<R: Runtime>(app: AppHandle<R>) -> bool {
    #[cfg(target_os = "ios")]
    {
        app.aoiko_native().is_text_recognition_available()
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = &app;
        crate::desktop::is_text_recognition_available()
    }
}
// 実行時に問うだけの薄い橋渡し。0..=5 の意味は AppleIntelligence.swift 側のコメントに揃える。
#[tauri::command(async)]
pub(crate) fn apple_ai_availability<R: Runtime>(app: AppHandle<R>) -> u8 {
    let _ = &app;
    #[cfg(target_os = "ios")]
    {
        crate::ios::apple_intelligence::availability()
    }
    #[cfg(target_os = "macos")]
    {
        crate::desktop::apple_intelligence::availability()
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    {
        // Swift 側の「OS が古すぎる」と同じ意味で使う。
        4
    }
}
// 実測（このMac）：8064x6048・最大画質 JPEG はレシート相当の内容で 2.0MB、
// 同じ画素数の純ノイズという病的な内容でも 41.3MB。この画素数・画質での実用上限。
pub(crate) const APPLE_AI_IMAGE_CEILING_BYTES: usize = 64 * 1024 * 1024;
// 分類・注文取込に渡す JSON テキスト。通常の使い方でここまで大きくなることは無い。
pub(crate) const APPLE_AI_DATA_CEILING_BYTES: usize = 8 * 1024 * 1024;
// 空はデコードできても中身が無く、Swift 側は長さ 0 の非 null ポインタ（何も指していない
// ダングリングポインタ）を渡されることになる。上限は、この経路が画像を downscale せずに
// 素通しする（する経路は receipt-text-extract.ts 側だけ）ことへの歯止め。
pub(crate) fn check_apple_ai_payload_len(
    len: usize,
    ceiling: usize,
) -> std::result::Result<(), u8> {
    if len == 0 {
        return Err(2);
    }
    if len > ceiling {
        return Err(7);
    }
    Ok(())
}
// FoundationModels でのレシート抽出。失敗の理由は AppleIntelligence.swift の
// aoiko_ai_extract のコメントに揃えた数値でフロントへ返す（0 は成功なのでここには来ない）。
// ネイティブ側は最大 60 秒のブロッキング待ち（appleAIDeadlineSeconds）を持つので、
// tokio のワーカースレッドで直に待たず spawn_blocking へ逃がす。ワーカーで直に待つと、
// その間バックアップ書き込みやフォルダ解決等、無関係な IPC まで詰まる。
#[tauri::command(async)]
pub(crate) async fn apple_ai_extract<R: Runtime>(
    app: AppHandle<R>,
    image_base64: String,
) -> std::result::Result<String, u8> {
    let _ = &app;
    // recognize_text と同じ decode。フロントは path ではなく base64 しか持たない。
    use base64::{engine::general_purpose::STANDARD, Engine};
    let bytes = STANDARD.decode(image_base64.as_bytes()).map_err(|_| 3u8)?;
    check_apple_ai_payload_len(bytes.len(), APPLE_AI_IMAGE_CEILING_BYTES)?;
    tauri::async_runtime::spawn_blocking(move || apple_ai_extract_native(&bytes))
        .await
        .unwrap_or(Err(3))
}

fn apple_ai_extract_native(bytes: &[u8]) -> std::result::Result<String, u8> {
    #[cfg(target_os = "ios")]
    {
        crate::ios::apple_intelligence::extract(bytes)
    }
    #[cfg(target_os = "macos")]
    {
        crate::desktop::apple_intelligence::extract(bytes)
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    {
        // Swift 側の「OS が古すぎる」と同じ意味で使う（apple_ai_availability と揃える）。
        let _ = bytes;
        Err(4)
    }
}
// FoundationModels での分類・注文取込・科目の候補。task は 1 = 分類、2 = 注文、3 = 簡易入力の科目の候補で Swift 側と揃える。
// エラーの意味は apple_ai_extract と同じ数値（0 は成功なのでここには来ない）。
// spawn_blocking へ逃がす理由も apple_ai_extract と同じ。
#[tauri::command(async)]
pub(crate) async fn apple_ai_run<R: Runtime>(
    app: AppHandle<R>,
    task: i32,
    data: String,
) -> std::result::Result<String, u8> {
    let _ = &app;
    check_apple_ai_payload_len(data.len(), APPLE_AI_DATA_CEILING_BYTES)?;
    tauri::async_runtime::spawn_blocking(move || apple_ai_run_native(task, &data))
        .await
        .unwrap_or(Err(3))
}

fn apple_ai_run_native(task: i32, data: &str) -> std::result::Result<String, u8> {
    #[cfg(target_os = "ios")]
    {
        crate::ios::apple_intelligence::run(task, data)
    }
    #[cfg(target_os = "macos")]
    {
        crate::desktop::apple_intelligence::run(task, data)
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    {
        let _ = (task, data);
        Err(4)
    }
}
// 通知まわりの引数は列挙型か検証済みのジョブ識別子だけ。文面は notify.rs の固定表から引く。
// OS への問い合わせは応答まで待つので、tokio のワーカーで直に待たず spawn_blocking へ逃がす
// （待っている間、無関係な IPC まで詰まる）。
#[tauri::command(async)]
pub(crate) async fn notification_status<R: Runtime>(app: AppHandle<R>) -> NotifyStatus {
    let _ = &app;
    // 結果を受け取れなかったときは、許可されていない扱いにする。
    tauri::async_runtime::spawn_blocking(notification_status_native)
        .await
        .unwrap_or(NotifyStatus::Denied)
}

fn notification_status_native() -> NotifyStatus {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        crate::desktop::analysis_notify::status()
    }
    #[cfg(target_os = "ios")]
    {
        crate::ios::analysis_notify::status()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "ios")))]
    {
        NotifyStatus::Unsupported
    }
}
// 許可の要求は利用者の操作の中で呼ぶ前提。ダイアログの応答待ちは長くなり得る。
#[tauri::command(async)]
pub(crate) async fn notification_request<R: Runtime>(app: AppHandle<R>) -> NotifyStatus {
    let _ = &app;
    tauri::async_runtime::spawn_blocking(notification_request_native)
        .await
        .unwrap_or(NotifyStatus::Denied)
}

fn notification_request_native() -> NotifyStatus {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        crate::desktop::analysis_notify::request()
    }
    #[cfg(target_os = "ios")]
    {
        crate::ios::analysis_notify::request()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "ios")))]
    {
        NotifyStatus::Unsupported
    }
}

#[tauri::command(async)]
pub(crate) async fn analysis_notify<R: Runtime>(
    app: AppHandle<R>,
    kind: AnalysisKind,
    outcome: Outcome,
    locale: UiLocale,
) -> Result<()> {
    let _ = &app;
    tauri::async_runtime::spawn_blocking(move || analysis_notify_native(kind, outcome, locale))
        .await
        .unwrap_or(Err(Error::Notification))
}

fn analysis_notify_native(kind: AnalysisKind, outcome: Outcome, locale: UiLocale) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let text = crate::notify::text(locale, kind, outcome);
        if crate::desktop::analysis_notify::post(kind, text.title, text.body) {
            Ok(())
        } else {
            Err(Error::Notification)
        }
    }
    #[cfg(target_os = "windows")]
    {
        if crate::desktop::analysis_notify::post(kind, outcome, locale) {
            Ok(())
        } else {
            Err(Error::Notification)
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (kind, outcome, locale);
        Err(Error::UnsupportedPlatform)
    }
}
// 開始と終了の順序は呼び出し側が守る（終了は開始の応答が返ってから送る）。それでも
// 先に終了が届いたときは、後から来る開始を台帳が無視する。
#[tauri::command(async)]
pub(crate) fn analysis_activity_begin<R: Runtime>(app: AppHandle<R>, job: JobId) {
    app.state::<Tokens>().begin(&job, std::time::Instant::now());
}

#[tauri::command(async)]
pub(crate) fn analysis_activity_end<R: Runtime>(app: AppHandle<R>, job: JobId) {
    app.state::<Tokens>().end(&job, std::time::Instant::now());
}
// iOS の解析の実行。仕様の検査・宛先の決定・一度に 1 件の管理は runner.rs が持つ。
// iOS 以外には実行する場所が無く、開始は start-failed で断り、take は知らないジョブとして cancelled を返す。
#[tauri::command(async)]
pub(crate) async fn analysis_runner_start<R: Runtime>(
    app: AppHandle<R>,
    spec: serde_json::Value,
) -> std::result::Result<(), StartError> {
    let _ = &app;
    #[cfg(target_os = "ios")]
    {
        // 画像の base64 を含む検査は重いので、tokio のワーカーで直に走らせない。
        tauri::async_runtime::spawn_blocking(move || match crate::runner::ios::global() {
            Some(runner) => runner.start(spec),
            None => Err(StartError::StartFailed),
        })
        .await
        .unwrap_or(Err(StartError::StartFailed))
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = spec;
        Err(StartError::StartFailed)
    }
}
// ジョブが終わるまで待つ。待つのはブロッキング用のスレッドで、tokio のワーカーは塞がない。
#[tauri::command(async)]
pub(crate) async fn analysis_runner_take<R: Runtime>(app: AppHandle<R>, job: JobId) -> TakeResult {
    let _ = &app;
    #[cfg(target_os = "ios")]
    {
        tauri::async_runtime::spawn_blocking(move || match crate::runner::ios::global() {
            Some(runner) => runner.take(&job),
            None => TakeResult::Cancelled { partial: None },
        })
        .await
        .unwrap_or(TakeResult::Cancelled { partial: None })
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = job;
        TakeResult::Cancelled { partial: None }
    }
}

#[tauri::command(async)]
pub(crate) fn analysis_runner_cancel<R: Runtime>(app: AppHandle<R>, job: JobId) {
    let _ = &app;
    #[cfg(target_os = "ios")]
    if let Some(runner) = crate::runner::ios::global() {
        runner.cancel(&job);
    }
    #[cfg(not(target_os = "ios"))]
    let _ = job;
}

#[tauri::command(async)]
pub(crate) fn open_in_app<R: Runtime>(app: AppHandle<R>, url: String) -> Result<()> {
    #[cfg(target_os = "ios")]
    {
        app.aoiko_native().open_in_app(url)
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (app, url);
        Err(Error::UnsupportedPlatform)
    }
}
// 未保存の入力を抱えたまま終了・再読み込みしようとしたときの確認。true が「破棄して進む」。
// これがあるので webview へ渡す dialog の権限は 1 つも要らず、plugin-dialog ごと外せる。
// 見出しは kind と一緒に固定する。呼び元は 2 か所とも同じ警告で、文面とボタン名だけが違う。
#[tauri::command(async)]
pub(crate) fn confirm_discard<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    message: String,
    ok_label: String,
    cancel_label: String,
) -> Result<bool> {
    #[cfg(not(target_os = "ios"))]
    {
        Ok(crate::desktop::confirm_discard(
            window,
            "aoiko".to_string(),
            message,
            ok_label,
            cancel_label,
        ))
    }
    // モバイルはウィンドウを閉じる操作もメニューの再読み込みも無く、これを呼ぶ
    // __aoikoRequestClose / __aoikoRequestReload へ届く経路が存在しない。
    #[cfg(target_os = "ios")]
    {
        let _ = (window, message, ok_label, cancel_label);
        Err(Error::UnsupportedPlatform)
    }
}
// 以降の入出力が受け取る base はここでしか作れない。JS が渡せるのはこの base からの
// 相対パスだけで、実パスへ解くのは path.rs の resolve_within に限る。
//
// モバイルも同じ経路で足りる。resolved_dir が file:// URL を実パスへ解いており、ネイティブ側は
// bookmark で取った security-scoped のスコープを選び直しまで手放さないので、
// Rust の std::fs はそのスコープの下で走る。バイト列をネイティブ側へ渡す必要は無い。
fn backup_base<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf> {
    resolved_dir(app)
        .map(|(_, dir)| dir)
        .ok_or(Error::FolderUnavailable)
}
// ファイル入出力も (async) にする。同期コマンドはメインスレッドで走るので、数十 MB の
// バックアップを書いている間ずっと UI が止まる。
#[tauri::command(async)]
pub(crate) fn backup_open<R: Runtime>(app: AppHandle<R>, rel_path: String) -> Result<u32> {
    let base = backup_base(&app)?;
    app.state::<OpenFiles>().open(&base, &rel_path)
}
// チャンクはラッパーを被せず生バイトで受ける。JSON へ載せると 1 バイトが数字 1 個へ膨らみ、
// 行き先の rid だけをヘッダーで渡す。
//
// 生バイトが届かない経路もある。custom protocol IPC が一度でも失敗すると
// customProtocolIpcFailed が立ち、以降そのページでは postMessage へ固定される
// （tauri/scripts/ipc-protocol.js）。その状態では ArrayBuffer が JSON 化されて
// InvokeBody::Raw にならない。落とさず書き切れるよう、base64 で載せた形も受ける。
// 膨張は 1.37 倍で、数字の配列（数百倍）とは桁が違う。
#[tauri::command(async)]
pub(crate) fn backup_write_chunk<R: Runtime>(
    app: AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<()> {
    let rid_header = request
        .headers()
        .get("x-aoiko-rid")
        .and_then(|value| value.to_str().ok());
    let (rid, chunk) = parse_chunk(request.body(), rid_header)?;
    app.state::<OpenFiles>().write_chunk(rid, &chunk)
}

#[derive(serde::Deserialize)]
struct Base64Chunk {
    rid: u32,
    b64: String,
}
/// チャンクの本体と行き先を取り出す。生バイトと base64 の両方を受ける。
///
/// base64 の側は rid も本体に載せる。postMessage 経路ではヘッダーの扱いが
/// custom protocol と同じとは限らないため、届く保証のある場所へ置く。
fn parse_chunk(body: &tauri::ipc::InvokeBody, rid_header: Option<&str>) -> Result<(u32, Vec<u8>)> {
    match body {
        tauri::ipc::InvokeBody::Raw(chunk) => {
            let rid = rid_header
                .and_then(|value| value.parse::<u32>().ok())
                .ok_or_else(|| {
                    Error::BadChunkRequest("x-aoiko-rid ヘッダーがありません".to_string())
                })?;
            Ok((rid, chunk.clone()))
        }
        tauri::ipc::InvokeBody::Json(value) => {
            let parsed: Base64Chunk = serde_json::from_value(value.clone())
                .map_err(|e| Error::BadChunkRequest(format!("チャンクの形が不正です: {e}")))?;
            use base64::{engine::general_purpose::STANDARD, Engine};
            let bytes = STANDARD
                .decode(parsed.b64.as_bytes())
                .map_err(|e| Error::BadChunkRequest(format!("base64 を解けません: {e}")))?;
            Ok((parsed.rid, bytes))
        }
    }
}

#[tauri::command(async)]
pub(crate) fn backup_close<R: Runtime>(app: AppHandle<R>, rid: u32) -> Result<()> {
    app.state::<OpenFiles>().close(rid)
}
// 台帳エクスポートはバックアップフォルダの外へ書く。保存先を決められるのは下の
// ask_save_path だけで、web 側から渡せるのは初期ファイル名だけ。取り消しは Ok(None)。
#[tauri::command(async)]
pub(crate) fn export_open<R: Runtime>(app: AppHandle<R>, file_name: String) -> Result<Option<u32>> {
    let files = app.state::<OpenFiles>();
    backup::export_open(&files, &file_name, |suggested| {
        ask_save_path(&app, suggested)
    })
}
// 保存ダイアログを開くのはここだけ。webview からは呼べない（JS が渡せるのは初期ファイル名
// だけで、保存ダイアログ自体を開くコマンドは無い）。取り消しは Ok(None)。
#[cfg(not(target_os = "ios"))]
fn ask_save_path<R: Runtime>(app: &AppHandle<R>, file_name: &str) -> Result<Option<SafeTarget>> {
    // 利用者がダイアログで指した先。IPC を通っていないので配下の検査は掛けない（掛けると
    // バックアップフォルダの外へ書き出せなくなる）。
    Ok(crate::desktop::save_file(app, file_name).map(SafeTarget::from_os_chosen))
}
// モバイルには保存先を選ばせる仕組みが無く、plugin-dialog の save() は空ファイルを
// 書き出す（plugins-workspace#1763）。アプリの Documents 直下へ固定し、Info.ios.plist の
// UIFileSharingEnabled で「ファイル」アプリから取り出してもらう。選ばせないので
// 取り消しも起きず、常に Some を返す。
#[cfg(target_os = "ios")]
fn ask_save_path<R: Runtime>(app: &AppHandle<R>, file_name: &str) -> Result<Option<SafeTarget>> {
    let documents = app
        .path()
        .document_dir()
        .map_err(|e| Error::Io(e.to_string()))?;
    Ok(Some(backup::ios_export_target(&documents, file_name)))
}

#[tauri::command(async)]
pub(crate) fn backup_read<R: Runtime>(
    app: AppHandle<R>,
    rel_path: String,
) -> Result<tauri::ipc::Response> {
    let base = backup_base(&app)?;
    Ok(tauri::ipc::Response::new(backup::read(&base, &rel_path)?))
}

#[tauri::command(async)]
pub(crate) fn backup_list<R: Runtime>(
    app: AppHandle<R>,
    subdir: Option<String>,
) -> Result<Vec<String>> {
    let base = backup_base(&app)?;
    backup::list(&base, subdir.as_deref())
}

#[tauri::command(async)]
pub(crate) fn backup_remove<R: Runtime>(app: AppHandle<R>, rel_path: String) -> Result<()> {
    let base = backup_base(&app)?;
    backup::remove(&base, &rel_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::ipc::InvokeBody;
    // 実測（このMac）：8064x6048 の最大画質 JPEG はレシート相当の内容で 2.0MB、
    // 純ノイズという病的な内容でも 41.3MB。どちらも 64MiB の上限内。
    #[test]
    fn image_payload_within_the_measured_range_is_accepted() {
        assert!(check_apple_ai_payload_len(2 * 1024 * 1024, APPLE_AI_IMAGE_CEILING_BYTES).is_ok());
        assert!(check_apple_ai_payload_len(42 * 1024 * 1024, APPLE_AI_IMAGE_CEILING_BYTES).is_ok());
    }

    #[test]
    fn image_payload_over_64_mib_is_rejected_with_code_7() {
        assert_eq!(
            check_apple_ai_payload_len(
                APPLE_AI_IMAGE_CEILING_BYTES + 1,
                APPLE_AI_IMAGE_CEILING_BYTES
            ),
            Err(7)
        );
    }

    #[test]
    fn empty_payload_is_rejected_with_code_2() {
        assert_eq!(
            check_apple_ai_payload_len(0, APPLE_AI_IMAGE_CEILING_BYTES),
            Err(2)
        );
        assert_eq!(
            check_apple_ai_payload_len(0, APPLE_AI_DATA_CEILING_BYTES),
            Err(2)
        );
    }

    #[test]
    fn data_payload_over_8_mib_is_rejected_with_code_7() {
        assert_eq!(
            check_apple_ai_payload_len(
                APPLE_AI_DATA_CEILING_BYTES + 1,
                APPLE_AI_DATA_CEILING_BYTES
            ),
            Err(7)
        );
    }

    #[test]
    fn takes_raw_bytes_with_the_rid_header() {
        let body = InvokeBody::Raw(vec![1, 2, 3]);
        assert_eq!(parse_chunk(&body, Some("7")).unwrap(), (7, vec![1, 2, 3]));
    }

    #[test]
    fn raw_bytes_without_a_usable_header_are_refused() {
        let body = InvokeBody::Raw(vec![1]);
        assert!(matches!(
            parse_chunk(&body, None),
            Err(Error::BadChunkRequest(_))
        ));
        assert!(matches!(
            parse_chunk(&body, Some("いち")),
            Err(Error::BadChunkRequest(_))
        ));
    }
    // custom protocol IPC が落ちた後の経路。ここが通らないとバックアップが書けなくなる。
    #[test]
    fn takes_base64_when_raw_bytes_cannot_cross() {
        let body = InvokeBody::Json(serde_json::json!({ "rid": 3, "b64": "AQID" }));
        assert_eq!(parse_chunk(&body, None).unwrap(), (3, vec![1, 2, 3]));
    }

    #[test]
    fn base64_carries_its_own_rid_and_ignores_the_header() {
        let body = InvokeBody::Json(serde_json::json!({ "rid": 3, "b64": "AQID" }));
        assert_eq!(parse_chunk(&body, Some("99")).unwrap().0, 3);
    }

    #[test]
    fn a_broken_base64_body_is_refused_rather_than_written_as_garbage() {
        let bad_b64 = InvokeBody::Json(serde_json::json!({ "rid": 1, "b64": "こんにちは" }));
        assert!(matches!(
            parse_chunk(&bad_b64, None),
            Err(Error::BadChunkRequest(_))
        ));
        let missing = InvokeBody::Json(serde_json::json!({ "rid": 1 }));
        assert!(matches!(
            parse_chunk(&missing, None),
            Err(Error::BadChunkRequest(_))
        ));
    }
    // 空のチャンクは呼出側が送らない約束だが、届いても壊れないことは確かめておく。
    #[test]
    fn an_empty_base64_body_decodes_to_no_bytes() {
        let body = InvokeBody::Json(serde_json::json!({ "rid": 1, "b64": "" }));
        assert_eq!(parse_chunk(&body, None).unwrap(), (1, Vec::new()));
    }
    // レシート抽出・注文取込の締め切りは 60 秒のまま、分類の締め切りは budget と対で
    // 動く別の値。どちらかを書き換えたときに気付けるよう固定値を焼き込む。
    #[test]
    fn apple_ai_deadlines_are_pinned() {
        let source = include_str!("../ios/Sources/AoikoNativePlugin/AppleIntelligence.swift");
        assert!(
            source.contains("private let appleAIDeadlineSeconds: TimeInterval = 60"),
            "レシート抽出・注文取込の締め切りが 60 秒から変わっている"
        );
        assert!(
            source.contains("private let appleAIClassifyDeadlineSeconds: TimeInterval = 120"),
            "分類の締め切りが 120 秒から変わっている"
        );
        assert!(
            source.contains("private let classifyLoopBudgetSeconds: TimeInterval = 105"),
            "分類ループの budget が 105 秒から変わっている"
        );
        // 最後の呼び出しが時間切れになっても、猶予まで含めて締め切りの前に返る。
        let limits = include_str!("../ios/Sources/AoikoNativePlugin/ClassifyLoop.swift");
        assert!(limits.contains("let classifyLoopCallSeconds: TimeInterval = 30"));
        assert!(limits.contains("let classifyLoopGraceSeconds: TimeInterval = 3"));
        assert!(limits.contains("seconds: min(callSeconds, remaining)"));
        assert!(source.contains(
            "classifyLoopBudgetSeconds + classifyLoopGraceSeconds < appleAIClassifyDeadlineSeconds"
        ));
    }
    // ClassifyLoop.swift のテストが test-swift.mjs の実行対象から漏れる退行を検知する。
    #[test]
    fn test_swift_wiring_covers_both_suites() {
        let source = include_str!("../../../../scripts/test-swift.mjs");
        assert!(
            source.contains("ConcurrencyTests.swift"),
            "test-swift.mjs が ConcurrencyTests.swift を参照していない"
        );
        assert!(
            source.contains("ClassifyLoopTests.swift"),
            "test-swift.mjs が ClassifyLoopTests.swift を参照していない"
        );
        assert!(
            source.contains("AnalysisNotifyTests.swift"),
            "test-swift.mjs が AnalysisNotifyTests.swift を参照していない"
        );
        for suite in ["AnalysisRunnerTests.swift", "BackgroundTimeTests.swift"] {
            assert!(
                source.contains(suite),
                "test-swift.mjs が {suite} を参照していない"
            );
        }
    }
    // 分類の答えの型が配列を持たない単一オブジェクトである退行を検知する
    // （配列出力はコンテキストウィンドウを埋め切る暴走の原因だった＝実測済み）。
    #[test]
    fn classify_answer_is_a_single_object_with_no_array_property() {
        let source = include_str!("../ios/Sources/AoikoNativePlugin/AppleIntelligence.swift");
        for (head, fields) in [
            (
                "func classifyAnswerSchema(choices: [String]) throws -> GenerationSchema {",
                [
                    "name: \"accountName\"",
                    "name: \"confidence\"",
                    "name: \"reason\"",
                ]
                .as_slice(),
            ),
            (
                "func suggestAnswerSchema(choices: [String]) throws -> GenerationSchema {",
                ["suggestSlots.map"].as_slice(),
            ),
        ] {
            let body = source
                .split(head)
                .nth(1)
                .and_then(|rest| rest.split("\n}\n").next())
                .expect(head);
            for field in fields {
                assert!(body.contains(field), "{field} が無い");
            }
            // 項目名は渡した選択肢からしか書けない。
            assert!(body.contains("anyOf: choices"), "選択肢で縛っていない");
            assert!(!body.contains("arrayOf"), "答えの型に配列がある");
        }
    }
    // request.knownSide が runClassifyLoop へ渡らない退行を検知する（渡らないと質問文言が
    // 既知側を無視し、返金行にも支出の質問が出る誤答へ戻る）。
    #[test]
    fn classify_generation_passes_known_side_into_the_loop() {
        let source = include_str!("../ios/Sources/AoikoNativePlugin/AppleIntelligence.swift");
        let call = source
            .split("let loopOutcome = await runClassifyLoop(")
            .nth(1)
            .and_then(|rest| rest.split(")").next())
            .expect("runClassifyLoop 呼び出しが見つからない");
        assert!(
            call.contains("knownSide: knownSide"),
            "runClassifyLoop の呼び出しが knownSide を渡していない"
        );
    }
}
