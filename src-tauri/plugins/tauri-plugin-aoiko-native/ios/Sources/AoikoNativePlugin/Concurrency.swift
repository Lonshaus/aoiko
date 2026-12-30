import Foundation
// respond(to:generating:) は async。@_cdecl は C ABI なので async のまま公開できず、
// ここで同期に落とす。aoiko_ai_extract と aoiko_ai_run はプロセス内で同じモデルを
// 取り合うので、単一化・締め切り付きの待ち・見捨てる判断をここへ集約する
// （AppleIntelligence.swift は body を組み立てて渡すだけにする）。
/// 生成 1 回ぶんの結果。json が nil でも err == 0 はあり得ない
/// （0 が nil を伴って外へ漏れないようにするのは呼び出し元 = AppleIntelligence.swift の責務）。
struct AppleAIOutcome: Sendable {
    var json: String?
    var err: Int32
}
/// 締め切り超過。0 は成功、1..4 は既存の意味（AppleIntelligence.swift 側）、
/// 6/7 は commands.rs 側（ゲート・入力サイズ）で使う。
let appleAITimedOutError: Int32 = 5
/// 直前の生成がまだ終わっていない。ゲートが弾いたことを示す。
let appleAIBusyError: Int32 = 6
// 読み書きを同じロックの下に置き、「完了」と「見捨てられた」の判定を単一の
// トランザクションにする。締め切りの瞬間に書き込みが間に合った場合、待つ側が
// wait(timeout:) の戻り値ではなくここの finished を見て判断するので、
// 既にある結果をタイムアウト扱いで握りつぶさない。
private final class OutcomeBox: @unchecked Sendable {
    private let lock = NSLock()
    private var outcome: AppleAIOutcome?
    private var finished = false

    func write(_ outcome: AppleAIOutcome) {
        lock.lock()
        defer { lock.unlock() }
        self.outcome = outcome
        finished = true
    }

    func snapshot() -> (finished: Bool, outcome: AppleAIOutcome?) {
        lock.lock()
        defer { lock.unlock() }
        return (finished, outcome)
    }
}
// aoiko_ai_extract と aoiko_ai_run は同じプロセス内モデルを取り合うので、
// 1 つのゲートで両方の入り口を締め合う（プロセス全体で単一化）。
private final class SingleFlightGate: @unchecked Sendable {
    private let lock = NSLock()
    private var busy = false

    func tryAcquire() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if busy {
            return false
        }
        busy = true
        return true
    }
    // 締め切りでは呼ばない。締め切りが見捨てるのは「待つ側」であって「仕事」ではなく、
    // ここで解放すると、まだ載っている生成の横で次の生成が始まってしまう
    // （ゲートが防ぎたい積み上がりそのもの）。生成が終わらない限りゲートは閉じたままで、
    // 両方の入り口が appleAIBusyError を返し続ける。タイマーでの回収は追加しない
    // （回収すると、前の生成がモデルを握ったまま次を始めることになり、今の状態より悪い）。
    func release() {
        lock.lock()
        defer { lock.unlock() }
        busy = false
    }
}

private let gate = SingleFlightGate()
/// FoundationModels を使う 3 経路（レシート抽出・分類・注文取込）が共通で通る唯一の入口。
/// ゲート確保 → Task 開始 → 締め切り付きで待つ → 見捨てる/受け取るの判断までをここに閉じる。
/// body は自分の結果を書き込んで返すだけで、コード 1..4 の意味は呼び出し元が決める。
/// FoundationModels の respond に cancellation が効く保証は無いため、task.cancel() は
/// 「呼べるものは呼ぶ」に留まり、実際に積み上がりを防ぐのはゲートの単一化。
/// 連続して呼ぶ body は、呼ぶ前に毎回取り消しを確かめて、見捨てられた後にゲートを握り続けない。
func runSingleFlight(
    deadline: TimeInterval,
    body: @escaping @Sendable () async -> AppleAIOutcome
) -> AppleAIOutcome {
    runSingleFlightWithHandoff(deadline: deadline) {
        AppleAIHandoff(outcome: await body(), unfinished: nil)
    }
}
/// 結果と、まだ終わっていない生成。unfinished があれば、結果だけ先に渡し、それが終わるまでゲートを閉じておく。
struct AppleAIHandoff: Sendable {
    var outcome: AppleAIOutcome
    var unfinished: (@Sendable () async -> Void)?
}

