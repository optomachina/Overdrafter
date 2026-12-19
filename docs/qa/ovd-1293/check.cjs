const path=require('node:path'),assert=require("node:assert/strict");
const dep=require('node:module').createRequire(path.resolve('package.json'));
const {chromium,expect}=dep('@playwright/test');
const origin="http://127.0.0.1:4747",phase=process.argv[2];
const mobile=process.argv[3]==="phone";
const fixture={name:"synthetic-expiring-economy",enforce:"pre",transform(code,id){
 if(!id.endsWith("/client-workspace-fixtures.ts"))return;
 const term="validUntil: currentValidUntil,",write="updateSelectedOfferSummary(getState(scenarioId), jobId, offerId);";
 assert.ok(code.includes(term)&&code.includes(write));
 return code.replace(term,'validUntil: variant.tier==="economy" ? new Date(window.endsAt=now+120000).toISOString() : currentValidUntil,')
 .replace(write,'window.writes.push(offerId); '+write);
}};
async function run(){
 Object.assign(process.env,{VITE_ENABLE_FIXTURE_MODE:"1",VITE_ENABLE_ORDER_REVIEW:"1",VITE_ENABLE_PROJECT_SOURCING_SCOPE:"1",VITE_SUPABASE_URL:"http://127.0.0.1:9",VITE_SUPABASE_PUBLISHABLE_KEY:"offline-test"});
 const {createServer}=await import(dep.resolve('vite').replace(/index\.cjs$/,"dist/node/index.js"));
 const server=await createServer({plugins:[fixture],server:{host:"127.0.0.1",port:4747,hmr:false,strictPort:true,open:false}});
 let browser;
 try{
  await server.listen();
  browser=await chromium.launch({executablePath:'/usr/bin/chromium',chromiumSandbox:true});
  for(const kind of ["part","project","quote"]){
   const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1440,height:920},hasTouch:mobile,serviceWorkers:"block"});
   page.setDefaultTimeout(35000);
   const errors=[],external=[];
   await page.route("**/*",route=>{
    const u=new URL(route.request().url());
    if(u.origin===origin&&route.request().method()==="GET")return route.continue();
    if(u.origin!=="http://127.0.0.1:9")external.push(u.origin);
    return route.abort();
   });
   page.on('pageerror',e=>errors.push(e.message.slice(0,140)));
   await page.addInitScript(()=>{window.writes=[]});
   await page.clock.install();
   const route={part:"/parts/fx-job-comparison",project:"/projects/fx-project-comparison",quote:"/quotes/HFPNGQ"}[kind];
   await page.goto(origin+route+'?fixture=client-comparison&debug=1'+(kind==='project'?'&part=fx-job-comparison':'')+(mobile?'&app=ios':''));
   if(mobile && kind==="part")await page.getByRole("tab",{name:/^Quotes?$/}).tap();
   if(mobile && kind==="project"){
     const inspector=page.getByRole("dialog",{name:"Project inspector"});
     await inspector.getByRole("button",{name:"Close",exact:true}).tap();
     await inspector.waitFor({state:"hidden"});
   }
   const selected=page.locator("tr[data-quote-key][aria-selected=true]");
   const warning=page.getByTestId("previous-selection-unavailable");
   const link=page.getByRole("link",{name:"Open selected vendor quote",exact:true});
   const review=page.getByRole("button",{name:"Review order",exact:true});
   const row=name=>page.locator("tr[data-quote-key]").filter({hasText:name});
   await expect(selected).toContainText('US Economy',{timeout:30000});
   const state=async()=>({selected:await selected.count(),link:await link.count(),review:await review.count()?await review.isEnabled():null,warning:await warning.count(),written:await page.evaluate(()=>window.writes.length)});
   const before=await state();
   const remaining=await page.evaluate(()=>window.endsAt-Date.now());
   assert.ok(remaining>0&&remaining<=120000);
   await page.clock.fastForward(remaining+100);
   await page.waitForTimeout(700);
   const after=await state();
   console.log(JSON.stringify({kind,before,after,errors,external}));
   assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
   if(phase!=='before'){
    assert.equal(after.selected,0);assert.equal(after.link,0);assert.notEqual(after.review,true);assert.equal(after.warning,1);assert.equal(after.written,0);
    await warning.screenshot({path:path.join(__dirname,phase+'-'+kind+'.png')});
    if(mobile)await row("US Standard").getByRole("cell").first().tap();
    else await row("US Standard").press("Enter");
    await expect(selected).toContainText("US Standard");
    await expect(warning).toHaveCount(0);
    await expect.poll(()=>page.evaluate(()=>window.writes)).toEqual(["fx-offer-comparison-xometry-standard"]);
    if(kind==="quote")await expect(link).toHaveAttribute('rel',/noreferrer/);
    if(kind==="project"){
     if(mobile) {
      await page.waitForTimeout(600);
      const reopened=page.getByRole('dialog',{name:'Project inspector'});
      const showing=await reopened.isVisible();
      console.log('inspector reopened on quote change:',showing);
      if(showing){
       await reopened.getByRole("button",{name:"Close",exact:true}).tap();
       await reopened.waitFor({state:"hidden"});
      }
      if(phase.startsWith('fixed'))assert.equal(showing,false);
     }
     await expect(review).toBeEnabled();
    }
    assert.deepEqual(errors,[]); assert.deepEqual(external,[]);
    console.log(kind,"explicit replacement verified",mobile?"phone":"desktop");
   }
   await page.close();
  }
 }finally{await browser?.close();await server.close()}
}
run().catch(e=>{console.error(String(e).slice(0,680));process.exitCode=1});
