import { chromium } from '/home/jay-waves/.local/lib/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.goto(process.env.EPUB_TEST_URL ?? 'http://127.0.0.1:5173');
  await page.evaluate(async () => { window.fixture = await import('/tests/support/point-popover.tsx'); });
  const show = async props => {
    await page.evaluate(props => window.fixture.show(props), props);
    await page.waitForFunction(point => document.querySelector('#test-popover')?.getAttribute('data-point') === point,
      `${props.x},${props.y},${props.width ?? 200},${props.height ?? 120}`);
  };
  const inside = async () => {
    await page.waitForFunction(() => {
      const el = document.querySelector('#test-popover');
      if (!el?.matches(':popover-open')) return false;
      const r = el.getBoundingClientRect();
      return r.left >= 8 && r.top >= 8 && r.right <= innerWidth - 8 && r.bottom <= innerHeight - 8;
    });
  };
  for (const [x, y] of [[0, 0], [790, 590], [400, 300], [790, 0]]) {
    await show({ x, y }); await inside();
  }
  await show({ x: 790, y: 590, height: 420 }); await inside();
  await page.setViewportSize({ width: 500, height: 500 }); await inside();
  assert.equal(await page.evaluate(() => window.fixture.locked()), true);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#test-popover'));
  assert.equal(await page.evaluate(() => window.fixture.locked()), false);
  await show({ x: 100, y: 100 }); await inside();
  console.log('Popover corners, content resize, viewport resize, Escape cleanup and reopen passed');
  await page.close();

  const surfacePage = await browser.newPage({ viewport: { width: 360, height: 490 }, reducedMotion: 'reduce' });
  await surfacePage.goto(process.env.EPUB_TEST_URL ?? 'http://127.0.0.1:5173');
  await surfacePage.evaluate(async () => { window.surfaces = await import('/tests/support/reader-surfaces.tsx'); });
  let menuFontSize;
  for (const theme of ['light', 'dark']) {
    await surfacePage.evaluate(theme => {
      window.surfaces.applyReaderTheme(theme);
      window.surfaces.showMenu(innerWidth - 2, innerHeight - 2);
    }, theme);
    const menu = surfacePage.getByRole('menu', { name: 'Reading actions' });
    const first = menu.getByRole('menuitem').first();
    const last = menu.getByRole('menuitem').last();
    await menu.waitFor();
    assert.equal(await first.evaluate(el => document.activeElement === el), true);
    menuFontSize = await first.evaluate(el => getComputedStyle(el).fontSize);
    for (const [item, key] of [[first, 'Home'], [last, 'End']]) {
      await surfacePage.keyboard.press(key);
      await item.hover();
      const geometry = await item.evaluate((row, start) => {
        const menu = row.closest('[role="menu"]'), outer = menu.getBoundingClientRect(), inner = row.getBoundingClientRect();
        const sides = start ? ['borderTopLeftRadius', 'borderTopRightRadius'] : ['borderBottomLeftRadius', 'borderBottomRightRadius'];
        return {
          radiusDelta: sides.map(side => parseFloat(getComputedStyle(menu)[side]) - parseFloat(getComputedStyle(row)[side])),
          left: inner.left - outer.left, right: outer.right - inner.right,
          edge: start ? inner.top - outer.top : outer.bottom - inner.bottom, focused: row.matches(':focus'),
          withinViewport: outer.left >= 7 && outer.top >= 7 && outer.right <= innerWidth - 7 && outer.bottom <= innerHeight - 7,
        };
      }, key === 'Home');
      assert.ok(geometry.focused && geometry.withinViewport);
      for (const inset of [geometry.right, geometry.edge, ...geometry.radiusDelta]) {
        assert.ok(Math.abs(inset - geometry.left) < 0.1, JSON.stringify(geometry));
      }
    }
    await surfacePage.keyboard.press('Enter');
    assert.equal(await surfacePage.locator('.reader-app').getAttribute('data-action'), 'delete');
    await menu.waitFor({ state: 'hidden' });
  }
  await surfacePage.evaluate(() => window.surfaces.showAnnotation(350, 480));
  const editor = surfacePage.getByRole('dialog', { name: 'Annotation' });
  const field = editor.getByRole('textbox', { name: 'Annotation' });
  await field.waitFor();
  await surfacePage.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Annotation');
  assert.equal(await field.evaluate(el => getComputedStyle(el).fontSize), menuFontSize);
  await surfacePage.keyboard.press('Escape');
  await editor.waitFor({ state: 'hidden' });

  await surfacePage.evaluate(() => window.surfaces.showContents());
  const toc = surfacePage.getByRole('dialog', { name: 'Table of contents' });
  const current = toc.locator('[aria-current="page"]');
  await current.waitFor();
  assert.ok(await current.evaluate(row => {
    const label = row.firstElementChild.getBoundingClientRect();
    const frame = row.closest('.toc-root').getBoundingClientRect();
    return label.width > frame.width / 2 && label.right <= frame.right && label.height > 20;
  }));
  assert.equal(await toc.locator('details[open] > summary svg').count(), 10);
  console.log('Reader menu edges, keyboard selection, note editor and deep contents at narrow width passed');
} finally { await browser.close(); }
