const path = require("node:path"), fs = require('node:fs'),assert=require("node:assert/strict");
const repo=process.cwd(),mod=name=>require(path.join(repo,'node_modules',name));
const { chromium }=mod('playwright'),{build}=mod('esbuild');
(async()=>{
const result=await build({stdin:{resolveDir:repo,loader:"tsx",contents:`
import {createRoot} from "react-dom/client";
import {QueryClientProvider,QueryClient} from "@tanstack/react-query";
import {ManualQuoteIntakeCard} from "@/components/quotes/ManualQuoteIntakeCard";
const part={id:"part-demo",job_id:"job-demo",name:"Synthetic plate",quantity:1,approvedRequirement:{part_number:"P-1",revision:"A"}};
createRoot(document.querySelector("#root")).render(<QueryClientProvider client={new QueryClient()}><ManualQuoteIntakeCard jobId="job-demo" parts={[part,{...part,id:"part-b",name:"Synthetic shaft"}]} completionTarget={window.exact?{requestId:"demo",jobId:"job-demo",partIds:["part-demo"],requestedVendors:["rmfg"],quoteRunId:"demo-run",isStale:false,hasAal2:true}:null} /></QueryClientProvider>);`},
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
for(const exact of [false]){
const page=await browser.newPage({viewport:{width:exact?1440:390,height:844},serviceWorkers:'block'});
page.setDefaultTimeout(14000);
const errors=[],external=[];
page.on('pageerror',e=>errors.push(String(e)));
await page.route('**/*',route=>{const u=route.request().url();if(u==='http://127.0.0.1:4579/')return route.fulfill({contentType:"text/html",body:'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script>window.recorded=[]</script>'});external.push(u);return route.abort()});
await page.goto('http://127.0.0.1:4579/');
await page.evaluate(exact=>{window.uploads=0; window.exact=exact},exact);
await page.addStyleTag({content:fs.readFileSync(path.join(__dirname,'proof.css'),'utf8')});
await page.addScriptTag({content:result.outputFiles[0].text});
const pick=async (index,name)=>{
 await page.getByRole('combobox').nth(index).click();
 await page.getByRole('option',{name,exact:true}).click();
};
const total=page.getByPlaceholder('1250.00'),url=page.getByLabel("Vendor quote or purchasing link"),file=page.getByText('synthetic.txt',{exact:true});
const state=async()=>[await total.inputValue(),await url.inputValue(),await file.count()];
const filled=['25.40','https://example.com/synthetic',1],empty=['','',0];
await pick(1,"Xometry");
await total.fill(filled[0]);await url.fill(filled[1]);
await page.locator('input[type=file]').setInputFiles({name:'synthetic.txt',mimeType:'text/plain',buffer:Buffer.from('synthetic')});
assert.deepEqual(await state(),filled);
await pick(1,"Fictiv");
const vendor=await state();
const snap=async name=>{
 await url.evaluate(e=>e.scrollIntoView({block:"center",behavior:"instant"}));
 await page.waitForTimeout(300);
 await page.screenshot({path:path.join(__dirname,name+".png")});
};
if(process.argv[2]!=='before')await snap("other-supplier");
await pick(1,"Xometry");
assert.deepEqual(await state(),filled);
await pick(0,"Synthetic shaft");
const part=await state();
if(process.argv[2]==='before'){
 assert.deepEqual(vendor,filled);assert.deepEqual(part,filled);
 console.log('REPRO same price, link and file on unrelated supplier and part');
}else{
 assert.deepEqual(vendor,empty);assert.deepEqual(part,empty);
 await total.fill('43.50');
 await pick(0,'Synthetic plate');await snap('restored');
 assert.deepEqual(await state(),filled);
 await page.getByRole('button',{name:'Record manual quote'}).click();
 await page.waitForFunction(()=>window.recorded.length===1 && !document.querySelector('input[placeholder="1250.00"]').value);
 assert.deepEqual(await state(),empty);
 await pick(0,'Synthetic shaft');assert.deepEqual(await state(),['43.50','',0]);
 await page.getByRole('button',{name:'Record manual quote'}).click();
 await page.waitForFunction(()=>window.recorded.length===2);
 assert.deepEqual(await page.evaluate(()=>window.recorded.map(r=>[r.vendor,r.partId,r.offers[0].totalPriceUsd,r.quoteUrl??null])),[['xometry','part-demo',25.4,filled[1]],['xometry','part-b',43.5,null]]);
 assert.equal(await page.evaluate(()=>window.uploads),1);
 console.log('PASS isolated supplier and part, restored draft, correct part and link in both saves, one evidence upload');
}
assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
await page.close();
}
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