func runSingleFlightWithHandoff(
    deadline: TimeInterval,
    body: @escaping @Sendable () async -> AppleAIHandoff
) -> AppleAIOutcome {
    guard gate.tryAcquire() else {
        return AppleAIOutcome(json: nil, err: appleAIBusyError)
    }
    let box = OutcomeBox()
    let semaphore = DispatchSemaphore(value: 0)
    let task = Task {
        defer {
            gate.release()
            semaphore.signal()
        }
        let handoff = await body()
        box.write(handoff.outcome)
        if let unfinished = handoff.unfinished {
            semaphore.signal()
            await unfinished()
        }
    }
    // wait() の戻り値（.success か .timedOut か）は意図的に見ない。締め切りちょうどに
    // body が書き終わった場合、signal() より先に締め切りが来て .timedOut が返ることが
    // あり得るが、box には既に結果が載っている。ここで verdict を信用して弾くと、
    // 間に合った結果をタイムアウト扱いで握りつぶしてしまう。
    _ = semaphore.wait(timeout: .now() + deadline)
    let snapshot = box.snapshot()
    if snapshot.finished, let outcome = snapshot.outcome {
        return outcome
    }
    task.cancel()
    return AppleAIOutcome(json: nil, err: appleAITimedOutError)
}
// tokenCount による計測のように、生成を伴わない async 処理を同期に落とす。
// モデルを取り合わないのでゲートは通さない。締め切りを過ぎたら nil を返す。
func waitForAsync<T: Sendable>(
    timeout: TimeInterval,
    body: @escaping @Sendable () async -> T
) -> T? {
    let box = ValueBox<T>()
    let semaphore = DispatchSemaphore(value: 0)
    let task = Task {
        box.write(await body())
        semaphore.signal()
    }
    _ = semaphore.wait(timeout: .now() + timeout)
    if let value = box.read() {
        return value
    }
    task.cancel()
    return nil
}

private final class ValueBox<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: T?

    func write(_ value: T) {
        lock.lock()
        defer { lock.unlock() }
        self.value = value
    }

    func read() -> T? {
        lock.lock()
        defer { lock.unlock() }
        return value
    }
}
/// 制限時間を付けた呼び出しの結果。
enum LimitedCall<T: Sendable>: Sendable {
    case finished(Result<T, any Error>)
    /// 時間切れ。取り消しに応じて、猶予のうちに終わった。
    case ended
    /// 時間切れの後も終わっていない。unfinished はそれが終わるまで待つ。
    case running(unfinished: @Sendable () async -> Void)
}
// 取り消しに応じない呼び出しを task group に入れると、group を抜けるときに待たされて制限時間が効かない。
// 独立した Task で走らせ、終わっていなければそのことを呼び出し元へ返す。
func callWithLimit<T: Sendable>(
    seconds: TimeInterval, grace: TimeInterval, operation: @escaping @Sendable () async throws -> T
) async -> LimitedCall<T> {
    let task = Task { try await operation() }
    if let result = await settled(task, within: seconds) {
        return .finished(result)
    }
    task.cancel()
    if await settled(task, within: grace) != nil {
        return .ended
    }
    return .running(unfinished: { _ = await task.result })
}

private func settled<T: Sendable>(
    _ task: Task<T, any Error>, within seconds: TimeInterval
) async -> Result<T, any Error>? {
    let first = FirstAnswer<Result<T, any Error>?>()
    let timer = Task {
        try? await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
        first.answer(nil)
    }
    Task { first.answer(await task.result) }
    let result = await first.wait()
    timer.cancel()
    return result
}
// 先に届いた 1 つだけを渡す。
private final class FirstAnswer<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: T?
    private var waiting: CheckedContinuation<T, Never>?

    func answer(_ value: T) {
        lock.lock()
        guard self.value == nil else {
            lock.unlock()
            return
        }
        self.value = value
        let waiting = self.waiting
        self.waiting = nil
        lock.unlock()
        waiting?.resume(returning: value)
    }

    func wait() async -> T {
        await withCheckedContinuation { continuation in
            lock.lock()
            if let value {
                lock.unlock()
                continuation.resume(returning: value)
                return
            }
            waiting = continuation
            lock.unlock()
        }
    }
}