// Run from repo root. Chromium checks only the web content of the iOS tabs.
const assert = require("node:assert/strict");
const path = require("node:path");
const {createRequire} = require("node:module");
const local = createRequire(path.resolve("package.json"));
const {chromium} = local("playwright");

async function verify() {
  Object.assign(process.env, {
    VITE_ENABLE_FIXTURE_MODE: "1",
    VITE_SUPABASE_URL: "http://127.0.0.1:9",
    VITE_SUPABASE_PUBLISHABLE_KEY: "offline-test"
  });
  const {createServer}=await import(local.resolve("vite").replace(/index\.cjs$/, "dist/node/index.js"));
  const server=await createServer({server:{host:"127.0.0.1",port:4719,strictPort:true,open:false}});
  let browser;
  try {
    await server.listen();
    const origin="http://127.0.0.1:4719";
    browser=await chromium.launch({chromiumSandbox:true,executablePath:process.env.CHROME_BIN||"/usr/bin/chromium"});
    for (const modern of [true,false]) {
      const page=await browser.newPage({
        serviceWorkers:"block",isMobile:true,hasTouch:true,viewport:{width:390,height:760},
        userAgent:"Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 OverDrafter-iOS/1.0"+(modern?" OverDrafterCollections/1":"")
      });
      const errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
      for (const name of modern?["projects","assemblies","parts","quotes","search"]:["parts"]) {
        await page.goto(origin+"/"+name+"?app=ios&fixture=client-quoted&debug=1");
        const shell=page.locator("[data-client-shell]");
        await shell.waitFor({state:"visible"});
        await page.locator('[data-workspace-scroll="primary"]').waitFor({state:"visible"});
        const location=new URL(page.url());
        assert.equal(location.pathname,"/"+name);
        assert.equal(location.searchParams.get("app"),"ios");
        assert.equal(await shell.count(),1);
        const links=page.getByRole("navigation",{name:"Collections"});
        assert.equal(await links.count(),modern?0:1);
        if (!modern) {
          for(const label of ["Projects","Library"]) {
            const link=links.getByRole("link",{name:label,exact:true});
            assert.ok(await link.isVisible());
            assert.equal(new URL(await link.getAttribute("href"),origin).searchParams.get("app"),"ios");
          }
        }
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth));
        assert.deepEqual(errors,[]);
        const label=(modern?"current":"legacy")+"-"+name;
        if (name==="parts") {
          await page.screenshot({path:path.join(__dirname,label+".png"),animations:"disabled",
            clip:{x:0,y:0,width:390,height:110}});
        }
        console.log("PASS "+label+" route, one frame, header navigation and document width");
      }
      await page.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
}
verify().catch(e=>{console.error(e);process.exitCode=1});
