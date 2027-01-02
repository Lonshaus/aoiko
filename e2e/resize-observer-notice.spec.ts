import { expect, test } from '@playwright/test';
import { acceptDisclaimer } from './helpers';

const BANNER = 'エラーが発生しました。直前の操作が正しく完了していない可能性があります。';

test('ResizeObserver の知らせではエラーバナーを出さず、未捕捉の例外では出す', async ({ page }) => {
  await page.goto('/');
  await acceptDisclaimer(page);

  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const box = document.createElement('div');
        box.style.width = '100px';
        document.body.append(box);
        const observer = new ResizeObserver(() => {
          box.style.width = `${box.offsetWidth + 1}px`;
        });
        window.addEventListener('error', function onNotice(event) {
          if (event.message.startsWith('ResizeObserver loop ')) {
            window.removeEventListener('error', onNotice);
            observer.disconnect();
            box.remove();
            // 画面側の受け取りと描画が終わるのを待つ
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }
        });
        observer.observe(box);
      }),
  );
  await expect(page.getByText(BANNER)).toHaveCount(0);

  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error('e2e');
    });
  });
  await expect(page.getByText(BANNER)).toBeVisible();
});
