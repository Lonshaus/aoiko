import type { Locator, Page } from '@playwright/test';
// DISCLAIMER モーダルを閉じてからテストを進める。
// 初回訪問では必ず表示されるため、ほとんどのテストの beforeEach で呼ぶ。
export async function acceptDisclaimer(page: Page): Promise<void> {
  await page.getByTestId('disclaimer-accept').click();
  await page.getByTestId('disclaimer-accept').waitFor({ state: 'detached' });
}
// 新しい帳簿は簡易入力で始まるため、借方・貸方の入力を使うテストはここで切り替える。
export async function useDetailedForm(page: Page): Promise<void> {
  await page.locator('input[name="entryFormMode"][value="detailed"]').focus();
  await page.keyboard.press('Space');
  await page.locator('[name="entryDate"]').waitFor();
}
// 初回起動の処理年度は起動時点の西暦年になるため、年度を固定したいテストは設定を書き換えて読み込み直す。
export async function setProcessingYear(page: Page, year: number): Promise<void> {
  await page.evaluate(async (y) => {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('aoiko');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('settings', 'readwrite');
        tx.objectStore('settings').put({ key: 'currentYear', value: y, updatedAt: Date.now() });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, year);
  await page.reload();
}
// 色の指定は oklch や半透明なので、下の地から順に canvas へ塗り重ねて sRGB で比べる。
// opacity は、その要素の中身全体を下の色と混ぜる。
export async function contrast(text: Locator): Promise<number> {
  return text.evaluate((el) => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    function paint(color: string): void {
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
    }
    function read(): number[] {
      return Array.from(canvas.getImageData(0, 0, 1, 1).data.slice(0, 3));
    }
    function luminance(rgb: number[]): number {
      const [r, g, b] = rgb.map((v) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    }
    const chain: Element[] = [];
    for (let node: Element | null = el; node !== null; node = node.parentElement) {
      chain.unshift(node);
    }
    const groups: { opacity: number; under: number[] }[] = [];
    paint('white');
    for (const node of chain) {
      const style = getComputedStyle(node);
      if (Number(style.opacity) < 1) {
        groups.push({ opacity: Number(style.opacity), under: read() });
      }
      paint(style.backgroundColor);
    }
    let back = read();
    paint(getComputedStyle(el).color);
    let front = read();
    for (const { opacity, under } of groups.reverse()) {
      const blend = (v: number, i: number) => opacity * v + (1 - opacity) * under[i]!;
      back = back.map(blend);
      front = front.map(blend);
    }
    const a = luminance(front);
    const b = luminance(back);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}
