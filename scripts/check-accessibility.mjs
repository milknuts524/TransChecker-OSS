import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, cp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';
import AxeBuilder from '@axe-core/playwright';
const root = new URL('..', import.meta.url), dir = await mkdtemp(join(tmpdir(),'transchecker-browser-'));
let child,browser;const errors=[];
const audits = [];
async function audit(page, label) {
 const result = await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']).analyze();
 audits.push({label, violations: result.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))})), incomplete:result.incomplete.map(v=>v.id)});
 assert.deepEqual(audits.at(-1).violations, [], label);
 console.log('PASS audit: '+label);
}
async function tabTo(page, selector, backwards = false) {
 for(let index=0;index<180;index++) {
  if(await page.locator(selector).evaluate(el=>el===document.activeElement))return;
  await page.keyboard.press(backwards?'Shift+Tab':'Tab');
 }
 throw new Error('Keyboard could not reach '+selector);
}
async function activate(page, selector, key='Enter') {await tabTo(page,selector);await page.keyboard.press(key);}
async function type(page, selector, value) {await tabTo(page,selector);await page.keyboard.press('ControlOrMeta+A');await page.keyboard.type(value);}
async function keyboardLogin(page,id) {
 await type(page,'#staff-id',id);await type(page,'#staff-code','TransChecker-Demo-2026');
 await page.keyboard.press('Enter');
 await page.locator('#'+(id==='demo-hq'?'summary':'issue')).waitFor({state:'visible'});
}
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
 const ctx=await browser.newContext({viewport:{width:1280,height:1000}}),page=await ctx.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/demo');await page.waitForFunction(()=>document.querySelectorAll('#demo-participants img').length===6);
 await activate(page,'.skip-link');
 assert.equal(await page.locator('#main-content').evaluate(el=>el===document.activeElement),true);
 await audit(page,'Japanese demo');
 await activate(page,'[data-locale=en]','Space');await audit(page,'English demo');
 const state=await(await fetch(base+'/api/demo')).json();
 await activate(page,'#demo-roles article:first-child a');await page.waitForFunction(()=>!document.querySelector('#login-form button').disabled);
 await activate(page,'.skip-link');assert.equal(await page.locator('#main-content').evaluate(el=>el===document.activeElement),true);
 await audit(page,'English login');
 await activate(page,'#login-form button');
 assert.equal(await page.locator('#staff-id').evaluate(el=>el===document.activeElement && el.validity.valueMissing),true,'required ID blocks empty login');
 await keyboardLogin(page,'demo-field');await audit(page,'English operator');
 assert.equal(await page.locator('#issue h1').evaluate(el=>el===document.activeElement),true,'login moves focus into the visible view');
 await activate(page,'#issue-button','Space');await page.locator('#issue-result').filter({hasText:'saved'}).waitFor();
 await audit(page,'Issued participant QR');
 await activate(page,'#next-issue');assert.equal(await page.locator('#issue-button').evaluate(el=>el===document.activeElement),true);
 await activate(page,'[data-view=passage]');
 await tabTo(page,'#checkpoint');await page.keyboard.press('Home');await page.keyboard.press('ArrowDown');
 await type(page,'#code',state.participants[0].person);await page.keyboard.press('Enter');
 await page.waitForFunction(()=>document.querySelector('#scan-result').textContent.includes('saved'));
 assert.equal(await page.locator('#code').inputValue(),'');
 assert.equal(await page.locator('#code').evaluate(el=>el===document.activeElement),true);
 await audit(page,'English manual passage');
 await activate(page,'#logout');await page.locator('#sign-in').waitFor({state:'visible'});
 assert.equal(await page.locator('#staff-id').evaluate(el=>el===document.activeElement),true,'logout returns focus to operator ID');
 await keyboardLogin(page,'demo-hq');await page.waitForFunction(()=>document.querySelectorAll('#rows tr').length>=6);
 await audit(page,'English administrator');
 await activate(page,'#attendance-overview > summary','Space');await page.waitForFunction(()=>document.querySelectorAll('#attendance-rows tr').length===6);
 await audit(page,'English attendance');
 await activate(page,'#staff-management > summary');await page.waitForFunction(()=>!document.querySelector('#save-staff').disabled);
 await audit(page,'English staff management');
 await type(page,'#managed-id','a11y-operator');
 await tabTo(page,'#managed-all');
 if(!await page.locator('#managed-all').isChecked())await page.keyboard.press('Space');
 await activate(page,'#save-staff');await page.locator('#issued-staff-code').waitFor({state:'visible'});
 await audit(page,'Keyboard-created fictional operator');
 await tabTo(page,'#csv-timezone');await page.keyboard.type('UTC');await page.keyboard.press('Tab');
 assert.equal(await page.locator('#csv-timezone').inputValue(),'UTC');
 const downloaded=page.waitForEvent('download');await activate(page,'#export-csv');
 const csv=await downloaded;assert.equal(await csv.failure(),null);
 await tabTo(page,'#attendance-checkpoint');await page.keyboard.press('Home');
 const opened=page.waitForEvent('popup');await activate(page,'#print-roster');const print=await opened;
 print.on('pageerror',e=>errors.push(e.message));
 await print.waitForFunction(()=>document.querySelectorAll('#tags img').length===6);
 await audit(print,'English print preview');
 await tabTo(print,'#layout');await print.keyboard.type('27');await print.keyboard.press('Tab');
 assert.equal(await print.locator('#layout').inputValue(),'wristband');
 await tabTo(print,'#layout');await print.keyboard.type('One');await print.keyboard.press('Tab');assert.equal(await print.locator('#layout').inputValue(),'single');
 await print.close();

 await activate(page,'#rows tr:first-child button');await page.locator('#history-dialog').waitFor({state:'visible'});
 await page.waitForFunction(()=>document.querySelectorAll('#history-events li').length>0);
 await audit(page,'English history dialog');
 for(let index=0;index<60;index++) {
  await page.keyboard.press(index<30?'Tab':'Shift+Tab');
  assert.equal(await page.evaluate(()=>document.activeElement===document.body || document.querySelector('#history-dialog').contains(document.activeElement)),true,'modal does not focus background controls (native browser chrome boundary may report body)');
 }
 await page.keyboard.press('Escape');assert.equal(await page.locator('#history-dialog').evaluate(el=>el.open),false);
 assert.equal(await page.locator('#rows tr button').first().evaluate(el=>el===document.activeElement),true,'Escape restores the opener');
 await activate(page,'[data-locale=ja]');assert.equal(await page.locator('#csv-timezone').inputValue(),'UTC');await audit(page,'Japanese administrator');
 await page.setViewportSize({width:430,height:920});await audit(page,'Japanese narrow administrator');
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.emulateMedia({forcedColors:'active'});
 await tabTo(page,'#export-csv');
 assert.ok(await page.locator('#export-csv').evaluate(el=>getComputedStyle(el).outlineStyle!=='none'),'keyboard focus remains visible in forced colors');
 await page.emulateMedia({forcedColors:'none'});
 await activate(page,'#rows tr:first-child button');await page.locator('#history-dialog').waitFor({state:'visible'});
 await activate(page,'#history-dialog form[method=dialog] button');
 assert.equal(await page.locator('#rows tr button').first().evaluate(el=>el===document.activeElement),true,'close button restores the opener');
 await page.goto(base+`/tag#${state.training}:${state.participants[0].person}`);
 await page.waitForFunction(()=>document.querySelectorAll('#tags img').length===1);await audit(page,'Japanese participant QR');
 await activate(page,'[data-locale=en]');await audit(page,'English participant QR');
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({status:'PASS',audits},null,2));
} finally {
 await browser?.close();if(child&&child.exitCode===null&&child.signalCode===null){const stopped=once(child,'exit');child.kill();await stopped;}await rm(dir,{recursive:true,force:true});
}
