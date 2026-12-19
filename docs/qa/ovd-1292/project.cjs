const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const local=require('node:module').createRequire(path.resolve("package.json"));
const {chromium,expect}=local("@playwright/test");
const origin="http://127.0.0.1:4741", phase=process.argv[2],enabled=phase!=="off";
const fixture={name:"synthetic-saved-choice",enforce:"pre",transform(code,id){
 if(!id.endsWith("/client-workspace-fixtures.ts"))return;
 const a='  const vendorQuotes: VendorQuoteAggregate[] = [\n    domesticVariantResult,';
 const b='"client-comparison": () => buildComparisonScenario()';
 const c="updateSelectedOfferSummary(getState(scenarioId), jobId, offerId);";
 assert([a,b,c].every(x=>code.includes(x)));
 return code.replace(a,'  const vendorQuotes: VendorQuoteAggregate[] = [\n    ...(window.onlyForeign?[]:[domesticVariantResult]),')
  .replace(b,'"client-comparison": () => buildComparisonScenario("fx-offer-comparison-xometry-overseas")')
  .replaceAll('accessibleProjects: [createProjectSummary(project, "owner", 1)],', 'accessibleProjects: [createProjectSummary(project, "owner", 1), createProjectSummary({...project, id: "fx-second", name: "Second bench"}, "owner", 0)],')
  .replace(c,'window.saves.push(offerId); '+c);
}};
async function run(){
 Object.assign(process.env,{VITE_ENABLE_FIXTURE_MODE:"1",VITE_ENABLE_ORDER_REVIEW:"1",VITE_ENABLE_PROJECT_SOURCING_SCOPE:enabled?"1":"0",VITE_SUPABASE_URL:"http://127.0.0.1:9",VITE_SUPABASE_PUBLISHABLE_KEY:"offline-test"});
 const {createServer}=await import(local.resolve("vite").replace(/index\.cjs$/,"dist/node/index.js"));
 const server=await createServer({plugins:[fixture],server:{host:"127.0.0.1",port:4741,hmr:false,strictPort:true,open:false}});
 let browser,page;
 try{
  await server.listen();
  browser=await chromium.launch({executablePath:'/usr/bin/chromium',chromiumSandbox:true});
  for(const [width,onlyForeign] of enabled?[[1440,false],[390,false],[390,true]]:[[1440,false]]){
   const mobile=width===390;
   page=await browser.newPage({viewport:{width,height:920},hasTouch:mobile,serviceWorkers:"block"});
   page.setDefaultTimeout(45000);
   const errors=[],external=[];
   await page.route("**/*",route=>{
     const u=new URL(route.request().url());
     if(u.origin===origin&&route.request().method()==="GET")return route.continue();
     if(u.origin!=="http://127.0.0.1:9")external.push(u.origin);
     return route.abort();
   });
   page.on("pageerror",e=>errors.push(e.message.slice(0,120)));
   await page.addInitScript(v=>{window.onlyForeign=v;window.saves=[]},onlyForeign);
   const url=origin+"/projects/fx-project-comparison?fixture=client-comparison&part=fx-job-comparison&debug=1"+(mobile?"&app=ios":"");
   await page.goto(url);
   const button=name=>page.getByRole("button",{name,exact:true});
   const panel=page.getByRole("region",{name:"Quote comparison",exact:true});
   const summary=page.getByRole("region",{name:"Project summary"});
   const row=name=>panel.locator("tr[data-quote-key]").filter({hasText:name});
   const selected=panel.locator("tr[data-quote-key][aria-selected=true]");
   const activate=async(el)=>mobile?el.tap():el.press("Enter");
   const screenshot=async (part,el)=>{
    await el.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await page.screenshot({path:path.join(__dirname,phase+'-'+width+(onlyForeign?'-empty':'')+'-'+part+'.png')});
   };
   if(mobile){
     const inspector=page.getByRole('dialog',{name:'Project inspector'});
     await inspector.getByRole('button',{name:'Close',exact:true}).tap();
     await inspector.waitFor({state:'hidden'});
   }
   await panel.waitFor();
   const review=button('Review order');
   if(enabled){
     await button("US-only sourcing").waitFor();
     if(onlyForeign)await panel.getByText("No US-sourced options",{exact:true}).waitFor();
     else await row("US Standard").waitFor();
     await expect(review).toBeDisabled();
     await expect(summary).toContainText("No visible selections");
     await expect(summary).not.toContainText("$245");
     await expect(row("Partner Network")).toHaveCount(0);
     await expect(row("Overseas Economy")).toHaveCount(0);
     await expect(selected).toHaveCount(0);
     await screenshot('summary',button('US-only sourcing'));
     await screenshot('us',button('Comparison sourcing: US only'));
     await activate(button(onlyForeign?'Show all sourcing':'Comparison sourcing: US only'));
     await button('All sourcing').waitFor();
   }else{
     await expect(button('US-only sourcing')).toHaveCount(0);
   }
   await row("Overseas Economy").waitFor();
   await expect(row('Partner Network')).toContainText('Unknown');
   await expect(selected).toContainText('Overseas Economy');
   await expect(summary).toContainText('$245');
   await expect(review).toBeEnabled();
   await screenshot('all',row("Overseas Economy"));
   if(enabled){
     if (!mobile) {
       for (const switchOther of [false,true]) {
         await page.evaluate(()=>{
           history.pushState({...history.state,idx:history.state.idx+1,key:'second'},'', '/projects/fx-second?fixture=client-comparison');
           dispatchEvent(new PopStateEvent('popstate',{state:history.state}));
         });
         await expect(page.getByText("Second bench",{exact:true}).first()).toBeVisible();
         await expect(button('US-only sourcing')).toBeVisible();
         if(switchOther) {
           await activate(button('US-only sourcing'));
           await expect(button('All sourcing')).toBeVisible();
         }
         await page.goBack();
         await expect(page).toHaveURL(url);
         await expect(button('US-only sourcing')).toBeVisible();
         await expect(row("US Standard")).toBeVisible();
         await expect(selected).toHaveCount(0);
         await expect(review).toBeDisabled();
         await activate(button('US-only sourcing'));
         await expect(selected).toContainText('Overseas Economy');
         await expect(summary).toContainText('$245');
         console.log(JSON.stringify({switchOther,back:"US only",recovered:"Overseas Economy"}));
       }
     }
     await activate(button('All sourcing'));
     await expect(button('Comparison sourcing: US only')).toBeVisible();
     await expect(row('Partner Network')).toHaveCount(0);
     await expect(selected).toHaveCount(0);
     await expect(review).toBeDisabled();
   }
   assert.deepEqual(await page.evaluate(()=>window.saves),[]);
   assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
   const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
   console.log(JSON.stringify({width,onlyForeign,enabled,overflow,saves:0,errors,external}));
   assert.equal(overflow,0);
   await page.close();
  }
 }catch(e){
  console.error('page status',await page?.evaluate(()=>[location.pathname,document.querySelector('[aria-label="Quote comparison"]')?.innerText?.slice(0,310)]).catch(()=>null));throw e;
 }finally{await browser?.close();await server.close()}
}
run().catch(e=>{console.error(String(e).slice(0,650));process.exitCode=1});
