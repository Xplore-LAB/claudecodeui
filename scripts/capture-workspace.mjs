/**
 * Capture a prepared CloudCLI Playwright page, whether online or an offline replay.
 * The caller owns navigation and must choose a safe screen to share. This helper
 * never signs in, injects styles, changes user preferences, or sends output.
 *
 *   const context = await browser.newContext(workspaceViewport('phone', 'light'))
 *   // Prepare the workspace in that context.
 *   await captureWorkspace(page, 'phone.png')
 */
import { writeFile } from 'node:fs/promises';

const sizes = {
  desktop: { width: 1888, height: 1120, density: 2 },
  phone: { width: 412, height: 915, density: 3 },
};

export function workspaceViewport(kind, colorScheme) {
  if (!Object.hasOwn(sizes, kind)) throw new Error('Expected desktop or phone');
  const { width, height, density } = sizes[kind];
  return {
    viewport: { width, height },
    deviceScaleFactor: density,
    hasTouch: kind === 'phone',
    isMobile: kind === 'phone',
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    colorScheme,
  };
}

export async function captureWorkspace(page, filename) {
  const { width, height } = page.viewportSize() ?? {};
  if (!width || !height) throw new Error('A fixed viewport is required');
  await page.locator('.desktop-workspace:visible').first().waitFor({ timeout: 8000 });
  await page.locator('#cloudcli-launch').waitFor({ state: 'hidden', timeout: 8000 });
  await page.mouse.move(width - 2, height - 3);
  const density = await page.evaluate(async () => {
    await document.fonts.ready;
    const visible = node => {
      const box = node.getBoundingClientRect();
      return box.width && box.height && box.left < innerWidth && box.right > 0
        && box.top < innerHeight && box.bottom > 0 && getComputedStyle(node).visibility !== 'hidden';
    };
    if ([...document.querySelectorAll('input[type=password]')].some(visible)) {
      throw new Error('Close the sign-in or password form before capture');
    }
    await Promise.all([...document.images].filter(visible).map(image => image.decode()));
    const active = document.getAnimations().filter(animation => animation.playState === 'running'
      && animation.effect?.getComputedTiming().endTime < 2000);
    await Promise.allSettled(active.map(animation => animation.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (document.documentElement.scrollWidth > innerWidth + 1) throw new Error('Horizontal overflow');
    if (devicePixelRatio < 2) throw new Error('Use at least 2x pixel density');
    return devicePixelRatio;
  });
  const png = await page.screenshot({ type: 'png', scale: 'device', animations: 'disabled', caret: 'hide' });
  const pixels = [png.readUInt32BE(16), png.readUInt32BE(20)];
  if (pixels[0] !== Math.round(width * density) || pixels[1] !== Math.round(height * density)) {
    throw new Error('Screenshot size differs from the requested physical resolution');
  }
  await writeFile(filename, png, { flag: 'wx', mode: 0o600 });
  return { width, height, density, pixels };
}
