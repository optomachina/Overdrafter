// Run from the source root with the destination directory as the first argument.
// Synthetic app on loopback. Observe the click but never navigate to a supplier.
const assert = require('node:assert/strict');
const path = require('node:path');
const local = require('node:module').createRequire(path.resolve('package.json'));
const { chromium, expect } = local('@playwright/test');

async function main() {
  const origin = 'http://127.0.0.1:4727';
  Object.assign(process.env, {
    VITE_ENABLE_FIXTURE_MODE: '1',
    VITE_SUPABASE_URL: 'http://127.0.0.1:9',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'offline-test',
  });
  const {createServer} = await import(local.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));
  const server = await createServer({server:{host:'127.0.0.1',port:4727,strictPort:true,open:false}});
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({executablePath:'/usr/bin/chromium',chromiumSandbox:true});
    const page = await browser.newPage({viewport:{width:1800,height:1250},serviceWorkers:'block'});
    const errors = [];
    page.on('pageerror', e => errors.push(e.name));
    const outbound = [];
    let blockedLocal = 0;
    await page.context().route('**/*', route => {
      const url = new URL(route.request().url());
      if(url.origin === origin) return route.continue();
      if (url.origin === 'http://127.0.0.1:9') blockedLocal++;
      else outbound.push(url.origin);
      return route.abort();
    });
    await page.goto(origin+'/parts/fx-job-comparison?fixture=client-comparison&debug=1');
    await page.getByRole('tab',{name:/^Quotes?$/}).first().click();
    const standard = page.locator('tr[data-quote-key]').filter({hasText:'US Standard'});
    const selected = page.locator('tr[data-quote-key][aria-selected=true]');
    const link = standard.getByRole('link',{name:'Open from Xometry'});
    const table = page.getByRole('table').filter({has:standard});
    await expect(selected).toContainText('US Economy');
    await link.evaluate(a=>a.addEventListener('click',e=>{
      e.preventDefault();
      a.setAttribute('data-activated','yes');
    }));
    await link.press('Enter');
    await expect(link).toBeFocused();
    await expect(link).toHaveAttribute('data-activated','yes');
    await expect(selected).toContainText('US Economy');
    await table.screenshot({path:path.join(process.argv[2],'link.png')});
    console.log('PASS Enter on Standard link retains Economy and activates the link');
    await standard.press('Enter');
    await expect(selected).toContainText('US Standard');
    await table.screenshot({path:path.join(process.argv[2],'row.png')});
    console.log('PASS Enter on Standard row selects Standard');
    assert.deepEqual(errors, []);
    console.log('Blocked loopback fixture calls', blockedLocal);
    assert.deepEqual(outbound, []);
    assert.equal(page.context().pages().length,1);
    console.log('PASS zero outbound requests, new tabs or page errors');
  } finally {
    await browser?.close();
    await server.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
