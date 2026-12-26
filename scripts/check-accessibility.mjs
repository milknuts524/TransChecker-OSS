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
 audits.push({label, violations: result.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))})), incomplete:result.incomplete.map(v=>({id:v.id,nodes:v.nodes.map(node=>({target:node.target,summary:node.failureSummary}))}))});
 assert.deepEqual(audits.at(-1).violations, [], label);
 console.log('PASS audit: '+label);
 if(audits.at(-1).incomplete.length)console.log(JSON.stringify({label,incomplete:audits.at(-1).incomplete}));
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
async function corrections(page, state, language) {
 const label = language === 'en' ? 'English' : 'Japanese';
 const person = state.participants[language === 'en' ? 0 : 1].person;
 const row = `#attendance-rows tr[data-person="${person}"]`;
 const read = path => page.evaluate(async path => { const response=await fetch(path);if(!response.ok)throw new Error('Read failed');return response.json(); },path);
 const attendance = () => read('/api/attendance?training='+state.training);
 const history = id => read('/api/history?training='+state.training+'&person='+id);
 const operation = (path, status) => page.waitForResponse(response=>new URL(response.url()).pathname===path && (status===undefined || response.status()===status));
 const focused = selector => page.locator(selector).evaluate(el=>el===document.activeElement);
 const described = async selector => {
  assert.equal(await page.locator(selector).evaluate(el=>{
   const id=el.getAttribute('aria-describedby'),node=id&&document.getElementById(id);
   return Boolean(node&&node.getAttribute('role')==='status'&&node.textContent.trim());
  }),true,'input has a populated accessible error description');
 };
 await page.goto(baseForCorrections+'/demo');await page.waitForFunction(()=>document.querySelectorAll('#demo-roles article').length===2);
 await activate(page,`[data-locale=${language}]`);
 await activate(page,'#demo-roles article:first-child a');
 await page.waitForFunction(()=>!document.querySelector('#login-form button').disabled);
 await type(page,'#staff-id','demo-hq');await type(page,'#staff-code','fictional-wrong-code');
 const denied=operation('/api/login',401);await page.keyboard.press('Enter');await denied;
 await page.waitForFunction(()=>document.querySelector('#auth-status').textContent.trim());
 assert.equal(await focused('#staff-code'),true);await described('#staff-code');await audit(page,label+' invalid login');
 await keyboardLogin(page,'demo-hq');
 await activate(page,'#attendance-overview > summary');await page.locator(row).waitFor();
 const initial=await attendance(),entry=initial.rows.find(row=>row.person===person);
 await activate(page,row+' [data-roster-action=rename]');
 assert.equal(await focused(row+' input'),true);
 await type(page,row+' input','   ');await page.keyboard.press('Enter');
 assert.equal(await page.locator(row+' input').getAttribute('aria-invalid'),'true');await described(row+' input');
 await audit(page,label+' blank correction');
 await tabTo(page,'#trip-table');
 if(await page.locator('#trip-table').evaluate(el=>el.scrollWidth>el.clientWidth)) {
  await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowRight');
  await page.waitForFunction(()=>document.querySelector('#trip-table').scrollLeft>0);
 }
 const duplicate=initial.rows.find(row=>row.person!==person&&!row.removed).label;
 await type(page,row+' input',duplicate);const conflict=operation('/api/attendance',409);await page.keyboard.press('Enter');await conflict;
 await page.waitForFunction(selector=>document.querySelector(selector+' [role=status]').textContent.trim(),row);
 assert.equal(await page.locator(row+' input').inputValue(),duplicate);await described(row+' input');
 assert.equal((await attendance()).rows.find(row=>row.person===person).label,entry.label);
 await audit(page,label+' duplicate correction conflict');
 const renamed='Keyboard correction '+language;
 await type(page,row+' input',renamed);const corrected=operation('/api/attendance',200);await page.keyboard.press('Enter');await corrected;
 await page.waitForFunction(({selector,value})=>document.querySelector(selector+' td')?.textContent===value,{selector:row,value:renamed});
 assert.equal(await focused(row+' [data-roster-action=rename]'),true);
 await activate(page,row+' [data-roster-action=rename]');await type(page,row+' input','Discarded draft');await page.keyboard.press('Escape');
 assert.equal(await focused(row+' [data-roster-action=rename]'),true);
 assert.equal((await attendance()).rows.find(row=>row.person===person).label,renamed);
 await activate(page,row+' [data-roster-action=remove]');await audit(page,label+' removal confirmation');
 await activate(page,row+' td:last-child button:last-of-type');
 assert.equal(await focused(row+' [data-roster-action=remove]'),true);
 assert.equal((await attendance()).rows.find(row=>row.person===person).removed,null);
 await activate(page,row+' [data-roster-action=remove]');const removed=operation('/api/attendance',200);
 await activate(page,row+' td:last-child button:first-of-type');await removed;await page.locator(row).waitFor({state:'detached'});
 assert.equal(await focused('#refresh-attendance'),true);
 await activate(page,'#attendance-show-removed','Space');await page.locator(row).waitFor();await audit(page,label+' removed roster entry');
 const restored=operation('/api/attendance',200);await activate(page,row+' [data-roster-action=remove]');await restored;
 await page.locator(row+' [data-roster-action=rename]').waitFor();
 assert.equal(await focused(row+' [data-roster-action=remove]'),true);
 assert.equal((await attendance()).rows.find(row=>row.person===person).label,renamed);
 // A cancellation failure retains the entered reason; retry preserves the original event.
 await type(page,'#tag-search',person);await activate(page,'#lookup-tag');
 await page.locator('#history-events details').first().waitFor();
 // Use the first uncancelled passage even when the first history entry is an issuance.
 const eventId=await page.locator('#history-events details input').first().getAttribute('id');
 const detail=`#history-events details:has(#${eventId})`;
 await activate(page,detail+' summary');await activate(page,detail+' button');
 assert.equal(await page.locator('#'+eventId).evaluate(el=>el.validity.valueMissing),true);
 await type(page,'#'+eventId,'   ');await page.keyboard.press('Enter');await described('#'+eventId);
 assert.equal(await page.locator('#'+eventId).getAttribute('aria-invalid'),'true');await audit(page,label+' blank cancellation reason');
 const before=await history(person),cancelledId=eventId.slice('reason-'.length);
 await page.route('**/api/passage-cancellations',route=>route.fulfill({status:500,contentType:'application/json',body:'{}'}),{times:1});
 await type(page,'#'+eventId,'Fictional cancellation '+language);
 const failed=operation('/api/passage-cancellations',500);await page.keyboard.press('Enter');await failed;
 await page.waitForFunction(selector=>document.querySelector(selector+' [role=status]').textContent.trim(),detail);
 assert.equal(await page.locator('#'+eventId).inputValue(),'Fictional cancellation '+language);
 assert.equal((await history(person)).events.find(entry=>entry.id===cancelledId).cancelled,null);
 await audit(page,label+' cancellation server failure');
 const cancelled=operation('/api/passage-cancellations');await activate(page,detail+' button');await cancelled;
 await page.waitForFunction(id=>!document.getElementById(id),eventId);
 assert.equal(await focused('#history-dialog form[method=dialog] button'),true);
 const after=await history(person);assert.ok(after.events.find(entry=>entry.id===cancelledId).cancelled);
 assert.deepEqual(after.events.map(row=>row.id),before.events.map(row=>row.id));await audit(page,label+' cancelled passage');
 await page.keyboard.press('Escape');assert.equal(await focused('#lookup-tag'),true);
 // Merge validation and undo operate on separate fictional tags for each language.
 const target=state.participants[language==='en'?2:4].person,other=state.participants[language==='en'?3:5].person;
 await type(page,'#tag-search',target);await activate(page,'#lookup-tag');
 await page.locator('[data-tag-action=merge]').waitFor();await activate(page,'[data-tag-action=merge] summary');
 const merge='[data-tag-action=merge]';
 await type(page,merge+' label:first-of-type input','invalid-tag');
 await type(page,merge+' label:last-of-type input','Fictional merge '+language);
 await activate(page,merge+' button');
 assert.equal(await page.locator(merge+' label:first-of-type input').getAttribute('aria-invalid'),'true');
 await described(merge+' label:first-of-type input');await audit(page,label+' invalid merge tag');
 await type(page,merge+' label:first-of-type input','00000000-0000-4000-8000-000000000001');
 const missing=operation('/api/tags',404);await activate(page,merge+' button');await missing;
 await page.waitForFunction(()=>document.querySelector('[data-tag-action=merge] [role=status]').textContent.trim());
 await described(merge+' label:first-of-type input');await audit(page,label+' unissued merge tag');
 await type(page,merge+' label:first-of-type input',other);const merged=operation('/api/tags');await activate(page,merge+' button');await merged;
 await page.locator('[data-tag-action=undo]').waitFor();assert.equal(await focused('#history-dialog form[method=dialog] button'),true);
 await audit(page,label+' merged tags');
 await activate(page,'[data-tag-action=undo] summary');await type(page,'[data-tag-action=undo] input','Fictional undo '+language);
 const undone=operation('/api/tags');await activate(page,'[data-tag-action=undo] button');await undone;
 await page.locator('[data-tag-action=undo]').waitFor({state:'detached'});
 assert.ok((await history(target)).links.some(link=>link.undone));await audit(page,label+' merge undone');
 await activate(page,'[data-tag-action=reissue] summary');await type(page,'[data-tag-action=reissue] input','Fictional reissue '+language);
 const reissued=operation('/api/tags');await activate(page,'[data-tag-action=reissue] button');await reissued;
 await page.locator('#replacement-tag img').waitFor();
 assert.ok((await history(target)).links.some(link=>link.kind==='reissue'));
 assert.equal(await focused('#history-dialog form[method=dialog] button'),true);await audit(page,label+' reissued tag');
 await page.keyboard.press('Escape');assert.equal(await focused('#lookup-tag'),true);
}
let baseForCorrections;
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
 await type(page,'#code','fictional-invalid-tag');await page.keyboard.press('Enter');
 await page.waitForFunction(()=>document.querySelector('#code').getAttribute('aria-invalid')==='true');
 assert.equal(await page.locator('#code').inputValue(),'fictional-invalid-tag');
 assert.equal(await page.locator('#code').getAttribute('aria-describedby'),'scan-result');
 await audit(page,'English invalid manual passage');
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
 baseForCorrections=base;
 for(const language of ['en','ja']) {
  const correctionContext=await browser.newContext({viewport:{width:430,height:920}}),correctionPage=await correctionContext.newPage();
  correctionPage.on('pageerror',error=>errors.push(error.message));
  await corrections(correctionPage,state,language);await correctionContext.close();
 }
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({status:'PASS',audits},null,2));
} finally {
 await browser?.close();if(child&&child.exitCode===null&&child.signalCode===null){const stopped=once(child,'exit');child.kill();await stopped;}await rm(dir,{recursive:true,force:true});
}
