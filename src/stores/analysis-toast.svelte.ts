// 下端中央に積まれる解析の完了通知。画面下に貼り付く表示は通知と重ならないようこの高さより上に置く。
// 高さは画面の下端から測るので、下の余白・safe area・更新案内カードのぶんも含む。
class AnalysisToastStack {
  height = $state(0);
  // 通知の有無は AnalysisToast の値をそのまま読む。部品が無い環境では null。
  isShown = $state.raw<(() => boolean) | null>(null);

  get offset(): number {
    return this.isShown?.() === true ? this.height : 0;
  }
}

export const analysisToastStack = new AnalysisToastStack();
