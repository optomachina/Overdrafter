const path = require("node:path"), fs = require('node:fs'),assert=require("node:assert/strict");
const repo=process.cwd(),mod=name=>require(path.join(repo,'node_modules',name));
const { chromium }=mod('playwright'),{build}=mod('esbuild');
(async()=>{
const result=await build({stdin:{resolveDir:repo,loader:"tsx",contents:`
import {createRoot} from "react-dom/client";
import {QueryClientProvider,QueryClient} from "@tanstack/react-query";
import {ManualQuoteIntakeCard} from "@/components/quotes/ManualQuoteIntakeCard";
const part={id:"part-demo",job_id:"job-demo",name:"Synthetic plate",quantity:1,approvedRequirement:{part_number:"P-1",revision:"A"}};
createRoot(document.querySelector("#root")).render(<QueryClientProvider client={new QueryClient()}><ManualQuoteIntakeCard jobId="job-demo" parts={[part]} completionTarget={window.exact?{requestId:"demo",jobId:"job-demo",partIds:["part-demo"],requestedVendors:["rmfg"],quoteRunId:"demo-run",isStale:false,hasAal2:true}:null} /></QueryClientProvider>);`},
alias:{"@":path.join(repo,"src")},platform:"browser",format:"iife",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"', "import.meta.env":"{}"},bundle:true,write:false,plugins:[{name:"mock-backend",setup(b){
 b.onResolve({filter:/quotes\/api\/(manual-quote-admin-api|internal-review|export-control-api)$/},a=>({path:a.path,namespace:'offline'}));
 b.onLoad({filter:/.*/,namespace:'offline'},()=>({contents:`
 export async function fetchJobExportControlStatus(jobId){return {jobId,latestAnswer:'not_controlled',exportReviewState:'clear',scanState:'complete'}}
 export async function recordManualVendorQuote(data){window.recorded.push(data);return {createdNewQuoteRun:true}}
 export function uploadManualQuoteEvidence(){window.uploads++;return []}
 export function completeAdminManualQuoteRequest(data){window.recorded.push(data);return {}}
 export function removeUnregisteredManualQuoteEvidence(){throw Error("Unexpected removal")}`}));
}}]});
const browser=await chromium.launch({chromiumSandbox:true,executablePath:'/usr/bin/chromium'});
try{
for(const exact of [false,true]){
const page=await browser.newPage({viewport:{width:exact?1440:390,height:844},serviceWorkers:'block'});
page.setDefaultTimeout(12000);
const errors=[],external=[];
page.on('pageerror',e=>errors.push(String(e)));
await page.route('**/*',route=>{const u=route.request().url();if(u==='http://127.0.0.1:4579/')return route.fulfill({contentType:"text/html",body:'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script>window.recorded=[]</script>'});external.push(u);return route.abort()});
await page.goto('http://127.0.0.1:4579/');
await page.evaluate(exact=>{window.uploads=0; window.exact=exact},exact);
await page.addStyleTag({content:fs.readFileSync(path.join(__dirname,'proof.css'),'utf8')});
await page.addScriptTag({content:result.outputFiles[0].text});
if(exact)await page.getByLabel("Operator reason").fill('Reviewed synthetic file');
else {
 await page.getByRole('combobox').nth(1).click();
 await page.getByRole('option',{name:"Xometry",exact:true}).click();
}
await page.locator('input[type=file]').setInputFiles({name:'synthetic.txt',mimeType:'text/plain',buffer:Buffer.from('synthetic')});
await page.getByPlaceholder('1250.00').fill('19.99');
await page.getByRole('button',{name:'Add lane'}).click();
const submit=page.getByRole('button',{name:exact?'Complete exact request':'Record manual quote'});
const total=page.getByPlaceholder('1250.00',{exact:true}).nth(1), unit=page.getByPlaceholder('125.00',{exact:true}).nth(1),days=page.getByPlaceholder('10',{exact:true}).nth(1);
const state=()=>page.evaluate(()=>({uploads:window.uploads,saves:window.recorded.length,second:window.recorded[0]?.offers[1]?.totalPriceUsd}));
const before=process.argv[2]==='before';
let rejected=0;
for(const [field,value,restore] of [[total,'-5','12.50'],[total,'0.009','12.50'],[unit,'-1',''],[unit,'0.123',''],[days,'-1',''],[days,'1.5',''],[days,'3651',''],[days,'e',''],[total,'10000000000','12.50']]){
 if(value==='e'){await field.focus();await page.keyboard.type('e')}else await field.fill(value);
 await submit.click();
 if(before){
  await page.waitForFunction(()=>window.recorded.length===1);
  assert.deepEqual(await state(),{uploads:1,saves:1,second:-5});
  console.log('REPRO', {exact,...await state()});break;
 }
 await page.waitForFunction(()=>document.activeElement?.matches('input:invalid'));
 assert(await field.evaluate(e=>e===document.activeElement && !!e.validationMessage),value);
 assert.deepEqual(await state(),{uploads:0,saves:0,second:undefined});
 if(value==='-5'){
   await page.waitForFunction(()=>{const box=document.activeElement.getBoundingClientRect();return box.top>=0 && box.bottom<=innerHeight});
   await page.waitForTimeout(500);
   assert(await field.evaluate(e=>e===document.activeElement && e.getBoundingClientRect().bottom<=innerHeight));
   await page.screenshot({path:path.join(__dirname,exact?'request.png':'standalone.png')});
 }
 rejected++;await field.fill(restore);
}
if(!before){
 await unit.fill('0');await days.fill('3650');await submit.click();
 await page.waitForFunction(()=>window.recorded.length===1);
 assert.deepEqual(await state(),{uploads:1,saves:1,second:12.5});
 const saved=await page.evaluate(()=>window.recorded[0]);
 assert.equal(saved.vendor,exact?'rmfg':'xometry');assert.equal(saved.offers[1].unitPriceUsd,0);
 assert.equal(saved.offers[1].leadTimeBusinessDays,3650);assert.equal(saved.offers[0].totalPriceUsd,19.99);
 assert.equal(saved.quoteRunId,exact?'demo-run':undefined);
 console.log('PASS', {exact,rejected,...await state()});
}
assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
await page.close();
}
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
