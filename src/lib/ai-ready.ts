import { createLlmAdapterWithConfig } from './llm-adapter';
import { nativeBridge } from './native-bridge';
// AI のエンジンが設定済みで、いま使えるか。通信はしない。
export async function aiReady(): Promise<boolean> {
  try {
    const { config } = await createLlmAdapterWithConfig('classify');
    if (__NATIVE__ && config.engine === 'apple-ai') {
      return (await nativeBridge()?.appleAiAvailability?.()) === 0;
    }
    if (!__NATIVE__ && config.engine === 'chrome-ai') {
      const { chromeAiAvailability } = await import('./chrome-ai/availability');
      return (await chromeAiAvailability()) === 'available';
    }
    return true;
  } catch {
    return false;
  }
}
