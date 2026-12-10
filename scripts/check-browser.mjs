import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, cp, readdir, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';
const root = new URL('..', import.meta.url), dir = await mkdtemp(join(tmpdir(),'transchecker-browser-'));
let child,browser;const errors=[];
try {
 for(const file of (await readdir(root)).filter(name=>name.endsWith('.js')||name==='package.json'))await cp(new URL(file,root),join(dir,file));
 for(const folder of ['public','demo'])await cp(new URL(folder,root),join(dir,folder),{recursive:true});
 for(const name of ['jsqr','qrcode-generator'])await cp(new URL('node_modules/'+name,root),join(dir,'node_modules',name),{recursive:true});
 child=spawn(process.execPath,['demo-launch.js','--no-open','--port=0'],{cwd:dir,stdio:['ignore','pipe','pipe']});
 let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
 const base=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('Demo startup timed out: '+stderr)),15000);
  createInterface({input:child.stdout}).on('line',line=>{const match=line.match(/^デモ案内: (http:\/\/127\.0\.0\.1:\d+)\/demo$/);if(match){clearTimeout(timer);resolve(match[1]);}});
  child.once('error',reject);child.once('exit',()=>{clearTimeout(timer);reject(new Error(stderr));});
 });
 browser=await chromium.launch({...(process.env.TRANS_CHROME_PATH?{executablePath:process.env.TRANS_CHROME_PATH}:{channel:'chrome'}),headless:true});
 const ctx=await browser.newContext({viewport:{width:1280,height:1000}}),portal=await ctx.newPage();portal.on('pageerror',e=>errors.push(e.message));
 await portal.goto(base+'/demo');await portal.waitForFunction(()=>document.querySelectorAll('#demo-participants img').length===6);
 assert.equal(await portal.locator('#demo-roles article').count(),2);
 await portal.locator('[data-locale=en]').click();await portal.getByText('Operators and administrators',{exact:true}).waitFor();
 await portal.setViewportSize({width:430,height:920});assert.ok(await portal.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await portal.locator('[data-locale=ja]').click();
 const state=await(await fetch(base+'/api/demo')).json();
 for(const [id,view]of [['demo-hq','summary'],['demo-field','issue']]){
  const staffContext=await browser.newContext({viewport:{width:430,height:920}}),page=await staffContext.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/demo');await page.locator('#demo-roles article').filter({has:page.locator('code',{hasText:id})}).locator('a').click();
  await page.locator('#staff-id').fill(id);await page.locator('#staff-code').fill('TransChecker-Demo-2026');await page.locator('#login-form button').click();await page.locator('#'+view).waitFor({state:'visible'});
  await page.waitForFunction(training=>document.querySelector('#training').value===training,state.training);
  if(id==='demo-hq'){
   await page.waitForFunction(()=>document.querySelectorAll('#rows tr').length===6);
   await page.locator('#attendance-overview > summary').click();await page.waitForFunction(()=>document.querySelectorAll('#attendance-rows tr').length===6);
   const popup=page.waitForEvent('popup');await page.locator('#print-roster').click();const print=await popup;
   await print.waitForFunction(()=>document.querySelectorAll('#tags img').length===6);assert.equal(await print.locator('#layout').inputValue(),'cards');
   await print.locator('#layout').selectOption('wristband');assert.equal(await print.locator('#tags img').count(),6);
   await print.locator('#layout').selectOption('single');assert.equal(await print.locator('.sheet').count(),6);await print.close();
   await page.locator('#rows tr button').first().click();await page.locator('#history-dialog').waitFor({state:'visible'});await page.waitForFunction(()=>document.querySelectorAll('#history-events li').length>0);
   await page.locator('#history-dialog form[method=dialog] button').click();
   await page.locator('#staff-management > summary').click();await page.waitForFunction(()=>!document.querySelector('#save-staff').disabled);
   assert.equal(await page.locator('#managed-role option').count(),2);
   await page.locator('#managed-id').fill('demo-added');await page.locator('#save-staff').click();await page.locator('#issued-staff-code').waitFor({state:'visible'});
   const csv=await page.evaluate(async training=>{const response=await fetch('/api/summary.csv?training='+training);return{status:response.status,text:await response.text()};},state.training);
   assert.equal(csv.status,200);assert.ok(csv.text.includes(state.participants[0].person));
  }else{
   await page.locator('#issue-button').click();await page.locator('#issue-result').filter({hasText:'保存しました'}).waitFor();await page.waitForFunction(()=>document.querySelector('#sync-status').textContent.includes('未送信の記録はありません'));
  }
  await page.locator('[data-locale=en]').click();await page.waitForFunction(()=>document.documentElement.lang==='en');
  if(id==='demo-hq'){
   assert.equal(await page.locator('#csv-timezone').inputValue(),'Asia/Tokyo');
   for(const [language,heading,zone] of [['en','Event name','UTC'],['ja','イベント名','America/New_York'],['ja','イベント名','Asia/Tokyo']]){
    await page.locator('#csv-timezone').selectOption(zone);
    await page.locator(`[data-locale=${language}]`).click();
    const href=await page.locator('#export-csv').getAttribute('href');
    assert.equal(new URL(href,base).searchParams.get('lang'),language);
    assert.equal(new URL(href,base).searchParams.get('timezone'),zone);
    const downloadPromise=page.waitForEvent('download');await page.locator('#export-csv').click();
    const download=await downloadPromise;const stream=await download.createReadStream();const chunks=[];
    for await(const chunk of stream)chunks.push(chunk);
    const contents=Buffer.concat(chunks).toString('utf8');
    assert.ok(contents.startsWith('\uFEFF"'+heading+'"'));assert.ok(contents.includes(state.participants[0].person));
    assert.ok(contents.split('\r\n')[0].includes(zone==='Asia/Tokyo'?'JST':zone));
    if(zone==='UTC')assert.ok(contents.includes('UTC+00:00'));
    if(zone==='America/New_York')assert.match(contents,/UTC-0[45]:00/);
   }
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await staffContext.close();
 }
 const participant=await ctx.newPage();await participant.goto(base+`/tag#${state.training}:${state.participants[0].person}`);await participant.waitForFunction(()=>document.querySelectorAll('#tags img').length===1);
 assert.deepEqual(errors,[]);
 console.log('PASS: fictional demo, two-role login, attendance, movement UI, tag history, three print layouts, account management, CSV, new QR sync, participant display, Jp/En and 430px layout; no page errors.');
} finally {
 await browser?.close();if(child&&child.exitCode===null&&child.signalCode===null){const stopped=once(child,'exit');child.kill();await stopped;}await rm(dir,{recursive:true,force:true});
}
